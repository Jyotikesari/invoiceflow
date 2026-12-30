# Changelog

Selected user-facing changes in the default branch. These entries describe merged work, not published releases.

## Unreleased

### Added

- Opt-in transactional financial writes on MongoDB replica sets, read-only reconciliation, private backup/verify/restore tooling and fail-closed financial integrity checks.
- Immutable quotations with branded PDF downloads and idempotent conversion into editable invoice drafts; improved multipage PDF layouts.
- Standalone read-only sample workspace built from the real frontend with fictional records and no application backend.
- Receipt validation and audit route redaction, plus non-sensitive server errors.
- Audit follow-up: reject malformed JPEG artwork and sub-minor-unit prices, validate BSON reference types during recovery, refuse stale counters and missing required indexes without auto-repair, and make quote claim rollback atomic in transactional mode.

- Contributor issue and pull request templates, conduct and security policies, native quick start and local Docker Compose development guidance, plus a proposed roadmap.
- CI for frontend, backend and dependency review, and Dependabot update configuration.

- Invoice and collections workspace features: invoice search and filters, recurring drafts, exports, paid-payment receipts, expenses and reports, workspace grants, and admin activity views ([#15](https://github.com/StillnWater/invoiceflow/pull/15)).
- Best-effort email receipts for newly recorded payments when email is configured. Duplicate confirmations do not send a second receipt ([#16](https://github.com/StillnWater/invoiceflow/pull/16)).
- README screenshots of the freelancer dashboard, invoice management and client portal using synthetic demo records ([source commit](https://github.com/StillnWater/invoiceflow/commit/474a32badd5ef33ae5bc16c35b2af965e005b729)).

### Fixed

- Keep totals aligned for fractional quantities in the freelancer and client invoice views ([#5](https://github.com/StillnWater/invoiceflow/pull/5)) and in invoice PDFs ([#12](https://github.com/StillnWater/invoiceflow/pull/12)).
- Paginate client invoices and include payments for the authorized invoices on the current page ([#7](https://github.com/StillnWater/invoiceflow/pull/7)).
- Include the full selected end date in client statements and keep totals and running balances consistent across pages ([#8](https://github.com/StillnWater/invoiceflow/pull/8), [#13](https://github.com/StillnWater/invoiceflow/pull/13)).
- Keep keyboard focus in client and payment dialogs and restore it on close ([#9](https://github.com/StillnWater/invoiceflow/pull/9)).
- Keep the displayed freelancer invoice list aligned with the active filter and request ([#14](https://github.com/StillnWater/invoiceflow/pull/14)).

### Compatibility notes

- Use Node.js 22.12 or newer and a local MongoDB server for development. See [Quick start](README.md#quick-start).
- Production startup now requires `FINANCIAL_WRITE_MODE=transactional` and a suitable replica set with existing required indexes; local standalone development remains supported. No existing data is migrated automatically.
- Multiple tax rates are designed but not implemented, and backups are not automatically encrypted.
- Upgrading does not rewrite preexisting ledger entries. Reconcile data created before the reversal fixes separately before relying on historical balances.
- Email and payment integrations remain optional. Check the [configuration and reconciliation notes](README.md#optional-configuration) before using those integrations outside the local demo.
