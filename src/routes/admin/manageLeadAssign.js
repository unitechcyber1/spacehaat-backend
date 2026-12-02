import { Router } from 'express';
import { assignLeads, listLeadTeam } from '../../services/admin/lead-assign.js';

const router = Router();

/** Assigning leads is for admins only (sales logins also reach /api/admin). */
function adminOnly(req, res, next) {
    if (req.user?.role === 'admin') return next();
    return res.status(403).json({ type: 'Error', message: 'Only admins can assign leads.' });
}

router
    .get('/leads/team', adminOnly, async (req, res, next) => {
        try {
            const data = await listLeadTeam();
            res.status(200).json({ message: 'Lead team', data });
        } catch (error) {
            next(error);
        }
    })
    .put('/leads/assign', adminOnly, async (req, res, next) => {
        try {
            const data = await assignLeads(req.body || {});
            res.status(200).json({ message: 'Leads assigned', data });
        } catch (error) {
            if (error.status === 400) return res.status(400).json({ type: 'Error', message: error.message });
            next(error);
        }
    });

export default router;
