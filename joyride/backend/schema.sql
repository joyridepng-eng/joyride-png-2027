-- JoyRide PNG Enterprise PostgreSQL Schema (Production Database & Migration Blueprint)
-- Includes indexes, fraud detection, tamper-evident audit logs, wallets, double-entry ledger, row-locked payouts/refunds

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT UNIQUE,
  phone_encrypted TEXT NOT NULL,
  phone_hash TEXT UNIQUE NOT NULL,
  email TEXT UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('rider', 'driver', 'admin')),
  admin_sub_role TEXT CHECK (admin_sub_role IN ('super_admin', 'support', 'finance')),
  password_hash TEXT NOT NULL,
  phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  avatar_url TEXT,
  wallet_balance NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  referral_code TEXT UNIQUE,
  emergency_contact TEXT NOT NULL DEFAULT '+675 320 0000',
  saved_places JSONB NOT NULL DEFAULT '[]'::jsonb,
  device_id TEXT,
  cancel_count INTEGER NOT NULL DEFAULT 0,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until BIGINT,
  token_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS emergency_contact TEXT NOT NULL DEFAULT '+675 320 0000';
ALTER TABLE users ADD COLUMN IF NOT EXISTS saved_places JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS cancel_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS drivers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT '',
  username TEXT UNIQUE,
  phone_encrypted TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  operator_type TEXT NOT NULL DEFAULT 'licensed_taxi' CHECK (operator_type IN ('licensed_taxi', 'private_cab', 'executive_cab')),
  vehicle_type TEXT NOT NULL,
  vehicle_class TEXT NOT NULL DEFAULT 'standard_taxi' CHECK (vehicle_class IN ('economy_cab', 'standard_taxi', 'executive_cab', 'family_cab')),
  vehicle_plate TEXT NOT NULL,
  license_number_encrypted TEXT NOT NULL,
  license_expiry TEXT,
  insurance_expiry TEXT,
  license_doc_name TEXT NOT NULL DEFAULT 'driver_license.pdf',
  vehicle_doc_name TEXT NOT NULL DEFAULT 'vehicle_rego.pdf',
  photo_verified BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'suspended')),
  level TEXT NOT NULL DEFAULT 'Bronze' CHECK (level IN ('Bronze', 'Silver', 'Gold')),
  auto_accept BOOLEAN NOT NULL DEFAULT FALSE,
  max_distance_km NUMERIC(8,2) NOT NULL DEFAULT 25.00,
  is_online BOOLEAN NOT NULL DEFAULT FALSE,
  flagged_for_review BOOLEAN NOT NULL DEFAULT FALSE,
  lat DOUBLE PRECISION NOT NULL DEFAULT -9.4438,
  lng DOUBLE PRECISION NOT NULL DEFAULT 147.1803,
  last_loc_ts BIGINT NOT NULL DEFAULT 0,
  rating NUMERIC(4,2) NOT NULL DEFAULT 5.00,
  rating_count INTEGER NOT NULL DEFAULT 0,
  total_trips INTEGER NOT NULL DEFAULT 0,
  today_earnings NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  weekly_earnings NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  monthly_earnings NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  wallet_balance NUMERIC(12,2) NOT NULL DEFAULT 0.00
);

ALTER TABLE drivers ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '';
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS phone_encrypted TEXT NOT NULL DEFAULT '';
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS avatar_url TEXT NOT NULL DEFAULT '';
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS license_doc_name TEXT NOT NULL DEFAULT 'driver_license.pdf';
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS vehicle_doc_name TEXT NOT NULL DEFAULT 'vehicle_rego.pdf';
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS photo_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS auto_accept BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS max_distance_km NUMERIC(8,2) NOT NULL DEFAULT 25.00;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS flagged_for_review BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS last_loc_ts BIGINT NOT NULL DEFAULT 0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS rating_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS total_trips INTEGER NOT NULL DEFAULT 0;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS today_earnings NUMERIC(12,2) NOT NULL DEFAULT 0.00;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS weekly_earnings NUMERIC(12,2) NOT NULL DEFAULT 0.00;

CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  rider_id TEXT NOT NULL REFERENCES users(id),
  rider_name TEXT NOT NULL DEFAULT '',
  rider_phone TEXT NOT NULL DEFAULT '',
  driver_id TEXT REFERENCES drivers(id),
  driver_name TEXT,
  driver_phone TEXT,
  vehicle_class TEXT NOT NULL DEFAULT 'standard_taxi',
  pickup_lat DOUBLE PRECISION NOT NULL,
  pickup_lng DOUBLE PRECISION NOT NULL,
  pickup_address TEXT NOT NULL,
  dropoff_lat DOUBLE PRECISION NOT NULL,
  dropoff_lng DOUBLE PRECISION NOT NULL,
  dropoff_address TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('searching', 'accepted', 'arrived', 'started', 'completed', 'paid', 'cancelled')),
  start_pin CHAR(4) NOT NULL,
  pin_verified BOOLEAN NOT NULL DEFAULT FALSE,
  fare NUMERIC(12,2) NOT NULL,
  gst_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  surge_multiplier NUMERIC(6,2) NOT NULL DEFAULT 1.00,
  driver_earning NUMERIC(12,2) NOT NULL,
  admin_commission NUMERIC(12,2) NOT NULL,
  distance_km NUMERIC(8,2) NOT NULL,
  duration_min INTEGER NOT NULL,
  payment_method TEXT,
  payment_status TEXT NOT NULL DEFAULT 'unpaid',
  tip_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  refunded_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  receipt_number TEXT,
  fraud_flagged BOOLEAN NOT NULL DEFAULT FALSE,
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE trips ADD COLUMN IF NOT EXISTS rider_name TEXT NOT NULL DEFAULT '';
ALTER TABLE trips ADD COLUMN IF NOT EXISTS rider_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE trips ADD COLUMN IF NOT EXISTS driver_name TEXT;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS driver_phone TEXT;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS payment_method TEXT;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'unpaid';
ALTER TABLE trips ADD COLUMN IF NOT EXISTS tip_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS refunded_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS receipt_number TEXT;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS payload_json JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  rider_name TEXT NOT NULL,
  driver_id TEXT,
  driver_name TEXT,
  method TEXT NOT NULL,
  amount NUMERIC(12,2) NOT NULL,
  gst_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  driver_earning NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  admin_commission NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  tip_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  status TEXT NOT NULL DEFAULT 'pending',
  refunded_amount NUMERIC(12,2) NOT NULL DEFAULT 0.00,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ratings (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  from_user_id TEXT NOT NULL,
  from_user_name TEXT NOT NULL,
  to_user_id TEXT NOT NULL,
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS promo_codes (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  discount_type TEXT NOT NULL CHECK (discount_type IN ('percent', 'flat')),
  discount_value NUMERIC(10,2) NOT NULL,
  max_discount NUMERIC(10,2) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  uses INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS incentives (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  target_trips INTEGER NOT NULL,
  bonus_pgk NUMERIC(10,2) NOT NULL,
  min_rating NUMERIC(4,2) NOT NULL DEFAULT 4.50,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referrals (
  id TEXT PRIMARY KEY,
  referrer_user_id TEXT NOT NULL REFERENCES users(id),
  referred_user_id TEXT NOT NULL REFERENCES users(id),
  credit_pgk NUMERIC(10,2) NOT NULL DEFAULT 5.00,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS scheduled_trips (
  id TEXT PRIMARY KEY,
  rider_id TEXT NOT NULL REFERENCES users(id),
  rider_name TEXT NOT NULL DEFAULT '',
  pickup_lat DOUBLE PRECISION NOT NULL DEFAULT -9.4438,
  pickup_lng DOUBLE PRECISION NOT NULL DEFAULT 147.1803,
  pickup_address TEXT NOT NULL,
  dropoff_lat DOUBLE PRECISION NOT NULL DEFAULT -9.4438,
  dropoff_lng DOUBLE PRECISION NOT NULL DEFAULT 147.1803,
  dropoff_address TEXT NOT NULL,
  vehicle_class TEXT NOT NULL DEFAULT 'standard_taxi',
  scheduled_for TIMESTAMPTZ NOT NULL,
  estimated_fare NUMERIC(10,2) NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled',
  payload_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sos_alerts (
  id TEXT PRIMARY KEY,
  trip_id TEXT,
  user_id TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  user_role TEXT NOT NULL DEFAULT 'rider',
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  emergency_contact TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  acknowledged_at TIMESTAMPTZ,
  acknowledged_by TEXT,
  escalated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,
  trip_id TEXT,
  reporter_id TEXT NOT NULL,
  reporter_name TEXT NOT NULL DEFAULT '',
  reporter_role TEXT NOT NULL DEFAULT 'rider',
  category TEXT NOT NULL CHECK (category IN ('support', 'lost_item', 'dispute', 'safety')),
  subject TEXT NOT NULL,
  details TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  replies JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  audience TEXT NOT NULL CHECK (audience IN ('all', 'riders', 'drivers')),
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'push',
  sent_by TEXT NOT NULL DEFAULT 'Admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS payouts (
  id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL REFERENCES drivers(id),
  driver_name TEXT NOT NULL DEFAULT '',
  driver_phone TEXT NOT NULL DEFAULT '',
  amount NUMERIC(12,2) NOT NULL,
  method TEXT NOT NULL,
  account_ref TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'paid', 'rejected')),
  requires_dual_approval BOOLEAN NOT NULL DEFAULT FALSE,
  approved_by TEXT,
  second_approved_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id TEXT PRIMARY KEY,
  transaction_id TEXT NOT NULL,
  idempotency_key TEXT,
  reference_type TEXT NOT NULL,
  reference_id TEXT NOT NULL,
  account TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('debit', 'credit')),
  amount_pgk NUMERIC(12,2) NOT NULL CHECK (amount_pgk > 0),
  description TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  status_code INTEGER NOT NULL,
  response_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS verified_webhook_events (
  event_id TEXT PRIMARY KEY,
  provider TEXT NOT NULL DEFAULT 'unknown',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  username TEXT UNIQUE,
  email TEXT UNIQUE NOT NULL,
  sub_role TEXT NOT NULL CHECK (sub_role IN ('super_admin', 'support', 'finance')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  mfa_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  password_hash TEXT NOT NULL,
  phone_encrypted TEXT,
  failed_login_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until BIGINT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  jti TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('topup', 'trip_payment', 'trip_earning', 'referral_bonus', 'fare_payment', 'refund', 'referral_credit', 'payout', 'bonus', 'incentive')),
  amount NUMERIC(12,2) NOT NULL,
  description TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'JoyRide Wallet',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS monthly_milestones (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  tier TEXT NOT NULL CHECK (tier IN ('bronze', 'silver', 'gold', 'platinum')),
  target_earnings_pgk NUMERIC(12,2) NOT NULL CHECK (target_earnings_pgk > 0),
  bonus_pgk NUMERIC(12,2) NOT NULL CHECK (bonus_pgk > 0),
  min_rating NUMERIC(4,2) NOT NULL DEFAULT 4.50,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS milestone_claims (
  id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  driver_name TEXT NOT NULL,
  milestone_id TEXT NOT NULL REFERENCES monthly_milestones(id),
  milestone_title TEXT NOT NULL,
  month_key CHAR(7) NOT NULL,
  bonus_pgk NUMERIC(12,2) NOT NULL CHECK (bonus_pgk > 0),
  awarded_by TEXT NOT NULL CHECK (awarded_by IN ('driver_claim', 'admin_award')),
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (driver_id, milestone_id, month_key)
);

CREATE TABLE IF NOT EXISTS fraud_alerts (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  severity TEXT NOT NULL DEFAULT 'medium',
  summary TEXT NOT NULL,
  user_id TEXT,
  driver_id TEXT,
  trip_id TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT NOT NULL,
  details TEXT NOT NULL,
  ip TEXT NOT NULL,
  prev_hash TEXT NOT NULL DEFAULT 'GENESIS',
  entry_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS trip_messages (
  id TEXT PRIMARY KEY,
  trip_id TEXT NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  sender_role TEXT NOT NULL CHECK (sender_role IN ('rider', 'driver')),
  sender_name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS otp_challenges (
  phone_hash TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  verified BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS consumed_otp_hashes (
  replay_hash TEXT PRIMARY KEY,
  consumed_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS joyride_state_store (
  id TEXT PRIMARY KEY,
  schema_version INTEGER NOT NULL DEFAULT 2,
  pricing JSONB NOT NULL,
  system_flags JSONB NOT NULL DEFAULT '{}'::jsonb,
  snapshot JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- High-performance indexes for trips, drivers, leaderboard, ledger, and geolocation
CREATE INDEX IF NOT EXISTS idx_drivers_online_status ON drivers (status, is_online);
CREATE INDEX IF NOT EXISTS idx_drivers_location ON drivers (lat, lng) WHERE is_online = TRUE;
CREATE INDEX IF NOT EXISTS idx_trips_status_created ON trips (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trips_rider ON trips (rider_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_trips_driver ON trips (driver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wallet_tx_user ON wallet_transactions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_milestone_claims_month ON milestone_claims (month_key, driver_id);
CREATE INDEX IF NOT EXISTS idx_ledger_txn ON ledger_entries (transaction_id);
CREATE INDEX IF NOT EXISTS idx_ledger_ref ON ledger_entries (reference_type, reference_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payouts_status_created ON payouts (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_trip ON payments (trip_id);

-- Versioned migration tracking & ledger idempotency lock table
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

-- Additive webhook binding metadata & cash-commission tracking
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS event_type TEXT;
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS user_id TEXT;
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS trip_id TEXT;
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS amount_pgk NUMERIC(12,2);
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS amount_toea BIGINT;
ALTER TABLE verified_webhook_events ADD COLUMN IF NOT EXISTS payload_hash TEXT;
ALTER TABLE drivers ADD COLUMN IF NOT EXISTS commission_due NUMERIC(12,2) NOT NULL DEFAULT 0.00;
ALTER TABLE trips ADD COLUMN IF NOT EXISTS wallet_settled BOOLEAN NOT NULL DEFAULT FALSE;

-- Non-negative balance & financial conservation constraints
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_wallet_non_negative') THEN
    ALTER TABLE users ADD CONSTRAINT chk_users_wallet_non_negative CHECK (wallet_balance >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_drivers_wallet_non_negative') THEN
    ALTER TABLE drivers ADD CONSTRAINT chk_drivers_wallet_non_negative CHECK (wallet_balance >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_drivers_commission_due_non_negative') THEN
    ALTER TABLE drivers ADD CONSTRAINT chk_drivers_commission_due_non_negative CHECK (commission_due >= 0) NOT VALID;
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
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_trips_distance_non_negative') THEN
    ALTER TABLE trips ADD CONSTRAINT chk_trips_distance_non_negative CHECK (distance_km >= 0 AND duration_min >= 0) NOT VALID;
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
END $$;

-- Anti-duplicate booking, receipt, payment & operational indexes
CREATE UNIQUE INDEX IF NOT EXISTS idx_trips_one_active_per_rider
  ON trips (rider_id)
  WHERE status IN ('searching', 'accepted', 'arrived', 'started', 'completed');
CREATE UNIQUE INDEX IF NOT EXISTS idx_trips_receipt_number_unique
  ON trips (receipt_number)
  WHERE receipt_number IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_trip_unique
  ON payments (trip_id);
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

