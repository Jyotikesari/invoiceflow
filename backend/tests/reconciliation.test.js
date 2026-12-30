import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileInvoice } from '../src/utils/reconciliation.js';
import { safeAuditPath } from '../src/utils/audit-path.js';

const invoice = { _id: 'invoice', freelancer: 'owner', client: 'client', total: 1000 };
const charge = { _id: 'charge', ...{ invoice: 'invoice', freelancer: 'owner', client: 'client' },
  type: 'CHARGE', direction: 'DEBIT', amount: 1000 };
const payment = { _id: 'payment', invoice: 'invoice', recordedBy: 'owner', amount: 400, status: 'COMPLETED' };
const paymentEntry = { ...charge, _id: 'credit', type: 'PAYMENT', direction: 'CREDIT', amount: 400, payment: 'payment' };
const paymentReversal = { ...paymentEntry, _id: 'reverse', type: 'REVERSAL', direction: 'DEBIT', reverses: 'credit' };
const chargeReversal = { ...charge, _id: 'void', type: 'REVERSAL', direction: 'CREDIT', reverses: 'charge' };
const reconcile = (status, payments, ledger) => reconcileInvoice({ ...invoice, status }, payments, ledger);

test('invoice reconciliation accepts lifecycle, partial payment, reversal, void and exact balance', () => {
  assert.deepEqual(reconcile('DRAFT', [], []), { issues: [], balance: 0n, collected: 0n });
  assert.deepEqual(reconcile('SENT', [], [charge]), { issues: [], balance: 1000n, collected: 0n });
  assert.deepEqual(reconcile('PARTIALLY_PAID', [payment], [charge, paymentEntry]), {
    issues: [], balance: 600n, collected: 400n,
  });
  const reversed = { ...payment, status: 'REVERSED' };
  assert.deepEqual(reconcile('SENT', [reversed], [charge, paymentEntry, paymentReversal]), {
    issues: [], balance: 1000n, collected: 0n,
  });
  assert.deepEqual(reconcile('VOID', [reversed], [charge, paymentEntry, paymentReversal, chargeReversal]), {
    issues: [], balance: 0n, collected: 0n,
  });
  const fullPayment = { ...payment, _id: 'payment2', amount: 1000 };
  const fullEntry = { ...paymentEntry, _id: 'credit2', payment: 'payment2', amount: 1000 };
  assert.deepEqual(reconcile('PAID', [reversed, fullPayment], [charge, paymentEntry, paymentReversal, fullEntry]), {
    issues: [], balance: 0n, collected: 1000n,
  });
});

test('detects missing and duplicate charges, payment drift, wrong scopes and bad reversals', () => {
  assert.ok(reconcile('SENT', [], []).issues.includes('charge_count'));
  assert.ok(reconcile('SENT', [], [charge, {...charge, _id: 'duplicate'}]).issues.includes('charge_count'));
  assert.ok(reconcile('PARTIALLY_PAID', [payment], [charge]).issues.includes('payment_entry_count'));
  assert.ok(reconcile('PARTIALLY_PAID', [payment], [charge, {...paymentEntry, amount: 401}]).issues.includes('ledger_balance'));
  const reversed = { ...payment, status: 'REVERSED' };
  assert.ok(reconcile('SENT', [reversed], [charge, paymentEntry]).issues.includes('payment_reversal_state'));
  assert.ok(reconcile('SENT', [reversed], [charge, paymentEntry, paymentReversal,
    {...paymentReversal, _id: 'duplicate'}]).issues.includes('duplicate_reversal'));
  assert.ok(reconcile('SENT', [reversed], [charge, paymentEntry, {...paymentReversal, reverses: 'unknown'}]).issues.includes('reversal_entry'));
  assert.ok(reconcile('PARTIALLY_PAID', [{...payment, recordedBy: 'other'}], [charge, paymentEntry]).issues.includes('payment_scope'));
  assert.ok(reconcile('PARTIALLY_PAID', [payment], [charge, {...paymentEntry, client: 'other'}]).issues.includes('ledger_scope'));
  assert.ok(reconcile('PAID', [payment], [charge, paymentEntry]).issues.includes('invoice_status'));
  assert.ok(reconcile('SENT', [], [{...charge, amount: 1.5}]).issues.includes('ledger_amount'));
  assert.ok(reconcile('VOID', [], [charge]).issues.includes('charge_reversal_state'));
});

test('uses bigint rather than rounded floating-point aggregate totals', () => {
  const total = Number.MAX_SAFE_INTEGER;
  const p = { ...payment, amount: total };
  const e = { ...paymentEntry, amount: total };
  const result = reconcileInvoice({ ...invoice, total, status: 'PAID' }, [p], [{ ...charge, amount:total }, e]);
  assert.deepEqual(result, { issues:[], balance:0n, collected:BigInt(total) });
});

test('audit path never exposes identifiers, arbitrary input, or query values', () => {
  assert.equal(safeAuditPath('/api/invoices/secret-identifier/send?secret=body'), '/api/invoices/:id/send');
  assert.equal(safeAuditPath('/api/workspace/members/email@example.test'), '/api/workspace/members/:id');
  assert.equal(safeAuditPath('/api/unknown/private-token'), '/api/[unmatched]');
  assert.equal(safeAuditPath('/api/finance/expenses'), '/api/finance/expenses');
  assert.equal(safeAuditPath('/api/quotes/:id/convert'), '/api/quotes/:id/convert');
});
