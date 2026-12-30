// Run npm run test:workspace-search after installing Playwright Chromium.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';

const origin = 'https://invoiceflow.test';
const path = '/freelancer/expenses';
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

test('workspace search shows loading, empty and error states for the current query', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  const vendorRequested = Promise.withResolvers();
  const releaseVendor = Promise.withResolvers();
  const emptyRequested = Promise.withResolvers();
  const releaseEmpty = Promise.withResolvers();
  const failRequested = Promise.withResolvers();
  const releaseFail = Promise.withResolvers();
  const queries = [];

  // Intercept all network; use only the built frontend and synthetic fixtures.
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === path || url.pathname === '/freelancer/invoices') {
      return route.fulfill({ path: 'dist/index.html' });
    }
    if (/^\/assets\/[\w.-]+\.(css|js)$/.test(url.pathname)) return route.fulfill({ path: 'dist' + url.pathname });
    if (url.pathname === '/api/auth/me') {
      return route.fulfill({ json: { user: { role: 'FREELANCER', name: 'Example' } } });
    }
    if (url.pathname === '/api/workspace') return route.fulfill({ json: {
      business: {}, owner: { name: 'Example' }, teams: [], hidden: [], permissions: [],
    } });
    if (url.pathname === '/api/workspace/notifications') return route.fulfill({ json: [] });
    if (url.pathname === '/api/finance/expenses') return route.fulfill({ json: [] });
    if (url.pathname === '/api/invoices') return route.fulfill({ json: { invoices: [], total: 0, pages: 1 } });
    if (url.pathname !== '/api/workspace/search') return route.abort();

    const query = url.searchParams.get('q');
    queries.push(query);
    if (query === 'Synthetic vendor') {
      vendorRequested.resolve();
      await releaseVendor.promise;
      return route.fulfill({ json: [{ label: 'Synthetic vendor', detail: 'Expense', to: '/freelancer/expenses' }] });
    }
    if (query === 'Nothing here') {
      emptyRequested.resolve();
      await releaseEmpty.promise;
      return route.fulfill({ json: [] });
    }
    if (query === 'Broken lookup') {
      failRequested.resolve();
      await releaseFail.promise;
      return route.fulfill({ status: 503, json: { message: 'Synthetic search failure' } });
    }
    return route.fulfill({ json: [] });
  });

  try {
    await page.goto(origin + path);
    await page.getByRole('heading', { name: 'Expenses', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Search workspace' }).click();
    const search = page.getByRole('searchbox', { name: 'Search', exact: true });
    await search.waitFor();
    // Static navigation shortcuts are visible before typing.
    assert.equal(await page.getByRole('link', { name: /Invoices/ }).count() >= 1, true);

    // Delayed record lookup: loading, not "No matches", while pending.
    await search.fill('Synthetic vendor');
    await page.getByText('Searching…', { exact: true }).waitFor();
    assert.equal(await page.getByText('No matches', { exact: true }).count(), 0);
    await vendorRequested.promise;
    assert.equal(await page.getByText('Searching…', { exact: true }).count(), 1);
    assert.equal(await page.getByText('No matches', { exact: true }).count(), 0);
    releaseVendor.resolve();
    await page.getByText('Synthetic vendor', { exact: true }).waitFor();
    assert.equal(await page.getByText('Searching…', { exact: true }).count(), 0);

    // Completed empty lookup: only now is "No matches" shown.
    await search.fill('Nothing here');
    await page.getByText('Searching…', { exact: true }).waitFor();
    assert.equal(await page.getByText('No matches', { exact: true }).count(), 0);
    await emptyRequested.promise;
    releaseEmpty.resolve();
    await page.getByText('No matches', { exact: true }).waitFor();
    assert.equal(await page.getByText('Searching…', { exact: true }).count(), 0);

    // Failed lookup: error replaces loading, with no empty state.
    await search.fill('Broken lookup');
    await page.getByText('Searching…', { exact: true }).waitFor();
    assert.equal(await page.getByText('No matches', { exact: true }).count(), 0);
    await failRequested.promise;
    releaseFail.resolve();
    await page.getByText('Search unavailable.', { exact: true }).waitFor();
    assert.equal(await page.getByText('Searching…', { exact: true }).count(), 0);
    assert.equal(await page.getByText('No matches', { exact: true }).count(), 0);

    // Clearing the field removes the obsolete error and restores shortcuts.
    await search.fill('');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.getByText('Search unavailable.', { exact: true }).count(), 0);
    assert.equal(await page.getByText('No matches', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('link', { name: /Invoices/ }).count() >= 1, true);

    // Changing the query also clears an old error immediately.
    await search.fill('Broken lookup');
    await page.getByText('Searching…', { exact: true }).waitFor();
    await page.getByText('Search unavailable.', { exact: true }).waitFor();
    await search.fill('Invoices');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.getByText('Search unavailable.', { exact: true }).count(), 0);
    await search.fill('Broken lookup');
    await page.getByText('Search unavailable.', { exact: true }).waitFor();
    // Closing and reopening the dialog also resets the obsolete error.
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await page.getByRole('button', { name: 'Search workspace' }).click();
    await search.waitFor();
    assert.equal(await search.inputValue(), '');
    assert.equal(await page.getByText('Search unavailable.', { exact: true }).count(), 0);
    await search.fill('Invoices');
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.getByText('Search unavailable.', { exact: true }).count(), 0);
    // The static Invoices shortcut stays usable and Enter navigates to it.
    await search.press('Enter');
    await page.waitForURL(origin + '/freelancer/invoices');

    // Enter used the static shortcut before the debounced lookup for "Invoices" fired.
    assert.deepEqual(queries, ['Synthetic vendor', 'Nothing here', 'Broken lookup', 'Broken lookup', 'Broken lookup']);
  } finally {
    releaseVendor.resolve();
    releaseEmpty.resolve();
    releaseFail.resolve();
  }
});
