import { sendPaymentReceiptEmail } from './email.service.js';
import { Payment } from '../models/payment.model.js';
import { Client } from '../models/client.model.js';
import { financialError, invoiceForWrite, withFinancialWrite } from '../utils/financial-write.js';
import { assertReconciled, getInvoiceBalance, postPayment } from './ledger.service.js';

export async function applyPayment({ freelancer, invoiceId, amount, method, reference, paidOn, idempotencyKey },
                                   { finalize } = {}) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw financialError(400, 'Payment amount must be a positive integer in minor units');
  if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 128) {
    throw financialError(400, 'Valid idempotency key is required');
  }
  const apply = () => withFinancialWrite(invoiceId, async session => {
    const invoice = await invoiceForWrite({ _id: invoiceId, freelancer }, session);
    if (!invoice) throw financialError(404, 'Invoice not found');
    await assertReconciled(invoice, session);

    const existing = await Payment.findOne({ idempotencyKey }).session(session);
    if (existing) {
      if (!existing.invoice.equals(invoice._id) || !existing.recordedBy.equals(freelancer)) {
        throw financialError(409, 'Idempotency key already in use');
      }
      if (finalize) {
        // Settlement is part of the same transaction, including an idempotent
        // retry. A gateway event must still match the prior recorded payment.
        if (existing.amount !== amount || existing.method !== method || existing.reference !== reference) {
          throw financialError(409, 'Gateway payment conflicts with prior financial records');
        }
        await finalize(session);
      }
      return { response: { message: 'Payment already recorded', payment: existing } };
    }
    if (!['SENT', 'PARTIALLY_PAID'].includes(invoice.status)) {
      throw financialError(400, 'Cannot record payment on ' + invoice.status + ' invoice');
    }
    const client = await Client.findOne({ _id: invoice.client, freelancer }).session(session);
    if (!client) throw financialError(404, 'Client not found');

    if (amount > await getInvoiceBalance(invoice._id, session)) {
      throw financialError(400, 'Payment amount exceeds remaining balance');
    }
    const payment = await new Payment({ invoice: invoice._id, recordedBy: freelancer,
      amount, method, reference, paidOn: paidOn || new Date(), idempotencyKey }).save({ session });
    await postPayment({ freelancer, client: client._id, invoice: invoice._id,
      payment: payment._id, amount, memo: 'Payment of ' + amount + ' minor units via ' + method }, session);
    const balance = await getInvoiceBalance(invoice._id, session);
    invoice.status = balance === 0 ? 'PAID' : 'PARTIALLY_PAID';
    await invoice.save({ session });
    await assertReconciled(invoice, session);
    if (finalize) await finalize(session);
    return { response: { message: 'Payment recorded successfully', payment, remainingBalance: balance,
      invoiceStatus: invoice.status }, delivery: { payment, invoice, client, balance } };
  });

  let outcome;
  try {
    outcome = await apply();
  } catch (error) {
    // A globally unique idempotency key can be contested by different invoices.
    // Duplicate-key errors abort their transaction; re-check in a fresh unit
    // rather than trying to continue an already aborted session.
    if (error.code !== 11000) throw error;
    outcome = await apply();
  }
  // This callback has committed; no email is sent by a transaction retry.
  if (outcome.delivery && process.env.EMAIL_USER && process.env.EMAIL_PASS) {
    const { payment, invoice, client, balance } = outcome.delivery;
    void sendPaymentReceiptEmail(payment, invoice, client, balance)
      .catch(() => console.error('[email] Could not prepare payment receipt'));
  }
  return outcome.response;
}
