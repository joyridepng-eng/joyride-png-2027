# Security Summary

JoyRide PNG has been upgraded with production-grade security, financial integrity, and operational reliability controls across the shared Node.js + Express + Socket.io backend and the isolated Rider, Driver, and Admin portals.

## Key Safeguards Implemented

### 1. Authentication, Session & Encryption Protection
- **Fail-Closed Production Secrets & Key Separation**: Required JWT signing keys, AES-256-GCM field encryption keys, and HMAC blind-index keys are cryptographically separated. In production mode, startup fails closed if required secrets are missing or weak.
- **Stronger Passwords & Hashing**: New rider, driver, and admin accounts require at least 12 characters with letters and numbers, block known compromised passwords, and hash credentials using `bcrypt` with cost factor 12.
- **Refresh Token Rotation & Reuse Detection**: Every refresh token is single-use with a unique identifier. Replaying an already-rotated refresh token immediately revokes all active sessions for that account and logs a high-severity alert.
- **Live Real-Time Session Checks**: Socket.io connections verify active tokens on handshake and re-check session validity on every incoming event, scoping live driver GPS updates and trip offers strictly to authorized recipients.

### 2. Strengthened Administrator Security
- **Mandatory Two-Step Admin Verification (MFA)**: Administrator login now enforces a 6-digit verification challenge (5-minute lifetime, max 3 attempts) before issuing an admin session token, alongside progressive login lockout on failed attempts.
- **Role-Based Admin Governance**: Super Admins can create and deactivate named administrator accounts (`Super Admin`, `Finance`, `Support`) with immediate session revocation and a Super Admin-only emergency platform pause control.
- **Protected Production Bootstrap**: Initial admin setup requires a server-side bootstrap token (`JOYRIDE_BOOTSTRAP_TOKEN`) in production so the first-claim flow cannot be hijacked.
- **Tamper-Evident Audit Trail**: Every administrative action is linked in a SHA-256 hash chain (`prev_hash` -> `entry_hash`) with live integrity verification in the Security tab.
- **Time-Limited Driver Document Links**: Driver license and vehicle documents are served through 5-minute HMAC-signed download tokens rather than static paths.

### 3. Double-Entry Financial Ledger & Payment Protection
- **Immutable Double-Entry Accounting**: Wallet top-ups, trip settlements, refunds, driver payouts, reversals, and referral bonuses post balanced debit/credit entries (`discrepancy_pgk = 0`) with live reconciliation in the Admin Finance view.
- **Idempotency Protection**: Top-ups, trip payments, driver payouts, and refunds enforce `Idempotency-Key` deduplication so network retries never double-credit or double-charge accounts.
- **Cryptographic Payment Webhooks**: External settlement callbacks (`/api/webhooks/payment`) verify HMAC-SHA256 signatures using constant-time comparison and deduplicate by provider event ID.
- **Dual-Approval Controls & Fare Integrity**: High-value payouts (`>= K 200`) and refunds (`>= K 100`) require Super Admin authorization, and trip fares are strictly calculated on the backend (any client-supplied fare is rejected).

### 4. PNG SMS Protection, Dispatch & Encrypted Backups
- **Multi-Layer PNG SMS Limits**: Digicel PNG, Vodafone PNG, and Telikom PNG OTP delivery enforces per-phone cooldowns (45 seconds, max 3 per 15 minutes), per-IP and per-device limits, a configurable daily SMS spend cap (`SMS_DAILY_LIMIT`), bounded retries, and automatic carrier failover.
- **Dispatch & Safety Automation**: Trip offers auto-reassign after a 30-second driver timeout or explicit decline, and unacknowledged SOS alerts auto-escalate after 2 minutes.
- **Encrypted Backups & Schema Alignment**: Automated snapshots are encrypted with AES-256-GCM and verified with SHA-256 restore integrity checks. The Render PostgreSQL deployment schema (`joyride/backend/schema.sql`) is aligned with the ledger, idempotency, admin governance, refresh token, and audit-chain tables.

### 5. Pre-Launch Production Checklist (External Configuration)
Before onboarding live passengers and commercial transactions on Render:
1. Configure strong production environment variables (`JWT_SECRET`, `JWT_REFRESH_SECRET`, `JOYRIDE_ENCRYPTION_SECRET`, `JOYRIDE_HMAC_SECRET`, `JOYRIDE_BOOTSTRAP_TOKEN`, `PAYMENT_WEBHOOK_SECRET`, and `DATABASE_URL` for managed PostgreSQL).
2. Connect live PNG SMS carrier credentials (Digicel PNG, Vodafone PNG, Telikom PNG) and live mobile-money / card payment gateway webhooks.
3. Confirm PNG GST and tax reporting rules with a Papua New Guinea tax advisor.

---

## PoC Verification

All 12 automated live security and integrity checks passed against the running server on `http://127.0.0.1:3000`, along with clean TypeScript compilation (`npm run build` and `tsc --noEmit`) and zero known package vulnerabilities (`bun audit`).

| # | Verified Safeguard | Test Performed | Observed Result | Status |
|---|---|---|---|---|
| 1 | Security Headers & CSP | `GET /api/health` header inspection | HTTP `200`, Content-Security-Policy header active (`644` bytes) | Pass |
| 2 | Password Strength & Denylist | `POST /api/auth/register` with `"password1234"` | HTTP `400` rejected as compromised password | Pass |
| 3 | PNG OTP Abuse Cooldown | Two consecutive `POST /api/auth/otp/send` calls for same PNG number | 1st `200` (`digicel_png`), immediate 2nd blocked with `429` | Pass |
| 4 | Refresh Rotation & Reuse Revocation | Rotate refresh token once, then replay original refresh token | 1st rotation `200`, replay blocked `401`, active access token immediately revoked (`401`) | Pass |
| 5 | Payment Webhook Signature Verification | Unsigned `POST /api/webhooks/payment` request | HTTP `401` (`Invalid payment webhook signature.`) | Pass |
| 6 | Idempotent Top-Up & Double-Entry Ledger | Two `POST /api/wallet/topup` calls sharing one `Idempotency-Key` | Both return `201` with identical balance (`K 58.57`) and single `ledger_txn_id` | Pass |
| 7 | Strict Role Isolation (Rider / Driver / Admin) | Unauthenticated and Rider tokens sent to Admin & Driver routes | Unauthenticated `401`; Rider blocked with `403` on Admin and Driver endpoints | Pass |
| 8 | Backend-Only Fare Integrity | `POST /api/trips/request` including client-supplied `fare: 1` | HTTP `400` (`Fare is calculated exclusively by the backend.`) | Pass |
| 9 | Mandatory Admin MFA Status | `GET /api/auth/admin/status` | HTTP `200` confirming `mfa_enforced: true` | Pass |
| 10 | Encrypted Backup & Tamper Detection | AES-256-GCM encrypt, verify valid snapshot, then tamper ciphertext | Valid snapshot verified; tampered backup rejected | Pass |
| 11 | Tamper-Evident Audit Hash Chain | Verify linked SHA-256 audit entries, then mutate historical entry | Valid chain verified; modified historical entry detected | Pass |
| 12 | Signed Driver Document Access Tokens | Mint 5-minute HMAC document token, verify valid and tampered tokens | Valid token verified; modified token rejected | Pass |
