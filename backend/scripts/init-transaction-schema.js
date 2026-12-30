// Explicitly initialize the model schema in a NEW, EMPTY replica-set database.
// Never fall back to MONGO_URI or a database from an application .env file.
import mongoose from 'mongoose';

const usage = 'Usage: INVOICEFLOW_SCHEMA_INIT_URI=<private replica-set URI> node scripts/init-transaction-schema.js --database NAME --apply';
const args = process.argv.slice(2);
const database = args[1];
const uri = process.env.INVOICEFLOW_SCHEMA_INIT_URI;
if (args.length !== 3 || args[0] !== '--database' || args[2] !== '--apply' ||
    !/^[A-Za-z0-9_-]{1,63}$/.test(database || '') || ['admin', 'local', 'config'].includes(database.toLowerCase()) ||
    typeof uri !== 'string' || !/^mongodb(?:\+srv)?:\/\//.test(uri)) {
  console.error(usage);
  process.exit(1);
}

// Require an explicit database in the connection string before even opening
// a connection. The driver must independently resolve the same database.
const explicit = /^mongodb(?:\+srv)?:\/\/[^/?#]+\/([^/?#]+)(?:\?[^#]*)?$/.exec(uri);
if (!explicit || explicit[1] !== database) {
  console.error('URI database must exactly match --database');
  process.exit(1);
}

mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);
process.env.FINANCIAL_WRITE_MODE = 'transactional';
try {
  await import('../src/app.js'); // Registers models only; no HTTP server or provider calls.
  const { ensureFinancialWritesReady } = await import('../src/utils/financial-write.js');
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  if (mongoose.connection.name !== database) throw new Error('URI database must exactly match --database');
  const hello = await mongoose.connection.db.admin().command({ hello: 1 });
  if (!hello.setName || hello.logicalSessionTimeoutMinutes == null) throw new Error('Requires a MongoDB replica set');
  const collections = await mongoose.connection.db.listCollections({}, { nameOnly: true }).toArray();
  if (collections.length) throw new Error('Refusing to initialize: target already contains collections');
  // Explicitly create every registered model collection and its declared indexes.
  // No data write, index drop, or automatic reconciliation is attempted.
  for (const model of Object.values(mongoose.models)) {
    await model.createCollection();
    await model.createIndexes();
  }
  await ensureFinancialWritesReady();
  console.log('New empty transactional database schema initialized and verified.');
} catch (error) {
  // Do not echo raw driver exceptions or URIs. A partial initialization must
  // be inspected by the operator rather than automatically retried/repaired.
  const known = ['URI database must exactly match --database', 'Requires a MongoDB replica set',
    'Refusing to initialize: target already contains collections'];
  console.error(known.includes(error.message) ? error.message : 'Schema initialization failed; inspect the target separately. No automatic rollback or repair was attempted.');
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
