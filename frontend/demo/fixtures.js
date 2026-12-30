// All names, amounts, relationships, and history below are invented.
// The same ledger events drive the dashboard, detail, and statement.
const day = 86400000;
const open = invoice => ['SENT', 'PARTIALLY_PAID'].includes(invoice.status);
const sum = (rows, key) => rows.reduce((total, row) => total + row[key], 0);
const byDate = (key, direction = -1) => (a, b) => (a[key].localeCompare(b[key]) || a._id.localeCompare(b._id)) * direction;
const monthKey = date => date.slice(0, 7);
const balanceOf = entries => entries.reduce((total, e) => total + (e.direction === 'DEBIT' ? e.amount : -e.amount), 0);
function totals(entries) {
  const invoiced = sum(entries.filter(e => e.type === 'CHARGE'), 'amount') - sum(entries.filter(e => e.type === 'REVERSAL'), 'amount');
  const collected = sum(entries.filter(e => e.type === 'PAYMENT'), 'amount');
  return { invoiced, collected, outstanding: invoiced - collected };
}
function monthsOf(entries) {
  const months = {};
  for (const entry of entries) {
    const key = monthKey(entry.createdAt);
    (months[key] ??= []).push(entry);
  }
  return Object.fromEntries(Object.entries(months).map(([key, rows]) => [key, totals(rows)]));
}

export function createSnapshot(now = new Date()) {
  const date = days => new Date(+now + days * day).toISOString();
  const clients = [
    ['atlas', 'Atlas Studio', 'Illustration and design'],
    ['northstar', 'Northstar Labs', 'Software prototype'],
    ['fern', 'Fern Collective', 'Creative services'],
    ['pixel', 'Pixel Workshop', 'Web development'],
    ['archive', 'Paper Kite Archive', 'Past project'],
  ].map(([key, name, company]) => ({
    _id: key, name, company, email: key + '@example.invalid',
    archived: key === 'archive', user: null,
  }));
  // Issue date and due date offsets from the snapshot date. Last column is
  // a synthetic completed payment (major units), not a live transaction.
  const examples = [
    ['atlas', 'Design system', -12, 18, 45000, 'SENT', 0],
    ['northstar', 'App prototype', -31, -1, 60000, 'PARTIALLY_PAID', 35000],
    ['fern', 'Brand refresh', -42, -12, 28000, 'SENT', 0],
    ['pixel', 'Landing page refresh', -6, 24, 24000, 'DRAFT', 0],
    ['atlas', 'Editorial assets', -20, 10, 32000, 'PAID', 32000],
    ['northstar', 'Technical research', -49, -19, 48000, 'PAID', 48000],
    ['fern', 'Creative direction', -78, -48, 38000, 'PAID', 38000],
    ['pixel', 'Accessibility review', -106, -76, 44000, 'PAID', 44000],
    ['atlas', 'Launch illustrations', -135, -105, 52000, 'PAID', 52000],
    ['northstar', 'Discovery sprint', -164, -134, 29000, 'PAID', 29000],
    ['fern', 'Campaign concept', -191, -161, 22000, 'PAID', 22000],
    ['archive', 'Archived project', -210, -180, 18000, 'VOID', 0],
    ['pixel', 'Site audit', -220, -190, 26000, 'PAID', 26000],
    ['atlas', 'Retainer installment', -360, -330, 36000, 'PAID', 36000],
  ];
  const payments = [], entries = [];
  const invoices = examples.map(([clientId, description, issued, due, amount, status, paid], i) => {
    const _id = 'sample-' + String(i + 1).padStart(2, '0');
    const client = clients.find(c => c._id === clientId);
    const number = 'DEMO-' + String(1014 - i);
    const total = amount * 100;
    const issueDate = date(issued);
    const dueDate = date(due);
    const invoice = {
      _id, number, client, issueDate, dueDate, createdAt: issueDate, total, subtotal: total,
      discountRate: 0, discountAmount: 0, taxRate: 0, taxAmount: 0, currency: 'INR', status,
      notes: 'Illustrative invoice only. Not payable.', terms: 'Net 30 · fictional example',
      items: [{ description, quantity: 1, unitPrice: amount }], frequency: 'none', nextRun: null,
    };
    const entry = (suffix, type, direction, amount, createdAt, memo) => ({
      _id: _id + '-' + suffix, invoice: _id, client: clientId, type, direction, amount, createdAt, memo,
    });
    if (status !== 'DRAFT') entries.push(entry('charge', 'CHARGE', 'DEBIT', total, issueDate, number + ' issued'));
    if (status === 'VOID') entries.push(entry('void', 'REVERSAL', 'CREDIT', total, date(issued + 1), number + ' voided'));
    if (paid) {
      const payment = { _id: _id + '-payment', invoice: _id, amount: paid * 100, paidOn: date(issued + 5),
        status: 'COMPLETED', method: i % 2 ? 'BANK_TRANSFER' : 'UPI', reference: 'DEMO-' + (5014 - i) };
      payments.push(payment);
      entries.push(entry('payment', 'PAYMENT', 'CREDIT', payment.amount, payment.paidOn, number + ' payment'));
    }
    return { ...invoice, isOverdue: open(invoice) && +new Date(dueDate) < +now };
  }).sort(byDate('createdAt'));
  const all = { clients, invoices, payments: payments.sort(byDate('paidOn')), entries: entries.sort(byDate('createdAt')) };

  function collection(subset, client) {
    const ids = new Set(subset.map(i => i._id));
    const ledger = entries.filter(e => ids.has(e.invoice));
    return { client, invoices: subset.map(i => ({ ...i, balance: balanceOf(ledger.filter(e => e.invoice === i._id)) })),
      payments: payments.filter(p => ids.has(p.invoice)), months: monthsOf(ledger), ...totals(ledger) };
  }
  const collectionAll = collection(invoices);
  function summary(count = 24) {
    const monthly = monthsOf(entries);
    const monthlyRevenue = Array.from({ length: count }, (_, i) => {
      const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - count + i + 1, 1)).toISOString().slice(0, 7);
      return { month, invoiced: 0, collected: 0, ...monthly[month] };
    });
    const issued = invoices.filter(i => i.status !== 'DRAFT');
    const statusBreakdown = [...new Set(issued.map(i => i.status))].map(status => {
      const rows = issued.filter(i => i.status === status);
      return { status, amount: sum(rows, 'total'), count: rows.length };
    });
    const reminders = collectionAll.invoices.filter(open).map(i => ({
      invoiceId: i._id, number: i.number, name: i.client.name, dueDate: i.dueDate, balance: i.balance, isOverdue: i.isOverdue,
    })).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    const overdueInvoices = reminders.filter(r => r.isOverdue);
    return { kpis: { totalInvoiced: collectionAll.invoiced, totalCollected: collectionAll.collected,
      outstanding: collectionAll.outstanding, overdueAmount: sum(overdueInvoices, 'balance'), overdueCount: overdueInvoices.length, invoiceCount: issued.length },
      monthlyRevenue, statusBreakdown, overdueInvoices, upcomingInvoices: reminders.filter(r => !r.isOverdue),
      recentInvoices: invoices.slice(0, 5),
      recentPayments: payments.slice(0, 5).map(p => {
        const i = invoices.find(i => i._id === p.invoice);
        return { ...p, client: i.client, invoice: i, createdAt: p.paidOn, payment: { status: p.status } };
      }),
      topClients: clients.map(c => {
        const result = collection(invoices.filter(i => i.client._id === c._id));
        return { clientId: c._id, name: c.name, invoiced: result.invoiced, outstanding: result.outstanding };
      }).filter(c => c.invoiced).sort((a, b) => b.invoiced - a.invoiced),
    };
  }
  return { ...all, collection, summary };
}
