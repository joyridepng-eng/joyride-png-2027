# JoyRide PNG — Production Launch & Disaster Recovery Runbook

> **Safety Gate**: Do NOT deploy or switch real payments/SMS on until every `FAIL` and `NOT VERIFIED` item in the Production Readiness Checklist is cleared and approved.

## 1. Environment Separation
- **Development**: `config/env/development.env.example` (local JSON fallback allowed, Demo Mode allowed, dev admin session allowed).
- **Staging**: `config/env/staging.env.example` (`NODE_ENV=production`, `REQUIRE_STRICT_PROD=true`, isolated PG DB, sandbox payment/SMS keys, `VITE_ALLOW_DEMO_MODE=true` optional for QA only).
- **Production**: `config/env/production.env.example` (`NODE_ENV=production`, `REQUIRE_STRICT_PROD=true`, `ALLOW_DEMO_MODE=false`, `VITE_ALLOW_DEMO_MODE=false`, managed PG with TLS cert verification, live secrets injected via cloud secret manager).

## 2. Build & Start Commands
- Build frontend bundle: `npm run build`
- Type-check: `npm run lint`
- Start server (Node 22+ native strip-only TS compatible): `NODE_ENV=production node server.ts`
- Alternative start (via `tsx`): `NODE_ENV=production npx tsx server.ts`

## 3. PostgreSQL Provisioning, Migrations & Rollback
1. Provision a managed PostgreSQL 15+ instance (Render Postgres, Cloud SQL, or RDS) with TLS enabled, daily automated PITR snapshots, and private network access.
2. Set `DATABASE_URL`, `DATABASE_SSL=true`, `DATABASE_SSL_REJECT_UNAUTHORIZED=true`.
3. Check migration status (non-destructive): `npm run db:migrate:status`
4. Apply pending migrations safely inside advisory-locked transactions: `npm run db:migrate`
5. If importing legacy `.joyride-data.json` for initial bootstrap (verify row counts first): `npm run db:import-json`
6. Rollback procedure (ONLY with explicit approval & fresh backup): `npm run db:rollback`

## 4. Backups, Restore Testing & Disaster Recovery (RTO / RPO)
- **Target RPO**: <= 24h (app-level encrypted snapshot) / <= 5 min (managed PostgreSQL PITR / WAL archiving — enable in cloud console).
- **Target RTO**: <= 30 min (provision standby DB -> restore snapshot -> flip `DATABASE_URL` -> verify `/readyz`).
- **Automated App Backup**: Runs on boot & every 24h (`joyride-pg-YYYY-MM-DD.enc`, AES-256-GCM encrypted with `JOYRIDE_ENCRYPTION_KEY`, 7-day rolling retention).
- **Manual Backup**: `npm run db:backup`
- **Verify Latest Backup Integrity**: `npm run db:backup -- --verify`
- **Dry-Run Restore (zero writes)**: `npm run db:restore -- --dry-run`
- **Offsite Copy**: Sync `.joyride-backups/` to encrypted cloud object storage (GCS / S3 with versioning + lifecycle policy) because container disks are ephemeral.
- **Full Restore Procedure**:
  1. Take a safety snapshot of current target DB.
  2. Run `npm run db:restore -- --dry-run <backup-file.enc>` and verify counts (`users`, `drivers`, `trips`, `payouts`, `ledger_entries`).
  3. With explicit approval, execute `npm run db:restore <backup-file.enc>`.
  4. Verify `GET /readyz`, `GET /api/admin/reconciliation` (`balanced: true`), and audit hash chain integrity.

## 5. Health, Uptime & Error Monitoring
- **Liveness probe**: `GET /livez` -> HTTP 200 `{ "status": "alive" }` (use for container restart probes).
- **Readiness probe**: `GET /readyz` -> HTTP 200 only when PostgreSQL is connected in strict production; HTTP 503 otherwise (use for load-balancer routing & uptime monitors).
- **Deep diagnostics**: `GET /api/health` -> storage mode, DB latency & pool stats, cache hit rate, gateway booleans, readiness score, last backup timestamp.
- **Structured logs**: Automatically JSON-formatted in production (`LOG_FORMAT=json`) with PII/JWT/OTP/PIN/PG-password redaction.
- **Error alerts**: Set `ERROR_ALERT_WEBHOOK_URL` (HTTPS webhook e.g. Slack/PagerDuty) to receive real-time redacted error events, and/or configure Sentry.

## 6. Secrets Rotation & Launch Day Guardrails
- Generate 4 distinct 32+ byte keys for `JOYRIDE_JWT_SECRET`, `JOYRIDE_REFRESH_SECRET`, `JOYRIDE_ENCRYPTION_KEY`, `JOYRIDE_HMAC_SECRET`.
- **Warning**: Rotating `JOYRIDE_ENCRYPTION_KEY` requires decrypting existing AES-256-GCM fields and backups with the old key first.
- After initial Super Admin claim via `JOYRIDE_BOOTSTRAP_TOKEN`, remove/rotate the bootstrap token.
- Add exact live Rider, Driver, and Admin domains to:
  1. `ALLOWED_ORIGINS` (server CORS & Socket.io origin gate)
  2. Firebase Console -> Authentication -> Authorized Domains
  3. Mapbox / Tile provider HTTP referrer allowlist
- Confirm `dist/` contains zero server secrets (`GEMINI_API_KEY`, `STRIPE_SECRET_KEY`, `DATABASE_URL`, `JOYRIDE_*`).

## 7. Pre-Launch Verification Commands
- `npm run lint`
- `npm run build`
- `npm run test:all`
- `npm run test:security`
- `npm run test:finance`
- `npm run test:dispatch`
- `npm run test:db`
- `npm run db:backup -- --verify`
- `npm run db:restore -- --dry-run`
