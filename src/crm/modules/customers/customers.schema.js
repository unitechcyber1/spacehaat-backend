import { z } from 'zod';
import { ApiError } from '../../utils/apiError.js';

const day = z
    .union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Dates must be YYYY-MM-DD'), z.literal(''), z.null()])
    .optional();
const text = (max = 200) => z.string().trim().max(max).optional();
const num = (label, max) =>
    z.preprocess(
        (v) => (v === '' || v === undefined ? undefined : v === null ? null : Number(String(v).replace(/[,₹\s]/g, ''))),
        z.number({ invalid_type_error: `${label} must be a number` }).min(0, `${label} can't be negative`).max(max, `${label} is too large`).nullable().optional(),
    );

const fields = {
    service: z.enum(['coworking', 'managed_office', 'virtual_office'], { errorMap: () => ({ message: 'Choose coworking, managed office or virtual office' }) }),
    name: z.string().trim().min(1, 'Customer name is required').max(120),
    phone: text(30),
    email: z.union([z.string().trim().regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, 'Enter a valid email'), z.literal('')]).optional(),
    company: text(160),
    city: text(80),
    location: text(120),
    spaceName: text(160),
    operatorName: text(120),
    operatorPhone: text(30),
    closingDate: day,
    startDate: day,
    leaseEndDate: day,
    leaseTermMonths: num('Lease term', 240),
    lockinPeriod: text(60),
    amount: num('Amount', 1_000_000_000),
    amountExpiry: day,
    paymentStatus: z.enum(['Paid', 'Partial', 'Pending', '']).optional(),
    seats: num('Seats', 100_000),
    seatType: text(60),
    seatPrice: num('Seat price', 10_000_000),
    areaSqft: num('Area', 10_000_000),
    voPlan: text(80),
    notes: text(2000),
    ownerId: z.union([z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid owner'), z.null()]).optional(),
};

export const CustomerCreateSchema = z
    .object({
        ...fields,
        leadId: z.string().regex(/^[a-f0-9]{24}$/i, 'Invalid lead').optional(),
        /** From a lead: also move the lead to "Deal Done" (default yes). */
        markLeadWon: z.boolean().optional(),
    })
    .refine((v) => v.phone || v.email, { message: 'Add a contact number or email', path: ['phone'] });

export const CustomerUpdateSchema = z
    .object(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.optional()])))
    .refine((v) => Object.keys(v).length > 0, { message: 'Nothing to update' });

/** Like validateBody, but the error says what is wrong ("Customer name is required"). */
export function parseOr400(schema, body) {
    const res = schema.safeParse(body || {});
    if (res.success) return res.data;
    const issue = res.error.issues[0];
    throw new ApiError(400, issue?.message || 'Check the form', 'VALIDATION_ERROR', res.error.flatten());
}
