import { GstSummary } from '../../components/Gst';
import { formatMoney, lineAmountPaise } from '../../utils/formatters';

export function InvoicePreview({ form, client, user, quotation = false, totals = null }) {
  const money = v => formatMoney(v, form.currency);
  const subtotal = totals?.subtotal ?? form.items.reduce((sum, item) => sum + lineAmountPaise(item.quantity, item.unitPrice), 0);
  const discount = totals?.discountAmount ?? Math.round(subtotal * form.discountRate / 100);
  const tax = totals?.taxAmount ?? Math.round((subtotal - discount) * form.taxRate / 100);
  return <aside className="preview">
    <h2>{quotation && totals ? 'Quotation preview' : 'Live preview'}</h2>
    <article className={'paper ' + form.template}>
      <header>
        {form.logo && <img src={form.logo} alt="Business logo"/>}
        <div><strong>{quotation ? 'QUOTATION' : form.gst ? 'TAX INVOICE' : 'INVOICE'}</strong><br/>{form.number || (quotation ? 'Estimate - not an invoice' : 'Draft')}</div>
      </header>
      <small>FROM</small><b>{user.name}</b>{user.email}
      <small>{quotation ? 'PREPARED FOR' : 'BILL TO'}</small><b>{client?.name || 'Choose a client'}</b>{client?.email}
      <p>{quotation ? 'Valid until' : 'Due'} {form.dueDate || '—'}</p>
      {form.items.map((item, i) => <div className="paper-row" key={i}>
        <span>{item.description || 'Item ' + (i + 1)} × {item.quantity}</span>
        <span>{money(lineAmountPaise(item.quantity, item.unitPrice))}</span>
      </div>)}
      <hr/>
      <div className="paper-row">Subtotal <span>{money(subtotal)}</span></div>
      {!!discount && <div className="paper-row">Discount ({form.discountRate}%) <span>−{money(discount)}</span></div>}
      {form.gst ? <GstSummary invoice={{ ...form, taxAmount: tax, subtotal, discountAmount: discount }}/> : <div className="paper-row">Tax ({form.taxRate || 0}%) <span>{money(tax)}</span></div>}
      <strong className="paper-row">{quotation ? 'Estimate total' : 'Total'} <span>{money(totals?.total ?? subtotal - discount + tax)}</span></strong>
      {form.terms && <p>Payment terms: {form.terms}</p>}
      {form.notes && <p>{form.notes}</p>}
      {form.signature && <><img src={form.signature} alt="Signature"/><small>Authorised signature</small></>}
      {quotation && <p>Estimate only. Not a request for payment.</p>}
    </article>
  </aside>;
}

async function resize(file) {
  if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 5000000) throw Error('Use a PNG or JPEG up to 5 MB.');
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 600 / image.width, 260 / image.height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

export function Branding({ form, change, setError, setUploading }) {
  async function upload(event, key) {
    const file = event.target.files[0];
    if (!file) return;
    event.target.value = '';
    setUploading(true);
    try { change({ [key]: await resize(file) }); setError(''); }
    catch (err) { setError(err.message); }
    finally { setUploading(false); }
  }
  return <section className="card">
    <h2>Design & branding</h2>
    <p className="muted">PDF template</p>
    <div className="template-picker" role="group" aria-label="PDF template">
      {['Classic', 'Indigo', 'Forest'].map(t => (
        <button key={t} type="button" className={'secondary template-choice ' + t}
          aria-pressed={form.template === t} onClick={() => change({ template: t })}>
          <span className="template-swatch" aria-hidden="true"><i/><i/><i/></span>{t}
        </button>
      ))}
    </div>
    {['logo', 'signature'].map(key => <div key={key}>
      <label htmlFor={key}>{key === 'logo' ? 'Business logo' : 'Signature'} · PNG or JPEG</label>
      <input type="file" id={key} accept="image/png,image/jpeg" onChange={e => upload(e, key)}/>
      {form[key] && <button type="button" className="secondary" onClick={() => change({ [key]: '' })}>Remove {key}</button>}
    </div>)}
  </section>;
}
