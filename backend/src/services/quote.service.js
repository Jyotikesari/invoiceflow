import mongoose from 'mongoose';
import { setTimeout as delay } from 'node:timers/promises';
import { Quote } from '../models/quote.model.js';
import { Invoice } from '../models/invoice.model.js';
import { Client } from '../models/client.model.js';
import { Business } from '../models/workspace.model.js';
import { assertInvoiceCounterReady, calculateTotals, createDraftInvoice, invoiceOptions } from './invoice.service.js';
import { validateInvoiceValues, validationError } from '../utils/validation.js';
import { financialWriteMode, withFinancialTransaction } from '../utils/financial-write.js';

const validId = value => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

// Date-only inputs avoid implicit local time or invalid calendar-date rollovers.
function dateOnly(value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw validationError('Valid ' + field + ' required (YYYY-MM-DD)');
  }
  const date = new Date(value);
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) {
    throw validationError('Valid ' + field + ' required (YYYY-MM-DD)');
  }
  return date;
}

export async function createQuote(owner, data) {
  const { clientId, items, taxRate = 0, discountRate = 0, notes = '' } = data;
  const validUntil = dateOnly(data.validUntil, 'valid-until date');
  validateInvoiceValues({ items, taxRate, dueDate: validUntil });
  if (!validId(clientId)) throw validationError('Invalid client ID');
  if (typeof notes !== 'string' || notes.length > 10000) throw validationError('Invalid or oversized notes');
  const client = await Client.findOne({ _id: clientId, freelancer: owner._id, archived: { $ne: true } });
  if (!client) fail(404, 'Active client not found');
  const business = await Business.findOne({ owner: owner._id });
  const options = invoiceOptions(data);
  // Recurrence is an invoice-only action; quotes never create schedules.
  delete options.frequency;
  const _id = new mongoose.Types.ObjectId();
  return Quote.create({
    _id, freelancer: owner._id, client: client._id, number: 'QUO-' + _id.toString().toUpperCase(),
    seller: { name: business?.name || owner.name, email: owner.email, phone: business?.phone, address: business?.address },
    recipient: { name: client.name, email: client.email, company: client.company, address: client.address, phone: client.phone },
    items, taxRate, discountRate, ...calculateTotals(items, taxRate, discountRate),
    ...options, notes, validUntil,
  });
}

export async function ownedQuote(owner, id, session = null) {
  if (!validId(id)) fail(404, 'Quote not found');
  const quote = await Quote.findOne({ _id: id, freelancer: owner }).session(session);
  if (!quote) fail(404, 'Quote not found');
  return quote;
}

// The deletion path also calls this before removing a converted draft. This
// makes the conversion receipt durable even if creation was interrupted.
export async function markQuoteConverted(invoice, { session } = {}) {
  if (!invoice.sourceQuote) return;
  const result = await Quote.updateOne({
    _id: invoice.sourceQuote, freelancer: invoice.freelancer, convertedAt: null,
  }, { $set: { convertedAt: new Date() } }, { session });
  // If a referenced quote is missing, fail closed instead of deleting the only
  // remaining conversion record. An already-marked quote is fine.
  if (!result.matchedCount) {
    const quote = await Quote.exists({ _id: invoice.sourceQuote, freelancer: invoice.freelancer }).session(session || null);
    if (!quote) fail(409, 'Source quote is unavailable; cannot remove conversion record');
  }
}

export async function convertQuote(owner, id, data) {
  const convert = () => withFinancialTransaction(async session => {
    const quote = await ownedQuote(owner, id, session);
    const scope = { _id: quote._id, freelancer: owner, sourceQuote: quote._id };
    const existing = await Invoice.findOne(scope).session(session);
    if (existing) {
      await markQuoteConverted(existing, { session });
      return { invoice: existing, created: false };
    }
    if (quote.convertedAt) fail(409, 'The converted draft was removed. Create a new quote instead.');
    const dueDate = dateOnly(data.dueDate, 'invoice due date');
    const client = await Client.exists({ _id: quote.client, freelancer: owner, archived: { $ne: true } }).session(session);
    if (!client) fail(409, 'The quote client is no longer active');
    const totals = calculateTotals(quote.items, quote.taxRate, quote.discountRate);
    if (Object.keys(totals).some(key => quote[key] !== totals[key])) {
      fail(409, 'Quote calculations differ from current invoice calculations. Create a new quote instead.');
    }
    const { items, currency, gst, taxRate, discountRate, terms, notes, template, logo, signature, seller } = quote.toObject();
    const invoiceData = { clientId: quote.client.toString(), items, currency, gst, taxRate, discountRate,
      terms, notes, template, logo, signature, dueDate, frequency: 'none' };
    // Validate deterministic options and detect a missing/stale counter before
    // writing the durable standalone claim. Transaction mode also rolls the
    // claim back with creation/counter allocation/receipt on any known failure.
    invoiceOptions(invoiceData);
    await assertInvoiceCounterReady(owner, session);
    const claimed = await Quote.findOneAndUpdate({
      _id: quote._id, freelancer: owner, conversionStartedAt: null, convertedAt: null,
    }, { $set: { conversionStartedAt: new Date() } }, { session });
    if (!claimed) {
      // A contending transactional claim is a write conflict and the driver
      // retries with a fresh snapshot. Do not poll inside an old transaction.
      // A historical interrupted standalone claim is never reset automatically.
      if (session) fail(409, 'Conversion is pending or interrupted. Check for an existing draft, or create a new quote.');
      for (let attempt = 0; attempt < 20; attempt++) {
        const winner = await Invoice.findOne(scope);
        if (winner) {
          await markQuoteConverted(winner);
          return { invoice: winner, created: false };
        }
        const latest = await ownedQuote(owner, id);
        if (latest.convertedAt) {
          // The winner may have saved the draft and receipt between these
          // two standalone reads. Only treat it as removed after rechecking.
          const completed = await Invoice.findOne(scope);
          if (completed) return { invoice: completed, created: false };
          fail(409, 'The converted draft was removed. Create a new quote instead.');
        }
        await delay(100);
      }
      fail(409, 'Conversion is pending or interrupted. Retry to check for an existing draft, or create a new quote.');
    }
    const invoice = await createDraftInvoice(owner, invoiceData, { sourceQuote: quote._id, seller, session });
    await markQuoteConverted(invoice, { session });
    return { invoice, created: true };
  });
  try { return await convert(); }
  catch (error) {
    if (error.code !== 11000) throw error;
    // A first counter upsert or a competing deterministic ID can abort the
    // replica-set transaction; re-evaluate only in a fresh transaction.
    if (financialWriteMode() === 'transactional') return convert();
    const quote = await ownedQuote(owner, id);
    const winner = await Invoice.findOne({ _id: quote._id, freelancer: owner, sourceQuote: quote._id });
    if (!winner) {
      if (quote.convertedAt) fail(409, 'The converted draft was removed. Create a new quote instead.');
      throw error;
    }
    await markQuoteConverted(winner);
    return { invoice: winner, created: false };
  }
}
