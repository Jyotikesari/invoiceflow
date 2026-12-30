import { applyPayment } from '../services/payment.service.js';
import { Invoice } from '../models/invoice.model.js';
import { Payment } from '../models/payment.model.js';
import { LedgerEntry } from '../models/ledger.model.js';
import { Client } from '../models/client.model.js';
import { financialError, invoiceForWrite, withFinancialWrite } from '../utils/financial-write.js';
import { assertReconciled, getInvoiceBalance, postReversal } from '../services/ledger.service.js';

export const recordPayment = async (req, res, next) => {
  try {
    const { amount, method, reference, idempotencyKey, paidOn } = req.body;
    const invoiceId = req.invoiceId || req.params.id;
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      return res.status(400).json({ message: 'Payment amount must be a positive integer in paise' });
    }
    if (!['CASH', 'BANK_TRANSFER', 'UPI', 'CARD', 'OTHER'].includes(method)) {
      return res.status(400).json({ message: 'Valid payment method is required' });
    }
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 128) {
      return res.status(400).json({ message: 'Valid idempotency key is required' });
    }
    if (paidOn !== undefined && (typeof paidOn !== 'string' || !Number.isFinite(new Date(paidOn).getTime()))) {
      return res.status(400).json({ message: 'Invalid payment date' });
    }

    if (idempotencyKey.startsWith('gateway:')) return res.status(400).json({ message: 'Reserved key' });
    const result = await applyPayment({ freelancer: req.user._id, invoiceId, amount, method, reference, paidOn, idempotencyKey });
    res.json(result);
  } catch (error) {
    next(error);
  }
};

export const getPayments = async (req, res, next) => {
  try {
    const invoice = await Invoice.findById(req.params.id);

    if (!invoice) {
      return res.status(404).json({ message: 'Invoice not found' });
    }

    if (req.user.role === 'FREELANCER') {
      if (invoice.freelancer.toString() !== req.user._id.toString()) {
        return res.status(403).json({ message: 'Access denied' });
      }
    } else if (req.user.role === 'CLIENT') {
      const clientRecord = await Client.findOne({ _id: invoice.client, user: req.user._id, freelancer: invoice.freelancer });
      if (!clientRecord || invoice.status === 'DRAFT') {
        return res.status(403).json({ message: 'Access denied' });
      }
    } else if (req.user.role !== 'ADMIN') {
      return res.status(403).json({ message: 'Access denied' });
    }

    const payments = await Payment.find({ invoice: invoice._id }).sort({ paidOn: -1 });
    res.json({ payments });
  } catch (error) {
    next(error);
  }
};

export const reversePayment = async (req, res, next) => {
  try {
    const candidate = await Payment.findOne({ _id: req.params.id, recordedBy: req.user._id });
    if (!candidate) throw financialError(404, 'Payment not found');
    const result = await withFinancialWrite(candidate.invoice, async session => {
      const invoice = await invoiceForWrite({ _id: candidate.invoice, freelancer: req.user._id }, session);
      if (!invoice) throw financialError(404, 'Invoice not found');
      await assertReconciled(invoice, session);
      const payment = await Payment.findOne({ _id: candidate._id, invoice: invoice._id,
        recordedBy: req.user._id, status: 'COMPLETED' }).session(session);
      if (!payment) throw financialError(404, 'Payment not found');
      const entry = await LedgerEntry.findOne({ invoice: invoice._id, payment: payment._id, type: 'PAYMENT' }).session(session);
      if (!entry) throw financialError(409, 'Payment has no ledger entry');
      await postReversal({ reverses: entry._id, freelancer: req.user._id, client: invoice.client,
        invoice: invoice._id, payment: payment._id, amount: payment.amount,
        memo: 'Payment reversal for ' + invoice.number }, session);
      payment.status = 'REVERSED';
      await payment.save({ session });
      const balance = await getInvoiceBalance(invoice._id, session);
      invoice.status = balance === 0 ? 'PAID' : balance >= invoice.total ? 'SENT' : 'PARTIALLY_PAID';
      await invoice.save({ session });
      await assertReconciled(invoice, session);
      return { message: 'Payment reversed successfully', payment, remainingBalance: balance, invoiceStatus: invoice.status };
    });
    res.json(result);
  } catch (error) {
    next(error);
  }
};
