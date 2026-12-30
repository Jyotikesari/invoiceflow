# InvoiceFlow API reference

This reference covers the main development endpoints. Routes below use the `/api` prefix except [the health endpoint](#health). Authenticated requests use the HttpOnly `token` cookie or an `Authorization: Bearer <jwt>` header. JSON errors generally contain `message` and may include `errors`. This is a development prototype, not a production API or stability guarantee.

Where supported, the `X-Currency` header selects a currency. Invoice totals, ledger amounts and payment amounts are integers in the currency's minor units, such as paise for INR. Invoice line-item unit prices and the invoice list's `min`/`max` filters use major currency units, such as rupees for INR. No exchange rates are applied.

## Public / Auth

| Method | Path | Role | Body or result |
| :--- | :--- | :--- | :--- |
| POST | `/auth/register` | Public | `{ name, email, password, role: "FREELANCER" }` → `201 { user }`; public registration also supports `CLIENT` |
| POST | `/auth/login` | Public | `{ email, password }` → `200 { user }` and HttpOnly cookie |
| POST | `/auth/logout` | Signed in | Clears the authentication cookie |
| GET | `/auth/me` | Signed in | Returns `{ user }` |
| POST | `/auth/logout-all` | Signed in | Revokes existing tokens for the account |
| POST | `/auth/change-password` | Signed in | `{ currentPassword, newPassword }` |

## Freelancer: clients

| Method | Path | Purpose |
| :--- | :--- | :--- |
| POST | `/clients` | Creates a client. With `createLogin: true`, the response includes a temporary password shown once. |
| GET | `/clients` | Lists clients in scope; supports `archived` |
| GET / PUT | `/clients/:id` | Reads or updates a client |
| PATCH | `/clients/:id/archive` | Sets `{ archived: true }` to archive or `false` to unarchive |
| GET | `/clients/:id/statement` | Paginated ledger statement with running balances. Supports `startDate`, `endDate`, `page` and `limit`. Date-only bounds use UTC calendar days and include the full end date. |

## Freelancer: invoices and payments

| Method | Path | Purpose |
| :--- | :--- | :--- |
| POST | `/invoices` | Creates a draft and calculates totals on the server |
| GET | `/invoices` | Lists invoices in scope with computed `isOverdue`; supports status, client, search, date and amount filters, sorting and pagination |
| GET | `/invoices/:id` | Returns invoice detail with payments and ledger entries |
| PUT / DELETE | `/invoices/:id` | Updates or deletes a draft; non-draft invoices are rejected |
| POST | `/invoices/:id/send` | Moves a draft to sent and posts one charge |
| POST | `/invoices/:id/void` | Voids a sent invoice without completed payments and posts a reversal |
| GET / POST | `/invoices/:id/payments` | Lists invoice payments or records an idempotent payment |
| POST | `/invoices/payments/:id/reverse` | Reverses a completed payment in the ledger; does not issue a gateway refund |
| GET | `/payments` | Lists workspace collections |
| GET | `/invoices/:id/pdf` | Downloads an invoice PDF |
| GET | `/payments/:id/receipt` | Downloads a receipt for a completed payment |
| POST | `/invoices/:id/stop` | Stops generating future drafts from a recurring invoice |
| PATCH | `/invoices/:id/reminders` | Enables or disables email reminders |

Example: record ₹2,000.00 against a synthetic INR invoice.

```http
POST /api/invoices/<id>/payments
Content-Type: application/json

{ "amount": 200000, "method": "UPI", "reference": "DEMO-1", "idempotencyKey": "example-key-1" }
```

A successful request returns `200` with the `payment`, `remainingBalance` and `invoiceStatus`. Retrying on the same invoice with the same key returns the existing payment and an already-recorded message without creating a second payment.

## Freelancer: analytics and expenses

| Method | Path | Purpose |
| :--- | :--- | :--- |
| GET | `/analytics/summary?months=6` | Invoice and payment KPIs, monthly revenue, status breakdown, top clients and overdue invoices |
| GET | `/finance/reports` | Financial report for the requested period and currency |
| GET / POST | `/finance/expenses` | Lists or creates expenses |
| PUT / DELETE | `/finance/expenses/:id` | Updates or deletes an expense |
| GET | `/finance/expenses/:id/receipt` | Downloads an expense attachment |

## Client portal

| Method | Path | Purpose |
| :--- | :--- | :--- |
| GET | `/invoices` | Client's own issued invoices only, paginated. Add `includePayments=true` to include completed payments for the invoices on that page. |
| GET | `/invoices/:id` | Client's own issued invoice detail; drafts are not accessible |
| GET | `/invoices/:id/pdf` | Client's own issued invoice PDF |
| GET | `/payments/:id/receipt` | Client's own completed-payment receipt |

For an invoice configured for Razorpay, the portal calls `POST /invoices/:id/checkout` and `POST /invoices/:id/confirm`. The configured provider can also deliver capture events to `POST /api/razorpay/webhook`. These optional integrations are not needed for the local demo. See [the setup notes](../README.md#optional-configuration) before enabling them.

## Admin

Admin access is read-only for financial records.

| Method | Path | Purpose |
| :--- | :--- | :--- |
| GET | `/admin/overview` | User and invoice counts and ledger-derived totals |
| GET | `/admin/users` | User directory, with `search`, `role`, `status`, `page` and `limit` |
| PATCH | `/admin/users/:id/status` | Accepts `ACTIVE` or `SUSPENDED`; cannot change the caller or another admin |
| GET | `/admin/invoices` | Read-only invoice audit list |
| GET | `/workspace/audit` | Recent authenticated write activity |

## Workspace

| Method | Path | Purpose |
| :--- | :--- | :--- |
| GET | `/workspace` | Business profile, preferences and memberships visible in the current workspace |
| GET | `/workspace/search?q=...` | Search in the current role and workspace |
| GET | `/workspace/notifications` | Recent events visible to the current role |
| PATCH | `/workspace/preferences` | Updates dashboard widget visibility or read notifications |
| PUT | `/workspace/business` | Updates the workspace business profile; owner only |
| PUT / DELETE | `/workspace/members` / `/workspace/members/:id` | Grants or revokes access for existing freelancer accounts; owner only |
| POST | `/workspace/draft` | Generates editable draft text; does not send email |

## Health

`GET /health` has no `/api` prefix. It returns `200 {"status":"ok","db":"connected"}` when the database is connected, or `503 {"status":"unavailable","db":"disconnected"}` otherwise.

## Ledger and access notes

- A sent but unpaid invoice can be voided. An invoice with completed payments cannot be voided without first resolving those payments. Refunds are not automatic.
- The app computes whether a sent or partially paid invoice is overdue from its due date when it is read. It does not store a separate overdue status.
- Team members with access to a freelancer workspace can read its records. Changes require the corresponding grant. A client cannot view another client's invoices or drafts, and an admin cannot edit invoices, payments or ledger entries through admin routes.
- For local setup and tests, see the [README](../README.md#quick-start).
