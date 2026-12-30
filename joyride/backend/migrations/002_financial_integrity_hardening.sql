-- JoyRide PNG Migration 002: Financial Integrity, Anti-Duplicate Constraints, Webhook Binding & Indexes
-- Additive, idempotent upgrade from baseline schema.sql. Safe to execute on live populated databases.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_idempotency (
  idempotency_key TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Extend verified_webhook_events with relational binding metadata (prevents cross-trip replay)
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS event_type TEXT;
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS user_id TEXT;
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS trip_id TEXT;
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS amount_pgk NUMERIC(12,2);
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS amount_toea BIGINT;
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS payload_hash TEXT;

-- Non-negative balances & financial invariants (added safely only if missing)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_wallet_non_negative') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_wallet_non_negative CHECK (wallet_balance >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_drivers_wallet_non_negative') THEN
    ALTER TABLE drivers ADD CONSTRAINT chk_drivers_wallet_non_negative CHECK (wallet_balance >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_drivers_earnings_non_negative') THEN
    ALTER TABLE drivers ADD CONSTRAINT chk_drivers_earnings_non_negative
      CHECK (today_earnings >= 0 AND weekly_earnings >= 0 AND monthly_earnings >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_trips_financials_non_negative') THEN
    ALTER TABLE trips ADD CONSTRAINT chk_trips_financials_non_negative
      CHECK (
        fare >= 0 AND
        gst_amount >= 0 AND
        driver_earning >= 0 AND
        admin_commission >= 0 AND
        tip_amount >= 0 AND
        refunded_amount >= 0 AND
        refunded_amount <= fare
      ) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_trips_split_conserved') THEN
    ALTER TABLE trips ADD CONSTRAINT chk_trips_split_conserved
      CHECK (ABS((driver_earning + admin_commission) - fare) <= 0.01) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_payments_non_negative') THEN
    ALTER TABLE payments ADD CONSTRAINT chk_payments_non_negative
      CHECK (
        amount >= 0 AND
        gst_amount >= 0 AND
        driver_earning >= 0 AND
        admin_commission >= 0 AND
        tip_amount >= 0 AND
        refunded_amount >= 0
      ) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_payouts_amount_positive') THEN
    ALTER TABLE payouts ADD CONSTRAINT chk_payouts_amount_positive CHECK (amount > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_trips_distance_non_negative') THEN
    ALTER TABLE trips ADD CONSTRAINT chk_trips_distance_non_negative CHECK (distance_km >= 0 AND duration_min >= 0) NOT VALID;
  END IF;
END $$;

-- Anti-duplicate booking & payment unique partial indexes
CREATE UNIQUE INDEX IF NOT EXISTS idx_trips_one_active_per_rider
  ON trips (rider_id)
  WHERE status IN ('searching', 'accepted', 'arrived', 'started', 'completed');

CREATE UNIQUE INDEX IF NOT EXISTS idx_trips_receipt_number_unique
  ON trips (receipt_number)
  WHERE receipt_number IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_trip_unique
  ON payments (trip_id);

-- Queue, settlement, audit & operational query indexes
CREATE INDEX IF NOT EXISTS idx_trips_queued_fifo
  ON trips (created_at ASC)
  WHERE status = 'searching' AND driver_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_verified_webhooks_trip
  ON verified_webhook_events (trip_id)
  WHERE trip_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_verified_webhooks_user
  ON verified_webhook_events (user_id)
  WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payouts_driver_status
  ON payouts (driver_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_scheduled_trips_due
  ON scheduled_trips (scheduled_for ASC)
  WHERE status = 'scheduled';

CREATE INDEX IF NOT EXISTS idx_idempotency_created
  ON idempotency_keys (created_at ASC);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user
  ON refresh_tokens (user_id, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_tickets_status_created
  ON tickets (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sos_alerts_status_created
  ON sos_alerts (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fraud_alerts_status_created
  ON fraud_alerts (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_ledger_idempotency_key
  ON ledger_entries (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- Track additive driver commission due separately for cash trips (0.00 default, non-destructive)
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS commission_due NUMERIC(12,2) NOT NULL DEFAULT 0.00;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_drivers_commission_due_non_negative') THEN
    ALTER TABLE drivers ADD CONSTRAINT chk_drivers_commission_due_non_negative CHECK (commission_due >= 0) NOT VALID;
  END IF;
END $$;

-- Track driver cash settlement flag on trips (non-destructive)
ALTER TABLE trips ADD COLUMN IF NOT EXISTS wallet_settled BOOLEAN NOT NULL DEFAULT FALSE;
