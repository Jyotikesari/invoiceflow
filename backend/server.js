import dotenv from 'dotenv';

// Load .env BEFORE importing anything that reads env at module scope
// (ESM imports are hoisted, so a dynamic import is required here).
dotenv.config();

const { default: mongoose } = await import('mongoose');
// Disable automatic schema mutations before importing any models. Operators
// must explicitly prepare/verify a transactional database before startup.
const transactionRequested = process.env.FINANCIAL_WRITE_MODE === 'transactional';
if (transactionRequested) {
  mongoose.set('autoIndex', false);
  mongoose.set('autoCreate', false);
}
const { default: app } = await import('./src/app.js');

const { ensureFinancialWritesReady, financialWriteMode } = await import('./src/utils/financial-write.js');
const { runSchedules } = await import("./src/services/recurrence.js");
const { runReminders } = await import('./src/services/reminders.js');
const PORT = process.env.PORT || 3000;

// Validate mode before connecting. Transactional startup only reads schema metadata.
const mode = financialWriteMode();
mongoose.connect(process.env.MONGO_URI, mode === 'transactional' ? { autoIndex: false, autoCreate: false } : {})
  .then(async () => {
    await ensureFinancialWritesReady();
    if (mode === 'standalone') {
      console.warn('Standalone financial writes: local single-instance development only; no cross-process atomicity.');
    }
    console.log('Connected to MongoDB');
    const tick = () => runSchedules().catch(console.error);
    const remind = () => runReminders().catch(console.error);
    remind();
    setInterval(remind, 15 * 60000).unref();
    tick();
    setInterval(tick, 60000).unref();
    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  })
  .catch((err) => {
    // Driver errors may include connection details. Only deliberate, static
    // configuration errors are suitable for startup logs.
    console.error('MongoDB startup failed:', err?.status === 503 && typeof err.message === 'string' &&
      /^(Transactional financial writes require a MongoDB replica set|Financial database is unavailable|Required (?:unique )?[A-Za-z]+ (collection|index))/.test(err.message)
      ? err.message : 'Unable to connect or verify database configuration.');
    process.exit(1);
  });