import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useOutletContext } from 'react-router-dom';
import api from '../../api/client';
import { useWorkspace } from '../../context/Workspace';
import { formatMoney, lineAmountPaise } from '../../utils/formatters';
import { InvoicePreview } from './InvoicePreview';

const quoteDate = value => new Date(value).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
const today = () => new Date().toISOString().slice(0, 10);
const quoteStatus = quote => quote.convertedAt ? 'Converted'
  : quote.conversionStartedAt ? 'Conversion pending'
  : quote.validUntil.slice(0, 10) < today() ? 'Expired' : 'Estimate';

export function QuotesPage() {
  const { can } = useWorkspace();
  const [page, setPage] = useState(1);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setData(null);
    setError('');
    api.get('/quotes', { params: { page, limit: 20 } }).then(res => {
      if (active) setData(res.data);
    }).catch(err => active && setError(err.response?.data?.message || 'Unable to load quotations'));
    return () => { active = false; };
  }, [page]);
  return <div className="quote-page">
    <div className="topbar">
      <h1>Quotations</h1>
      {can('billing') && <Link to="/freelancer/quotes/new" className="btn">New quote</Link>}
    </div>
    <p className="muted">Prepare estimates, share a PDF yourself, and convert accepted work to reviewable invoice drafts. Quotes do not affect your ledger.</p>
    {error ? <p role="alert" className="error-text">{error}</p> : !data
      ? <div className="skeleton" role="status">Loading quotations…</div>
      : <div className="card">
        {!data.quotes.length ? <p className="empty">No quotations in this currency.</p> : <table>
          <thead><tr><th>Quotation</th><th>Client</th><th>Valid until</th><th className="num">Estimate</th><th>Status</th></tr></thead>
          <tbody>{data.quotes.map(quote => <tr key={quote._id}>
            <td data-label="Quotation" className="quote-number"><Link to={'/freelancer/quotes/' + quote._id}>{quote.number}</Link></td>
            <td data-label="Client">{quote.recipient.name}</td>
            <td data-label="Valid until">{quoteDate(quote.validUntil)}</td>
            <td data-label="Estimate" className="num">{formatMoney(quote.total, quote.currency)}</td>
            <td data-label="Status">{quoteStatus(quote)}</td>
          </tr>)}</tbody>
        </table>}
        <div className="quote-actions">
          <button type="button" className="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page} of {Math.max(1, data.pages)}</span>
          <button type="button" className="secondary" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>Next</button>
        </div>
      </div>}
  </div>;
}

export function QuoteDetailPage() {
  const { id } = useParams();
  const { can, business } = useWorkspace();
  const navigate = useNavigate();
  const { switchCurrency } = useOutletContext();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [dueDate, setDueDate] = useState(() =>
    Number.isInteger(business.days) ? new Date(Date.now() + business.days * 86400000).toISOString().slice(0, 10) : '');
  useEffect(() => {
    let active = true;
    api.get('/quotes/' + encodeURIComponent(id)).then(res => {
      if (active) setData(res.data);
    }).catch(err => active && setError(err.response?.data?.message || 'Unable to load quotation'));
    return () => { active = false; };
  }, [id]);

  if (!data) return error ? <p className="error-text" role="alert">{error}</p>
    : <div className="skeleton" role="status">Loading quotation…</div>;
  const { quote, invoice } = data;
  const expired = quote.validUntil.slice(0, 10) < today();
  const money = value => formatMoney(value, quote.currency);

  async function download() {
    setError('');
    try {
      const res = await api.get('/quotes/' + encodeURIComponent(id) + '/pdf', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = quote.number + '.pdf';
      link.click();
      URL.revokeObjectURL(url);
    } catch (err) { setError(err.response?.status === 422 ? 'PDF unavailable: stored branding is invalid. Create a new quotation with valid artwork.' : 'PDF download failed'); }
  }
  async function convert(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await api.post('/quotes/' + encodeURIComponent(id) + '/convert', { dueDate });
      switchCurrency(quote.currency);
      navigate('/freelancer/invoices/' + res.data.invoice._id, {
        state: { message: res.status === 201 ? 'Quote converted to draft — review before sending' : 'Existing converted invoice opened' },
      });
    } catch (err) {
      setError(err.response?.data?.message || 'Conversion failed. Retry to check whether a draft was created.');
      setBusy(false);
    }
  }
  return <div className="quote-page">
    <Link to="/freelancer/quotes">← Quotations</Link>
    <h1 className="quote-number">{quote.number}</h1>
    <div className="quote-actions">
      <span className="badge">{quoteStatus(quote)}</span>
      <button className="secondary" onClick={download}>Download quotation PDF</button>
      {invoice && <Link className="btn" to={'/freelancer/invoices/' + invoice._id}>Open {invoice.number}</Link>}
    </div>
    {error && <p role="alert" className="error-text">{error}</p>}
    <div className="editor">
      <div>
        <article className="card quote-summary">
          <h2>Estimate details</h2>
          <strong>{quote.recipient.name}</strong><p>{quote.recipient.email}</p>
          <p>Valid until: {quoteDate(quote.validUntil)}</p>
          <table>
            <thead><tr><th>Item</th><th>Qty</th><th className="num">Amount</th></tr></thead>
            <tbody>{quote.items.map((item, index) => <tr key={index}>
              <td data-label="Item">{item.description}</td><td data-label="Quantity">{item.quantity}</td>
              <td data-label="Amount" className="num">{money(lineAmountPaise(item.quantity, item.unitPrice))}</td>
            </tr>)}</tbody>
          </table>
          <p>Subtotal: {money(quote.subtotal)}</p>
          {!!quote.discountRate && <p>Discount ({quote.discountRate}%): −{money(quote.discountAmount)}</p>}
          <p>Tax ({quote.taxRate}%): {money(quote.taxAmount)}</p>
          <p><strong>Estimate total: {money(quote.total)}</strong></p>
        </article>
        <article className="card">
          <h2>Convert to invoice</h2>
          {invoice ? <p>This quote already has an invoice. Open it to review or continue billing.</p>
            : quote.convertedAt ? <p>The converted draft was removed. Create a new quote to start again.</p>
            : !can('billing') ? <p>Conversion requires billing access.</p>
            : <form onSubmit={convert}>
              <p>Convert only once the client has accepted the estimate. This creates a draft, not a charge. Review and send the invoice separately.</p>
              {expired && <p className="muted">This estimate has expired. Verify the price with your client before converting.</p>}
              {quote.conversionStartedAt && <p className="muted">A prior conversion may be pending. Retry to check for its existing draft.</p>}
              <label htmlFor="quote-due-date">Invoice due date *</label>
              <input id="quote-due-date" type="date" required value={dueDate} onChange={event => setDueDate(event.target.value)} disabled={busy}/>
              <button type="submit" disabled={busy}>{busy ? 'Checking conversion…' : 'Create invoice draft'}</button>
            </form>}
        </article>
      </div>
      <InvoicePreview quotation totals={quote} form={{ ...quote, dueDate: quote.validUntil.slice(0, 10) }} client={quote.recipient} user={quote.seller}/>
    </div>
  </div>;
}
