import { Router } from '../../utils/router.js';
import { requirePermission, requireRole } from '../auth/auth.middleware.js';
import { PERMISSIONS } from '../auth/permissions.js';
import { CustomerCreateSchema, CustomerUpdateSchema, parseOr400 } from './customers.schema.js';
import {
    createCustomer,
    customerDraftFromLead,
    deleteCustomer,
    getCustomer,
    listCustomerOwners,
    listCustomers,
    updateCustomer,
} from './customers.service.js';

/** Customers in the app: anyone with lead access; members see the customers they own or added. */
export const customersRouter = Router();

const canRead = requirePermission(PERMISSIONS.LEADS_READ);
const canWrite = requirePermission(PERMISSIONS.LEADS_WRITE);
const q = (req) => Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === 'string'));

customersRouter.get('/customers', canRead, async (req, res) => {
    res.json(await listCustomers(req.user, q(req)));
});

customersRouter.get('/customers/owners', requireRole('admin'), async (_req, res) => {
    res.json({ items: await listCustomerOwners() });
});

customersRouter.get('/customers/from-lead/:leadId', canRead, async (req, res) => {
    res.json(await customerDraftFromLead(String(req.params.leadId), req.user));
});

customersRouter.get('/customers/:id', canRead, async (req, res) => {
    res.json({ item: await getCustomer(String(req.params.id), req.user) });
});

customersRouter.post('/customers', canWrite, async (req, res) => {
    res.status(201).json({ item: await createCustomer(parseOr400(CustomerCreateSchema, req.body), req.user) });
});

customersRouter.patch('/customers/:id', canWrite, async (req, res) => {
    res.json({ item: await updateCustomer(String(req.params.id), parseOr400(CustomerUpdateSchema, req.body), req.user) });
});

customersRouter.delete('/customers/:id', requireRole('admin'), async (req, res) => {
    res.json(await deleteCustomer(String(req.params.id), req.user));
});
