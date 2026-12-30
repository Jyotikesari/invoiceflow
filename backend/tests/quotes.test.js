import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import jwt from 'jsonwebtoken';

process.env.MONGO_URI = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017/invoiceflow_test';
process.env.JWT_SECRET = 'synthetic_quote_test_secret';
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_MAX = '1000';
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;

const { default: app } = await import('../src/app.js');
const { User } = await import('../src/models/user.model.js');
const { Client } = await import('../src/models/client.model.js');
const { Invoice } = await import('../src/models/invoice.model.js');
const { Counter } = await import('../src/models/counter.model.js');
const { Quote } = await import('../src/models/quote.model.js');
const { Payment } = await import('../src/models/payment.model.js');
const { LedgerEntry } = await import('../src/models/ledger.model.js');
const { Membership, Business } = await import('../src/models/workspace.model.js');
let owner, outsider, reader, editor, clientUser, admin, client;
function authenticated(method, path, actor = owner) {
  return request(app)[method](path).set('Authorization', 'Bearer ' + jwt.sign({
    userId: actor.id, tokenVersion: 0,
  }, process.env.JWT_SECRET));
}
function input(overrides = {}) {
  return { clientId: client.id, validUntil: '2030-05-31', currency: 'INR', template: 'Forest',
    items: [{ description: 'Design', unitPrice: 10.01, quantity: 1.5 }, { description: 'Build', unitPrice: 200, quantity: 1 }],
    taxRate: 18, discountRate: 10, terms: 'Review first', notes: 'Synthetic quote', ...overrides };
}
async function create(overrides = {}) {
  const res = await authenticated('post', '/api/quotes').send(input(overrides)).expect(201);
  return res.body.quote;
}
const emptyLedger = async () => {
  assert.equal(await LedgerEntry.countDocuments({}), 0);
  assert.equal(await Payment.countDocuments({}), 0);
};
before(async () => {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
  await mongoose.connection.dropDatabase();
  for (const model of Object.values(mongoose.models)) {
    await model.createCollection();
    await model.createIndexes();
  }
  const user = (name, role = 'FREELANCER') => User.create({
    name, role, email: name + '@example.test', passwordHash: 'synthetic',
  });
  [owner, outsider, reader, editor, clientUser, admin] = await Promise.all([
    user('Owner'), user('Outsider'), user('Reader'), user('Editor'), user('Client', 'CLIENT'), user('Admin', 'ADMIN'),
  ]);
  client = await Client.create({ name: 'Synthetic client', email: 'client@example.test',
    company: 'Synthetic company', freelancer: owner._id, user: clientUser._id });
  await Membership.create([
    { owner: owner._id, member: reader._id, permissions: [] },
    { owner: owner._id, member: editor._id, permissions: ['billing'] },
  ]);
  await Business.create({ owner: owner._id, name: 'Synthetic business', address: 'Demo road' });
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('quote is an immutable server-calculated estimate, not an invoice', async () => {
  const quote = await create({ freelancer: outsider.id, total: 1, status: 'SENT', frequency: 'monthly' });
  assert.equal(quote.freelancer, owner.id);
  assert.equal(quote.subtotal, 21502);
  assert.equal(quote.discountAmount, 2150);
  assert.equal(quote.taxAmount, 3483);
  assert.equal(quote.total, 22835);
  assert.equal(quote.template, 'Forest');
  assert.equal(quote.seller.name, 'Synthetic business');
  assert.equal(quote.recipient.name, 'Synthetic client');
  assert.equal(quote.status, undefined);
  assert.equal(quote.frequency, undefined);
  assert.equal(await Invoice.countDocuments({}), 0);
  await emptyLedger();
  const list = await authenticated('get', '/api/quotes').expect(200);
  assert.equal(list.body.total, 1);
  assert.equal(list.body.quotes[0]._id, quote._id);
  assert.equal(list.body.quotes[0].items, undefined);
  const filtered = await authenticated('get', '/api/quotes').set('X-Currency', 'USD').expect(200);
  assert.equal(filtered.body.total, 0);
  await authenticated('put', '/api/quotes/' + quote._id).send({ total: 1 }).expect(404);
});

test('quote access and modification enforce owner, role and billing permission', async () => {
  const quote = await create();
  for (const path of ['/api/quotes/' + quote._id, '/api/quotes/' + quote._id + '/pdf']) {
    await authenticated('get', path, outsider).expect(404);
    await authenticated('get', path, clientUser).expect(403);
    await authenticated('get', path, admin).expect(403);
  }
  await authenticated('post', '/api/quotes/' + quote._id + '/convert', outsider).send({ dueDate: '2030-06-01' }).expect(404);
  await authenticated('post', '/api/quotes/' + quote._id + '/convert', reader).set('X-Workspace', owner.id).send({ dueDate: '2030-06-01' }).expect(403);
  await authenticated('post', '/api/quotes', reader).set('X-Workspace', owner.id).send(input()).expect(403);
  await authenticated('get', '/api/quotes/' + quote._id, reader).set('X-Workspace', owner.id).expect(200);
  const memberQuote = await authenticated('post', '/api/quotes', editor).set('X-Workspace', owner.id).send(input()).expect(201);
  assert.equal(memberQuote.body.quote.freelancer, owner.id);
  const pdf = await authenticated('get', '/api/quotes/' + quote._id + '/pdf').expect(200);
  assert.match(pdf.headers['content-type'], /application\/pdf/);
  assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');
});

test('rejects invalid dates, rates, unowned or archived clients', async () => {
  const other = await Client.create({ freelancer: outsider._id, name: 'Other', email: 'other@example.test' });
  for (const overrides of [{ validUntil: '2030-02-31' }, { taxRate: -1 }, { discountRate: '10' },
    { clientId: { $ne: null } }, { items: [] }]) {
    await authenticated('post', '/api/quotes').send(input(overrides)).expect(400);
  }
  await authenticated('post', '/api/quotes').send(input({ clientId: other.id })).expect(404);
  await Client.updateOne({ _id: client._id }, { archived: true });
  await authenticated('post', '/api/quotes').send(input()).expect(404);
  await Client.updateOne({ _id: client._id }, { archived: false });
  const quote = await create();
  await authenticated('post', '/api/quotes/' + quote._id + '/convert').send({ dueDate: '2030-02-31' }).expect(400);
  await Client.updateOne({ _id: client._id }, { archived: true });
  await authenticated('post', '/api/quotes/' + quote._id + '/convert').send({ dueDate: '2030-06-04' }).expect(409);
  await Client.updateOne({ _id: client._id }, { archived: false });
});

test('sub-minor-unit prices are rejected consistently for new invoices and quotations', async () => {
  const line = { description: 'Synthetic', quantity: 1, unitPrice: 1.005 };
  await authenticated('post', '/api/quotes').send(input({ items: [line] })).expect(400);
  await authenticated('post', '/api/invoices').send({ ...input({ items: [line] }), dueDate: '2030-06-01' }).expect(400);
  const quote = await create({ items: [{ ...line, unitPrice: 0.29 }], taxRate: 0, discountRate: 0 });
  assert.equal(quote.total, 29);
});

test('concurrent conversions share one editable draft, preserve amounts, and do not post a charge', async () => {
  const quote = await create();
  const path = '/api/quotes/' + quote._id + '/convert';
  const responses = await Promise.all(Array.from({ length: 6 }, () => authenticated('post', path)
    .send({ dueDate: '2030-06-04', clientId: 'bad', total: 1, status: 'SENT', frequency: 'weekly' })));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 200, 200, 200, 200, 201]);
  const created = responses.find(r => r.status === 201).body.invoice;
  assert.equal(created._id, quote._id);
  for (const r of responses) assert.equal(r.body.invoice._id, created._id);
  assert.equal(created.status, 'DRAFT');
  assert.equal(created.frequency, 'none');
  assert.equal(created.sourceQuote, quote._id);
  assert.equal(created.dueDate, '2030-06-04T00:00:00.000Z');
  for (const key of ['subtotal', 'discountAmount', 'taxAmount', 'total', 'currency', 'template']) assert.equal(created[key], quote[key]);
  assert.equal(await Invoice.countDocuments({ sourceQuote: quote._id }), 1);
  await emptyLedger();
  await authenticated('get', '/api/invoices/' + created._id, clientUser).expect(403);
  const detail = await authenticated('get', '/api/quotes/' + quote._id).expect(200);
  assert.equal(detail.body.invoice.number, created.number);
  assert.ok(detail.body.quote.convertedAt);
  const edit = await authenticated('put', '/api/invoices/' + created._id).send({ notes: 'Reviewed', sourceQuote: null }).expect(200);
  assert.equal(edit.body.invoice.sourceQuote, quote._id);
  assert.equal(edit.body.invoice.notes, 'Reviewed');
  const retry = await authenticated('post', path).send({ dueDate: '2030-07-01' }).expect(200);
  assert.equal(retry.body.invoice.dueDate, created.dueDate);
  // Normal send is the only step that changes the ledger.
  await authenticated('post', '/api/invoices/' + created._id + '/send').expect(200);
  assert.equal(await LedgerEntry.countDocuments({ invoice: created._id, type: 'CHARGE' }), 1);
  assert.equal(await Payment.countDocuments({}), 0);
  await authenticated('post', path).send({ dueDate: '2030-08-01' }).expect(200);
  assert.equal(await LedgerEntry.countDocuments({ invoice: created._id }), 1);
});

test('repeated simultaneous standalone conversion replays are stable',
  { skip: process.env.FINANCIAL_WRITE_MODE === 'transactional' }, async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const quote = await create();
      const path = '/api/quotes/' + quote._id + '/convert';
      const replies = await Promise.all(Array.from({ length: 6 }, () => authenticated('post', path)
        .send({ dueDate: '2030-06-04' })));
      assert.deepEqual(replies.map(r => r.status).sort(), [200, 200, 200, 200, 200, 201]);
      assert.ok(replies.every(r => r.body.invoice._id === quote._id));
      assert.equal(await Invoice.countDocuments({ sourceQuote: quote._id }), 1);
    }
  });

test('deleted converted draft cannot be resurrected, even after interrupted marker write', async () => {
  const quote = await create();
  const path = '/api/quotes/' + quote._id + '/convert';
  const converted = await authenticated('post', path).send({ dueDate: '2030-06-04' }).expect(201);
  const id = converted.body.invoice._id;
  // Simulate interruption before the receipt was marked. Delete records the
  // receipt first, so a late retry cannot recreate a draft.
  await Quote.updateOne({ _id: quote._id }, { convertedAt: null });
  await authenticated('delete', '/api/invoices/' + id).expect(200);
  assert.ok((await Quote.findById(quote._id)).convertedAt);
  await authenticated('post', path).send({ dueDate: '2030-06-04' }).expect(409);
  assert.equal(await Invoice.countDocuments({ _id: id }), 0);
  assert.equal(await LedgerEntry.countDocuments({ invoice: id }), 0);
});

test('interrupted claim fails closed; direct invoice body cannot assign sourceQuote or ID', async () => {
  const quote = await create();
  await Quote.updateOne({ _id: quote._id }, { conversionStartedAt: new Date() });
  await authenticated('post', '/api/quotes/' + quote._id + '/convert').send({ dueDate: '2030-06-04' }).expect(409);
  assert.equal(await Invoice.countDocuments({ _id: quote._id }), 0);
  const direct = await authenticated('post', '/api/invoices').send({
    ...input(), dueDate: '2030-06-04', _id: quote._id, sourceQuote: quote._id,
  }).expect(201);
  assert.notEqual(direct.body.invoice._id, quote._id);
  assert.equal(direct.body.invoice.sourceQuote, undefined);
});


test('missing or stale INV counter refuses creation without consuming or repairing a number', async () => {
  const existingCounter = await Counter.findOne({ freelancer: owner.id });
  assert.ok(existingCounter);
  const direct = () => authenticated('post', '/api/invoices').send({ ...input(), dueDate: '2030-06-04' });
  const count = await Invoice.countDocuments({ freelancer: owner.id });
  // Raw historical BSON must not be silently coerced by Mongoose hydration.
  await Counter.collection.updateOne({ _id: existingCounter._id }, { $set: { seq: String(existingCounter.seq) } });
  await direct().expect(409);
  assert.equal(typeof (await Counter.collection.findOne({ _id: existingCounter._id })).seq, 'string');
  assert.equal(await Invoice.countDocuments({ freelancer: owner.id }), count);
  await Counter.collection.updateOne({ _id: existingCounter._id }, { $set: { seq: existingCounter.seq } });
  await Counter.deleteOne({ _id: existingCounter._id });
  await direct().expect(409);
  assert.equal(await Counter.exists({ freelancer: owner.id }), null);
  assert.equal(await Invoice.countDocuments({ freelancer: owner.id }), count);
  await Counter.create({ freelancer: owner.id, seq: existingCounter.seq });
  await direct().expect(201);

  // A large historical suffix must be compared numerically, not lexically.
  await Invoice.create({ freelancer: owner.id, client: client.id, number: 'INV-10000',
    items: [{ description: 'Synthetic historical invoice', quantity: 1, unitPrice: 10 }],
    subtotal: 1000, total: 1000, status: 'DRAFT', dueDate: new Date('2030-06-04') });
  await Counter.updateOne({ freelancer: owner.id }, { seq: 9999 });
  const quote = await create();
  const convert = () => authenticated('post', '/api/quotes/' + quote._id + '/convert').send({ dueDate: '2030-06-04' });
  await convert().expect(409);
  assert.equal((await Counter.findOne({ freelancer: owner.id })).seq, 9999);
  const refused = await Quote.findById(quote._id);
  assert.equal(refused.conversionStartedAt, null); assert.equal(refused.convertedAt, null);
  assert.equal(await Invoice.exists({ _id: quote._id }), null);
  // Operator repair simulated on this test fixture only; application must not do this.
  await Counter.updateOne({ freelancer: owner.id }, { seq: 10000 });
  const success = await convert().expect(201);
  assert.equal(success.body.invoice.number, 'INV-10001');
  assert.equal((await Counter.findOne({ freelancer: owner.id })).seq, 10001);
});

test('failed transactional draft insert rolls back quote claim and counter, permitting retry',
  { skip: process.env.FINANCIAL_WRITE_MODE !== 'transactional' }, async context => {
    const quote = await create();
    const before = (await Counter.findOne({ freelancer: owner.id })).seq;
    const convert = () => authenticated('post', '/api/quotes/' + quote._id + '/convert').send({ dueDate: '2030-06-04' });
    const save = Invoice.prototype.save;
    const mock = context.mock.method(Invoice.prototype, 'save', function (...args) {
      if (String(this.sourceQuote) === quote._id) throw new Error('Synthetic known invoice insert failure');
      return save.apply(this, args);
    });
    try { await convert().expect(500); }
    finally { mock.mock.restore(); }
    const rolledBack = await Quote.findById(quote._id);
    assert.equal(rolledBack.conversionStartedAt, null);
    assert.equal(rolledBack.convertedAt, null);
    assert.equal(await Invoice.exists({ _id: quote._id }), null);
    assert.equal((await Counter.findOne({ freelancer: owner.id })).seq, before);
    await convert().expect(201);
    assert.ok((await Quote.findById(quote._id)).convertedAt);
    assert.equal((await Counter.findOne({ freelancer: owner.id })).seq, before + 1);
    assert.equal(await LedgerEntry.countDocuments({ invoice: quote._id }), 0);
  });
