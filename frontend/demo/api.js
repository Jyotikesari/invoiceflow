// Demo-only API: strict allow-list, no Axios, fetch, cookies, storage,
// network transport, writes, credentials, or fallthrough to the real API.
import { createSnapshot } from './fixtures.js';

const snapshot = createSnapshot();
const { invoices, clients, entries, payments } = snapshot;

function failure(message, status = 400) {
  return Object.assign(new Error(message), { response: { status, data: { message } } });
}
function pageOf(rows, p, defaultLimit = 10) {
  const page = Number(p.get('page') || 1), limit = Number(p.get('limit') || defaultLimit);
  if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw failure('Invalid page');
  return { rows: rows.slice((page - 1) * limit, page * limit), total: rows.length, page, pages: Math.ceil(rows.length / limit) };
}
function dateBound(value) {
  if (!value) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(+new Date(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw failure('Invalid date range');
  }
  return value;
}
function dates(p, fromKey, toKey) {
  const from = dateBound(p.get(fromKey)), to = dateBound(p.get(toKey));
  if (from && to && from > to) throw failure('Invalid date range');
  return val => (!from || val.slice(0, 10) >= from) && (!to || val.slice(0, 10) <= to);
}
function amountBound(value, fallback) {
  if (!value) return fallback;
  if (!/^\d+(\.\d{1,2})?$/.test(value) || !Number.isSafeInteger(Math.round(Number(value) * 100))) throw failure('Invalid amount');
  return Math.round(Number(value) * 100);
}
const views = {
  invoiced: i => ['SENT', 'PAID', 'PARTIALLY_PAID'].includes(i.status),
  collected: i => ['PAID', 'PARTIALLY_PAID'].includes(i.status),
  outstanding: i => ['SENT', 'PARTIALLY_PAID'].includes(i.status),
  overdue: i => i.isOverdue,
  recurring: i => !!i.nextRun,
};

function invoiceList(p) {
  const query = (p.get('q') || '').trim().toLowerCase();
  const status = p.get('status'), view = p.get('view'), sort = p.get('sort') || 'createdAt', order = p.get('order') || 'desc';
  if (view && !Object.hasOwn(views, view)) throw failure('Invalid invoice view');
  if (!['number', 'issueDate', 'dueDate', 'total', 'status', 'createdAt'].includes(sort) || !['asc', 'desc'].includes(order)) throw failure('Invalid invoice sort');
  const matchesDate = dates(p, 'from', 'to');
  const min = amountBound(p.get('min'), 0), max = amountBound(p.get('max'), Infinity);
  const rows = invoices.filter(i => (!status || i.status === status) && (!view || views[view](i)) &&
    (!query || (i.number + ' ' + i.client.name).toLowerCase().includes(query)) && matchesDate(i.issueDate) && i.total >= min && i.total <= max);
  rows.sort((a, b) => (typeof a[sort] === 'number' ? a[sort] - b[sort] : a[sort].localeCompare(b[sort])) * (order === 'asc' ? 1 : -1) || b._id.localeCompare(a._id));
  const { rows: selected, ...pagination } = pageOf(rows, p);
  return { invoices: selected, ...pagination };
}

function read(url) {
  // Absolute URLs, protocol-relative URLs, and unsupported endpoints fail closed.
  if (typeof url !== 'string' || !/^\/[a-z0-9/-]+(?:\?.*)?$/i.test(url) || url.startsWith('//')) throw failure('Unavailable in the read-only demo', 403);
  const [path, query = ''] = url.split('?', 2);
  const p = new URLSearchParams(query);
  if (path === '/analytics/summary') return snapshot.summary();
  if (path === '/invoices') return invoiceList(p);
  if (path === '/clients') return { clients: clients.filter(c => c.archived === (p.get('archived') === 'true')).sort((a, b) => a.name.localeCompare(b.name)) };
  if (path === '/payments') return snapshot.collection(invoices);
  const invoiceMatch = path.match(/^\/invoices\/([a-z0-9-]+)$/);
  if (invoiceMatch) {
    const invoice = invoices.find(i => i._id === invoiceMatch[1]);
    if (!invoice) throw failure('Sample invoice not found', 404);
    return { invoice, payments: payments.filter(p => p.invoice === invoice._id),
      ledgerEntries: entries.filter(e => e.invoice === invoice._id), mailReady: false, options: {} };
  }
  const clientMatch = path.match(/^\/clients\/([a-z0-9-]+)\/(profile|statement)$/);
  if (clientMatch) {
    const client = clients.find(c => c._id === clientMatch[1]);
    if (!client) throw failure('Sample client not found', 404);
    if (clientMatch[2] === 'profile') return snapshot.collection(invoices.filter(i => i.client._id === client._id), client);
    const matchesDate = dates(p, 'startDate', 'endDate');
    let runningBalance = 0;
    const chronological = entries.filter(e => e.client === client._id && matchesDate(e.createdAt))
      .reverse().map(e => {
        runningBalance += e.direction === 'DEBIT' ? e.amount : -e.amount;
        return { ...e, runningBalance };
      });
    const { rows, total, pages } = pageOf(chronological.reverse(), p, 20);
    return { client, entries: rows, total, pages, closingBalance: runningBalance };
  }
  throw failure('Unavailable in the read-only demo', 403);
}
const rejectWrite = async () => { throw failure('Changes are disabled in the read-only demo', 403); };
export default Object.freeze({
  async get(url, { signal } = {}) {
    if (signal?.aborted) throw new DOMException('Canceled', 'AbortError');
    return { data: structuredClone(read(url)), status: 200 };
  },
  post: rejectWrite, put: rejectWrite, patch: rejectWrite, delete: rejectWrite,
});
