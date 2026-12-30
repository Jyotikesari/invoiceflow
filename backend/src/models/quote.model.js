import mongoose from 'mongoose';

// Quotes are immutable estimates, kept outside the invoice/ledger collections.
const line = new mongoose.Schema({
  description: { type: String, required: true },
  quantity: { type: Number, min: 0.01, required: true },
  unitPrice: { type: Number, min: 0, required: true },
}, { _id: false });

const quoteSchema = new mongoose.Schema({
  freelancer: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  client: { type: mongoose.Schema.Types.ObjectId, ref: 'Client', required: true },
  number: { type: String, required: true },
  seller: { name: String, email: String, address: String, phone: String },
  recipient: { name: String, email: String, company: String, address: String, phone: String },
  items: [line],
  subtotal: { type: Number, required: true },
  discountRate: { type: Number, required: true },
  discountAmount: { type: Number, required: true },
  taxRate: { type: Number, required: true },
  taxAmount: { type: Number, required: true },
  total: { type: Number, required: true },
  currency: { type: String, required: true },
  gst: { type: new mongoose.Schema({
    mode: String, supplierId: String, buyerId: String, supplierAddress: String,
    buyerAddress: String, place: String, code: String,
  }, { _id: false }), default: null },
  terms: { type: String, maxlength: 500, default: '' },
  notes: { type: String, default: '' },
  template: { type: String, enum: ['Classic', 'Indigo', 'Forest'], default: 'Classic' },
  logo: String,
  signature: String,
  issueDate: { type: Date, default: Date.now },
  validUntil: { type: Date, required: true },
  // An atomic, durable conversion claim prevents draft resurrection after deletion.
  conversionStartedAt: { type: Date, default: null },
  convertedAt: { type: Date, default: null },
}, { timestamps: true });

quoteSchema.index({ freelancer: 1, currency: 1, createdAt: -1 });
export const Quote = mongoose.model('Quote', quoteSchema);
