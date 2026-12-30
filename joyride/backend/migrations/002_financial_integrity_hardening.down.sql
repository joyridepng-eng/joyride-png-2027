-- Rollback for JoyRide PNG Migration 002: Financial Integrity, Anti-Duplicate Constraints & Indexes
-- Safely drops constraints, indexes, and additive helper tables introduced in migration 002.

DROP INDEX IF EXISTS idx_ledger_idempotency_key;
DROP INDEX IF EXISTS idx_fraud_alerts_status_created;
DROP INDEX IF EXISTS idx_sos_alerts_status_created;
DROP INDEX IF EXISTS idx_tickets_status_created;
DROP INDEX IF EXISTS idx_refresh_tokens_user;
DROP INDEX IF EXISTS idx_idempotency_created;
DROP INDEX IF EXISTS idx_scheduled_trips_due;
DROP INDEX IF EXISTS idx_payouts_driver_status;
DROP INDEX IF EXISTS idx_verified_webhooks_user;
DROP INDEX IF EXISTS idx_verified_webhooks_trip;
DROP INDEX IF EXISTS idx_trips_queued_fifo;
DROP INDEX IF EXISTS idx_payments_trip_unique;
DROP INDEX IF EXISTS idx_trips_receipt_number_unique;
DROP INDEX IF EXISTS idx_trips_one_active_per_rider;

ALTER TABLE drivers DROP CONSTRAINT IF EXISTS chk_drivers_commission_due_non_negative;
ALTER TABLE trips DROP CONSTRAINT IF EXISTS chk_trips_distance_non_negative;
ALTER TABLE payouts DROP CONSTRAINT IF EXISTS chk_payouts_amount_positive;
ALTER TABLE payments DROP CONSTRAINT IF EXISTS chk_payments_non_negative;
ALTER TABLE trips DROP CONSTRAINT IF EXISTS chk_trips_split_conserved;
ALTER TABLE trips DROP CONSTRAINT IF EXISTS chk_trips_financials_non_negative;
ALTER TABLE drivers DROP CONSTRAINT IF EXISTS chk_drivers_earnings_non_negative;
ALTER TABLE drivers DROP CONSTRAINT IF EXISTS chk_drivers_wallet_non_negative;
ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_wallet_non_negative;

ALTER TABLE trips DROP COLUMN IF EXISTS wallet_settled;
ALTER TABLE drivers DROP COLUMN IF EXISTS commission_due;

ALTER TABLE verified_webhook_events DROP COLUMN IF EXISTS payload_hash;
ALTER TABLE verified_webhook_events DROP COLUMN IF EXISTS amount_toea;
ALTER TABLE verified_webhook_events DROP COLUMN IF EXISTS amount_pgk;
ALTER TABLE verified_webhook_events DROP COLUMN IF EXISTS trip_id;
ALTER TABLE verified_webhook_events DROP COLUMN IF EXISTS user_id;
ALTER TABLE verified_webhook_events DROP COLUMN IF EXISTS event_type;

DROP TABLE IF EXISTS ledger_idempotency;
