import { paymentOptions } from '../services/checkout.js';
import { mailReady } from '../services/reminders.js';
import { nextDate } from '../services/recurrence.js';
import { Invoice } from '../models/invoice.model.js';
import { Client } from '../models/client.model.js';
import { Payment } from '../models/payment.model.js';
import { LedgerEntry } from '../models/ledger.model.js';
import { createDraftInvoice, calculateTotals, invoiceOptions } from '../services/invoice.service.js';
import { assertReconciled, postCharge, postReversal, getInvoiceBalance } from '../services/ledger.service.js';
import { generateInvoicePdf } from '../services/pdf.service.js';
import { markQuoteConverted } from '../services/quote.service.js';
import { sendInvoiceEmail } from '../services/email.service.js';
import { financialError, invoiceForWrite, withFinancialTransaction, withFinancialWrite } from '../utils/financial-write.js';
import { parsePagination, validateInvoiceValues } from '../utils/validation.js';

export const createInvoice = async (req, res, next) => {
  try {
    const create = () => withFinancialTransaction(session => createDraftInvoice(req.user._id, req.body, { session }));
    let invoice;
    try { invoice = await create(); }
    catch (error) {
      // A first counter upsert can collide with another instance's upsert.
      // Retry the whole transaction, not the failed transaction's individual write.
      if (error.code !== 11000) throw error;
      invoice = await create();
    }
    res.status(201).json({ message: 'Draft invoice created successfully', invoice });
  } catch (error) {
    if (error.message === 'Client not found' || error.message.includes('at least one item')) {
      return res.status(400).json({ message: error.message });
    }
    next(error);
  }
};

const VALID_STATUSES = ['DRAFT', 'SENT', 'PARTIALLY_PAID', 'PAID', 'VOID'];

export const getInvoices = async (req, res, next) => {
  try {
    const { status, client } = req.query;
    const includePayments = req.user.role === 'CLIENT' && req.query.includePayments === 'true';
    const { page, limit } = parsePagination(req.query, 10);
    const query = {};

    if (req.user.role === 'FREELANCER') {
      query.freelancer = req.user._id;
    } else if (req.user.role === 'CLIENT') {
      const clientRecords = await Client.find({ user: req.user._id }).select('_id freelancer');
      if (clientRecords.length === 0) {
        return res.json({ invoices: [], total: 0, pages: 0, ...(includePayments && { payments: [] }) });
      }
      query.$or = clientRecords.map(record => ({ client: record._id, freelancer: record.freelancer }));
      query.status = { $ne: 'DRAFT' };
    } else if (req.user.role === 'ADMIN') {
      // Admin sees all
    }

    // Whitelist scalar filters, and intersect them with the authorization
    // scope above rather than replacing its constraints.
    const filters = [];
    if (req.get('X-Currency')) filters.push({ currency: req.currency });
    const { q, from, to, min, max, sort = 'createdAt', order = 'desc' } = req.query;
    if (!['number', 'issueDate', 'dueDate', 'total', 'status', 'createdAt'].includes(sort) ||
        !['asc', 'desc'].includes(order)) {
      return res.status(400).json({ message: 'Invalid invoice sort' });
    }
    if (q) {
      if (typeof q !== 'string' || q.length > 100) return res.status(400).json({ message: 'Invalid search' });
      const match = new RegExp(q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      const scope = req.user.role === 'FREELANCER' ? { freelancer: req.user._id }
        : req.user.role === 'CLIENT' ? { user: req.user._id } : {};
      const clients = await Client.find({ ...scope, name: match }).distinct('_id');
      filters.push({ $or: [{ number: match }, { client: { $in: clients } }] });
    }
    for (const [value, op] of [[from, '$gte'], [to, '$lt']]) {
      if (!value) continue;
      if (typeof value !== 'string') return res.status(400).json({ message: 'Invalid issue date' });
      const date = new Date(value);
      if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) {
        return res.status(400).json({ message: 'Invalid issue date' });
      }
      if (op === '$lt') date.setUTCDate(date.getUTCDate() + 1);
      filters.push({ issueDate: { [op]: date } });
    }
    for (const [value, op] of [[min, '$gte'], [max, '$lte']]) {
      if (!value) continue;
      if (typeof value !== 'string') return res.status(400).json({ message: 'Invalid amount' });
      const amount = Math.round(Number(value) * 100);
      if (!/^\d+(\.\d{1,2})?$/.test(value) || !Number.isSafeInteger(amount)) {
        return res.status(400).json({ message: 'Invalid amount' });
      }
      filters.push({ total: { [op]: amount } });
    }

    if (status) {
      if (typeof status !== 'string' || !VALID_STATUSES.includes(status)) {
        return res.status(400).json({ message: 'Invalid status filter' });
      }
      filters.push({ status });
    }
    if (client) {
      if (typeof client !== 'string' || !/^[a-f\d]{24}$/i.test(client)) {
        return res.status(400).json({ message: 'Invalid client filter' });
      }
      filters.push({ client });
    }
    const view = req.query.view;
    if (view === 'recurring') {
      filters.push({ nextRun: { $ne: null } });
    } else if (view) {
      const scopes = new Map([
        ['invoiced', ['SENT', 'PARTIALLY_PAID', 'PAID']],
        ['collected', ['PARTIALLY_PAID', 'PAID']],
        ['outstanding', ['SENT', 'PARTIALLY_PAID']],
        ['overdue', ['SENT', 'PARTIALLY_PAID']],
      ]);
      if (!scopes.has(view)) return res.status(400).json({ message: 'Invalid invoice view' });
      filters.push({ status: { $in: scopes.get(view) } });
      if (view === 'overdue') filters.push({ dueDate: { $lt: new Date() } });
    }
    if (filters.length) query.$and = filters;

    const skip = (Number(page) - 1) * Number(limit);
    const [invoices, total] = await Promise.all([
      Invoice.find(query)
        .populate('client', 'name email company')
        .populate(req.user.role === 'CLIENT' ? [{ path: 'freelancer', select: 'name' }] : [])
        .select('-logo -signature')
        .sort({ [sort]: order === 'asc' ? 1 : -1, _id: -1 })
        .skip(skip)
        .limit(Number(limit)),
      Invoice.countDocuments(query),
    ]);

    const today = new Date();
    const formattedInvoices = invoices.map(inv => {
      const obj = inv.toObject();
      const isOverdue = ['SENT', 'PARTIALLY_PAID'].includes(obj.status) && new Date(obj.dueDate) < today;
      return { ...obj, isOverdue };
    });

    const result = {
      invoices: formattedInvoices,
      total,
      page: Number(page),
      pages: Math.ceil(total / Number(limit)),
    };
    if (includePayments) {
      // Batch only the invoices authorized above. One request per invoice can
      // exhaust the rate limit before a client finishes loading one page.
      result.payments = await Payment.find({
        invoice: { $in: invoices.map(inv => inv._id) },
        status: 'COMPLETED',
      }).select('invoice amount method paidOn status').lean();
    }
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const getInvoiceById = async (req, res, next) => {
  try {
    const invoice = await Invoice.findById(req.params.id)
      .populate('client', 'name email company address phone')
      .populate('freelancer', 'name email');

    if (!invoice) {
      return res.status(404).json({ message: 'Invoice not found' });
    }

    if (req.user.role === 'FREELANCER' && invoice.freelancer._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Access denied' });
    }
    if (req.user.role === 'CLIENT') {
      const clientRecord = await Client.findOne({ user: req.user._id, _id: invoice.client?._id, freelancer: invoice.freelancer?._id });
      if (!clientRecord || invoice.status === 'DRAFT') {
        return res.status(403).json({ message: 'Access denied' });
      }
    }

    const today = new Date();
    const isOverdue = ['SENT', 'PARTIALLY_PAID'].includes(invoice.status) && new Date(invoice.dueDate) < today;

    // Get payments and ledger entries for the invoice
    const payments = await Payment.find({ invoice: invoice._id });
    const ledger = await LedgerEntry.find({ invoice: invoice._id }).sort({ createdAt: 1 });

    const balance = ledger.reduce((sum, e) => sum + (e.direction === 'DEBIT' ? e.amount : -e.amount), 0);
    res.json({ invoice: { ...invoice.toObject(), isOverdue }, payments, ledgerEntries: ledger,
      mailReady: mailReady(), options: await paymentOptions(invoice, balance) });
  } catch (error) {
    next(error);
  }
};

export const updateInvoice = async (req, res, next) => {
  try {
    const invoice = await withFinancialWrite(req.params.id, async session => {
      const invoice = await invoiceForWrite({ _id: req.params.id, freelancer: req.user._id }, session);
      if (!invoice) throw financialError(404, 'Invoice not found');
      if (invoice.status !== 'DRAFT') throw financialError(409, 'Only draft invoices can be edited');
      await assertReconciled(invoice, session);

      const { clientId, items = invoice.items, taxRate = invoice.taxRate, dueDate = invoice.dueDate, notes } = req.body;
      if (clientId !== undefined) {
        if (typeof clientId !== 'string' || !/^[a-f\d]{24}$/i.test(clientId)) {
          throw financialError(400, 'Invalid client ID');
        }
        const client = await Client.findOne({ _id: clientId, freelancer: req.user._id }).session(session);
        if (!client) throw financialError(404, 'Client not found');
        invoice.client = client._id;
      }
      validateInvoiceValues({ items, taxRate, dueDate });
      const { discountRate = invoice.discountRate } = req.body;
      Object.assign(invoice, invoiceOptions(req.body, invoice), calculateTotals(items, taxRate, discountRate));
      invoice.discountRate = discountRate;
      invoice.items = items;
      invoice.taxRate = taxRate;
      invoice.dueDate = dueDate;
      if (notes !== undefined) invoice.notes = notes;
      await invoice.save({ session });
      await assertReconciled(invoice, session);
      return invoice;
    });
    res.json({ message: 'Invoice updated successfully', invoice });
  } catch (error) {
    next(error);
  }
};

export const deleteInvoice = async (req, res, next) => {
  try {
    await withFinancialWrite(req.params.id, async session => {
      const invoice = await invoiceForWrite({ _id: req.params.id, freelancer: req.user._id }, session);
      if (!invoice) throw financialError(404, 'Invoice not found');
      if (invoice.status !== 'DRAFT') throw financialError(409, 'Only draft invoices can be deleted');
      await assertReconciled(invoice, session);
      await markQuoteConverted(invoice, { session });
      await invoice.deleteOne({ session });
    });
    res.json({ message: 'Invoice deleted successfully' });
  } catch (error) {
    next(error);
  }
};

export const sendInvoice = async (req, res, next) => {
  try {
    const { invoice, client, balance } = await withFinancialWrite(req.params.id, async session => {
      const invoice = await invoiceForWrite({ _id: req.params.id, freelancer: req.user._id }, session);
      if (!invoice) throw financialError(404, 'Invoice not found');
      if (invoice.status !== 'DRAFT') throw financialError(409, `Invoice is in ${invoice.status} status, cannot send again`);
      if (!Number.isSafeInteger(invoice.total) || invoice.total <= 0) {
        throw financialError(400, 'Total must be greater than 0 to send');
      }
      await assertReconciled(invoice, session);
      const client = await Client.findOne({ _id: invoice.client, freelancer: req.user._id }).session(session);
      if (!client) throw financialError(404, 'Client not found');
      invoice.status = 'SENT';
      invoice.sentAt = new Date();
      if (invoice.frequency !== 'none') invoice.nextRun = nextDate(invoice.sentAt, invoice.frequency);
      await invoice.save({ session });
      await postCharge({ freelancer: req.user._id, client: client._id, invoice: invoice._id,
        amount: invoice.total, memo: `Charge for ${invoice.number}` }, session);
      await assertReconciled(invoice, session);
      return { invoice, client, balance: await getInvoiceBalance(invoice._id, session) };
    });
    // Contact/email and the response occur after commit, never inside a retry.
    sendInvoiceEmail(invoice, client, req.user).catch(() => {});
    res.json({ message: 'Invoice sent successfully', invoice, balance });
  } catch (error) {
    next(error);
  }
};

export const voidInvoice = async (req, res, next) => {
  try {
    const invoice = await withFinancialWrite(req.params.id, async session => {
      const invoice = await invoiceForWrite({ _id: req.params.id, freelancer: req.user._id }, session);
      if (!invoice) throw financialError(404, 'Invoice not found');
      if (invoice.status === 'DRAFT' || invoice.status === 'VOID') {
        throw financialError(400, 'Only sent invoices can be voided');
      }
      await assertReconciled(invoice, session);
      const client = await Client.findOne({ _id: invoice.client, freelancer: req.user._id }).session(session);
      if (!client) throw financialError(404, 'Client not found');
      const completedPayments = await Payment.countDocuments({ invoice: invoice._id, status: 'COMPLETED' }).session(session);
      if (completedPayments > 0) {
        throw financialError(400, 'Cannot void invoice with completed payments. Refund flow is out of scope.');
      }
      const reversesFilter = { $or: [{ reverses: null }, { reverses: { $exists: false } }] };
      const chargeEntry = await LedgerEntry.findOne({ invoice: invoice._id, type: 'CHARGE', ...reversesFilter }).session(session);
      const paymentEntries = invoice.status === 'SENT' ? [] : await LedgerEntry.find({
        invoice: invoice._id, type: 'PAYMENT', ...reversesFilter,
      }).session(session);
      invoice.status = 'VOID';
      invoice.nextRun = null;
      invoice.voidedAt = new Date();
      await invoice.save({ session });
      if (chargeEntry) await postReversal({ reverses: chargeEntry._id, freelancer: req.user._id,
        client: client._id, invoice: invoice._id, amount: chargeEntry.amount,
        memo: `Reversal of charge ${invoice.number}` }, session);
      for (const entry of paymentEntries) await postReversal({ reverses: entry._id, freelancer: req.user._id,
        client: client._id, invoice: invoice._id, payment: entry.payment,
        amount: entry.amount, memo: `Reversal of payment for ${invoice.number}` }, session);
      await assertReconciled(invoice, session);
      // Keep the existing populated client response shape without saving it.
      return { ...invoice.toObject(), client: client.toObject() };
    });
    res.json({ message: 'Invoice voided successfully', invoice });
  } catch (error) {
    next(error);
  }
};

export const stopSchedule = async (req, res, next) => {
  try {
    const invoice = await withFinancialWrite(req.params.id, async session => {
      const invoice = await invoiceForWrite({ _id: req.params.id, freelancer: req.user._id, nextRun: { $ne: null } }, session);
      if (!invoice) throw financialError(404, 'Active schedule not found');
      invoice.nextRun = null;
      invoice.frequency = 'none';
      await invoice.save({ session });
      return invoice;
    });
    res.json({ invoice });
  } catch (error) { next(error); }
};
