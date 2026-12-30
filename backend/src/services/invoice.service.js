import { gstSettings, currencyCode } from '../utils/finance.js';
import { Business } from '../models/workspace.model.js';
import { Invoice } from '../models/invoice.model.js';
import { Client } from '../models/client.model.js';
import { Counter } from '../models/counter.model.js';
import { toPaise } from '../utils/money.js';
import { brandingBytes } from '../utils/branding.js';
import { validateInvoiceValues, validateTotals, validationError } from '../utils/validation.js';
import { financialError } from '../utils/financial-write.js';

// Read only the owner's generated INV series. Separate fixture/import number
// prefixes (e.g. DEMO-) do not consume this namespace. Never adjust an existing
// counter to the observed maximum: gaps or deleted records may be meaningful.
export async function assertInvoiceCounterReady(freelancerId, session = null) {
  const fail = () => { throw financialError(409, 'Invoice numbering requires reconciliation: missing, stale, or invalid INV counter/history'); };
  let highest = 0;
  const history = Invoice.find({ freelancer: freelancerId, number: /^INV-/ })
    .select('number -_id').lean().session(session).cursor();
  for await (const row of history) {
    const suffix = row.number.slice(4);
    const number = Number(suffix);
    if (!/^\d+$/.test(suffix) || !Number.isSafeInteger(number) || number < 1 ||
        'INV-' + String(number).padStart(4, '0') !== row.number) fail();
    highest = Math.max(highest, number);
  }
  // Observe the counter after the history scan in standalone mode; normal
  // concurrent allocations advance the counter before inserting their records.
  const counter = await Counter.findOne({ freelancer: freelancerId }).lean().session(session);
  if (counter ? (!Number.isSafeInteger(counter.seq) || counter.seq < highest || counter.seq >= Number.MAX_SAFE_INTEGER) : highest > 0) fail();
  return counter;
}

export const getNextInvoiceNumber = async (freelancerId, session = null) => {
  const allocate = async () => {
    const current = await assertInvoiceCounterReady(freelancerId, session);
    // A counter may advance between the check and increment because another
    // valid draft allocated a number. Refuse missing or regressed existing
    // counters rather than silently recreating them. Admin repair requires
    // quiescent writers, as documented.
    const filter = current ? { _id: current._id, freelancer: freelancerId,
      seq: { $gte: current.seq, $lt: Number.MAX_SAFE_INTEGER } } : { freelancer: freelancerId };
    const counter = await Counter.findOneAndUpdate(filter, { $inc: { seq: 1 } }, {
      new: true, upsert: !current, session,
    });
    if (!counter || !Number.isSafeInteger(counter.seq) || counter.seq < 1) {
      throw financialError(409, 'Invoice numbering requires reconciliation: counter changed or is invalid');
    }
    return 'INV-' + String(counter.seq).padStart(4, '0');
  };
  try { return await allocate(); }
  catch (error) {
    // A duplicate-key first-counter upsert aborts a transaction; only retry
    // here for legacy standalone, otherwise leave retry to the whole unit.
    if (session || error.code !== 11000) throw error;
    return allocate();
  }
};

export function invoiceOptions(data, existing = {}) {
  const currency = currencyCode(data.currency === undefined ? existing.currency : data.currency);
  const options = { currency, gst: gstSettings(data.gst === undefined ? existing.gst : data.gst, currency) };
  for (const key of ['terms', 'template', 'logo', 'signature', 'frequency']) {
    const value = data[key] === undefined ? existing[key] : data[key];
    if (value === undefined) continue;
    if (typeof value !== 'string') throw validationError('Invalid ' + key);
    if (['logo', 'signature'].includes(key)) brandingBytes(value, key);
    options[key] = value;
  }
  return options;
}

export const calculateTotals = (items, taxRate = 0, discountRate = 0) => {
  if (!Number.isFinite(discountRate) || discountRate < 0 || discountRate > 100) {
    throw validationError('Discount must be between 0 and 100');
  }
  let subtotal = 0;
  for (const item of items) {
    const unitPricePaise = toPaise(item.unitPrice);
    subtotal += Math.round(item.quantity * unitPricePaise);
  }
  const discountAmount = Math.round(subtotal * discountRate / 100);
  const taxable = subtotal - discountAmount;
  const taxAmount = Math.round(taxable * taxRate / 100);
  const total = taxable + taxAmount;
  const totals = { subtotal, discountAmount, taxAmount, total };
  validateTotals(totals);
  return totals;
};

export const createDraftInvoice = async (freelancerId, data, { sourceQuote, seller, session = null } = {}) => {
  const { clientId, items, taxRate = 0, dueDate, notes, currency = 'INR' } = data;

  validateInvoiceValues({ items, taxRate, dueDate });
  if (typeof clientId !== 'string' || !/^[a-f\d]{24}$/i.test(clientId)) throw validationError('Invalid client ID');
  // Verify client belongs to freelancer
  const client = await Client.findOne({ _id: clientId, freelancer: freelancerId }).session(session);
  if (!client) {
    throw new Error('Client not found');
  }

  if (!items || items.length === 0) {
    throw new Error('Invoice must have at least one item');
  }

  const { discountRate = 0 } = data;
  const totals = calculateTotals(items, taxRate, discountRate);
  const options = invoiceOptions(data);
  const number = await getNextInvoiceNumber(freelancerId, session);

  const business = await Business.findOne({ owner: freelancerId }).session(session);
  const invoice = new Invoice({
    // The source ID is always supplied by the trusted quote conversion service, never by the request body.
    ...(sourceQuote ? { _id: sourceQuote, sourceQuote } : {}),
    seller: seller ?? (business ? { name: business.name, address: business.address, phone: business.phone } : undefined),
    freelancer: freelancerId,
    client: clientId,
    number,
    items,
    ...options,
    ...totals,
    discountRate,
    taxRate,
    currency,
    dueDate,
    notes,
    status: 'DRAFT',
  });

  await invoice.save({ session });
  return invoice;
};