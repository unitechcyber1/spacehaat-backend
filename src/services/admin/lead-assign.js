import { Types } from 'mongoose';
import models from '../../models/index.js';
import { notifyUser } from '../../crm/modules/devices/devices.service.js';
import { env } from '../../crm/config/env.js';

const Enquiry = models['Enquiry'];
const User = models['User'];
const Device = models['Device'];

const LEAD_PERMS = ['leads:read', 'leads:write'];
const MAX_LEADS = 500;

const isId = (v) => Types.ObjectId.isValid(String(v || '')) && /^[a-f0-9]{24}$/i.test(String(v));

/**
 * Team members a lead can be given to, with what decides whether they receive leads:
 * lead access in the app, cities and space types, the admin panel's website routing, and a phone
 * with the app signed in (needed for alerts).
 */
export async function listLeadTeam() {
    const users = await User.find({ role: { $in: ['admin', 'sales'] }, is_active: { $ne: false } })
        .select('name email role cities spaceTypes permissions enquiry isMarketing lastLoginAt')
        .sort({ name: 1 })
        .lean()
        .exec();
    const devices = await Device.aggregate([
        { $match: { userId: { $in: users.map((u) => u._id) } } },
        { $group: { _id: '$userId', n: { $sum: 1 }, lastSeen: { $max: '$lastSeenAt' } } },
    ]);
    const byUser = new Map(devices.map((d) => [String(d._id), d]));

    const items = users.map((u) => {
        const d = byUser.get(String(u._id));
        const admin = u.role === 'admin';
        const leadAccess = admin || (u.permissions || []).some((p) => LEAD_PERMS.includes(p));
        const websiteRouting = (u.enquiry || [])
            .map((e) => ({
                space: String(e.space || '').replace(/^Web /, ''),
                cities: (e.cities || []).map((c) => c.city).filter(Boolean),
            }))
            .filter((e) => e.space);
        const cities = (u.cities || []).filter(Boolean);
        const issues = [];
        if (!admin) {
            if (!leadAccess) issues.push('No lead access in the app');
            if (!cities.length && !websiteRouting.length) issues.push('No city set');
            if (u.isMarketing) issues.push('Marketing user: sees leads by filter, is not assigned');
        }
        if (!d) issues.push('App not signed in on a phone: no alerts');
        return {
            id: String(u._id),
            name: u.name || u.email || 'Unnamed',
            email: u.email || '',
            role: admin ? 'admin' : 'member',
            cities,
            spaceTypes: u.spaceTypes || [],
            leadAccess,
            websiteRouting,
            devices: d?.n || 0,
            lastSeen: d?.lastSeen || null,
            lastLoginAt: u.lastLoginAt || null,
            issues,
        };
    });
    return { items, notificationsEnabled: env.NOTIFICATIONS_ENABLED };
}

/**
 * Give leads to team members.
 *   mode "replace": the leads are assigned to exactly these users;
 *   mode "add":     these users are added to whoever has them;
 *   mode "remove":  these users are taken off the leads.
 * Newly assigned users get a "New lead assigned" alert in the app.
 */
export async function assignLeads({ leads, users, mode = 'replace' }) {
    const leadIds = [...new Set((Array.isArray(leads) ? leads : []).filter(isId).map(String))];
    const userIds = [...new Set((Array.isArray(users) ? users : []).filter(isId).map(String))];
    if (!leadIds.length) return { updated: 0, notified: 0 };
    if (leadIds.length > MAX_LEADS) {
        const err = new Error(`Assign at most ${MAX_LEADS} leads at a time`);
        err.status = 400;
        throw err;
    }
    if (!['replace', 'add', 'remove'].includes(mode)) mode = 'replace';
    if (mode !== 'replace' && !userIds.length) return { updated: 0, notified: 0 };

    if (userIds.length) {
        const found = await User.countDocuments({ _id: { $in: userIds }, role: { $in: ['admin', 'sales'] }, is_active: { $ne: false } });
        if (found !== userIds.length) {
            const err = new Error('Pick active team members only');
            err.status = 400;
            throw err;
        }
    }

    const before = await Enquiry.find({ _id: { $in: leadIds } })
        .select('assignedUsers other_info.name city space_type')
        .lean()
        .exec();
    const oids = userIds.map((id) => new Types.ObjectId(id));

    if (mode === 'replace') {
        await Enquiry.updateMany({ _id: { $in: leadIds } }, { $set: { assignedUsers: oids, updated_on: new Date() } });
    } else if (mode === 'add') {
        await Enquiry.updateMany({ _id: { $in: leadIds } }, { $addToSet: { assignedUsers: { $each: oids } }, $set: { updated_on: new Date() } });
    } else {
        // Older records may hold the ids as text.
        await Enquiry.updateMany(
            { _id: { $in: leadIds } },
            { $pull: { assignedUsers: { $in: [...oids, ...userIds] } }, $set: { updated_on: new Date() } },
        );
    }

    // One alert per newly assigned user: the lead itself, or a count when several were given at once.
    let notified = 0;
    if (mode !== 'remove') {
        const newLeadsByUser = new Map();
        for (const lead of before) {
            const had = new Set((lead.assignedUsers || []).map(String));
            for (const id of userIds) {
                if (had.has(id)) continue;
                if (!newLeadsByUser.has(id)) newLeadsByUser.set(id, []);
                newLeadsByUser.get(id).push(lead);
            }
        }
        await Promise.all(
            [...newLeadsByUser].map(async ([id, list]) => {
                const lead = list[0];
                const name = lead.other_info?.name?.trim() || 'Website visitor';
                const details = [String(lead.space_type || '').replace(/^Web /, ''), lead.city].filter(Boolean).join(' · ');
                const message =
                    list.length === 1
                        ? {
                              title: 'New lead assigned',
                              body: details ? `${name} · ${details}` : name,
                              data: { type: 'lead_assigned', leadId: String(lead._id) },
                          }
                        : { title: `${list.length} new leads assigned`, body: 'Open the app to see them', data: { type: 'leads_assigned' } };
                try {
                    if (await notifyUser(id, message)) notified += 1;
                } catch (err) {
                    console.error('[push] lead assign notify failed', err);
                }
            }),
        );
    }

    return { updated: before.length, notified };
}
