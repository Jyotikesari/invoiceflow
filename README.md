# InvoiceFlow

InvoiceFlow is an MIT-licensed invoicing and payment tracker for freelancers. Create and send invoices, record payments, and see what is still owed. Balances are calculated from ledger entries instead of an editable balance field.

[Quick start](#quick-start) · [Screenshots](#screenshots) · [Contributing](#contributing) · [API reference](docs/api.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Read-only demo](docs/demo.md) · [Quotations](docs/quote-and-tax-design.md)

> **Development prototype.** Use synthetic records and optional integrations in test mode. The opt-in transactional write mode and backup/restore tools have synthetic-data regression coverage; production use still requires an independent security review, a verified replica set and a rehearsed migration/reconciliation plan.

## What you can do

- **Freelancers:** create, send, filter and export invoices; record payments; review client statements, expenses and reports.
- **Clients:** view their issued invoices, remaining balances and payment history, and download invoices and completed-payment receipts.
- **Admins:** review platform activity and manage account status without editing financial records.

<a name="c-how-to-run"></a>

## Quick start

**Prefer Docker?** Follow [Local development with Docker Compose](docs/local-development.md) for a loopback-only stack.

**Native prerequisites:** Node.js 22.12 or newer, npm, and MongoDB running locally on port 27017.

In a fresh checkout:

```sh
git clone https://github.com/StillnWater/invoiceflow.git
cd invoiceflow
npm ci
npm --prefix backend ci
npm --prefix frontend ci
cp backend/.env.example backend/.env
```

Keep `MONGO_URI` in `backend/.env` pointed at a separate local development database, and replace the example `JWT_SECRET` with a randomly generated local value. Leave email, payment and AI settings blank for the demo. The frontend uses the Vite `/api` proxy by default, so no frontend environment file is needed for this setup.

```sh
npm run seed  # Optional: add synthetic users, clients and invoices to the local database
npm run dev
```

Open [http://localhost:5173](http://localhost:5173). The API listens on port 3000, and [http://localhost:3000/health](http://localhost:3000/health) reports the database connection.

The optional seed command creates these **local-only demo accounts**. Do not seed a publicly accessible or production instance, or reuse the sample passwords.

| Role | Email | Demo password |
| :--- | :--- | :--- |
| Freelancer | `alice@invoiceflow.test` | `freelancer123` |
| Client | `bob@invoiceflow.test` | `client123` |
| Admin | `admin@invoiceflow.test` | `admin123` |

## Screenshots

A preview of the actual InvoiceFlow UI, rendered with synthetic demo records. No real clients, invoices, or payment details are shown.

### Freelancer dashboard (dark mode)

![InvoiceFlow dashboard with revenue overview, invoice status, recent activity and payment reminders](docs/screenshots/dashboard.png)

| Invoice management | Client invoice portal |
| :---: | :---: |
| [![InvoiceFlow invoice list with filters, status badges and pagination](docs/screenshots/invoice-management.png)](docs/screenshots/invoice-management.png) | [![Client invoice detail with line items, outstanding balance and payment history](docs/screenshots/client-invoice.png)](docs/screenshots/client-invoice.png) |

## Contributing

If you are new to the project, start with an open [good first issue](https://github.com/StillnWater/invoiceflow/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or browse [help wanted](https://github.com/StillnWater/invoiceflow/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22). Check the issue discussion before starting so you do not duplicate someone else's work. Read the [contribution guide](CONTRIBUTING.md) for setup, test isolation and pull request expectations. Follow the [code of conduct](CODE_OF_CONDUCT.md) and [security policy](SECURITY.md).

## Tests

```sh
# Ensure this is a disposable test database: the backend tests drop it.
TEST_MONGO_URI=mongodb://127.0.0.1:27017/invoiceflow_test npm test
npm --prefix frontend test -- --run
npm --prefix frontend run build
```

The backend suite exercises account and role boundaries, invoice totals and lifecycle, payment idempotency, ledger and statement balances, analytics and admin workflows. For browser regressions, install the Playwright Chromium browser with `cd frontend && npx playwright install chromium --only-shell`, then run `npm run test:modal` and `npm run test:invoice-filters` from `frontend`.

Never set the test URI to a development or production database. Existing ledgers created before the reversal fixes require separate reconciliation; upgrading does not rewrite existing ledger entries.

## Architecture

The React 18 and Vite frontend uses React Router 7 and CSS design tokens. The Node.js/Express API uses MongoDB through Mongoose, with role and workspace checks on requests. Authentication uses bcryptjs for password hashing and a JWT in an HttpOnly cookie, with a Bearer-token option for API clients. PDF generation uses PDFKit; email uses Nodemailer when configured. Backend tests use the Node.js test runner and Supertest; frontend tests use Vitest and Playwright.

```text
React SPA (:5173) ── /api proxy ──> Express (:3000) ──> MongoDB
                                      ├── authentication and role/workspace checks
                                      ├── invoices, payments, reports and PDFs
                                      └── append-only ledger for balances
```

| Event | Ledger effect |
| :--- | :--- |
| Invoice sent | `CHARGE` increases the balance owed. |
| Payment recorded | `PAYMENT` decreases the balance owed. |
| Unpaid invoice voided | `REVERSAL` offsets the invoice charge. |

Invoice totals, ledger entries and payment amounts are stored as integer minor units (paise for INR). The app calculates balances from ledger entries. Mongoose guards ordinary model-level changes to ledger entries; this is not a tamper-proof audit store. Payment retries use idempotency keys. The default standalone development mode serializes invoice mutations within a single process; the opt-in MongoDB replica-set mode uses transactions and database write conflicts to coordinate independent processes. Production startup requires transactional mode.

<a name="e-actor-wise-api-docs"></a>

See the [API reference](docs/api.md) for routes, role boundaries and examples. See [transactional financial writes](docs/FINANCIAL_TRANSACTIONS.md) and [backup and recovery](docs/backup-and-recovery.md) before operating a database.

## License

InvoiceFlow is released under the [MIT License](LICENSE). Third-party dependencies retain their own licenses.

## Invoice management

- In **Invoices**, search by client name or invoice number. Filters use inclusive UTC issue dates and invoice totals in the selected currency. Select rows on the current page to export CSV or a ZIP of PDFs. Changing pages or filters clears the selection.
- **Duplicate** starts a separate draft with a blank due date and no schedule. **My templates** stores reusable line items, rates, terms and branding. Uploaded PNG and JPEG images are resized on a white background for the PDF.
- Unsubmitted changes and named templates are stored in the current browser profile under the account ID. They can include signatures and persist after logout. Use a private device. **Discard changes** removes the current recovery copy. **Create draft** or **Save changes** saves the invoice on the server.
- The server rounds each line to a minor currency unit, subtracts the percentage discount and applies tax to the discounted subtotal. Payment terms are printed instructions. The due date controls reminders.
- Weekly, monthly and yearly schedules start on first send. The server checks at startup and every minute, catching up one missed period per schedule per check. Months with fewer days use the last day and return to the original day when available. Each occurrence creates a draft with a fresh number and the original issue-to-due interval. Review and send each draft manually. Use **Active schedules** to open the original and stop future drafts. Voiding the original also stops the schedule.

## Clients and payments

Open **Payments** to search by invoice, method, reference or client and filter by payment status. Select a client name to see their contact information, invoice balances, monthly revenue, payments and statement. Both parties can download PDF receipts for completed payments. Reversed payments have no downloadable receipt.

The client portal offers **Outstanding** and **Overdue** filters. Open an invoice to see its remaining balance, payment instructions and timeline. The amount in a downloaded PDF is a snapshot. Check the portal before paying.

### Optional configuration

Configure these values in the local backend/.env and restart the backend. Leave them blank for the offline demo. Never commit credentials or put them in frontend variables.

- **Email** uses the existing Gmail transport with EMAIL_USER and EMAIL_PASS. When configured, the client receives an invoice email on send and a receipt for each new partial or full payment, including Razorpay captures. Duplicate confirmations do not resend receipts. Delivery is best effort. An email failure does not undo payment or trigger automatic retries. On an open invoice, select **Enable reminders** to opt in. The backend checks at startup and every 15 minutes. It sends at most one reminder per stage, starting three days before the due date, on the date, one day later and seven days later (UTC). If a stage was missed, only the current stage is eligible. Paid and void invoices, archived clients and suspended freelancers are skipped. New recurring drafts require separate opt-in.
- **Merchant** uses PAYMENT_FREELANCER_ID, the MongoDB User ID of the freelancer who owns the configured payment accounts. This installation supports one configured merchant. Other freelancers can still record payments manually.
- **UPI** uses UPI_ID for that freelancer's verified payment address. Open INR invoices show a QR code in the portal and PDF. Confirm the transfer independently before recording a manual UPI payment.
- **Razorpay** uses RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET. Start with test credentials and automatic capture. Configure payment.captured delivery to the public HTTPS endpoint at /api/razorpay/webhook and set the matching RAZORPAY_WEBHOOK_SECRET separately. See [Standard Checkout](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps/) and [webhook validation](https://razorpay.com/docs/webhooks/validate-test/). Checkout uses the full remaining INR balance. The server checks order ownership, signatures, capture status, currency and amount before posting a payment. Signed webhooks allow confirmation if the checkout window closes. A provider payment ID is recorded only once.
- **Reconciliation** remains manual for refunds, disputes and captured amounts that exceed a changed balance. Check Razorpay before retrying an unconfirmed payment. A ledger reversal does not issue a gateway refund. Use test mode until you have reviewed reconciliation, webhook delivery, database durability and deployment security.

## Expenses and financial reports

- Choose a currency in the header. INR, USD, EUR, GBP, CAD, AUD, SGD and AED are kept separate in lists, totals and reports. No exchange rates are applied. Amounts are stored in hundredths of the invoice currency. The selected currency is saved per browser tab. Invoice detail pages always show the invoice's currency.
- Use Expenses to record purchases already paid. Filter by month, category or vendor, download the filtered CSV, and attach one PDF, JPEG or PNG up to 3 MB per expense. Removing an expense also removes its attachment.
- Reports uses UTC calendar months and years. The management profit estimate uses posted invoice charges excluding billed tax, less void reversals and expenses on their paid date. Collections include invoice tax and subtract payment reversals. Backdating a payment does not change its ledger posting date.
- Receivables ageing and the forecast always use current balances. The forecast groups unpaid amounts due in the next 90 days into three 30-day windows starting today. It assumes timely collection and spending at the rate of the last 90 complete days. It excludes overdue invoices, drafts, future recurring invoices and opening bank balances. Use Export CSV for the figures or Print / PDF for a printable report.
- The INR editor offers GST fields for a single HSN/SAC classification and rate, with either CGST plus SGST or IGST. Entries are format checked only. Confirm tax treatment and invoice details before sending. Reverse charge, multiple tax rates, e-invoicing and return filing are outside this feature. See [CBIC invoice rules](https://cbic-gst.gov.in/gst-invoice-rules.html).

## Workspace features

- Open **Search** or press Ctrl+K / Command+K. Results are limited to the current role and workspace. Search pages, invoice numbers, descriptions and payment references. Freelancers can also find clients and expense vendors. Admins can search users.
- Open the bell to refresh recent events and mark them read. The dashboard **Customize** button saves visible widgets per person and workspace.
- Open the gear for your business name, address, phone, currency and payment defaults. New drafts snapshot business contact details. A new original invoice uses the selected currency and profile defaults. Previously saved drafts keep their own details.
- Under **Team access**, add another existing freelancer by account email. Access takes effect immediately without an email invitation. Every member can read all workspace records and download attachments. Billing, client management, payments and expense changes require separate grants. Only the owner can manage access or edit the profile. Members can reload to see the workspace picker. Revocation blocks further requests, but cannot recall downloaded files, local templates or previously viewed data.
- The admin **Audit history** shows the last 100 authenticated write requests and 24-hour activity counts, including denied actions. It records the actor, workspace, route, response status and time. It excludes draft suggestions, request bodies, reads, unauthenticated attempts and background jobs. This is an operational activity log, not a tamper-proof compliance archive.
- **Suggest description** in the editor and **Draft reminder** on an open invoice generate editable text. Without a model, the assistant ranks prior descriptions in this workspace and offers templates. For generative drafting, run Ollama on the backend host, set OLLAMA_MODEL to an installed local model in backend/.env, and restart the API. The server sends the context to the [Ollama generate endpoint](https://docs.ollama.com/api/generate) on 127.0.0.1:11434. Review before applying or copying. Drafting never sends email.
- For installation, serve the frontend production build over HTTPS or localhost and route /api to the backend. Use the browser's install option where supported. The production service worker caches only public icons, the manifest and reconnect page. Financial records require a connection. The draft editor and templates retain their own browser storage as described above.
