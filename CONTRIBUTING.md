# Contributing to InvoiceFlow

Bug reports, tests, documentation, and focused improvements are welcome. Please follow the [code of conduct](CODE_OF_CONDUCT.md). For a suspected vulnerability, follow the [security policy](SECURITY.md) rather than opening a public bug report.

## Pick an issue

- Look for an [unassigned good first issue](https://github.com/StillnWater/invoiceflow/issues?q=is%3Aissue+is%3Aopen+no%3Aassignee+label%3A%22good+first+issue%22) or a task labeled `help wanted`.
- To claim an issue, leave a comment saying you would like to work on it. The maintainer assigns an unclaimed issue to the first person who asks. Check the assignment before starting so people don't duplicate work.
- Discuss larger changes in an issue before you implement them. If you can't continue with an assigned issue, leave a note so it can be reassigned.

## Local development

Fork the repository, clone your fork, and create a branch from the default branch. Install Node.js 22.12 or newer and start a local MongoDB instance for development. From the repository root:

```sh
npm ci
npm ci --prefix backend
npm ci --prefix frontend
```

If you don't have `backend/.env`, copy [the example](backend/.env.example). Set `MONGO_URI` to your disposable local development database and choose a unique local `JWT_SECRET`. The default frontend uses Vite's API proxy; see the [README](README.md) for setup details, optional settings, and demo accounts.

```sh
npm run seed
npm run dev
```

Open <http://localhost:5173>. Seed only a disposable development database. Never use demo credentials on a public deployment or commit credentials, personal information, real invoices, or payment data.

## Test your change

Run backend tests with a separate, disposable MongoDB database. The suite drops test databases; never point `TEST_MONGO_URI` at development or production data.

```sh
TEST_MONGO_URI=mongodb://127.0.0.1:27017/invoiceflow_test npm test
```

For frontend changes, run the unit tests and build, then manually verify the affected screens using synthetic records.

```sh
npm --prefix frontend test -- --run
npm --prefix frontend run build
```

The browser regression scripts use the built frontend and synthetic API responses. With Playwright Chromium installed, run:

```sh
npm --prefix frontend run test:modal
npm --prefix frontend run test:invoice-filters
```

To install the browser, run `npx playwright install chromium --only-shell` from the `frontend` directory after installing dependencies.

## Submit a pull request

- Keep the change focused and link the relevant issue. Explain what changed, why, and what you tested. A draft pull request is fine if you need early feedback.
- Add or update regression tests when behavior changes. Note any checks you couldn't run. If you change ledger or authorization behavior, include tests for the safeguards that must still hold.
- Disclose substantive AI assistance and verify the resulting code and documentation.
- The maintainer checks the scope, relevant tests, and safeguards before merging. Respond to review feedback and report any new limitations.
- By contributing, you agree that your contributions are made available under the project's [MIT License](LICENSE).
