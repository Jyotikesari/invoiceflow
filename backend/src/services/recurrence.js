import { Invoice } from '../models/invoice.model.js';
import { getNextInvoiceNumber, invoiceOptions } from './invoice.service.js';
import { invoiceForWrite, withFinancialWrite } from '../utils/financial-write.js';
import { assertReconciled } from './ledger.service.js';

export function nextDate(date, frequency, anchor = date) {
  const next = new Date(date);
  if (frequency === 'weekly') next.setUTCDate(next.getUTCDate() + 7);
  else {
    next.setUTCMonth(next.getUTCMonth() + (frequency === 'monthly' ? 1 : 12), 1);
    const end = new Date(next);
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    next.setUTCDate(Math.min(anchor.getUTCDate(), end.getUTCDate()));
  }
  return next;
}

// Catch up one period per series per tick. A unique occurrence survives a
// restart between saving the child and advancing the original schedule.
export async function runSchedules(now = new Date()) {
  const due = { nextRun: { $lte: now }, status: { $in: ['SENT', 'PARTIALLY_PAID', 'PAID'] } };
  for await (const row of Invoice.find(due).select('_id nextRun').cursor()) {
    try {
      await withFinancialWrite(row._id, async session => {
        const source = await invoiceForWrite({ _id: row._id, ...due, nextRun: row.nextRun }, session);
        if (!source) return;
        await assertReconciled(source, session);
        const issueDate = source.nextRun;
        const occurrence = source.id + ':' + issueDate.toISOString();
        const days = Math.max(0, Math.round((Date.parse(source.dueDate.toISOString().slice(0, 10)) -
          Date.parse(source.issueDate.toISOString().slice(0, 10))) / 86400000));
        const dueDate = new Date(issueDate);
        dueDate.setUTCHours(0, 0, 0, 0);
        dueDate.setUTCDate(dueDate.getUTCDate() + days);
        if (!await Invoice.exists({ occurrence }).session(session)) {
          const { freelancer, client, items, subtotal, taxRate, taxAmount, discountRate,
            discountAmount, total, notes, currency } = source;
          await new Invoice({
            ...invoiceOptions(source), seller: source.seller, frequency: 'none', freelancer, client, items,
            subtotal, taxRate, taxAmount, discountRate, discountAmount, total, notes,
            currency, occurrence, issueDate, dueDate, number: await getNextInvoiceNumber(freelancer, session),
          }).save({ session });
        }
        await Invoice.updateOne({ _id: source._id, nextRun: issueDate },
          { $set: { nextRun: nextDate(issueDate, source.frequency, source.sentAt) } }, { session });
      });
    } catch (err) { console.error('Schedule failed', row.id, err.message); }
  }
}
