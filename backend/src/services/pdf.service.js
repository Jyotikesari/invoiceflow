import { paymentOptions } from './checkout.js';
import PDFDocument from 'pdfkit';
import { fromPaise, toPaise } from '../utils/money.js';
import { brandingBytes } from '../utils/branding.js';

const designs = {
  Classic: { accent: '#111827', banner: '#f3f4f6', tint: '#f3f4f6', align: 'right' },
  Indigo: { accent: '#4f46e5', banner: '#eeedff', tint: '#eeedff', align: 'right' },
  Forest: { accent: '#06755e', banner: '#e7f5ef', tint: '#e7f5ef', align: 'left' },
};

export const generateInvoicePdf = async (invoice, payments, freelancer, { quotation = false } = {}) => {
  // A corrupt stored logo or signature must not produce a misleading PDF.
  // Validate before creating the document or setting response headers.
  const logo = brandingBytes(invoice.logo ?? '', 'logo', 422);
  const signature = brandingBytes(invoice.signature ?? '', 'signature', 422);
  const doc = new PDFDocument({ margin: 50, size: 'A4' });

  const currency = invoice.currency || 'INR';
  const fmt = (paise) => `${currency} ${fromPaise(paise).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
  const design = Object.hasOwn(designs, invoice.template) ? designs[invoice.template] : designs.Classic;
  const { accent, align, banner, tint } = design;
  const left = 50;
  const width = doc.page.width - 100;
  const bottom = doc.page.height - 55;
  const title = quotation ? 'QUOTATION' : invoice.gst ? 'TAX INVOICE' : 'INVOICE';
  const statusColors = {
    PAID: '#16a34a', VOID: '#dc2626', SENT: '#2563eb',
    PARTIALLY_PAID: '#92400e', DRAFT: '#4b5563',
  };
  const status = quotation ? 'ESTIMATE - NOT AN INVOICE' : invoice.status.replace('_', ' ');

  // Measure the title/number/status independently of the logo. A long
  // quotation number cannot overlap uploaded branding or the address block.
  const titleWidth = logo ? width - 180 : width - 24;
  const titleX = align === 'left' || !logo ? left + 12 : left + 168;
  const titleY = 57;
  const titleOptions = { width: titleWidth, align };
  doc.font('Helvetica-Bold').fontSize(24);
  const titleHeight = doc.heightOfString(title, titleOptions);
  doc.font('Helvetica').fontSize(11);
  const numberHeight = doc.heightOfString(invoice.number, titleOptions);
  const statusHeight = doc.heightOfString(status, titleOptions);
  const headerHeight = Math.max(logo ? 95 : 0, titleHeight + numberHeight + statusHeight + 40);
  doc.rect(0, 0, doc.page.width, 9).fill(accent);
  doc.roundedRect(left - 9, 45, width + 18, headerHeight, 6).fill(banner);
  if (logo) doc.image(logo, align === 'left' ? left + width - 155 : left + 12, titleY, {
    fit: [145, 65], align: align === 'left' ? 'right' : 'left', valign: 'center',
  });
  doc.font('Helvetica-Bold').fontSize(24).fillColor(accent).text(title, titleX, titleY, titleOptions);
  doc.font('Helvetica').fontSize(11).fillColor('#374151').text(invoice.number, titleX, doc.y + 2, titleOptions);
  doc.fillColor(quotation ? accent : statusColors[invoice.status] || '#111827').text(status, titleX, doc.y + 6, titleOptions);
  doc.x = left;
  doc.y = 45 + headerHeight + 20;

  // From / To

  doc.fontSize(10).fillColor('#6b7280').text('FROM');
  doc.fontSize(12).fillColor('#111827').text(invoice.seller?.name || freelancer.name);
  doc.fontSize(10).fillColor('#374151').text(freelancer.email || '');
  if (invoice.seller?.phone) doc.text(invoice.seller.phone);
  if (invoice.seller?.address) doc.text(invoice.seller.address);
  doc.moveDown();

  doc.fontSize(10).fillColor('#6b7280').text(quotation ? 'PREPARED FOR' : 'BILL TO');
  doc.fontSize(12).fillColor('#111827').text(invoice.client.name);
  doc.fontSize(10).fillColor('#374151')
    .text(invoice.client.company || '')
    .text(invoice.client.email || '');
  if (invoice.client.address) doc.text(invoice.client.address);
  if (invoice.client.phone) doc.text(invoice.client.phone);
  doc.moveDown();

  if (invoice.gst) {
    const g = invoice.gst;
    doc.fontSize(9).fillColor('#374151')
      .text('Supplier GSTIN: ' + g.supplierId + ' | ' + g.supplierAddress)
      .text('Recipient GSTIN: ' + (g.buyerId || 'Unregistered') + ' | ' + g.buyerAddress)
      .text('Place of supply: ' + g.place + ' | HSN/SAC: ' + g.code + (quotation ? '' : ' | Reverse charge: No'))
      .moveDown();
  }
  // Dates
  doc.fontSize(10).fillColor('#374151')
    .text(`Issue date: ${new Date(invoice.issueDate).toLocaleDateString('en-IN')}`)
    .text(`${quotation ? 'Valid until' : 'Due date'}: ${new Date(quotation ? invoice.validUntil : invoice.dueDate).toLocaleDateString('en-IN', quotation ? { timeZone: 'UTC' } : undefined)}`);
  doc.moveDown(2);

  const ensureSpace = height => {
    if (doc.y + height > bottom) doc.addPage();
  };
  const widths = [195, 48, 111, width - 195 - 48 - 111 - 24];
  const measure = (values, size) => {
    doc.fontSize(size);
    return Math.max(...values.map((v, i) => doc.heightOfString(v, { width: widths[i] })));
  };
  function drawRow(values, size = 10, fill = null) {
    const height = measure(values, size);
    const y = doc.y;
    if (fill) doc.rect(left, y - 4, width, height + 8).fill(fill);
    doc.fillColor(fill ? accent : '#111827');
    let x = left;
    values.forEach((value, i) => {
      if (value) doc.text(value, x, y, { width: widths[i], align: i ? 'right' : 'left' });
      x += widths[i] + 8;
    });
    doc.x = left;
    doc.y = y + height + 8;
  }
  const heading = ['DESCRIPTION', 'QTY', 'UNIT PRICE', 'AMOUNT'];
  function tableHeading() {
    doc.font('Helvetica-Bold');
    drawRow(heading, 9, tint);
    doc.font('Helvetica');
  }
  function tablePage() {
    doc.addPage();
    tableHeading();
  }
  function itemRow(values) {
    // Keep normal rows together. Very long descriptions must be split across
    // pages instead of allowing PDFKit to auto-flow one cell over other cells.
    const height = measure(values, 10);
    if (height + 8 <= bottom - left - 30) {
      if (doc.y + height + 8 > bottom) tablePage();
      drawRow(values);
      return;
    }
    let remaining = Array.from(values[0]);
    let first = true;
    while (remaining.length) {
      const other = first ? values.slice(1) : ['', '', ''];
      if (bottom - doc.y < Math.max(40, measure(['', ...other], 10) + 8)) tablePage();
      const available = bottom - doc.y - 8;
      let low = 1, high = remaining.length, take = 0;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        const chunk = remaining.slice(0, mid).join('');
        if (measure([chunk, ...other], 10) <= available) {
          take = mid;
          low = mid + 1;
        } else high = mid - 1;
      }
      if (!take) { tablePage(); continue; }
      drawRow([remaining.slice(0, take).join(''), ...other]);
      remaining = remaining.slice(take);
      first = false;
      if (remaining.length) tablePage();
    }
  }
  function row(values, size = 10, total = false) {
    ensureSpace(measure(values, size) + 8);
    drawRow(values, size, total ? tint : null);
  }
  doc.font('Helvetica-Bold');
  // Avoid leaving the heading alone at the bottom of a page.
  doc.fontSize(9);
  ensureSpace(measure(heading, 9) + 45);
  tableHeading();
  for (const item of invoice.items) {
    const price = toPaise(item.unitPrice);
    itemRow([item.description, String(item.quantity), fmt(price), fmt(Math.round(item.quantity * price))]);
  }
  ensureSpace(180);
  doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(accent).stroke();
  doc.moveDown();
  row(['', '', 'Subtotal', fmt(invoice.subtotal)]);
  if (invoice.discountRate) row(['', '', 'Discount (' + invoice.discountRate + '%)', '-' + fmt(invoice.discountAmount)]);
  if (invoice.gst) row(['', '', 'Taxable value', fmt(invoice.subtotal - invoice.discountAmount)]);
  if (invoice.gst?.mode === 'local') {
    const central = Math.round(invoice.taxAmount / 2);
    row(['', '', 'CGST (' + invoice.taxRate / 2 + '%)', fmt(central)]);
    row(['', '', 'SGST (' + invoice.taxRate / 2 + '%)', fmt(invoice.taxAmount - central)]);
  } else {
    row(['', '', (invoice.gst ? 'IGST' : 'Tax') + ' (' + invoice.taxRate + '%)', fmt(invoice.taxAmount)]);
  }
  doc.font('Helvetica-Bold');
  row(['', '', quotation ? 'ESTIMATE TOTAL' : 'TOTAL', fmt(invoice.total)], 12, true);
  doc.font('Helvetica').fillColor('#374151').fontSize(10);
  if (invoice.terms) doc.text('Payment terms: ' + invoice.terms, 50, doc.y, { width: 495 }).moveDown();
  if (invoice.notes) doc.text('Notes: ' + invoice.notes, 50, doc.y, { width: 495 }).moveDown();
  if (signature) {
    ensureSpace(75);
    doc.image(signature, 50, doc.y, { fit: [145, 50] });
    doc.text('Authorised signature', 50, doc.y + 52).moveDown();
  }
  if (quotation) {
    doc.fontSize(10).fillColor('#374151').text('Estimate only. This document is not an invoice or request for payment.');
    doc.end();
    return doc;
  }
  const completed = payments.filter(p => p.status === 'COMPLETED');
  if (completed.length) {
    ensureSpace(45);
    doc.fillColor(accent).text('Payment history').moveDown();
    for (const p of completed) {
      doc.fontSize(9).fillColor('#374151').text(
        `${new Date(p.paidOn).toLocaleDateString('en-IN')}  ${fmt(p.amount)}  via ${p.method}${p.reference ? ' (ref: ' + p.reference + ')' : ''}`
      );
    }
  }

  const balance = invoice.total - completed.reduce((sum, p) => sum + p.amount, 0);
  const options = await paymentOptions(invoice, balance);
  if (options.qr) {
    ensureSpace(170);
    doc.image(options.qr, 50, doc.y, { width: 120 });
    doc.fontSize(10).text('UPI: ' + options.upi + '  |  Balance at download: ' + fmt(balance), 50, doc.y + 122);
  }
  doc.end();
  return doc;
};
