import { Types } from 'mongoose';
import models from '../../../models/index.js';
import { ApiError } from '../../utils/apiError.js';
import { isAdmin } from '../auth/permissions.js';
import { User, activeStaffFilter } from '../users/users.model.js';
import { Lead, enquiryStage } from '../leads/leads.model.js';

/**
 * Customers: people who took a space through us (coworking, managed office or virtual office).
 * Stored in the `customers` collection that invoices are raised from, so `space_type` keeps its old
 * values. Added by hand or from a lead. Admins see everyone; a team member sees the customers they
 * own or added. Used by the app (/api/v1/customers) and the admin panel (/api/admin/customer-records).
 */
const Customer = models.Customer;

export const CUSTOMER_SERVICES = ['coworking', 'managed_office', 'virtual_office'];
export const SERVICE_LABELS = {
    coworking: 'Coworking',
    managed_office: 'Managed office',
    virtual_office: 'Virtual office',
    other: 'Other',
};
/** Invoices read `space_type`; managed offices are invoiced as office space. */
const SPACE_TYPE_FOR = {
    coworking: 'Coworking Space',
    managed_office: 'Office Space',
    virtual_office: 'Virtual Office',
    other: 'Others',
};
/** Days before the amount or lease runs out that a customer counts as "expiring". */
export const EXPIRING_DAYS = 30;

const oid = (id) => new Types.ObjectId(String(id));
const isId = (v) => typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const str = (v) => (v == null ? '' : String(v).trim());

function serviceOf(doc) {
    if (doc.service) return doc.service;
    const t = String(doc.space_type || '').toLowerCase();
    if (t.includes('virtual')) return 'virtual_office';
    if (t.includes('cowork')) return 'coworking';
    if (t.includes('office')) return 'managed_office';
    return 'other';
}

/** `YYYY-MM-DD` → Date at UTC midnight; '' / null clears. */
function toDate(day) {
    if (day === undefined) return undefined;
    if (!day) return null;
    const d = new Date(`${day}T00:00:00.000Z`);
    return Number.isNaN(d.getTime()) ? null : d;
}
const toDay = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');

function addMonths(date, months) {
    const d = new Date(date);
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + months);
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
    // A 12-month lease from 1 Jan ends on 31 Dec.
    d.setUTCDate(d.getUTCDate() - 1);
    return d;
}

function todayUtc() {
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    return new Date(`${ist}T00:00:00.000Z`);
}

/** active · expiring (amount or lease ends within 30 days) · expired (either has ended). */
function statusOf(doc) {
    const ends = [doc.amount_expiry, doc.lease_expire_date].filter(Boolean).map((d) => new Date(d).getTime());
    if (!ends.length) return 'active';
    const soonest = Math.min(...ends);
    const today = todayUtc().getTime();
    if (soonest < today) return 'expired';
    if (soonest <= today + EXPIRING_DAYS * 864e5) return 'expiring';
    return 'active';
}

export function toCustomer(doc, ownerName = '') {
    const c = doc.client || {};
    const service = serviceOf(doc);
    return {
        id: String(doc._id),
        service,
        serviceLabel: SERVICE_LABELS[service] || 'Other',
        name: c.name || '',
        phone: c.contact || '',
        email: c.email || '',
        company: c.company_name || '',
        city: doc.location?.city || '',
        location: doc.location?.microlocation || '',
        spaceName: doc.operator?.space_name || '',
        operatorName: doc.operator?.name || '',
        operatorPhone: doc.operator?.contact || '',
        closingDate: toDay(doc.date_of_closure),
        startDate: toDay(doc.start_date),
        leaseEndDate: toDay(doc.lease_expire_date),
        leaseTermMonths: doc.lease_term_months ?? (Number.parseInt(doc.agreement_duration, 10) || null),
        lockinPeriod: doc.lockin_period || '',
        amount: typeof doc.amount === 'number' ? doc.amount : null,
        amountExpiry: toDay(doc.amount_expiry),
        paymentStatus: doc.payment_status || '',
        seats: doc.no_of_seats ? Number.parseInt(doc.no_of_seats, 10) || null : null,
        seatType: doc.seat_type || '',
        seatPrice: doc.seat_price ? Number(String(doc.seat_price).replace(/[^0-9.]/g, '')) || null : null,
        areaSqft: doc.area_sqft ?? null,
        voPlan: doc.vo_plan || '',
        notes: doc.notes || '',
        leadId: doc.enquiry ? String(doc.enquiry) : null,
        owner: doc.owner ? { id: String(doc.owner), name: ownerName } : doc.lead_owner ? { id: null, name: doc.lead_owner } : null,
        status: statusOf(doc),
        createdAt: doc.added_on || doc.createdAt || null,
        updatedAt: doc.updated_on || null,
    };
}

async function withOwnerNames(docs) {
    const ids = [...new Set(docs.map((d) => d.owner && String(d.owner)).filter(Boolean))];
    const users = ids.length ? await User.find({ _id: { $in: ids } }).select('name').lean() : [];
    const names = new Map(users.map((u) => [String(u._id), u.name || '']));
    return docs.map((d) => toCustomer(d, d.owner ? names.get(String(d.owner)) || '' : ''));
}

/** Members only see customers they own or added. */
function scopeFor(actor) {
    if (isAdmin(actor)) return {};
    const me = oid(actor.id);
    return { $or: [{ owner: me }, { created_by: me }] };
}

function and(...parts) {
    const list = parts.filter((p) => p && Object.keys(p).length);
    if (!list.length) return {};
    return list.length === 1 ? list[0] : { $and: list };
}

function serviceFilter(service) {
    if (!service || service === 'all') return {};
    const legacy = {
        coworking: [{ space_type: 'Coworking Space' }],
        managed_office: [{ space_type: { $in: ['Office Space', 'Managed Office'] } }],
        virtual_office: [{ space_type: 'Virtual Office' }],
    }[service] || [];
    return { $or: [{ service }, { $and: [{ service: { $in: [null, ''] } }, { $or: legacy.length ? legacy : [{ _id: null }] }] }] };
}

function statusFilter(status) {
    if (!status || status === 'all') return {};
    const today = todayUtc();
    const soon = new Date(today.getTime() + EXPIRING_DAYS * 864e5);
    if (status === 'expired') {
        return { $or: [{ amount_expiry: { $lt: today } }, { lease_expire_date: { $lt: today } }] };
    }
    if (status === 'expiring') {
        return {
            $and: [
                { $or: [{ amount_expiry: { $gte: today, $lte: soon } }, { lease_expire_date: { $gte: today, $lte: soon } }] },
                { $nor: [{ amount_expiry: { $lt: today } }, { lease_expire_date: { $lt: today } }] },
            ],
        };
    }
    if (status === 'active') {
        return { $nor: [{ amount_expiry: { $lte: soon } }, { lease_expire_date: { $lte: soon } }] };
    }
    return {};
}

function searchFilter(search) {
    const q = str(search).slice(0, 80);
    if (!q) return {};
    const re = new RegExp(escapeRegex(q), 'i');
    const digits = q.replace(/\D/g, '');
    return {
        $or: [
            { 'client.name': re },
            { 'client.company_name': re },
            { 'client.email': re },
            { 'operator.space_name': re },
            { 'location.city': re },
            ...(digits.length >= 4 ? [{ 'client.contact': new RegExp(escapeRegex(digits)) }] : []),
        ],
    };
}

export async function listCustomers(actor, query = {}) {
    const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 30));
    const scope = scopeFor(actor);
    const ownerFilter = isAdmin(actor) && isId(query.owner) ? { owner: oid(query.owner) } : {};
    const base = and(scope, ownerFilter, searchFilter(query.search));
    const filter = and(base, serviceFilter(query.service), statusFilter(query.status));

    const sortKey = query.sort === 'expiry' ? { amount_expiry: 1, lease_expire_date: 1 } : { date_of_closure: -1, added_on: -1 };
    const [docs, total, counts] = await Promise.all([
        Customer.find(filter).sort(sortKey).skip((page - 1) * limit).limit(limit).lean(),
        Customer.countDocuments(filter),
        Promise.all([
            Customer.countDocuments(base),
            ...CUSTOMER_SERVICES.map((s) => Customer.countDocuments(and(base, serviceFilter(s)))),
            Customer.countDocuments(and(base, statusFilter('expiring'))),
            Customer.countDocuments(and(base, statusFilter('expired'))),
        ]),
    ]);
    const [all, coworking, managed, virtualOffice, expiring, expired] = counts;
    return {
        items: await withOwnerNames(docs),
        total,
        page,
        hasMore: page * limit < total,
        counts: { all, coworking, managed_office: managed, virtual_office: virtualOffice, expiring, expired },
    };
}

async function loadForActor(id, actor) {
    if (!isId(id)) throw new ApiError(404, 'Customer not found', 'NOT_FOUND');
    const doc = await Customer.findOne(and({ _id: oid(id) }, scopeFor(actor))).lean();
    if (!doc) throw new ApiError(404, 'Customer not found', 'NOT_FOUND');
    return doc;
}

export async function getCustomer(id, actor) {
    const [item] = await withOwnerNames([await loadForActor(id, actor)]);
    return item;
}

/** Whether `actor` may work on lead `leadId` (admins: any; members: assigned or created). */
async function loadLeadForActor(leadId, actor) {
    if (!isId(leadId)) throw new ApiError(400, 'Invalid lead', 'INVALID_INPUT');
    const lead = await Lead.findById(leadId).lean();
    if (!lead) throw new ApiError(404, 'Lead not found', 'NOT_FOUND');
    if (!isAdmin(actor)) {
        const me = String(actor.id);
        const mine = (lead.assignedUsers || []).some((u) => String(u) === me) || String(lead.createdBy || '') === me;
        if (!mine) throw new ApiError(403, 'This lead is not assigned to you', 'FORBIDDEN');
    }
    return lead;
}

function serviceFromLead(lead) {
    const code = lead.spaceType || '';
    const label = String(lead.space_type || '').toLowerCase();
    const interested = String(Array.isArray(lead.interestedIn) ? lead.interestedIn.join(' ') : lead.interested_in || '').toLowerCase();
    if (code === 'VO' || label.includes('virtual')) return 'virtual_office';
    if (code === 'OS' || label.includes('office space') || interested.includes('managed')) return 'managed_office';
    return 'coworking';
}

/** A new customer's fields filled in from a lead, plus the customer already made from it, if any. */
export async function customerDraftFromLead(leadId, actor) {
    const lead = await loadLeadForActor(leadId, actor);
    const existing = await Customer.findOne({ enquiry: lead._id }).select('_id').lean();
    const info = lead.other_info || {};
    const seats = Number.parseInt(String(lead.no_of_seats || lead.no_of_person || '').replace(/\D/g, ''), 10);
    const ownerId = lead.assignedUsers?.[0] ? String(lead.assignedUsers[0]) : isAdmin(actor) ? null : String(actor.id);
    const owner = ownerId ? await User.findById(ownerId).select('name').lean() : null;
    return {
        existingCustomerId: existing ? String(existing._id) : null,
        draft: {
            leadId: String(lead._id),
            service: serviceFromLead(lead),
            name: info.name || '',
            phone: info.phone_number || '',
            email: info.email || '',
            company: lead.companyName || '',
            city: lead.city || '',
            location: lead.microlocation || '',
            seats: Number.isFinite(seats) && seats > 0 ? seats : null,
            closingDate: new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10),
            ownerId: owner ? ownerId : null,
            ownerName: owner?.name || '',
        },
    };
}

/** API fields → stored fields. Only the keys present in `input` are touched (for updates). */
function toDoc(input) {
    const set = {};
    const has = (k) => Object.prototype.hasOwnProperty.call(input, k);
    if (has('service')) {
        set.service = input.service;
        set.space_type = SPACE_TYPE_FOR[input.service] || 'Others';
    }
    if (has('name')) set['client.name'] = str(input.name);
    if (has('phone')) set['client.contact'] = str(input.phone);
    if (has('email')) set['client.email'] = str(input.email).toLowerCase();
    if (has('company')) set['client.company_name'] = str(input.company);
    if (has('city')) set['location.city'] = str(input.city);
    if (has('location')) set['location.microlocation'] = str(input.location);
    if (has('spaceName')) set['operator.space_name'] = str(input.spaceName);
    if (has('operatorName')) set['operator.name'] = str(input.operatorName);
    if (has('operatorPhone')) set['operator.contact'] = str(input.operatorPhone);
    if (has('closingDate')) set.date_of_closure = toDate(input.closingDate);
    if (has('startDate')) set.start_date = toDate(input.startDate);
    if (has('leaseEndDate')) set.lease_expire_date = toDate(input.leaseEndDate);
    if (has('leaseTermMonths')) {
        set.lease_term_months = input.leaseTermMonths ?? null;
        set.agreement_duration = input.leaseTermMonths ? `${input.leaseTermMonths} months` : '';
    }
    if (has('lockinPeriod')) set.lockin_period = str(input.lockinPeriod);
    if (has('amount')) set.amount = input.amount ?? null;
    if (has('amountExpiry')) set.amount_expiry = toDate(input.amountExpiry);
    if (has('paymentStatus')) set.payment_status = str(input.paymentStatus);
    if (has('seats')) set.no_of_seats = input.seats ? String(input.seats) : '';
    if (has('seatType')) set.seat_type = str(input.seatType);
    if (has('seatPrice')) set.seat_price = input.seatPrice ? String(input.seatPrice) : '';
    if (has('areaSqft')) set.area_sqft = input.areaSqft ?? null;
    if (has('voPlan')) set.vo_plan = str(input.voPlan);
    if (has('notes')) set.notes = str(input.notes);
    return set;
}

/** Lease end from start + term, when the end was not given. */
function fillLeaseEnd(set, current = {}) {
    // Only when the start or the term changed, so a lease end typed in by hand is kept.
    if (set.start_date === undefined && set.lease_term_months === undefined) return;
    const start = set.start_date !== undefined ? set.start_date : current.start_date;
    const months = set.lease_term_months !== undefined ? set.lease_term_months : current.lease_term_months;
    const endGiven = set.lease_expire_date !== undefined ? set.lease_expire_date : null;
    if (!endGiven && start && months) set.lease_expire_date = addMonths(start, months);
}

async function resolveOwner(input, actor, fallback) {
    if (!isAdmin(actor)) return fallback ?? oid(actor.id);
    if (input.ownerId === null) return null;
    if (isId(input.ownerId)) {
        const ok = await User.exists({ _id: oid(input.ownerId), ...activeStaffFilter });
        if (!ok) throw new ApiError(400, 'Owner must be an active team member', 'INVALID_INPUT');
        return oid(input.ownerId);
    }
    return fallback;
}

export async function createCustomer(input, actor) {
    const set = toDoc(input);
    fillLeaseEnd(set);
    let lead = null;
    if (input.leadId) {
        lead = await loadLeadForActor(input.leadId, actor);
        const existing = await Customer.findOne({ enquiry: lead._id }).select('_id').lean();
        if (existing) throw new ApiError(409, 'This lead is already a customer', 'DUPLICATE', { customerId: String(existing._id) });
    }
    const fallbackOwner = lead?.assignedUsers?.[0] ? oid(lead.assignedUsers[0]) : isAdmin(actor) ? null : oid(actor.id);
    const owner = await resolveOwner(input, actor, fallbackOwner);

    const doc = new Customer({ created_by: oid(actor.id), owner, enquiry: lead ? lead._id : undefined });
    for (const [k, v] of Object.entries(set)) doc.set(k, v);
    if (owner) {
        const u = await User.findById(owner).select('name').lean();
        doc.lead_owner = u?.name || '';
    }
    await doc.save();

    if (lead && input.markLeadWon !== false) {
        await Lead.updateOne({ _id: lead._id }, { $set: { lead_stage: enquiryStage('won'), updated_on: new Date() } });
    }
    return getCustomer(String(doc._id), { ...actor, role: 'admin' });
}

export async function updateCustomer(id, input, actor) {
    const current = await loadForActor(id, actor);
    const set = toDoc(input);
    fillLeaseEnd(set, current);
    if (Object.prototype.hasOwnProperty.call(input, 'ownerId') && isAdmin(actor)) {
        const owner = await resolveOwner(input, actor, current.owner ?? null);
        set.owner = owner;
        const u = owner ? await User.findById(owner).select('name').lean() : null;
        set.lead_owner = u?.name || '';
    }
    if (Object.keys(set).length) await Customer.updateOne({ _id: current._id }, { $set: set });
    return getCustomer(id, { ...actor, role: 'admin' });
}

export async function deleteCustomer(id, actor) {
    if (!isAdmin(actor)) throw new ApiError(403, 'Only admins can delete customers', 'FORBIDDEN');
    const doc = await loadForActor(id, actor);
    await Customer.deleteOne({ _id: doc._id });
    return { ok: true };
}

/** Active team members, for the owner picker (admins). */
export async function listCustomerOwners() {
    const users = await User.find(activeStaffFilter).select('name email role').sort({ name: 1 }).lean();
    return users.map((u) => ({ id: String(u._id), name: u.name || u.email || 'Unnamed', role: u.role === 'admin' ? 'admin' : 'member' }));
}
