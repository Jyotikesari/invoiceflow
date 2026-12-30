import { constants, createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile, copyFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import mongoose from 'mongoose';
import { reconcileInvoice } from '../src/utils/reconciliation.js';

const { MongoClient, BSON } = mongoose.mongo;
const databasePattern = /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/;
const collectionPattern = /^[a-zA-Z][a-zA-Z0-9_-]{0,119}$/;
const hashPattern = /^[a-f0-9]{64}$/;
const archiveName = 'data.archive.gz';
const manifestName = 'manifest.json';
const format = 'invoiceflow-mongodb-v1';
const requiredCollections = ['users', 'clients', 'invoices', 'payments', 'ledgerentries'];

class RecoveryError extends Error {}
const reject = message => { throw new RecoveryError(message); };
const digest = value => createHash('sha256').update(value).digest('hex');
const encode = value => BSON.EJSON.stringify(value, { relaxed: false });
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const validHash = value => typeof value === 'string' && hashPattern.test(value);
const validName = name => typeof name === 'string' && databasePattern.test(name) &&
  !['admin', 'local', 'config', 'test'].includes(name.toLowerCase());

function ownerOnly(info, directory) {
  if (!(directory ? info.isDirectory() : info.isFile()) ||
      info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0 || (!directory && info.nlink !== 1)) {
    reject('Recovery files must be owned by you, private (0700 directory / 0600 file), and not linked.');
  }
}

async function privateDirectory(path) {
  const abs = resolve(path);
  if (await realpath(abs) !== abs) reject('Symlinked recovery directories are not supported.');
  ownerOnly(await lstat(abs), true);
  return abs;
}

async function privateFile(directory, name) {
  const path = join(directory, name);
  ownerOnly(await lstat(path), false);
  return path;
}

async function hashFile(path) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path, { flags: constants.O_RDONLY | constants.O_NOFOLLOW })) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { bytes, sha256: hash.digest('hex') };
}

function validateManifest(manifest) {
  if (!manifest || manifest.format !== format || !validName(manifest.database) ||
      !Number.isSafeInteger(manifest.mongoMajor) || manifest.mongoMajor < 1 ||
      !Array.isArray(manifest.collections) || manifest.collections.length === 0 ||
      !Number.isSafeInteger(manifest.archive?.bytes) || manifest.archive.bytes <= 0 ||
      !validHash(manifest.archive.sha256)) reject('Invalid or unsupported recovery manifest.');
  const names = new Set();
  let previous = '';
  for (const entry of manifest.collections) {
    if (!entry || typeof entry.name !== 'string' || !collectionPattern.test(entry.name) ||
        entry.name <= previous || names.has(entry.name) || !Number.isSafeInteger(entry.count) ||
        entry.count < 0 || !['sha256','indexesSha256','optionsSha256'].every(k => validHash(entry[k]))) {
      reject('Invalid collection metadata in recovery manifest.');
    }
    names.add(entry.name);
    previous = entry.name;
  }
  if (!requiredCollections.every(name => names.has(name))) reject('Manifest is missing InvoiceFlow core collections.');
  if (manifest.reconciliation?.issueCount !== 0 || !manifest.reconciliation?.issueCounts ||
      typeof manifest.reconciliation.issueCounts !== 'object' || Array.isArray(manifest.reconciliation.issueCounts) ||
      Object.keys(manifest.reconciliation.issueCounts).length !== 0 ||
      !Number.isSafeInteger(manifest.reconciliation?.legacyEntries) || manifest.reconciliation.legacyEntries < 0) {
    reject('Manifest does not describe a reconciled InvoiceFlow database.');
  }
}

async function loadBackup(folder) {
  const directory = await privateDirectory(folder);
  const manifestPath = await privateFile(directory, manifestName);
  if ((await stat(manifestPath)).size > 1024 * 1024) reject('Manifest is too large.');
  let manifest;
  try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); }
  catch { reject('Invalid recovery manifest JSON.'); }
  validateManifest(manifest);
  const archivePath = await privateFile(directory, archiveName);
  if (!equal(await hashFile(archivePath), manifest.archive)) reject('Archive checksum or length mismatch.');
  return { manifest, archivePath };
}

function options() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      database: { type: 'string' }, directory: { type: 'string' },
      quiescent: { type: 'boolean' }, apply: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log('node scripts/recovery.js backup --database NAME --directory NEW_DIR --quiescent\n' +
      'node scripts/recovery.js verify --directory EXISTING_DIR\n' +
      'node scripts/recovery.js restore --directory EXISTING_DIR --database NAME_restore_SUFFIX [--apply --quiescent]\n' +
      'node scripts/recovery.js reconcile --database NAME --quiescent\n' +
      'All database operations require INVOICEFLOW_RECOVERY_URI with matching explicit database path.');
    return null;
  }
  const [command] = positionals;
  if (positionals.length !== 1 || !['backup','verify','restore','reconcile'].includes(command)) reject('Choose backup, verify, restore or reconcile (see --help).');
  if (command !== 'verify' && !validName(values.database)) reject('Select an explicit non-system database with --database.');
  if (command !== 'reconcile' && !values.directory) reject('Select the backup directory explicitly.');
  if ((command === 'backup' || command === 'reconcile' || values.apply) && !values.quiescent) reject('Stop all writers and acknowledge with --quiescent.');
  if (command !== 'restore' && values.apply) reject('--apply is only for restore.');
  if (command === 'verify' && (values.database || values.quiescent)) reject('Verify is offline; provide only --directory.');
  if (command === 'reconcile' && values.directory) reject('Reconcile does not use a backup directory.');
  if (command === 'restore' && !/^[a-zA-Z][a-zA-Z0-9_-]*_restore_[a-zA-Z0-9_-]+$/.test(values.database)) reject('Restore only into a new database named NAME_restore_SUFFIX.');
  return { command, ...values };
}

// The database is required twice: the command selection and a matching URI path.
// No implicit localhost, no app .env, no fallback to the application's MONGO_URI.
async function connect(database) {
  const uri = process.env.INVOICEFLOW_RECOVERY_URI;
  if (!uri || !/^mongodb(?:\+srv)?:\/\/[^/]+\/[^?]+(?:\?.*)?$/.test(uri)) {
    reject('Set INVOICEFLOW_RECOVERY_URI with an explicit database path.');
  }
  const path = uri.match(/^mongodb(?:\+srv)?:\/\/[^/]+\/([^?]+)(?:\?.*)?$/)?.[1];
  if (path !== database) reject('URI database and --database must match exactly.');
  let client;
  try {
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000, readPreference: 'primary' });
    if (client.options.dbName !== database) reject('URI database does not match --database.');
    await client.connect();
    const db = client.db(database);
    await db.command({ ping: 1 });
    return { client, db, uri };
  } catch (err) {
    await client?.close();
    if (err instanceof RecoveryError) throw err;
    reject('Database connection failed. Check recovery credentials, network and database selection.');
  }
}

async function metadata(db) {
  const collections = await db.listCollections().toArray();
  if (!requiredCollections.every(name => collections.some(c => c.name === name))) reject('Selected database lacks InvoiceFlow core collections.');
  const result = [];
  for (const collection of collections.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (collection.type !== 'collection' || !collectionPattern.test(collection.name)) reject('Unsupported collection type or name; use native MongoDB backup tools.');
    const target = db.collection(collection.name);
    const hash = createHash('sha256');
    let count = 0;
    // Raw BSON and deterministic order keep ObjectIds, Dates, receipts and numeric types intact.
    for await (const raw of target.find({}, { raw: true, sort: { _id: 1 } })) {
      hash.update(raw);
      count++;
    }
    const indexes = await target.listIndexes().toArray();
    // Compare index definitions including key order, options, and uniqueness.
    indexes.sort((a,b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    result.push({ name: collection.name, count, sha256: hash.digest('hex'),
      indexesSha256: digest(encode(indexes)), optionsSha256: digest(encode(collection.options ?? {})) });
  }
  return result;
}

async function reconciliation(db) {
  const issueCounts = {};
  const flag = code => { issueCounts[code] = (issueCounts[code] ?? 0) + 1; };
  // Raw MongoDB documents can contain a string with the same spelling as an
  // ObjectId. MongoDB does not consider those values equal in scoped queries.
  // Reject incorrectly typed identities/references before normalizing valid
  // ObjectIds into map keys; otherwise a corrupt source can look reconciled.
  const objectId = value => value instanceof BSON.ObjectId;
  const validRefs = (row, required, optional = []) =>
    required.every(key => objectId(row[key])) &&
    optional.every(key => row[key] == null || objectId(row[key]));
  const users = new Set();
  for await (const user of db.collection('users').find({}, { projection: { _id: 1 } })) {
    if (!validRefs(user, ['_id'])) { flag('user_reference_type'); continue; }
    users.add(String(user._id));
  }
  const clients = new Map();
  for await (const client of db.collection('clients').find({}, { projection: { freelancer: 1, user: 1 } })) {
    if (!validRefs(client, ['_id', 'freelancer'], ['user'])) { flag('client_reference_type'); continue; }
    clients.set(String(client._id), String(client.freelancer));
  }
  for (const owner of clients.values()) if (!users.has(owner)) flag('orphan_client_owner');
  const groups = new Map();
  for await (const invoice of db.collection('invoices').find({}, { projection: { freelancer:1, client:1, total:1, status:1, sourceQuote:1 } })) {
    if (!validRefs(invoice, ['_id', 'freelancer', 'client'], ['sourceQuote'])) { flag('invoice_reference_type'); continue; }
    groups.set(String(invoice._id), { invoice, payments: [], entries: [] });
    if (!users.has(String(invoice.freelancer))) flag('orphan_invoice_owner');
    if (clients.get(String(invoice.client)) !== String(invoice.freelancer)) flag('invoice_client_scope');
  }
  for await (const payment of db.collection('payments').find({}, { projection: { invoice:1, recordedBy:1, amount:1, status:1 } })) {
    if (!validRefs(payment, ['_id', 'invoice', 'recordedBy'])) { flag('payment_reference_type'); continue; }
    const group = groups.get(String(payment.invoice));
    if (!group) flag('orphan_payment');
    else group.payments.push(payment);
  }
  let legacyEntries = 0;
  for await (const entry of db.collection('ledgerentries').find({}, { projection: {
    freelancer:1, client:1, invoice:1, payment:1, reverses:1, amount:1, type:1, direction:1,
  } })) {
    const legacy = entry.invoice == null;
    if (legacy) legacyEntries++;
    if (!validRefs(entry, ['_id', 'freelancer', 'client'], ['invoice', 'payment', 'reverses'])) {
      flag('ledger_reference_type');
      continue;
    }
    if (legacy) {
      if (clients.get(String(entry.client)) !== String(entry.freelancer)) flag('legacy_ledger_scope');
      if (!Number.isSafeInteger(entry.amount) || entry.amount <= 0 ||
          !['DEBIT','CREDIT'].includes(entry.direction)) flag('legacy_ledger_amount_or_direction');
      continue;
    }
    const group = groups.get(String(entry.invoice));
    if (!group) flag('orphan_ledger');
    else group.entries.push(entry);
  }
  for (const group of groups.values()) {
    for (const code of reconcileInvoice(group.invoice, group.payments, group.entries).issues) flag(code);
  }
  return { issueCount: Object.values(issueCounts).reduce((sum, n) => sum + n, 0), issueCounts, legacyEntries };
}

async function withConfig(uri, action) {
  const dir = await mkdtemp(join(tmpdir(), 'invoiceflow-recovery-'));
  try {
    const config = join(dir, 'connection.yml');
    // JSON is valid YAML. Credentials never appear in command-line arguments or output.
    await writeFile(config, JSON.stringify({ uri }), { mode: 0o600, flag: 'wx' });
    return await action(config);
  } finally { await rm(dir, { recursive: true, force: true }); }
}

async function runTool(tool, args, config) {
  await new Promise((ok, fail) => {
    const child = spawn(tool, ['--config=' + config, ...args], {
      stdio: 'ignore', shell: false,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG },
    });
    child.once('error', () => fail(new RecoveryError(tool + ' could not start; install official MongoDB Database Tools.')));
    child.once('exit', code => code === 0 ? ok() :
      fail(new RecoveryError(tool + ' failed; no sensitive diagnostic output was retained.')));
  });
}

function report(reconciliation, collections) {
  // Print only counts and stable issue categories, never documents, credentials or IDs.
  console.log(JSON.stringify({ collections: collections.map(({name,count}) => ({name,count})), reconciliation }, null, 2));
}

async function mongoMajor(db) {
  const info = await db.command({ buildInfo:1 });
  const major = info.versionArray?.[0];
  if (!Number.isSafeInteger(major) || major < 1) reject('Unable to determine MongoDB server major version.');
  return major;
}

async function backup(db, uri, args) {
  const major = await mongoMajor(db);
  const before = await metadata(db);
  const reconciled = await reconciliation(db);
  report(reconciled, before);
  if (reconciled.issueCount) reject('Source reconciliation failed; no verified backup created. See recovery documentation.');
  const destination = resolve(args.directory);
  await privateDirectory(dirname(destination));
  await mkdir(destination, { mode: 0o700 }); // Intentionally fail if ANY path already exists.
  const archive = join(destination, archiveName);
  await withConfig(uri, config => runTool('mongodump', [
    '--db=' + args.database, '--archive=' + archive, '--gzip', '--readPreference=primary',
  ], config));
  await privateFile(destination, archiveName);
  const after = await metadata(db);
  if (!equal(before, after) || !equal(reconciled, await reconciliation(db))) reject('Database changed during backup; no verified manifest written.');
  const manifest = { format, database: args.database, mongoMajor:major, createdAt: new Date().toISOString(),
    archive: await hashFile(archive), collections: after, reconciliation: reconciled };
  validateManifest(manifest);
  // The manifest is the completion marker. Partial backups cannot verify.
  await writeFile(join(destination, manifestName), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log('Verified backup created. Archive and manifest contain sensitive data; keep the directory private.');
}

async function restore(db, uri, args, loaded) {
  const { manifest, archivePath } = loaded;
  if (manifest.database.toLowerCase() === args.database.toLowerCase()) reject('Cannot restore over the source database.');
  if (await mongoMajor(db) !== manifest.mongoMajor) reject('Target MongoDB major version differs from the backup.');
  if ((await db.listCollections().toArray()).length !== 0) reject('Target database already contains collections. Choose a new empty database.');
  const staging = await mkdtemp(join(tmpdir(), 'invoiceflow-restore-'));
  try {
    // Copy into a private staging directory and verify again immediately before applying.
    const archive = join(staging, archiveName);
    await copyFile(archivePath, archive, constants.COPYFILE_EXCL);
    if (!equal(await hashFile(archive), manifest.archive)) reject('Archive changed after verification.');
    if ((await db.listCollections().toArray()).length !== 0) reject('Target database is no longer empty.');
    // Namespace remapping is restricted to the single verified source database.
    // No --drop, --oplogReplay, or wildcard target provided by the operator.
    await withConfig(uri, config => runTool('mongorestore', [
      '--archive=' + archive, '--gzip', '--stopOnError',
      '--nsInclude=' + manifest.database + '.*',
      '--nsFrom=' + manifest.database + '.*', '--nsTo=' + args.database + '.*',
    ], config));
    const restored = await metadata(db);
    const reconciled = await reconciliation(db);
    report(reconciled, restored);
    if (!equal(restored, manifest.collections) || !equal(reconciled, manifest.reconciliation)) {
      reject('Restored data or indexes differ from the backup; do not switch the application to this database.');
    }
    console.log('Restore and reconciliation verified in the new database. No application configuration changed.');
  } finally { await rm(staging, { recursive: true, force: true }); }
}

async function main() {
  process.umask(0o077);
  let args;
  try { args = options(); } catch (err) {
    if (err instanceof RecoveryError) throw err;
    reject('Invalid command options; see --help.');
  }
  if (!args) return;
  if (process.getuid === undefined) reject('Recovery tooling requires a POSIX filesystem with verifiable private permissions.');
  const loaded = ['verify','restore'].includes(args.command) ? await loadBackup(args.directory) : null;
  if (args.command === 'verify') {
    report(loaded.manifest.reconciliation, loaded.manifest.collections);
    console.log('Archive length and SHA-256 verified offline. A restore rehearsal is still required.');
    return;
  }
  if (args.command === 'restore' && loaded.manifest.database.toLowerCase() === args.database.toLowerCase()) reject('Cannot restore over the source database.');
  if (args.command === 'restore' && !args.apply) {
    console.log('Restore plan verified offline; no database connection or writes. To restore, stop all target writers and add --apply --quiescent.');
    return;
  }
  const { client, db, uri } = await connect(args.database);
  try {
    if (args.command === 'backup') await backup(db, uri, args);
    else if (args.command === 'restore') await restore(db, uri, args, loaded);
    else {
      const snapshot = await metadata(db);
      const reconciled = await reconciliation(db);
      report(reconciled, snapshot);
      if (reconciled.issueCount) reject('Reconciliation found discrepancies; no data changed.');
    }
  } finally { await client.close(); }
}

main().catch(err => {
  console.error(err instanceof RecoveryError ? err.message :
    'Recovery failed. No sensitive diagnostic output retained. Check prerequisites and private directory permissions.');
  process.exitCode = 1;
});
