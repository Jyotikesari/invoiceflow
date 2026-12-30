// Reconcile immutable ledger entries against the invoice and its payment records.
// No database access or repairs. All amounts are exact integer minor units.
const id = value => value == null ? null : String(value);
const same = (a, b) => id(a) === id(b);
const positive = value => Number.isSafeInteger(value) && value > 0;
const minor = value => positive(value) ? BigInt(value) : 0n;

export function reconcileInvoice(invoice, payments, ledgerEntries) {
  const issues = new Set();
  const flag = (condition, code) => { if (condition) issues.add(code); };
  const paymentById = new Map(payments.map(payment => [id(payment._id), payment]));
  const entryById = new Map(ledgerEntries.map(entry => [id(entry._id), entry]));
  const reversals = new Map();
  const paymentEntries = new Map();
  let charges = 0, balance = 0n, collected = 0n;

  flag(!id(invoice._id) || !id(invoice.client) || !id(invoice.freelancer), 'invoice_reference');
  flag(!Number.isSafeInteger(invoice.total) || invoice.total < 0, 'invoice_total');
  const total = Number.isSafeInteger(invoice.total) ? BigInt(invoice.total) : 0n;
  flag(paymentById.size !== payments.length || entryById.size !== ledgerEntries.length, 'duplicate_id');

  for (const payment of payments) {
    flag(!same(payment.invoice, invoice._id) || !same(payment.recordedBy, invoice.freelancer), 'payment_scope');
    flag(!positive(payment.amount), 'payment_amount');
    flag(!['COMPLETED', 'REVERSED'].includes(payment.status), 'payment_status');
    if (payment.status === 'COMPLETED') collected += minor(payment.amount);
  }

  for (const entry of ledgerEntries) {
    flag(!same(entry.invoice, invoice._id) || !same(entry.client, invoice.client) ||
      !same(entry.freelancer, invoice.freelancer), 'ledger_scope');
    flag(!positive(entry.amount), 'ledger_amount');
    flag(!['DEBIT', 'CREDIT'].includes(entry.direction), 'ledger_direction');
    balance += entry.direction === 'DEBIT' ? minor(entry.amount) : -minor(entry.amount);
    switch (entry.type) {
      case 'CHARGE':
        charges += 1;
        flag(entry.direction !== 'DEBIT' || !positive(entry.amount) || BigInt(entry.amount) !== total ||
          id(entry.payment) != null || id(entry.reverses) != null, 'charge_entry');
        break;
      case 'PAYMENT': {
        const payment = paymentById.get(id(entry.payment));
        flag(!payment || entry.direction !== 'CREDIT' || payment.amount !== entry.amount ||
          id(entry.reverses) != null, 'payment_entry');
        const matching = paymentEntries.get(id(entry.payment)) ?? [];
        matching.push(entry);
        paymentEntries.set(id(entry.payment), matching);
        break;
      }
      case 'REVERSAL': {
        const original = entryById.get(id(entry.reverses));
        flag(!original || !['CHARGE', 'PAYMENT'].includes(original.type) ||
          original.amount !== entry.amount || original.direction === entry.direction ||
          !same(original.payment, entry.payment), 'reversal_entry');
        const matching = reversals.get(id(entry.reverses)) ?? [];
        matching.push(entry);
        reversals.set(id(entry.reverses), matching);
        break;
      }
      default:
        issues.add('ledger_type');
    }
  }

  for (const matching of reversals.values()) flag(matching.length !== 1, 'duplicate_reversal');
  for (const payment of payments) {
    const matching = paymentEntries.get(id(payment._id)) ?? [];
    flag(matching.length !== 1, 'payment_entry_count');
    if (matching.length === 1) {
      const count = reversals.get(id(matching[0]._id))?.length ?? 0;
      flag(count !== (payment.status === 'REVERSED' ? 1 : 0), 'payment_reversal_state');
    }
  }

  const draft = invoice.status === 'DRAFT';
  const voided = invoice.status === 'VOID';
  flag(charges !== (draft ? 0 : 1), 'charge_count');
  for (const charge of ledgerEntries.filter(entry => entry.type === 'CHARGE')) {
    flag((reversals.get(id(charge._id))?.length ?? 0) !== (voided ? 1 : 0), 'charge_reversal_state');
  }

  flag(balance !== (draft || voided ? 0n : total - collected), 'ledger_balance');
  switch (invoice.status) {
    case 'DRAFT':
      flag(payments.length > 0 || ledgerEntries.length > 0, 'draft_activity');
      break;
    case 'SENT':
      flag(total <= 0n || collected !== 0n, 'invoice_status');
      break;
    case 'PARTIALLY_PAID':
      flag(collected <= 0n || collected >= total, 'invoice_status');
      break;
    case 'PAID':
      flag(total <= 0n || collected !== total, 'invoice_status');
      break;
    case 'VOID':
      flag(collected !== 0n || total <= 0n, 'invoice_status');
      break;
    default:
      issues.add('invoice_status');
  }
  return { issues: [...issues].sort(), balance, collected };
}
