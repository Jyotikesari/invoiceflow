import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import PDFDocument from 'pdfkit';
import { generateInvoicePdf } from '../src/services/pdf.service.js';
import { calculateTotals } from '../src/services/invoice.service.js';

const logo = 'data:image/jpeg;base64,' + readFileSync(new URL('./fixtures/synthetic-brand.jpg', import.meta.url)).toString('base64');
const seller = { name: 'Synthetic Studio', email: 'studio@example.test', address: 'Example address' };
const client = { name: 'Synthetic Client', email: 'client@example.test', address: 'Example client address' };
const long = 'MULTI-PAGE-DESCRIPTION '.repeat(350);
const items = [
  ...Array.from({ length: 48 }, (_, i) => ({ description: 'Item-' + i, quantity: 2, unitPrice: 10.01 })),
  { description: long, quantity: 1, unitPrice: 111.22 },
  { description: 'LAST ITEM', quantity: 1.5, unitPrice: 99.99 },
];
const base = {
  status: 'DRAFT', number: 'INV-0001', client, seller, currency: 'INR',
  issueDate: '2030-05-01', dueDate: '2030-06-01', validUntil: '2030-05-31',
  taxRate: 18, discountRate: 7, logo, signature: logo, items,
  notes: 'Synthetic notes', terms: 'Synthetic terms', ...calculateTotals(items, 18, 7),
};
async function bytes(doc) {
  const chunks = [];
  for await (const chunk of doc) chunks.push(chunk);
  return Buffer.concat(chunks);
}

test('all template variants repeat table heading and preserve every long description with branding', async t => {
  const text = t.mock.method(PDFDocument.prototype, 'text');
  const images = t.mock.method(PDFDocument.prototype, 'image');
  for (const template of ['Classic', 'Indigo', 'Forest']) {
    text.mock.resetCalls();
    images.mock.resetCalls();
    const doc = await generateInvoicePdf({ ...base, template }, [], seller);
    const pdf = await bytes(doc);
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
    assert.ok(pdf.length > 5000);
    const values = text.mock.calls.map(call => call.arguments[0]);
    assert.ok(values.filter(value => value === 'DESCRIPTION').length >= 3);
    assert.ok(values.includes('LAST ITEM'));
    assert.ok(values.includes('Synthetic Client'));
    assert.ok(values.includes('Authorised signature'));
    assert.ok(values.includes('TOTAL'));
    const chunks = values.filter(value => typeof value === 'string' && value.length > 100 &&
      (value.includes('MULTI-PAGE-DESCRIPTION') || value.startsWith('MULTI-PAGE')));
    assert.equal(chunks.join(''), long);
    assert.equal(values.filter(value => value === 'INR 111.22').length, 2); // unit and line only once
    assert.equal(images.mock.calls.length, 2);
    const [{ arguments: [, logoX] }] = images.mock.calls;
    assert.ok(template === 'Forest' ? logoX > 300 : logoX < 100);
  }
});
test('quote PDF is distinguishable and never shows payment history or requests payment', async t => {
  const text = t.mock.method(PDFDocument.prototype, 'text');
  const doc = await generateInvoicePdf({ ...base, number: 'QUO-0123456789ABCDEF01234567', template: 'Indigo', items: items.slice(0, 2) },
    [{ status: 'COMPLETED', amount: 100, method: 'UPI', paidOn: new Date() }], seller, { quotation: true });
  const pdf = await bytes(doc);
  assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
  const values = text.mock.calls.map(call => call.arguments[0]);
  assert.ok(values.includes('QUOTATION'));
  assert.ok(values.includes('ESTIMATE - NOT AN INVOICE'));
  assert.ok(values.includes('PREPARED FOR'));
  assert.ok(values.some(value => value.startsWith('Valid until:')));
  assert.ok(values.includes('ESTIMATE TOTAL'));
  assert.ok(values.some(value => value.includes('not an invoice or request for payment')));
  assert.ok(!values.includes('Payment history'));
  assert.ok(!values.some(value => value.startsWith('UPI:')));
});
