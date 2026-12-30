import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, chmod, symlink, link, unlink, rename, rm, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import mongoose from 'mongoose';

// Explicitly opt in to a disposable, local-only MongoDB instance. Never use
// MONGO_URI or the application's database; generate fresh unique database names.
const testUri = process.env.INVOICEFLOW_RECOVERY_TEST_URI;
test('recovery CLI: real Mongo tools, private backup, new-database restore, fail-closed checks', {
  skip: !testUri && 'Set INVOICEFLOW_RECOVERY_TEST_URI for an isolated MongoDB with Database Tools on PATH',
  timeout: 120000,
}, async () => {
  const match = testUri.match(/^mongodb:\/\/127\.0\.0\.1:([0-9]{4,5})\/invoiceflow_recovery_test$/);
  assert.ok(match, 'Recovery test requires an explicit loopback port and invoiceflow_recovery_test sentinel database.');
  const suffix = randomBytes(4).toString('hex');
  const source = 'invoiceflow_restore_src_' + suffix;
  const target = 'invoiceflow_restore_copy_' + suffix;
  const occupied = 'invoiceflow_restore_occupied_' + suffix;
  const toolFailed = 'invoiceflow_restore_failed_' + suffix;
  const mismatch = 'invoiceflow_restore_mismatch_' + suffix;
  const typedMismatch = 'invoiceflow_restore_typed_' + suffix;
  const dbNames = [source,target,occupied,toolFailed,mismatch,typedMismatch];
  const uri = db => 'mongodb://127.0.0.1:' + match[1] + '/' + db;
  const client = new mongoose.mongo.MongoClient(uri(source), { serverSelectionTimeoutMS: 5000 });
  const root = await mkdtemp(join(tmpdir(), 'invoiceflow-recovery-test-'));
  const folder = join(root, 'backup');
  const archivePath = join(folder, 'data.archive.gz');
  const manifestPath = join(folder, 'manifest.json');
  const command = (args, database, success = true) => {
    const env = { ...process.env, TMPDIR: root };
    delete env.MONGO_URI;
    delete env.INVOICEFLOW_RECOVERY_URI;
    if (database) env.INVOICEFLOW_RECOVERY_URI = uri(database);
    const result = spawnSync(process.execPath, ['scripts/recovery.js', ...args], {
      cwd: new URL('../', import.meta.url), env, encoding: 'utf8', timeout: 30000,
    });
    assert.equal(result.status, success ? 0 : 1, result.stdout + '\n' + result.stderr);
    assert.equal((result.stdout + result.stderr).includes('mongodb://'), false, 'no credentials or connection strings printed');
    return result.stdout + result.stderr;
  };
  const backup = directory => ['backup', '--database', source, '--directory', directory, '--quiescent'];
  const verify = directory => ['verify', '--directory', directory];
  const restore = (name, apply = true) => ['restore', '--database', name, '--directory', folder, ...(apply ? ['--apply','--quiescent'] : [])];
  const names = await client.connect().then(() => client.db('admin').admin().listDatabases({ nameOnly: true }));
  assert.ok(dbNames.every(name => !names.databases.some(db => db.name === name)));
  const db = client.db(source);
  try {
    const owner = new mongoose.Types.ObjectId();
    const buyer = new mongoose.Types.ObjectId();
    const invoice = new mongoose.Types.ObjectId();
    const voidInvoice = new mongoose.Types.ObjectId();
    const payment = new mongoose.Types.ObjectId();
    const reversal = new mongoose.Types.ObjectId();
    const charge = new mongoose.Types.ObjectId();
    const receipt = Buffer.from('%PDF-synthetic');
    await db.collection('users').insertOne({ _id: owner, email:'synthetic@example.test', passwordHash:'synthetic-only' });
    await db.collection('users').createIndex({ email: 1 }, { unique:true });
    await db.collection('clients').insertOne({ _id: buyer, freelancer: owner });
    await db.collection('invoices').insertMany([
      { _id:invoice, freelancer:owner, client:buyer, total:1000, status:'PARTIALLY_PAID', currency:'EUR', issueDate:new Date('2026-01-01') },
      { _id:voidInvoice, freelancer:owner, client:buyer, total:100, status:'VOID', currency:'INR' },
    ]);
    await db.collection('invoices').createIndex({ freelancer:1, status:1 });
    await db.collection('payments').insertOne({ _id:payment, invoice, recordedBy:owner, amount:400, status:'COMPLETED', idempotencyKey:'fixture' });
    await db.collection('payments').createIndex({ idempotencyKey:1 }, { unique:true, sparse:true });
    const entry = { invoice, freelancer:owner, client:buyer };
    await db.collection('ledgerentries').insertMany([
      { ...entry, type:'CHARGE', direction:'DEBIT', amount:1000 },
      { ...entry, type:'PAYMENT', direction:'CREDIT', amount:400, payment },
      { ...entry, _id:charge, invoice:voidInvoice, type:'CHARGE', direction:'DEBIT', amount:100 },
      { ...entry, _id:reversal, invoice:voidInvoice, type:'REVERSAL', direction:'CREDIT', amount:100, reverses:charge },
    ]);
    await db.collection('expenses').insertOne({ freelancer:owner, amount:350, currency:'EUR', receipt, mime:'application/pdf' });
    await db.createCollection('emptycollection');

    assert.match(command(backup(folder), undefined, false), /INVOICEFLOW_RECOVERY_URI/);
    assert.match(command(backup(folder), target, false), /must match/);
    command(['backup','--database',source,'--directory',folder], source, false);
    command(['reconcile','--database','admin','--quiescent'], 'admin', false);
    assert.match(command(backup(folder), source), /Verified backup created/);
    const mode = async path => (await stat(path)).mode & 0o777;
    assert.equal(await mode(folder), 0o700);
    assert.equal(await mode(archivePath), 0o600);
    assert.equal(await mode(manifestPath), 0o600);
    assert.equal((await db.collection('invoices').countDocuments()), 2);
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
    assert.equal(manifest.reconciliation.issueCount, 0);
    const archive = await readFile(archivePath);
    assert.match(command(verify(folder)), /verified offline/i);
    command(backup(folder), source, false); // Cannot replace an existing archive directory.
    assert.deepEqual(await readFile(archivePath), archive);

    // A dry run requires no URI and cannot reach a database.
    assert.match(command(restore(target, false)), /no database connection or writes/);
    assert.deepEqual(await client.db(target).listCollections().toArray(), []);
    command(restore(source), source, false);
    await client.db(occupied).createCollection('empty'); // Even an empty existing collection forbids restore.
    assert.match(command(restore(occupied), occupied, false), /already contains collections/);
    assert.equal((await client.db(occupied).listCollections().toArray()).length, 1);
    command(restore(target), source, false); // URI and target differ.

    // Permissions, symlink, hardlink and checksum corruption must fail closed.
    await chmod(archivePath, 0o644);
    command(verify(folder), undefined, false);
    await chmod(archivePath, 0o600);
    await chmod(folder, 0o755);
    command(verify(folder), undefined, false);
    await chmod(folder, 0o700);
    const alias = join(root, 'symlink');
    await symlink(folder, alias);
    command(verify(alias), undefined, false);
    await unlink(alias);
    await link(archivePath, alias);
    command(verify(folder), undefined, false);
    await unlink(alias);
    const moved = join(folder, 'moved');
    await rename(archivePath, moved);
    await symlink(moved, archivePath);
    command(verify(folder), undefined, false);
    await unlink(archivePath);
    await rename(moved, archivePath);
    await writeFile(archivePath, Buffer.concat([archive, Buffer.from('tampering')]));
    assert.match(command(verify(folder), undefined, false), /checksum or length mismatch/);
    command(restore(target), target, false);
    assert.deepEqual(await client.db(target).listCollections().toArray(), []);
    await writeFile(archivePath, archive);

    const badManifest = { ...manifest, database:'../admin' };
    await writeFile(manifestPath, JSON.stringify(badManifest));
    command(verify(folder), undefined, false);
    await writeFile(manifestPath, JSON.stringify({ ...manifest, mongoMajor:manifest.mongoMajor+1 }));
    assert.match(command(restore(target), target, false), /major version differs/);
    assert.deepEqual(await client.db(target).listCollections().toArray(), []);
    await writeFile(manifestPath, JSON.stringify(manifest));

    // A forged metadata fingerprint can pass offline verification, but a real
    // restore must not report success. Never automatically delete the target.
    const forged = structuredClone(manifest);
    forged.collections[0].sha256 = '0'.repeat(64);
    await writeFile(manifestPath, JSON.stringify(forged));
    command(verify(folder));
    assert.match(command(restore(mismatch), mismatch, false), /Restored data or indexes differ/);
    assert.ok((await client.db(mismatch).listCollections().toArray()).length > 0);
    await writeFile(manifestPath, JSON.stringify(manifest));

    assert.match(command(restore(target), target), /Restore and reconciliation verified/);
    // Native BSON data, dates, receipts, collection counts and exact index definitions
    // are independently checked in addition to the CLI's full document hashes.
    const restored = client.db(target);
    assert.equal(await restored.collection('invoices').countDocuments(), 2);
    assert.equal(await restored.collection('payments').countDocuments(), 1);
    assert.equal(await restored.collection('ledgerentries').countDocuments(), 4);
    assert.deepEqual((await restored.collection('invoices').findOne({ _id:invoice })).issueDate, new Date('2026-01-01'));
    assert.deepEqual((await restored.collection('expenses').findOne()).receipt.buffer, receipt);
    assert.deepEqual(await restored.collection('invoices').listIndexes().toArray(), await db.collection('invoices').listIndexes().toArray());
    assert.equal((await restored.collection('ledgerentries').find({ invoice }).toArray())
      .reduce((sum, row) => sum + (row.direction === 'DEBIT' ? row.amount : -row.amount),0),600);
    assert.equal((await restored.collection('ledgerentries').find({ invoice:voidInvoice }).toArray())
      .reduce((sum, row) => sum + (row.direction === 'DEBIT' ? row.amount : -row.amount),0),0);
    assert.match(command(['reconcile', '--database', target, '--quiescent'], target), /"issueCount": 0/);
    assert.match(command(restore(target), target, false), /already contains collections/);

    // A failed external tool must remove sensitive temporary config/staging files.
    const bin = join(root, 'bin');
    await mkdir(bin, { mode:0o700 });
    const failExecutable = join(bin, 'mongodump');
    const script = '#!/bin/sh\necho synthetic-private-diagnostic >&2\nexit 2\n';
    await writeFile(failExecutable, script, { mode:0o700 });
    await writeFile(join(bin, 'mongorestore'), script, { mode:0o700 });
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = bin + ':' + oldPath;
      assert.doesNotMatch(command(backup(join(root,'partial')), source, false), /synthetic-private-diagnostic/);
      command(verify(join(root,'partial')), undefined, false);
      assert.doesNotMatch(command(restore(toolFailed), toolFailed, false), /synthetic-private-diagnostic/);
      assert.deepEqual(await client.db(toolFailed).listCollections().toArray(), []);
    } finally { process.env.PATH = oldPath; }
    assert.equal((await readdir(root)).some(name => name.startsWith('invoiceflow-recovery-') || name.startsWith('invoiceflow-restore-')), false);

    // Visually identical strings and ObjectIds are different MongoDB values:
    // a scoped query cannot see the invalid string reference.
    await db.collection('clients').updateOne({ _id:buyer }, { $set:{ freelancer:owner.toString() } });
    assert.equal(await db.collection('clients').countDocuments({ freelancer:owner }),0);
    const typeError = command(['reconcile','--database',source,'--quiescent'],source,false);
    assert.match(typeError, /client_reference_type/);
    assert.doesNotMatch(typeError, new RegExp(owner.toString()));
    command(backup(join(root,'invalid-reference')),source,false);

    // Cover every raw core identity/reference group, including optional fields.
    await db.collection('users').insertOne({ _id:owner.toString() });
    await db.collection('clients').updateOne({ _id:buyer }, { $set:{ user:owner.toString() } });
    await db.collection('invoices').updateOne({ _id:invoice }, { $set:{ client:buyer.toString(), sourceQuote:invoice.toString() } });
    await db.collection('payments').updateOne({ _id:payment }, { $set:{ recordedBy:owner.toString() } });
    await db.collection('ledgerentries').updateOne({ _id:reversal }, { $set:{ reverses:charge.toString() } });
    const allTypes = command(['reconcile','--database',source,'--quiescent'],source,false);
    for (const category of ['user_reference_type','client_reference_type','invoice_reference_type','payment_reference_type','ledger_reference_type']) {
      assert.ok(allTypes.includes(category), category);
    }

    // An independently produced native archive can contain corrupt references.
    // Even if its checksum is correct, a restore rehearsal cannot certify it.
    const badArchivePath = join(root,'invalid-types.archive.gz');
    const native = spawnSync('mongodump',['--uri=' + uri(source),'--db=' + source,'--archive=' + badArchivePath,'--gzip'], {
      env:process.env, encoding:'utf8', timeout:30000,
    });
    assert.equal(native.status,0,'native synthetic archive creation failed');
    const badArchive = await readFile(badArchivePath);
    const forgedTypes = structuredClone(manifest);
    forgedTypes.archive = { bytes:badArchive.length, sha256:createHash('sha256').update(badArchive).digest('hex') };
    await writeFile(archivePath,badArchive);
    await writeFile(manifestPath,JSON.stringify(forgedTypes));
    command(verify(folder)); // Offline verification only checks shape and hashes.
    const badRestore = command(restore(typedMismatch),typedMismatch,false);
    assert.match(badRestore,/client_reference_type/);
    assert.match(badRestore,/Restored data or indexes differ/);
    assert.match(command(['reconcile','--database',typedMismatch,'--quiescent'],typedMismatch,false),/client_reference_type/);
    await writeFile(archivePath,archive);
    await writeFile(manifestPath,JSON.stringify(manifest));

    // Restore the disposable source, then check null/missing optional refs and
    // explicitly allowed invoice-less legacy ledger entries.
    await db.collection('users').deleteOne({ _id:owner.toString() });
    await db.collection('clients').updateOne({ _id:buyer }, { $set:{ freelancer:owner, user:null } });
    await db.collection('invoices').updateOne({ _id:invoice }, { $set:{ client:buyer, sourceQuote:null } });
    await db.collection('payments').updateOne({ _id:payment }, { $set:{ recordedBy:owner } });
    await db.collection('ledgerentries').updateOne({ _id:reversal }, { $set:{ reverses:charge } });
    const legacy = await db.collection('ledgerentries').insertOne({
      freelancer:owner, client:buyer, invoice:null, payment:null, reverses:null, amount:1, direction:'DEBIT', type:'CHARGE',
    });
    const legacyResult = command(['reconcile','--database',source,'--quiescent'],source);
    assert.match(legacyResult, /"issueCount": 0/);
    assert.match(legacyResult, /"legacyEntries": 1/);
    await db.collection('ledgerentries').updateOne({ _id:legacy.insertedId }, { $set:{ payment:payment.toString() } });
    assert.match(command(['reconcile','--database',source,'--quiescent'],source,false),/ledger_reference_type/);
    await db.collection('ledgerentries').deleteOne({ _id:legacy.insertedId });

    // Reconciliation detects financial drift without repairing or concealing it.
    await db.collection('payments').updateOne({ _id:payment }, { $set: { amount:401 } });
    assert.match(command(['reconcile','--database',source,'--quiescent'],source,false), /ledger_balance|payment_entry/);
    command(backup(join(root,'inconsistent')), source, false);
    assert.equal((await db.collection('payments').findOne({ _id:payment })).amount,401);
  } finally {
    for (const name of dbNames) await client.db(name).dropDatabase();
    await client.close();
    await rm(root, { recursive:true, force:true });
  }
});
