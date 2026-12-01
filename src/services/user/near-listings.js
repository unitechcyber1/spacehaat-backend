import mongoose from 'mongoose';
import models from '../../models/index.js';
import { formatPgForFrontend } from '../../utilities/pg-response-formatter.js';
import manageWorkSpace, { blackListWS } from './manage-work-space.js';

const { PG, WorkSpace } = models;

/**
 * The listings nearest to a point, for area pages that have no listings tagged with the area itself
 * (e.g. "Sohna Road": PGs there are saved as "Sector 49", "Sector 69"…). Rows come back in the same shape
 * as `GET /pgs` and `GET /workSpaces`, nearest first, each with `distance_km`.
 */
const EARTH_KM = 6371;
const MAX_KM = 10;
const MAX_LIMIT = 48;
/** More than any real area has; keeps a bad request from reading a whole city. */
const MAX_CANDIDATES = 1500;

function km(lat1, lng1, lat2, lng2) {
    const r = (d) => (d * Math.PI) / 180;
    const a = Math.sin(r(lat2 - lat1) / 2) ** 2
        + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lng2 - lng1) / 2) ** 2;
    return 2 * EARTH_KM * Math.asin(Math.sqrt(a));
}

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const ROAD_WORDS = { road: '(road|rd)', rd: '(road|rd)', marg: 'marg', highway: '(highway|hwy)' };

/**
 * The area name as an address pattern: "Sohna Road" → /\bsohna\W*(road|rd)\b/i. Long roads have one map
 * point in the catalog (often at one end), so listings whose address names the road count as on it.
 * Names too short or generic to be safe ("Sector 4" is fine thanks to the word ends) return null.
 */
function namePattern(name) {
    const words = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
    if (!words.length || words.join('').length < 4) return null;
    const body = words.map((w) => ROAD_WORDS[w] || escapeRegex(w)).join('\\W*');
    return new RegExp(`\\b${body}\\b`, 'i');
}
const round1 = (n) => Math.round(n * 10) / 10;

function parseQuery(query = {}) {
    const lat = Number(query.lat);
    const lng = Number(query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (!lat && !lng)) {
        const err = new Error('lat and lng are required');
        err.code = 400;
        throw err;
    }
    const radius = Math.min(Math.max(Number(query.km) || 4, 0.5), MAX_KM);
    const limit = Math.min(Math.max(Number(query.limit) || 24, 1), MAX_LIMIT);
    const page = Math.max(Number(query.page) || 1, 1);
    return { lat, lng, radius, limit, page };
}

/** Nearest first; the page asked for. */
function pageOf(candidates, { limit, page }) {
    // Listings on the area itself (address names it) first, then the rest by distance.
    candidates.sort((a, b) => Number(!!b.onArea) - Number(!!a.onArea) || a.d - b.d || String(a.id).localeCompare(String(b.id)));
    return candidates.slice((page - 1) * limit, page * limit);
}

async function nearPgs(query) {
    const q = parseQuery(query);
    const condition = {
        delete: { $ne: true },
        active: true,
        status: 'approve',
        location: { $geoWithin: { $centerSphere: [[q.lng, q.lat], q.radius / EARTH_KM] } },
    };
    if (query.city) condition.city = { $regex: escapeRegex(String(query.city).trim()), $options: 'i' };

    const rows = await PG.find(condition, { 'location.coordinates': 1 }).limit(MAX_CANDIDATES).lean();
    const candidates = rows
        .map((r) => {
            const [lng, lat] = r.location?.coordinates || [];
            return Number.isFinite(lat) && Number.isFinite(lng) ? { id: r._id, d: km(q.lat, q.lng, lat, lng) } : null;
        })
        .filter((c) => c && c.d <= q.radius);

    // Listings whose address names the area (a road's PGs can be far from its one map point).
    const re = namePattern(query.name);
    if (re) {
        const { location: _geo, ...rest } = condition;
        const named = await PG.find(
            { ...rest, $or: [{ address: re }, { street: re }, { locality: re }] },
            { 'location.coordinates': 1 },
        ).limit(MAX_CANDIDATES).lean();
        const have = new Map(candidates.map((c) => [String(c.id), c]));
        for (const r of named) {
            const [lng, lat] = r.location?.coordinates || [];
            const d = Number.isFinite(lat) && Number.isFinite(lng) ? km(q.lat, q.lng, lat, lng) : null;
            const hit = have.get(String(r._id));
            if (hit) hit.onArea = true;
            else candidates.push({ id: r._id, d: d ?? q.radius, onArea: true });
        }
    }
    const wanted = pageOf(candidates, q);
    const docs = await PG.find({ _id: { $in: wanted.map((w) => w.id) } })
        .populate('images.image')
        .populate('locationIds.city')
        .populate('locationIds.micro_location')
        .lean();
    const byId = new Map(docs.map((d) => [String(d._id), d]));
    const data = wanted
        .map((w) => {
            const pg = formatPgForFrontend(byId.get(String(w.id)));
            return pg ? { ...pg, distance_km: round1(w.d), ...(w.onArea ? { on_area: true } : {}) } : null;
        })
        .filter(Boolean);
    return { data, totalRecords: candidates.length, near: { lat: q.lat, lng: q.lng, km: q.radius } };
}

async function nearWorkspaces(query) {
    const q = parseQuery(query);
    if (!mongoose.Types.ObjectId.isValid(String(query.city || ''))) {
        const err = new Error('city (id) is required');
        err.code = 400;
        throw err;
    }
    const dLat = q.radius / 111;
    const dLng = q.radius / (111 * Math.max(Math.cos((q.lat * Math.PI) / 180), 0.2));
    const rows = await WorkSpace.find(
        {
            status: 'approve',
            slug: { $nin: blackListWS },
            'location.city': new mongoose.Types.ObjectId(String(query.city)),
            'location.latitude': { $gte: q.lat - dLat, $lte: q.lat + dLat },
            'location.longitude': { $gte: q.lng - dLng, $lte: q.lng + dLng },
        },
        { 'location.latitude': 1, 'location.longitude': 1 },
    ).limit(MAX_CANDIDATES).lean();
    const candidates = rows
        .map((r) => ({ id: r._id, d: km(q.lat, q.lng, Number(r.location.latitude), Number(r.location.longitude)) }))
        .filter((c) => Number.isFinite(c.d) && c.d <= q.radius);

    const re = namePattern(query.name);
    if (re) {
        const named = await WorkSpace.find(
            {
                status: 'approve',
                slug: { $nin: blackListWS },
                'location.city': new mongoose.Types.ObjectId(String(query.city)),
                $or: [{ 'location.address': re }, { 'location.address1': re }, { 'location.name': re }],
            },
            { 'location.latitude': 1, 'location.longitude': 1 },
        ).limit(MAX_CANDIDATES).lean();
        const have = new Map(candidates.map((c) => [String(c.id), c]));
        for (const r of named) {
            const d = km(q.lat, q.lng, Number(r.location?.latitude), Number(r.location?.longitude));
            const hit = have.get(String(r._id));
            if (hit) hit.onArea = true;
            else candidates.push({ id: r._id, d: Number.isFinite(d) ? d : q.radius, onArea: true });
        }
    }
    const wanted = pageOf(candidates, q);
    if (!wanted.length) return { data: [], totalRecords: candidates.length, near: { lat: q.lat, lng: q.lng, km: q.radius } };
    const { workSpaces } = await manageWorkSpace.getWorkSpaces({ _ids: wanted.map((w) => w.id), limit: wanted.length });
    const byId = new Map(workSpaces.map((w) => [String(w._id), w]));
    const data = wanted
        .map((w) => (byId.has(String(w.id))
            ? { ...byId.get(String(w.id)), distance_km: round1(w.d), ...(w.onArea ? { on_area: true } : {}) }
            : null))
        .filter(Boolean);
    return { data, totalRecords: candidates.length, near: { lat: q.lat, lng: q.lng, km: q.radius } };
}

export async function nearListings(query = {}) {
    if (query.type === 'pg') return nearPgs(query);
    if (query.type === 'coworking') return nearWorkspaces(query);
    const err = new Error('type must be pg or coworking');
    err.code = 400;
    throw err;
}
