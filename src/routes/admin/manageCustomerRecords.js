import { Router } from 'express';
import {
    createCustomer,
    customerDraftFromLead,
    deleteCustomer,
    getCustomer,
    listCustomerOwners,
    listCustomers,
    updateCustomer,
} from '../../crm/modules/customers/customers.service.js';
import { CustomerCreateSchema, CustomerUpdateSchema, parseOr400 } from '../../crm/modules/customers/customers.schema.js';

/**
 * Customers in the admin panel (same records and rules as the app). Admins see every customer;
 * sales logins see the ones they own or added. Paths are new so the older /customers API stays as is.
 */
const router = Router();

const actorOf = (req) => ({ id: String(req.user?.id || req.user?._id || ''), role: req.user?.role === 'admin' ? 'admin' : 'member' });

function send(handler) {
    return async (req, res, next) => {
        try {
            const result = await handler(req, actorOf(req));
            res.status(req.method === 'POST' ? 201 : 200).json(result);
        } catch (error) {
            if (error?.status && error.status < 500) {
                return res.status(error.status).json({ type: 'Error', message: error.message, code: error.code, details: error.details });
            }
            next(error);
        }
    };
}

const q = (req) => Object.fromEntries(Object.entries(req.query).filter(([, v]) => typeof v === 'string'));

router
    .get('/customer-records', send((req, actor) => listCustomers(actor, q(req))))
    .get('/customer-records/owners', send(async (req, actor) => {
        if (actor.role !== 'admin') return { items: [] };
        return { items: await listCustomerOwners() };
    }))
    .get('/customer-records/from-lead/:leadId', send((req, actor) => customerDraftFromLead(String(req.params.leadId), actor)))
    .get('/customer-records/:id', send(async (req, actor) => ({ item: await getCustomer(String(req.params.id), actor) })))
    .post('/customer-records', send(async (req, actor) => ({ item: await createCustomer(parseOr400(CustomerCreateSchema, req.body), actor) })))
    .put('/customer-records/:id', send(async (req, actor) => ({
        item: await updateCustomer(String(req.params.id), parseOr400(CustomerUpdateSchema, req.body), actor),
    })))
    .delete('/customer-records/:id', send((req, actor) => deleteCustomer(String(req.params.id), actor)));

export default router;
