# Quotations, branded PDF layouts and a future multi-rate design

## Quotation workflow

- Select **Quotations → New quote** and choose a client, line items, rates, validity date and branding. The server calculates all totals in integer currency minor units using the same single-rate calculation as invoices. Unit prices must have no more than two decimal places; sub-minor-unit prices are rejected instead of silently rounded. Previously stored documents are not rewritten.
- Save the estimate, download its distinctly labelled quotation PDF and share it yourself. Quotes are immutable snapshots, separate from invoices, payments, schedules and ledger entries. For a revision, create another quote; existing quote PDFs do not change if client details change.
- Once the client accepts, select the actual invoice due date and **Create invoice draft**. It uses the quote's reviewed amounts, currency, items, rates, terms and artwork. The invoice is editable and remains a draft until the normal Send action. An expired quote is highlighted but does not prove acceptance.
- If conversion is retried (including simultaneous requests), it returns the same invoice, not another charge. In transactional mode the claim, draft, counter and conversion receipt commit atomically; a known rolled-back transaction can be retried. In standalone development mode the durable initial claim is intentionally fail-closed if creation is interrupted. If the draft is deleted, its source quote retains a conversion receipt and cannot recreate it. A standalone interrupted claim checks for an existing invoice and otherwise reports the pending/interrupted state; it does not guess whether a write succeeded. Create a new quotation if necessary.
- Shared-workspace billing permissions control creation and conversion; quote access is limited to the owning freelancer or authorized workspace members. The public client portal and admin routes do not expose quotes.

Endpoints: `GET /api/quotes` (currency header and pagination), `POST /api/quotes` (same supported invoice content fields, with date-only `validUntil`), `GET /api/quotes/:id`, `GET /api/quotes/:id/pdf`, `POST /api/quotes/:id/convert` with a date-only `dueDate`. No email, provider, payment or ledger operation is performed by quote routes.

The Classic, Indigo and Forest PDF designs keep text and logo within measured header areas, apply template-specific tints and repeat the line-item header on continuation pages. Preview is indicative; download the PDF for the final rendering.

## Multiple tax rates (not implemented)

Current invoices and quotes use one tax rate and optionally one GST mode/classification for the whole document. Supporting line-level rates correctly affects persisted totals, drafts, recurrence, GST summaries, exports, reports, payment charges, ledger reconciliation and historical PDF reproducibility. It is deliberately deferred rather than adding a form that misstates amounts.

Proposed additive design:

1. Preserve legacy single-rate records and outputs exactly. New opted-in documents store a calculation version and an immutable financial snapshot including line subtotal, applied discount, taxable amount, tax code/rate and rounded tax amount in minor units. Validate bounded integer basis-point rates on the server; use integer/rational arithmetic with explicit rounding rules.
2. Define allocation for invoice discounts (e.g. integer largest remainder proportional to each pre-discount line, with stable original-line order for ties). Allocate before calculating each tax group. Define whether grouped vs line-level rounding is required and how GST component splits reconcile; have the accounting rules reviewed first.
3. Server computes subtotal, allocated discounts, group taxes and total exactly once. The frontend preview uses the identical versioned algorithm or a server calculation endpoint. Existing invoice/payments API total fields stay compatible; never trust client-supplied totals.
4. Save tax snapshots on every draft/quote save. Conversion and recurrence retain the same calculation version; sent/void/paid documents retain historical snapshots. Reports, CSV/PDF, portal and statements render explicit tax breakdowns without rewriting historical balances.
5. Tests: legacy golden totals/PDFs and ledger equality, fractional quantities, zero/100% discounts and rates, odd minor-unit splits, largest-remainder ties, mixed exempt/taxable lines, safe-integer limits and malformed values, quote conversion, recurrence, partial/full/reversed payments and void. Add browser parity and PDF extraction tests across supported currencies and mobile layouts. Obtain domain review before making any tax compliance claims.

No tax-law or jurisdiction-specific compliance is implied by either the present single-rate estimator or this design.
