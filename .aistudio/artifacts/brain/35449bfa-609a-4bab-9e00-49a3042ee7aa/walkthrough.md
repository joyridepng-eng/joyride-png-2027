# Security Summary

JoyRide PNG has been audited and hardened for production deployment across PostgreSQL storage, payment & SMS gateways, Port Moresby mapping resilience, and Operations Hub access controls:

- **PostgreSQL Persistence & Transactional Financial Safety**: Replaced local `.joyride-data.json`-only persistence with a parameterized PostgreSQL (`pg` pool + SSL) storage layer (`src/server/postgres.ts`, `src/server/storage.ts`, `joyride/backend/schema.sql`) plus migration and import scripts (`npm run db:migrate`, `npm run db:import-json`). Driver payouts, trip payments, refunds, balanced double-entry ledger postings, and SHA-256 hash-chained audit entries run inside PostgreSQL transactions with row-level `SELECT ... FOR UPDATE` locking.
- **Fail-Fast Production Startup & Encrypted PII**: Added startup environment validation requiring `DATABASE_URL`, 32+ character signing/encryption/HMAC secrets, and Firebase configuration in production while preserving AES-256-GCM field encryption, HMAC-SHA256 blind indexes, and 5-minute signed document URLs.
- **Fail-Closed PNG SMS & Verified Payment Settlement**: Disabled preview OTP relays and simulated wallet/digital payment approvals when `NODE_ENV=production`. Digicel PNG, Vodafone PNG, and Telikom PNG SMS dispatch enforces per-number, per-IP, and per-device rate limits, daily spend caps, 3-attempt OTP caps, and replay protection. Payment webhooks verify provider signatures (Stripe `t=...,v1=...`, Digicel CellMoni, BSP KunduPei, and `PAYMENT_WEBHOOK_SECRET`), enforce event deduplication and amount reconciliation, and keep `super_admin` (Operations Manager) authorization gates on `K 100+` refunds and `K 200+` final payouts.
- **Mapping Resilience & CARTO Removal**: Removed all `carto.com` / `dark_only_labels` tile dependencies and CSP allowances, relying on keyless Esri Transportation and Boundaries overlays (plus optional `VITE_MAP_LABELS_URL`) with per-source tile error exponential backoff and OSRM fallback protection.
- **Operations Hub RBAC & Validation**: Preserved single Google Sign-In (`joyridepng.com`) with no duplicate credential inputs, strict role permissions (`super_admin`, `support`, `finance`), Zod validation across endpoints, Helmet CSP + `strict-origin-when-cross-origin` referrer headers, Socket.io session re-verification, and live `/api/health` readiness reporting.

## PoC Verification

- **Typecheck & Production Build**: `tsc --noEmit` (`lint_applet`) and `vite build` (`compile_applet`) both completed cleanly with zero errors.
- **Dependency Audit**: `bun audit` checked 473 packages with 0 known vulnerabilities.
- **Cryptographic & Gateway Verification**:
  - Verified HMAC webhook validation for Stripe (`t=...,v1=...`), CellMoni, and KunduPei signatures and confirmed tampered signatures are rejected.
  - Verified AES-256-GCM field encryption/decryption roundtrip, HMAC blind lookup index determinism, 5-minute signed document token validation, and SHA-256 audit hash-chain integrity.
  - Verified `dispatchPngSms` fails closed (`delivered: false`, `all_providers_failed: true`, `status: 'failed'`) under `NODE_ENV=production` when carrier API keys are absent.
  - Confirmed zero `carto.com` / `dark_only_labels` references remain in `PortMoresbyMap.tsx` or `server.ts`, and confirmed `AdminApp.tsx` retains `joyridepng.com` branding with single Google Sign-In.
