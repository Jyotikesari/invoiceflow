# Backup and recovery rehearsal

InvoiceFlow stores invoices, clients, payments, audit/workspace records and receipt
attachments in MongoDB. The recovery CLI creates a **logical backup of one named
InvoiceFlow database**, verifies its archive checksum, and restores it into a
different, unused database. It is not an application export, tenant data export,
or a production deployment/migration tool.

## Requirements and precautions

- Linux or another POSIX system with owner-only file permissions, Node.js and
  backend dependencies installed (`cd backend && npm ci`).
- Official [MongoDB Database Tools](https://www.mongodb.com/docs/database-tools/installation/)
  (`mongodump` and `mongorestore` on PATH) compatible with your MongoDB version.
  Use a target running the same major version/feature compatibility version as
  the source. The CLI rejects a different server major version, but the operator
  must confirm compatible feature compatibility settings. The recovery CLI was exercised with MongoDB 7 and Database Tools
  100.20.1.
- Use **disposable, synthetic data for rehearsal**. Stop all InvoiceFlow
  application processes and workers, including recurrence and reminders, and
  any other database writers before backup or reconciliation. For restoration,
  ensure no process or application writes to the target. Leave the MongoDB
  server available. The `--quiescent` flag is your explicit assertion of this
  maintenance window, **not** a lock or an atomic snapshot.
- Make a private backup parent directory outside the repository, synced folders,
  or web server roots. The archive includes password hashes, invoices, payment
  references, client information, audit records, receipt files and other private
  database contents. Treat the manifest as sensitive metadata too.

The recovery CLI never loads the application's `.env` or uses `MONGO_URI`.
It requires an explicit `INVOICEFLOW_RECOVERY_URI` with the selected database
in the URI path and the identical `--database` argument. Supply only the
permissions needed for that source or target; use authenticated, secured
database access for any deployment beyond a disposable local rehearsal.
The URI is passed to the database tools via a short-lived private config file,
not a command-line argument. Do not paste credentials into public logs or shell
history. For passwords in connection URIs, use a secure prompt or secret manager;
the example below uses an unauthenticated disposable **loopback-only** MongoDB.

## 1. Back up

From the backend directory:

```sh
mkdir -m 700 "$HOME/invoiceflow-backups"
export INVOICEFLOW_RECOVERY_URI='mongodb://127.0.0.1:27017/invoiceflow_dev'
node scripts/recovery.js backup --database invoiceflow_dev \
  --directory "$HOME/invoiceflow-backups/rehearsal-001" --quiescent
unset INVOICEFLOW_RECOVERY_URI
```

Choose a new directory for each backup. The tool refuses to reuse an existing
path, rejects symlinked backup directories/files and hardlinked files, and
requires private ownership/permissions. It records document counts, raw BSON
fingerprints, collection options and index-definition fingerprints, and
per-invoice financial reconciliation results. It compares database fingerprints
before and after the archive is created to catch many changes during the dump.
If the source is not reconcilable or changes during the operation, no completed
manifest is written. A partial directory is not a usable verified backup;
retain it securely for investigation or delete it intentionally. Never erase the
only copy of a damaged database: use an isolated native MongoDB rescue backup
if reconciliation prevents this tool from creating a verified archive.

A successful backup has two files: `data.archive.gz` (MongoDB BSON archive with
indexes and metadata) and `manifest.json` (completion marker and fingerprints).
Keep both together. Backups use 0700 directories and 0600 files on POSIX;
**they are compressed, not encrypted**. Store them on encrypted storage with
restricted access and an independent secure copy. Consider retention and
secure deletion separately; the tool never expires or uploads backups.

## 2. Verify offline

```sh
node scripts/recovery.js verify --directory "$HOME/invoiceflow-backups/rehearsal-001"
```

This checks the private file/directory permissions, manifest shape, archive length
and SHA-256. It needs no MongoDB connection and does not write anything. A
checksum detects accidental corruption but does not authenticate a manifest
whose contents an attacker could also replace. Use only trusted backups; a
successful offline verification is not proof a database can be recovered.

## 3. Restore only into a new, empty database

Choose a different database name in the form `NAME_restore_SUFFIX`.
Plan the restore first (offline, no write):

```sh
node scripts/recovery.js restore --database invoiceflow_restore_rehearsal001 \
  --directory "$HOME/invoiceflow-backups/rehearsal-001"
```

When the target is confirmed unused and all target writers are stopped, explicitly
supply the target URI and apply:

```sh
export INVOICEFLOW_RECOVERY_URI='mongodb://127.0.0.1:27017/invoiceflow_restore_rehearsal001'
node scripts/recovery.js restore --database invoiceflow_restore_rehearsal001 \
  --directory "$HOME/invoiceflow-backups/rehearsal-001" --apply --quiescent
unset INVOICEFLOW_RECOVERY_URI
```

The CLI refuses to restore into the source database or a target with any existing
collection, even an empty one. It never runs `--drop`, replaces existing
collections, replays an oplog, changes the application connection or starts
InvoiceFlow. It checks a private staged copy before restoring, remaps only
the original database's namespace, stops on restore errors, and compares all
restored collection counts, BSON documents, options, index definitions and
reconciliation results. The staging and temporary connection config are removed
when the command finishes normally or fails. Abrupt process termination can leave
private temporary files in the system temporary directory; inspect and remove
only files from that interrupted recovery.

If any restore step fails or the restored state differs from the verified
manifest, **do not use the target**. It may contain partial records. Keep the
source unchanged, review the error, and use a new empty target for another
rehearsal. The tool does not delete partial restores automatically. Its target
emptiness check is not a concurrency lock; use an isolated server or prevent all
other writers.

Review the recovered database with a separate application instance and external
integrations disabled before even considering a manual cutover. Check client and
workspace access, invoice PDFs and receipts, financial reports, and ledger
balances. Reconfiguring the application is an independent operator decision. Do
not enable recurrence, reminder emails or payment webhooks against both old and
restored instances. Restoring a historical database may revive older account
status, membership and token-version records; rotate the session-signing secret
and review account access before any cutover.

## 4. Reconcile financial records without change

```sh
export INVOICEFLOW_RECOVERY_URI='mongodb://127.0.0.1:27017/invoiceflow_restore_rehearsal001'
node scripts/recovery.js reconcile --database invoiceflow_restore_rehearsal001 --quiescent
unset INVOICEFLOW_RECOVERY_URI
```

The tool checks BSON ObjectId types for core record identities and references before matching ownership. A 24-character string is not a valid ObjectId reference, even if its text matches. It checks invoice/client ownership and invoice-local charge, payment and
reversal relationships, payment scope and exact integer minor-unit amounts,
duplicate/missing entries, invoice statuses and balances, plus orphan payments
and ledger entries. It never mixes currencies; invoice balances are checked
individually. It prints counts and issue categories, not customer names, account
identifiers, monetary amounts or payment references. Nonzero issue counts cause
a nonzero exit code; **no repair or mutation is performed**. Standalone
legacy ledger entries are counted and checked for basic scope/amount/direction,
not reconciled to an invoice or silently discarded.

## Boundaries and remaining deployment work

- The tool is a single-database logical backup, not point-in-time recovery,
  replica-set oplog recovery, encryption, external file backup, scheduled
  rotation, or a complete disaster-recovery policy. Database users/roles,
  application secrets, signing keys and external payment/email configuration
  need separate secure backup and recovery procedures. BSON receipt data is
  included; non-database files are not.
- This CLI is designed for the current prototype's ordinary collections and
  indexes, not views, exotic collection names, or very large databases.
  Reconciliation holds minimal invoice/payment/ledger fields in memory and
  fingerprints walk all documents. Rehearse on a compatible isolated server.
- Reconciliation validates recorded invoice/ledger/payment relationships, not
  independently verified bank settlements, tax compliance, or fraud detection.
- Audit path redaction minimizes new authenticated mutation logs and historical
  paths displayed in the admin interface; it does not erase existing stored
  records, record every auth failure, or provide tamper-evident audit storage.
  Current development email diagnostics can still include recipient/subject
  information; review and minimize other application logs independently.
- Receipt MIME, canonical Base64, size and leading magic bytes are checked,
  including on download. This is not complete PDF/image parsing, antivirus
  scanning, or protection from malicious file contents. Never open an untrusted
  receipt just because its MIME type was accepted. A robust deployment still
  needs independent security review, transport security, access and retention
  controls, monitoring, and tested backup procedures.

## Run the automated recovery test

Use a separate disposable loopback MongoDB instance. The optional integration
test generates randomly named databases, exercises the actual CLI and native
MongoDB Database Tools, and deletes only its generated databases on completion.
It deliberately refuses any test URI other than the local sentinel format.

```sh
INVOICEFLOW_RECOVERY_TEST_URI='mongodb://127.0.0.1:37202/invoiceflow_recovery_test' \
  node --test tests/reconciliation.test.js tests/recovery.integration.test.js
```

Use the port of your disposable server. Without the opt-in environment variable,
the integration test is skipped; the pure reconciliation tests still run.
