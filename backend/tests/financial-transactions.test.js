import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHmac, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import request from 'supertest';

const uri = process.env.TEST_TRANSACTION_MONGO_URI;
const standaloneUri = process.env.TEST_TRANSACTION_STANDALONE_URI;
// These tests recreate their test database. Never accept credentials, a remote
// host, a different database name or an arbitrary URI from a developer shell.
const isTestUri = value => /^mongodb:\/\/127\.0\.0\.1:\d{1,5}\/invoiceflow_finance_transaction_test(?:\?replicaSet=[\w-]+)?$/.test(value);
if (uri && !isTestUri(uri)) throw new Error('TEST_TRANSACTION_MONGO_URI must name the isolated loopback finance transaction test database');
if (standaloneUri && !isTestUri(standaloneUri)) throw new Error('TEST_TRANSACTION_STANDALONE_URI must name the isolated loopback finance transaction test database');

describe('Replica-set financial durability across app processes', { skip: !uri && 'Set TEST_TRANSACTION_MONGO_URI to an isolated loopback replica-set test database' }, () => {
  const children = [];
  const secret = 'synthetic-financial-test-jwt';
  const webhookSecret = 'synthetic-financial-webhook-only';
  const keyId = 'synthetic-key';
  let User, Client, Invoice, Payment, LedgerEntry, Counter, Order, app, reconcileInvoice, owner, client, otherOwner;
  let first, second;
  const token = user => jwt.sign({ userId: user.id, role: 'FREELANCER', tokenVersion: 0 }, secret);
  const ownerToken = () => token(owner);
  const workerEnv = extra => ({ PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: 'test',
    MONGO_URI: uri, FINANCIAL_WRITE_MODE: 'transactional', JWT_SECRET: secret,
    CORS_ORIGIN: 'http://127.0.0.1:5173', RATE_LIMIT_MAX: '1000', EMAIL_USER: '', EMAIL_PASS: '',
    PAYMENT_FREELANCER_ID: owner.id, RAZORPAY_KEY_ID: keyId,
    RAZORPAY_KEY_SECRET: 'synthetic-key-no-network', RAZORPAY_WEBHOOK_SECRET: webhookSecret, ...extra });
  async function startWorker() {
    const child = fork(new URL('./fixtures/financial-server.mjs', import.meta.url), [],
      { env: workerEnv({}), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    children.push(child);
    let timer;
    let result;
    try {
      result = await Promise.race([once(child, 'message').then(([value]) => value),
        once(child, 'exit').then(([code]) => { throw new Error('Worker exited before startup: ' + code); }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Worker startup timeout')), 12000); })]);
    } finally { clearTimeout(timer); }
    return { child, base: `http://127.0.0.1:${result.port}` };
  }
  async function call(worker, path, body = {}, user = owner) {
    const response = await fetch(worker.base + '/api' + path, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: 'token=' + token(user) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    return { status: response.status, body: await response.json() };
  }
  const pay = (worker, invoice, idempotencyKey, amount) => call(worker, `/invoices/${invoice.id}/payments`, { amount, method: 'CASH', idempotencyKey });
  const send = (worker, invoice) => call(worker, `/invoices/${invoice.id}/send`);
  const reverse = (worker, payment) => call(worker, `/invoices/payments/${payment._id}/reverse`);
  async function draft() {
    const result = await call(first, '/invoices', { clientId: client.id,
      items: [{ description: 'Synthetic fixture', quantity: 1, unitPrice: 10 }], dueDate: '2027-12-31' });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    return { id: result.body.invoice._id };
  }
  async function state(invoice) {
    const row = await Invoice.findById(invoice.id);
    const payments = await Payment.find({ invoice: row._id });
    const entries = await LedgerEntry.find({ invoice: row._id });
    const result = reconcileInvoice(row, payments, entries);
    return { row, payments, entries, ...result };
  }
  async function valid(invoice, expectedStatus, balance) {
    const result = await state(invoice);
    assert.deepEqual(result.issues, []);
    assert.equal(result.row.status, expectedStatus);
    assert.equal(result.balance, BigInt(balance));
    return result;
  }
  function localPost(path, body = {}) { return request(app).post('/api' + path).set('Cookie', 'token=' + ownerToken()).send(body); }
  async function event(worker, order, paymentId) {
    const payload = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: {
      id: paymentId, order_id: order.id, status: 'captured', currency: 'INR', amount: order.amount,
    } } } });
    const response = await fetch(worker.base + '/api/razorpay/webhook', { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': createHmac('sha256', webhookSecret).update(payload).digest('hex') },
      body: payload, signal: AbortSignal.timeout(20000) });
    return response.status;
  }

  before(async () => {
    assert.ok(uri);
    const connection = await mongoose.connect(uri, { appName: 'invoiceflow-finance-test-parent', monitorCommands: true, autoIndex: false, autoCreate: false });
    const hello = await connection.connection.db.admin().command({ hello: 1 });
    assert.ok(hello.setName, 'Test database must be a replica set before dropping the disposable database');
    await mongoose.connection.dropDatabase();
    Object.assign(process.env, { NODE_ENV: 'test', FINANCIAL_WRITE_MODE: 'transactional', JWT_SECRET: secret,
      RATE_LIMIT_MAX: '1000', EMAIL_USER: '', EMAIL_PASS: '', RAZORPAY_KEY_ID: keyId,
      RAZORPAY_KEY_SECRET: 'synthetic-key-no-network', RAZORPAY_WEBHOOK_SECRET: webhookSecret });
    ({ User } = await import('../src/models/user.model.js'));
    ({ Client } = await import('../src/models/client.model.js'));
    ({ Invoice } = await import('../src/models/invoice.model.js'));
    ({ Payment } = await import('../src/models/payment.model.js'));
    ({ LedgerEntry } = await import('../src/models/ledger.model.js'));
    ({ Counter } = await import('../src/models/counter.model.js'));
    ({ reconcileInvoice } = await import('../src/utils/reconciliation.js'));
    ({ default: app } = await import('../src/app.js'));
    Order = mongoose.model('CheckoutOrder');
    // Explicit synthetic schema initialization. The workers (and the real
    // production entry point) run without automatic creation or indexing.
    for (const model of Object.values(mongoose.models)) {
      await model.createCollection();
      await model.createIndexes();
    }
    owner = await User.create({ name: 'Synthetic Owner', email: 'owner@example.test', passwordHash: 'test', role: 'FREELANCER' });
    otherOwner = await User.create({ name: 'Synthetic Other', email: 'other@example.test', passwordHash: 'test', role: 'FREELANCER' });
    client = await Client.create({ freelancer: owner.id, name: 'Synthetic Client', email: 'client@example.test' });
    process.env.PAYMENT_FREELANCER_ID = owner.id;
    first = await startWorker(); second = await startWorker();
  });
  after(async () => {
    for (const child of children) {
      if (child.exitCode == null && child.signalCode == null) {
        const done = once(child, 'exit'); child.send({ close: true });
        const timer = setTimeout(() => child.kill('SIGTERM'), 3000);
        await done; clearTimeout(timer);
      }
    }
    if (mongoose.connection.readyState === 1) {
      const hello = await mongoose.connection.db.admin().command({ hello: 1 });
      if (hello.setName && mongoose.connection.name === 'invoiceflow_finance_transaction_test') await mongoose.connection.dropDatabase();
      await mongoose.disconnect();
    }
  });

  it('allocates distinct draft invoice numbers when the first counter is contested', async () => {
    const data = { clientId: client.id, items: [{ description: 'Concurrent synthetic draft', quantity: 1, unitPrice: 10 }], dueDate: '2027-12-31' };
    const pair = await Promise.all([call(first, '/invoices', data), call(second, '/invoices', data)]);
    for (const item of pair) assert.equal(item.status, 201, JSON.stringify(item.body));
    assert.equal(new Set(pair.map(item => item.body.invoice.number)).size, 2);
    assert.equal((await Counter.findOne({ freelancer: owner.id })).seq, 2);
  });

  it('serializes simultaneous send and tenant-scopes the fenced invoice', async () => {
    const invoice = await draft();
    assert.equal((await call(second, `/invoices/${invoice.id}/send`, {}, otherOwner)).status, 404);
    const outcomes = await Promise.all([send(first, invoice), send(second, invoice)]);
    assert.deepEqual(outcomes.map(x => x.status).sort(), [200, 409]);
    const result = await valid(invoice, 'SENT', 1000);
    assert.equal(result.entries.length, 1);
  });

  it('serializes distinct partial payments and overpayment even when status does not change', async () => {
    const invoice = await draft(); assert.equal((await send(first, invoice)).status, 200);
    // Start already PARTIALLY_PAID so both concurrent transactions would otherwise
    // save an unchanged status and could write skew on the ledger balance.
    assert.equal((await pay(first, invoice, 'partial-first', 100)).status, 200);
    const paired = await Promise.all([pay(first, invoice, 'partial-second', 200), pay(second, invoice, 'partial-third', 200)]);
    assert.deepEqual(paired.map(x => x.status), [200, 200]);
    await valid(invoice, 'PARTIALLY_PAID', 500);
    const contested = await Promise.all([pay(first, invoice, 'over-a', 300), pay(second, invoice, 'over-b', 300)]);
    assert.deepEqual(contested.map(x => x.status).sort(), [200, 400]);
    const result = await valid(invoice, 'PARTIALLY_PAID', 200);
    assert.equal(result.payments.length, 4);
  });

  it('records one payment for a shared idempotency key and one reversal across processes', async () => {
    const invoice = await draft(); await send(first, invoice);
    const results = await Promise.all([pay(first, invoice, 'replay', 1000), pay(second, invoice, 'replay', 1000)]);
    assert.deepEqual(results.map(x => x.status), [200, 200]);
    assert.equal(results[0].body.payment._id, results[1].body.payment._id);
    const result = await valid(invoice, 'PAID', 0); assert.equal(result.payments.length, 1);
    const reversals = await Promise.all([reverse(first, results[0].body.payment), reverse(second, results[0].body.payment)]);
    assert.deepEqual(reversals.map(x => x.status).sort(), [200, 404]);
    const reversed = await valid(invoice, 'SENT', 1000);
    assert.equal(reversed.entries.filter(entry => entry.type === 'REVERSAL').length, 1);
  });

  it('makes a competing void and payment mutually exclusive', async () => {
    const invoice = await draft(); await send(first, invoice);
    const [voided, paid] = await Promise.all([call(first, `/invoices/${invoice.id}/void`), pay(second, invoice, 'void-race', 100)]);
    assert.equal([voided, paid].filter(x => x.status === 200).length, 1);
    await valid(invoice, voided.status === 200 ? 'VOID' : 'PARTIALLY_PAID', voided.status === 200 ? 0 : 900);
  });

  it('rejects a shared payment key across different invoices without a second credit', async () => {
    const a = await draft(), b = await draft(); await send(first, a); await send(first, b);
    const responses = await Promise.all([pay(first, a, 'global-duplicate', 100), pay(second, b, 'global-duplicate', 100)]);
    assert.deepEqual(responses.map(x => x.status).sort(), [200, 409]);
    await valid(a, responses[0].status === 200 ? 'PARTIALLY_PAID' : 'SENT', responses[0].status === 200 ? 900 : 1000);
    await valid(b, responses[1].status === 200 ? 'PARTIALLY_PAID' : 'SENT', responses[1].status === 200 ? 900 : 1000);
  });

  it('rolls back a failed send and retries successfully without a duplicate charge', async context => {
    const invoice = await draft();
    const revision = (await Invoice.findById(invoice.id)).__v;
    const original = LedgerEntry.prototype.save;
    const failing = context.mock.method(LedgerEntry.prototype, 'save', function () {
      if (this.type === 'CHARGE') throw new Error('Synthetic ledger write failure');
      return original.apply(this, arguments);
    });
    await localPost(`/invoices/${invoice.id}/send`).expect(500);
    failing.mock.restore();
    // Both invoice state and ledger insertion must roll back, including version fence.
    const clean = await valid(invoice, 'DRAFT', 0); assert.equal(clean.entries.length, 0);
    assert.equal(clean.row.__v, revision);
    assert.equal((await send(second, invoice)).status, 200);
    await valid(invoice, 'SENT', 1000);
  });

  it('rolls back payment when credit fails and retries a transient transaction once', async context => {
    const invoice = await draft(); await send(first, invoice);
    const original = LedgerEntry.prototype.save;
    const failing = context.mock.method(LedgerEntry.prototype, 'save', function () {
      if (this.type === 'PAYMENT') throw new Error('Synthetic credit failure');
      return original.apply(this, arguments);
    });
    await localPost(`/invoices/${invoice.id}/payments`, { amount: 100, method: 'CASH', idempotencyKey: 'rollback' }).expect(500);
    failing.mock.restore();
    const unchanged = await valid(invoice, 'SENT', 1000); assert.equal(unchanged.payments.length, 0);
    let attempts = 0;
    const transient = context.mock.method(LedgerEntry.prototype, 'save', function () {
      if (this.type === 'PAYMENT' && ++attempts === 1) {
        const error = new mongoose.mongo.MongoServerError({ message: 'Synthetic transient conflict', code: 112 });
        error.addErrorLabel('TransientTransactionError'); throw error;
      }
      return original.apply(this, arguments);
    });
    await localPost(`/invoices/${invoice.id}/payments`, { amount: 100, method: 'CASH', idempotencyKey: 'rollback' }).expect(200);
    transient.mock.restore();
    assert.equal(attempts, 2);
    const paid = await valid(invoice, 'PARTIALLY_PAID', 900); assert.equal(paid.payments.length, 1);
  });

  it('retries an ambiguous commit acknowledged with write concern error without recording twice',
     { skip: process.env.TEST_TRANSACTION_FAILPOINTS !== '1' }, async () => {
    const invoice = await draft(); await send(first, invoice);
    const admin = mongoose.connection.db.admin();
    const client = mongoose.connection.getClient();
    let commits = 0;
    const monitor = event => { if (event.commandName === 'commitTransaction') commits++; };
    client.on('commandStarted', monitor);
    try {
      // Only the parent app client on this explicitly disposable test replica
      // receives the simulated ambiguous response. The write can have committed.
      await admin.command({ configureFailPoint: 'failCommand', mode: { times: 1 }, data: {
        failCommands: ['commitTransaction'], appName: 'invoiceflow-finance-test-parent',
        writeConcernError: { code: 64, errmsg: 'Synthetic ambiguous commit acknowledgment' },
        errorLabels: ['UnknownTransactionCommitResult'],
      } });
      await localPost(`/invoices/${invoice.id}/payments`, { amount: 500, method: 'CASH', idempotencyKey: 'ambiguous-commit' }).expect(200);
    } finally {
      client.off('commandStarted', monitor);
      await admin.command({ configureFailPoint: 'failCommand', mode: 'off' });
    }
    assert.ok(commits >= 2, 'Driver must retry the commit after the ambiguous acknowledgment');
    const result = await valid(invoice, 'PARTIALLY_PAID', 500);
    assert.equal(result.payments.length, 1);
    const replay = await pay(second, invoice, 'ambiguous-commit', 500);
    assert.equal(replay.status, 200);
    assert.equal(replay.body.payment._id, result.payments[0].id);
    await valid(invoice, 'PARTIALLY_PAID', 500);
  });

  it('settles duplicate signed gateway webhooks exactly once without a real gateway call', async () => {
    const invoice = await draft(); await send(first, invoice);
    const order = await Order.create({ _id: 'order_synthetic', invoice: invoice.id, amount: 1000, key: keyId, settled: false });
    assert.deepEqual(await Promise.all([event(first, order, 'pay_synthetic'), event(second, order, 'pay_synthetic')]), [200, 200]);
    const result = await valid(invoice, 'PAID', 0);
    assert.equal(result.payments.length, 1);
    assert.equal((await Order.findById(order.id)).settled, true);
  });

  it('rolls back gateway payment if its checkout-order update fails, then settles on retry', async context => {
    const invoice = await draft(); await send(first, invoice);
    const order = await Order.create({ _id: 'order_rollback', invoice: invoice.id, amount: 1000, key: keyId, settled: false });
    const mock = context.mock.method(Order, 'updateOne', async () => { throw new Error('Synthetic order settlement failure'); });
    const payload = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: {
      id: 'pay_rollback', order_id: order.id, status: 'captured', currency: 'INR', amount: 1000,
    } } } });
    await request(app).post('/api/razorpay/webhook').set('Content-Type', 'application/json')
      .set('x-razorpay-signature', createHmac('sha256', webhookSecret).update(payload).digest('hex')).send(payload).expect(500);
    mock.mock.restore();
    const before = await valid(invoice, 'SENT', 1000);
    assert.equal(before.payments.length, 0);
    assert.equal((await Order.findById(order.id)).settled, false);
    assert.equal(await event(second, order, 'pay_rollback'), 200);
    await valid(invoice, 'PAID', 0);
    assert.equal((await Order.findById(order.id)).settled, true);
  });

  it('creates one draft occurrence when two independent schedulers catch the same due period', async () => {
    const result = await call(first, '/invoices', { clientId: client.id, frequency: 'monthly',
      items: [{ description: 'Synthetic monthly service', quantity: 1, unitPrice: 10 }], dueDate: '2027-12-31' });
    assert.equal(result.status, 201);
    const invoice = { id: result.body.invoice._id };
    await send(first, invoice);
    const source = await Invoice.findById(invoice.id);
    const due = source.nextRun.toISOString();
    const occurrence = `${invoice.id}:${due}`;
    async function tick(worker) {
      const completed = once(worker.child, 'message'); worker.child.send({ schedule: due });
      const [value] = await completed; assert.equal(value.scheduleDone, true, JSON.stringify(value));
    }
    await Promise.all([tick(first), tick(second)]);
    const children = await Invoice.find({ occurrence }); assert.equal(children.length, 1);
    assert.equal(children[0].status, 'DRAFT');
    assert.ok((await Invoice.findById(invoice.id)).nextRun > source.nextRun);
    await valid(invoice, 'SENT', 1000);
  });

  it('rejects already-inconsistent records without adding ledger entries or reporting a false replay', async () => {
    const invoice = await draft(); await send(first, invoice);
    await Payment.create({ invoice: invoice.id, recordedBy: owner.id, amount: 100, method: 'CASH', idempotencyKey: 'orphan-fixture' });
    const before = await state(invoice);
    assert.ok(before.issues.includes('payment_entry_count'));
    for (const key of ['orphan-fixture', 'new-key']) assert.equal((await pay(second, invoice, key, 100)).status, 409);
    const after = await state(invoice);
    assert.deepEqual(after.issues, before.issues);
    assert.equal(after.payments.length, 1); assert.equal(after.entries.length, 1);
  });

  it('requires explicit empty-replica schema preparation and never silently adds a missing index', async () => {
    const name = 'invoiceflow_schema_test_' + randomBytes(5).toString('hex');
    const targetUri = uri.replace('/invoiceflow_finance_transaction_test', '/' + name);
    const db = mongoose.connection.getClient().db(name);
    const common = workerEnv({ MONGO_URI: targetUri, NODE_ENV: 'production', PORT: '37105', INVOICEFLOW_SCHEMA_INIT_URI: targetUri });
    const server = new URL('../server.js', import.meta.url).pathname;
    const initializer = new URL('../scripts/init-transaction-schema.js', import.meta.url).pathname;
    const run = async (script, args = []) => {
      const child = spawn(process.execPath, [script, ...args], { env: common, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      child.stdout.on('data', value => { output += value.toString(); });
      child.stderr.on('data', value => { output += value.toString(); });
      const timer = setTimeout(() => child.kill('SIGTERM'), 12000);
      const [code] = await once(child, 'exit'); clearTimeout(timer);
      return { code, output };
    };
    const names = async () => (await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name).sort();
    try {
      assert.deepEqual(await names(), []);
      const unprepared = await run(server);
      assert.equal(unprepared.code, 1, unprepared.output);
      assert.match(unprepared.output, /collection is missing/);
      assert.deepEqual(await names(), [], 'server startup must not create empty collections or indexes');
      const mismatched = await run(initializer, ['--database', name + '_wrong', '--apply']);
      assert.equal(mismatched.code, 1); assert.match(mismatched.output, /URI database must exactly match/);
      assert.deepEqual(await names(), []);
      const prepared = await run(initializer, ['--database', name, '--apply']);
      assert.equal(prepared.code, 0, prepared.output); assert.match(prepared.output, /schema initialized and verified/);
      const preparedNames = await names();
      assert.ok(preparedNames.includes('payments') && preparedNames.includes('users') && preparedNames.includes('quotes'));
      const indexes = await db.collection('payments').indexes();
      const paymentKey = indexes.find(index => index.key.idempotencyKey === 1 && index.unique);
      assert.ok(paymentKey?.sparse);
      // A separate process connects with both auto options disabled and starts
      // the actual app only after successfully reading the prepared schema.
      const readiness = fork(new URL('./fixtures/financial-server.mjs', import.meta.url), [], {
        env: workerEnv({ MONGO_URI: targetUri }), stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });
      children.push(readiness);
      let readinessTimer;
      const result = await Promise.race([once(readiness, 'message').then(([value]) => value),
        once(readiness, 'exit').then(([code]) => { throw new Error('Prepared database failed startup: ' + code); }),
        new Promise((_, reject) => { readinessTimer = setTimeout(() => reject(new Error('Prepared database startup timeout')), 10000); })]).finally(() => clearTimeout(readinessTimer));
      assert.equal((await fetch(`http://127.0.0.1:${result.port}/health`)).status, 200);
      const closed = once(readiness, 'exit'); readiness.send({ close: true }); await closed;
      // Remove only the required index in this generated disposable test DB.
      await db.collection('payments').dropIndex(paymentKey.name);
      const incomplete = await run(server);
      assert.equal(incomplete.code, 1, incomplete.output); assert.match(incomplete.output, /Required unique Payment index is missing or incompatible/);
      const nonempty = await run(initializer, ['--database', name, '--apply']);
      assert.equal(nonempty.code, 1, nonempty.output); assert.match(nonempty.output, /target already contains collections/);
      assert.deepEqual(await names(), preparedNames);
      assert.equal((await db.collection('payments').indexes()).some(index => index.name === paymentKey.name), false,
        'neither startup nor empty-only initializer may recreate a missing index in an existing database');
    } finally { await db.dropDatabase(); }
  });

  it('refuses to start transactional mode on a standalone MongoDB', { skip: !standaloneUri }, async () => {
    const child = spawn(process.execPath, [new URL('../server.js', import.meta.url).pathname], {
      env: workerEnv({ MONGO_URI: standaloneUri, NODE_ENV: 'production', PORT: '37105' }), stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = ''; child.stderr.on('data', value => { output += value.toString(); });
    const timer = setTimeout(() => child.kill('SIGTERM'), 7000);
    const [code] = await once(child, 'exit'); clearTimeout(timer);
    assert.equal(code, 1, output); assert.match(output, /require a MongoDB replica set/);
  });
});
