# InvoiceFlow roadmap

This is a proposal for how to improve the development prototype, not a release schedule. Check the [open issues](https://github.com/StillnWater/invoiceflow/issues) for scope and current status before starting work.

## Already in the project

- Freelancer invoice creation, sending, recurring drafts, PDF and CSV export, and payment and receipt tracking.
- Client portal, scoped client statements and read-only admin views of financial records.
- Multiple currencies kept separate, expenses and reports, workspace access grants, and optional email, payment and drafting integrations.
- Reproducible local demo data, a contribution guide and automated test suites.
- A standalone, read-only [synthetic-data demo](docs/demo.md), immutable [quotations with draft conversion and branded PDFs](docs/quote-and-tax-design.md), opt-in [transactional writes](docs/FINANCIAL_TRANSACTIONS.md), and [backup and restore rehearsal tools](docs/backup-and-recovery.md).

## Near-term priorities

1. **Make it easy to contribute.** Keep starter issues scoped and reproducible, make the local setup and verification steps easy to follow, and run tests consistently on pull requests. See [good first issues](https://github.com/StillnWater/invoiceflow/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
2. **Keep UI state accurate across filters and delayed requests.** Cover the client archive toggle ([#17](https://github.com/StillnWater/invoiceflow/issues/17)), invoice pagination ([#19](https://github.com/StillnWater/invoiceflow/issues/19)), workspace search ([#21](https://github.com/StillnWater/invoiceflow/issues/21)) and admin filters ([#22](https://github.com/StillnWater/invoiceflow/issues/22)) with focused regressions.
3. **Make editing and reporting predictable.** Fix year selection in reports ([#18](https://github.com/StillnWater/invoiceflow/issues/18)) and keep the description selector in sync when drafts are regenerated ([#20](https://github.com/StillnWater/invoiceflow/issues/20)).

4. **Versioned tax calculations.** Review the [multiple-tax-rate design](docs/quote-and-tax-design.md#multiple-tax-rates-not-implemented) before implementation; do not rewrite legacy invoice totals.

## Before production use

- Validate the replica-set transactional mode across multi-node failover, abrupt process termination, real deployment topology and historical-data reconciliation. Standalone remains development-only.
- Rehearse backup/restore and manual cutover on authorized synthetic copies. Review encrypted backups, storage permissions, migrations, gateway order creation, refunds and payment disputes; no automatic historical rewrite or external refund is implemented.
- Review deployment configuration, tenant boundaries, and the handling of attachments and personal or financial records. Keep testing and demos on synthetic data.

## First tagged release

Before selecting a version or tagging a release, verify a clean installation and the supported checks, document migration and known limitations, and finalize the [changelog](CHANGELOG.md). The maintainer will decide the release scope and timing; no date or version is committed here.
