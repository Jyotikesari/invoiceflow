import assert from 'node:assert/strict';
import { test, before, after } from 'node:test';
import { readFileSync } from 'node:fs';
import mongoose from 'mongoose';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { brandingBytes } from '../src/utils/branding.js';

const bytes = readFileSync(new URL('./fixtures/synthetic-brand.jpg', import.meta.url));
const uri = buffer => 'data:image/jpeg;base64,' + buffer.toString('base64');
const valid = uri(bytes);
const badLength = Buffer.from(bytes);
badLength.writeUInt16BE(1, 4); // first metadata segment length
const tooWide = Buffer.from(bytes);
const frame = tooWide.indexOf(Buffer.from([0xff, 0xc0]));
assert.ok(frame > 0);
tooWide.writeUInt16BE(0xffff, frame + 7);
const unusedBits = valid.slice(0, -3) + 'R=='; // noncanonical last base64 sextet
const invalid = [
  'data:image/jpeg;base64,/9j/AAAA', // prefix but no complete JPEG
  uri(bytes.subarray(0, -2)), // missing EOI
  uri(Buffer.concat([bytes, Buffer.from([0])])),
  uri(badLength), uri(tooWide), unusedBits,
  'file:///invalid.jpg', 'https://example.invalid/logo.jpg',
];
test('branding parser accepts a valid JPEG and rejects malformed, incomplete or oversized data', () => {
  assert.deepEqual(brandingBytes(valid, 'logo'), bytes);
  assert.equal(brandingBytes('', 'signature'), null);
  for (const value of [...invalid, 'data:image/jpeg;base64,' + 'AAAA'.repeat(45000)]) {
    assert.throws(() => brandingBytes(value, 'logo'), error => error.status === 400);
  }
});

process.env.MONGO_URI = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017/invoiceflow_test';
process.env.JWT_SECRET = 'synthetic_branding_test_secret';
process.env.NODE_ENV = 'test';
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;
delete process.env.PAYMENT_FREELANCER_ID;
delete process.env.RAZORPAY_KEY_ID;
delete process.env.RAZORPAY_KEY_SECRET;

const { default: app } = await import('../src/app.js');
const { User } = await import('../src/models/user.model.js');
const { Client } = await import('../src/models/client.model.js');
const { Quote } = await import('../src/models/quote.model.js');
const { Invoice } = await import('../src/models/invoice.model.js');
const { LedgerEntry } = await import('../src/models/ledger.model.js');
let owner, client, token;
const call = (method, path) => request(app)[method](path).set('Authorization', 'Bearer ' + token);
const input = () => ({
  clientId: client.id, items: [{ description: 'Synthetic branding test', quantity: 1, unitPrice: 10 }],
  validUntil: '2030-05-31', dueDate: '2030-06-01',
});

before(async () => {
  await mongoose.connect(process.env.MONGO_URI);
  await mongoose.connection.dropDatabase();
  owner = await User.create({ name: 'Synthetic owner', email: 'owner@example.invalid', passwordHash: 'synthetic', role: 'FREELANCER' });
  token = jwt.sign({ userId: owner.id, tokenVersion: 0 }, process.env.JWT_SECRET);
  client = await Client.create({ name: 'Synthetic client', email: 'client@example.invalid', freelancer: owner._id });
  await Promise.all([Invoice.init(), Quote.init()]);
});
after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('quote and invoice reject bad branding before saving and render valid logo and signature PDFs', async () => {
  for (const path of ['/api/quotes', '/api/invoices']) {
    for (const branding of [{ logo: invalid[0] }, { signature: invalid[1] }, { logo: invalid[3] }, { signature: invalid[4] }]) {
      await call('post', path).send({ ...input(), ...branding }).expect(400);
    }
  }
  assert.equal(await Quote.countDocuments(), 0);
  assert.equal(await Invoice.countDocuments(), 0);
  for (const [path, key] of [['/api/quotes', 'quote'], ['/api/invoices', 'invoice']]) {
    const result = await call('post', path).send({ ...input(), logo: valid, signature: valid }).expect(201);
    const id = result.body[key]._id;
    const pdf = await call('get', path + '/' + id + '/pdf').expect(200);
    assert.match(pdf.headers['content-type'], /application\/pdf/);
    assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');
    const model = key === 'quote' ? Quote : Invoice;
    await model.updateOne({ _id: id }, { $set: { signature: invalid[0] } }); // simulate legacy record
    const failed = await call('get', path + '/' + id + '/pdf').expect(422);
    assert.match(failed.headers['content-type'], /application\/json/);
    assert.ok(!failed.headers['content-disposition']);
    assert.match(failed.body.message, /Stored signature is invalid or unsupported/);
    if (key === 'invoice') {
      await call('put', path + '/' + id).send({ signature: '' }).expect(200);
      await call('get', path + '/' + id + '/pdf').expect(200);
    }
  }
  assert.equal(await LedgerEntry.countDocuments(), 0);
});
