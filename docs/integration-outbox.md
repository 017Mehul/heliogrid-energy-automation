# Durable integration delivery

Apply `migrations/001_create_automation_leads.sql` followed by migrations 002–004 on a staging database. For an existing schema, apply migrations 002–004 before deploying this implementation. A successful lead response confirms database storage; it does not confirm that configured external integrations delivered.

A lead and one job per configured provider are inserted atomically. Sandbox submissions never create delivery jobs. Public requests do not contact providers. The results view explains the points that contributed to the lead score.

No worker schedule is enabled by this branch. An operator may configure a trusted scheduler to POST to `/api/drain-outbox` with an `Authorization: Bearer …` header using the server-side `CRON_SECRET`. Both live-integration switches and the separate `OUTBOX_WORKER_ENABLED=true` switch must be explicitly enabled. Each request claims at most one job; overlapping requests use PostgreSQL row locking and leases. Failed deliveries back off and stop after four sends. An operator can inspect states in `automation_integration_outbox` (including terminal failures).

Delivery is at least once: if a worker loses its lease after an external send, Slack or another provider without deduplication can receive duplicates. Webhook receivers should honor the stable `Idempotency-Key`; email receives the same key on every retry. The worker returns no lead data. Do not configure live provider secrets in previews or send real test leads.

For a safe database-backed staging verification, apply all migrations to a dedicated disposable database, enable sandbox mode, submit synthetic data using the form, and verify that the workflow ID exists in `automation_leads` while the outbox contains no row for it. Use fake/injected providers for live-mode delivery tests.

## Redacted replay

Set a separate server-only `WORKFLOW_RECEIPT_SECRET` of at least 32 random characters to enable the refresh button. An in-memory, 15-minute signed receipt is bound to the submitted workflow. The replay response includes stored score components and current integration status only, not name, email, phone, or message. No receipt is persisted in browser history. If not configured, intake and worker operation are unchanged, and replay stays hidden.

See the [production readiness checklist](readiness.md) for verified TLS, migration 004, the private health route and explicit worker activation.
