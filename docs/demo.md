# Explore the InvoiceFlow demo

The standalone product demo displays the real InvoiceFlow dashboard, invoice list and detail, clients, payment history and client statements with fictional records. It runs in a browser without an API server, MongoDB, sign-in, or provider credentials.

## Run locally

From the repository root, using Node.js 22.12 or newer:

```sh
cd frontend
npm ci
npm run build:demo
npm run preview:demo
```

Open **http://127.0.0.1:4174/**. Stop the preview with Ctrl+C.

Try an outstanding invoice from the welcome guide, search or sort the invoices, switch between invoice and payment activity, visit a client statement, or toggle dark mode. **Reset demo** returns to its original dashboard. Reloading the site produces the same fictional workspace relative to the current date. No user or business data is stored.

## Deployment artifact (not hosted by this project)

`frontend/dist-demo/` is the separate static output. To host a public preview after approval, serve only that directory from a dedicated static site/origin with HTTPS and no login/API routes, trackers, or service-worker cache. Relative asset paths and hash navigation also support a static subpath. Do not deploy the normal `frontend/dist/` build as the public demo.

For additional protection, configure a response header matching the HTML Content Security Policy and add `frame-ancestors 'none'` (the latter cannot be enforced through a meta element). Example:

```text
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; worker-src 'none'; frame-ancestors 'none'
Referrer-Policy: no-referrer
```

The demo is a read-only tour, not a production or test account. It has no real registration, sign-in, payment collection, sending/reminders, file uploads, downloads, or data mutation. It does not use your existing application environment, browser workspace storage, cookies, or database. The build fails if the production API, authentication, workspace, theme, or currency modules are included. The dedicated synthetic API rejects writes, unknown URLs and unavailable actions, while browser CSP blocks connection requests. No payment/email/AI provider is called. All contact addresses use the reserved `example.invalid` domain.

## Verify changes

```sh
cd frontend
npx playwright install chromium
npm run test:demo
```

The tests inspect the synthetic ledger, exercise the actual compiled application and reject any unexpected network request. For changes to shared pages, also run the usual frontend tests documented in [CONTRIBUTING.md](../CONTRIBUTING.md).

The demo build and its documentation intentionally do not change normal application authentication or deploy settings.
