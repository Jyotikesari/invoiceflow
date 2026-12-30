import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import express from 'express';
import { randomBytes } from 'node:crypto';
import { User } from '../src/models/user.model.js';
import { Expense } from '../src/models/expense.model.js';
import { Audit } from '../src/models/workspace.model.js';
import { errorMiddleware } from '../src/middleware/error.middleware.js';

Object.assign(process.env, { JWT_SECRET:'synthetic-recovery-privacy', NODE_ENV:'test', RATE_LIMIT_MAX:'1000', EMAIL_USER:'', EMAIL_PASS:'' });
const { default: app } = await import('../src/app.js');
let owner, unrelated, admin, client;
const makeAccount = async (name, role) => {
  const user = await User.create({ name, email:name + '@example.test', passwordHash:'synthetic-only', role });
  const token = jwt.sign({ userId:user.id, role, tokenVersion:0 }, process.env.JWT_SECRET);
  return { id:user._id, call:(method,path) => request(app)[method](path)
    .set('Authorization','Bearer ' + token).set('X-Currency','INR') };
};
before(async () => {
  // Generate a fresh database on the explicitly local test server. Never drop
  // the database name supplied in TEST_MONGO_URI.
  const uri = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017/invoiceflow_test';
  assert.match(uri, /^mongodb:\/\/(127\.0\.0\.1|localhost):[0-9]+\/[a-zA-Z0-9_-]+$/);
  const name = 'invoiceflow_privacy_test_' + randomBytes(8).toString('hex');
  await mongoose.connect(uri, { dbName:name });
  [owner, unrelated, admin, client] = await Promise.all([
    makeAccount('owner', 'FREELANCER'), makeAccount('unrelated', 'FREELANCER'),
    makeAccount('admin', 'ADMIN'), makeAccount('client', 'CLIENT'),
  ]);
});
after(async () => {
  // Audit writes run after the response; wait for outstanding writes before dropping DB.
  await new Promise(resolve => setTimeout(resolve, 100));
  if (mongoose.connection.readyState === 1 && /^invoiceflow_privacy_test_[a-f0-9]{16}$/.test(mongoose.connection.name)) {
    await mongoose.connection.dropDatabase();
  }
  await mongoose.disconnect();
});

test('invalid receipt payloads fail closed, valid download has privacy headers', async () => {
  const path = '/api/finance/expenses';
  const basic = { vendor:'Synthetic', category:'Test', date:new Date().toISOString().slice(0,10), amount:100 };
  const receipt = Buffer.from('%PDF-synthetic');
  const base64 = receipt.toString('base64');
  const attachment = { mime:'application/pdf', base64 };
  for (const invalid of [
    { ...attachment, base64:base64 + '!' },
    { ...attachment, base64:base64.slice(0,4) + ' ' + base64.slice(4) },
    { ...attachment, base64:base64.replace(/=+$/, '') },
    { ...attachment, mime:{ toString:'application/pdf' } },
    'invalid', [],
    { ...attachment, base64:Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(3*1024*1024)]).toString('base64') },
  ]) await owner.call('post', path).send({ ...basic, attachment: invalid }).expect(400);
  assert.equal(await Expense.countDocuments(),0);

  const created = await owner.call('post', path).send({ ...basic, attachment }).expect(201);
  const url = path + '/' + created.body.id;
  const downloaded = await owner.call('get', url + '/receipt').expect(200);
  assert.match(downloaded.headers['cache-control'], /no-store/);
  assert.equal(downloaded.headers['x-content-type-options'], 'nosniff');
  assert.match(downloaded.headers['content-disposition'], /^attachment;/);
  assert.equal(downloaded.headers['content-type'], 'application/pdf');
  assert.deepEqual(downloaded.body, receipt);
  await owner.call('put', url).send({ ...basic, attachment:{ ...attachment, base64: base64 + '!' } }).expect(400);
  assert.deepEqual((await owner.call('get', url + '/receipt').expect(200)).body, receipt);
  await unrelated.call('get', url + '/receipt').expect(404);
  await client.call('get', url + '/receipt').expect(403);
  // Simulate preexisting corrupt metadata; it must not be served as arbitrary HTML.
  await Expense.collection.updateOne({ _id:new mongoose.Types.ObjectId(created.body.id) }, { $set:{ mime:'text/html' } });
  await owner.call('get', url + '/receipt').expect(404);
  assert.equal((await owner.call('get', path)).body[0].receipt, undefined);
});

test('audit storage and existing admin display redact raw parameters and queries', async () => {
  await owner.call('delete', '/api/finance/expenses/private-path-token?key=private-query-token').expect(404);
  for (let i=0;i<50 && !(await Audit.exists({ actor:owner.id, method:'DELETE' }));i++) {
    await new Promise(resolve => setTimeout(resolve,10));
  }
  const saved = await Audit.findOne({ actor:owner.id, method:'DELETE' });
  assert.equal(saved.path, '/api/finance/expenses/:id');
  await Audit.create({ actor:owner.id, owner:owner.id, method:'POST',
    path:'/api/invoices/historical-private-id/send?secret=historical-secret',status:400 });
  await Audit.create({ actor:owner.id, owner:owner.id, method:'POST',
    path:'/api/unmatched/private-marker',status:400 });
  await owner.call('get','/api/workspace/audit').expect(403);
  const audit = await admin.call('get','/api/workspace/audit').expect(200);
  const paths = audit.body.events.map(e => e.path);
  assert.ok(paths.includes('/api/invoices/:id/send'));
  assert.ok(paths.includes('/api/[unmatched]'));
  const notifications = await admin.call('get','/api/workspace/notifications').expect(200);
  const display = JSON.stringify([audit.body, notifications.body]);
  for (const marker of ['private-path-token','private-query-token','historical-private-id','historical-secret','private-marker']) {
    assert.equal(display.includes(marker), false);
  }
});

test('invalid JSON and unexpected server failures omit raw private diagnostics', async t => {
  const log = t.mock.method(console,'error', () => {});
  const malformed = await owner.call('post', '/api/finance/expenses')
    .set('Content-Type','application/json').send('{"private-test-marker":').expect(400);
  assert.equal(malformed.body.message, 'Malformed JSON request');
  const invalidField = await owner.call('post', '/api/finance/expenses').send({
    vendor: { marker: 'synthetic-private-field-marker' }, category: 'Test',
    date: '2026-01-01', amount: 100,
  }).expect(400);
  assert.deepEqual(invalidField.body.errors, ['Invalid value for vendor']);
  assert.equal(JSON.stringify(invalidField.body).includes('synthetic-private-field-marker'), false);
  const isolated = express();
  isolated.get('/error', () => { throw new Error('private-server-marker'); });
  isolated.use(errorMiddleware);
  const failed = await request(isolated).get('/error').expect(500);
  assert.equal(failed.body.message,'Internal server error');
  assert.equal(JSON.stringify(log.mock.calls).includes('private-test-marker'),false);
  assert.equal(JSON.stringify(log.mock.calls).includes('private-server-marker'),false);
});
