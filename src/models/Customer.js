import mongoose from 'mongoose';
const Schema = mongoose.Schema;
import { mongoSchemaOptions } from '../utilities/constants.js';

const CustomerSchema = new Schema({
    client: {
        name: String,
        email: String,
        contact: String,
        company_name: String,
        website: String,
    },
    operator: {
        name: String,
        email: String,
        contact: String,
        space_name: String
    },
    location: {
        country: String,
        state: String,
        city: String,
        microlocation: String
    },
    space_type: {
        type: String,
        enum: ['Coworking Space', 'Coliving Space', 'Virtual Office', 'Others', 'Office Space']
    },
    date_of_closure: Date,
    start_date: Date,
    lease_expire_date: Date,
    lead_owner: String,
    no_of_seats: String,
    seat_price: String,
    agreement_duration: String,
    lockin_period: String,
    cofynd_revenue: String,
    payment_status: String,
    createdAt: { type: Date, default: Date.now },

    /** What the customer took: drives the form and the space_type above (kept for invoices). */
    service: { type: String, enum: ['coworking', 'managed_office', 'virtual_office', 'other'], index: true },
    /** Deal amount in rupees. */
    amount: Number,
    /** When the amount paid runs out (next payment / renewal due). */
    amount_expiry: { type: Date, index: true },
    /** Lease / agreement term in months (agreement_duration holds the same as text). */
    lease_term_months: Number,
    /** Coworking: hot desk, dedicated desk or private cabin. */
    seat_type: String,
    /** Managed office: carpet area in sq ft. */
    area_sqft: Number,
    /** Virtual office: business address, GST registration, mailing address... */
    vo_plan: String,
    notes: String,
    /** The lead this customer came from, if any. */
    enquiry: { type: Schema.Types.ObjectId, ref: 'Enquiry', index: true },
    /** Team member who closed / looks after the customer. */
    owner: { type: Schema.Types.ObjectId, ref: 'User', index: true },
    created_by: { type: Schema.Types.ObjectId, ref: 'User' },
},
    mongoSchemaOptions
);

CustomerSchema.index({ added_on: -1 });
CustomerSchema.index({ date_of_closure: -1 });

export default CustomerSchema;