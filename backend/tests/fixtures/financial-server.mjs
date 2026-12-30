// An independent process using the real app, configured only by the test.
import mongoose from 'mongoose';
mongoose.set('autoIndex', false);
mongoose.set('autoCreate', false);
const { ensureFinancialWritesReady } = await import('../../src/utils/financial-write.js');
const { default: app } = await import('../../src/app.js');
const { runSchedules } = await import('../../src/services/recurrence.js');
await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
await ensureFinancialWritesReady();
const server = app.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
process.on('message', async message => {
  if (message.schedule) {
    try { await runSchedules(new Date(message.schedule)); process.send({ scheduleDone: true }); }
    catch (error) { process.send({ scheduleError: error.message }); }
  }
  if (message.close) server.close(async () => { await mongoose.disconnect(); process.exit(0); });
});
