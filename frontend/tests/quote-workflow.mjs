// Integration scenario: run against a disposable, seeded local app, not production.
// BROWSER_APP_URL=http://127.0.0.1:37303 BROWSER_API_URL=http://127.0.0.1:37302/api
// CHROMIUM_PATH=/usr/bin/chromium ARTIFACT_DIR=/tmp/quote-check node --test tests/quote-workflow.mjs
import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { stat, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright';

const app = process.env.BROWSER_APP_URL;
const api = process.env.BROWSER_API_URL;
const artifacts = process.env.ARTIFACT_DIR;
assert.ok(app && api && artifacts, 'Local test app, API and artifact directory are required');
assert.ok([app, api].every(value => ['127.0.0.1', 'localhost'].includes(new URL(value).hostname)), 'Use a disposable local app only');
const origins = [new URL(app).origin, new URL(api).origin];
const logo = fileURLToPath(new URL('../../backend/tests/fixtures/synthetic-brand.jpg', import.meta.url));
let browser;
before(async () => {
  await mkdir(artifacts, { recursive: true });
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
});
after(async () => { await browser?.close(); });

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test('quote and branded draft workflow at ' + viewport.width + 'px', async () => {
    const context = await browser.newContext({ viewport, acceptDownloads: true, serviceWorkers: 'block' });
    try {
      const page = await context.newPage();
      page.setDefaultTimeout(15000);
      await page.route('**/*', route => origins.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      const noOverflow = async () => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
          'Viewport must not scroll horizontally');
      };
      await page.goto(app + '/login');
      await page.getByLabel('Email', { exact: true }).fill('alice@invoiceflow.test');
      await page.getByLabel('Password', { exact: true }).fill('freelancer123');
      await page.getByRole('button', { name: 'Log in', exact: true }).click();
      await page.waitForURL('**/freelancer', { timeout: 15000 });
      await page.getByRole('link', { name: 'Quotes', exact: true }).click();
      await page.getByRole('heading', { name: 'Quotations' }).waitFor();
      await noOverflow();
      await page.getByRole('link', { name: 'New quote' }).click();
      await page.getByRole('heading', { name: 'New quotation' }).waitFor();
      await page.locator('#client').selectOption({ index: 1 });
      await page.getByLabel('Valid until *').fill('2030-05-31');
      await page.getByLabel('Description', { exact: true }).fill('Synthetic browser estimate ' + viewport.width);
      await page.getByLabel('Qty', { exact: true }).fill('1.5');
      await page.getByLabel('Unit price (INR)', { exact: true }).fill('100.01');
      await page.getByLabel('Tax rate (%)', { exact: true }).fill('18');
      await page.getByLabel('Discount (%)', { exact: true }).fill('10');
      await page.getByRole('button', { name: 'Forest', exact: true }).click();
      assert.equal(await page.getByRole('button', { name: 'Forest', exact: true }).getAttribute('aria-pressed'), 'true');
      assert.equal(await page.getByRole('button', { name: 'Indigo', exact: true }).getAttribute('aria-pressed'), 'false');
      await page.locator('#logo').setInputFiles(logo);
      await page.getByRole('img', { name: 'Business logo' }).waitFor();
      await noOverflow();
      await page.screenshot({ path: join(artifacts, 'quote-form-' + viewport.width + '.png'), fullPage: true });
      const createdResponse = page.waitForResponse(response => response.url() === api + '/quotes' && response.request().method() === 'POST');
      await page.getByRole('button', { name: 'Create quote', exact: true }).click();
      const created = await createdResponse;
      assert.equal(created.status(), 201);
      const { quote } = await created.json();
      await page.getByRole('heading', { name: quote.number }).waitFor();
      await noOverflow();
      assert.equal(quote.total, 15932);
      const quoteDetail = await context.request.get(api + '/quotes/' + quote._id);
      assert.equal((await quoteDetail.json()).invoice, null);
      const quoteDownload = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Download quotation PDF' }).click();
      const quotation = await quoteDownload;
      await quotation.saveAs(join(artifacts, 'quote-' + viewport.width + '.pdf'));
      await page.screenshot({ path: join(artifacts, 'quote-detail-' + viewport.width + '.png'), fullPage: true });
      await page.getByLabel('Invoice due date *').fill('2030-06-14');
      const convertResponse = page.waitForResponse(response => response.url().endsWith('/convert') && response.request().method() === 'POST');
      await page.getByRole('button', { name: 'Create invoice draft' }).click();
      const converted = await convertResponse;
      assert.equal(converted.status(), 201);
      const { invoice } = await converted.json();
      await page.waitForURL('**/freelancer/invoices/' + invoice._id);
      await page.getByRole('link', { name: 'Edit', exact: true }).waitFor();
      assert.equal(invoice.total, quote.total);
      assert.equal(invoice.status, 'DRAFT');
      assert.equal(invoice.template, 'Forest');
      const detail = await (await context.request.get(api + '/invoices/' + invoice._id)).json();
      assert.deepEqual(detail.ledgerEntries, []);
      assert.deepEqual(detail.payments, []);
      const invDownload = page.waitForEvent('download');
      await page.getByRole('button', { name: 'Download PDF', exact: true }).click();
      await (await invDownload).saveAs(join(artifacts, 'invoice-' + viewport.width + '.pdf'));
      await page.getByRole('link', { name: 'Edit', exact: true }).click();
      await page.getByRole('heading', { name: 'Edit draft invoice' }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Forest', exact: true }).getAttribute('aria-pressed'), 'true');
      await page.getByLabel('Notes', { exact: true }).fill('Reviewed synthetic draft');
      await page.getByRole('button', { name: 'Save changes', exact: true }).click();
      await page.waitForURL('**/freelancer/invoices/' + invoice._id);
      await page.getByText('Notes: Reviewed synthetic draft', { exact: true }).waitFor();
      await noOverflow();
      await page.screenshot({ path: join(artifacts, 'invoice-draft-' + viewport.width + '.png'), fullPage: true });
      for (const type of ['quote', 'invoice']) assert.ok((await stat(join(artifacts, type + '-' + viewport.width + '.pdf'))).size > 1000);
      assert.deepEqual(errors, []);
    } finally { await context.close(); }
  });
}
