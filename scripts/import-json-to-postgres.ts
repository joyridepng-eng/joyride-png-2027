import 'dotenv/config';
import fs from 'fs';
import { runDailyBackup } from '../src/server/cache.ts';
import {
  checkPostgresHealth,
  closePgPool,
  ensurePostgresSchema,
  getPgPool,
  isPostgresConfigured,
  syncDatabaseToPostgres,
  withPgTransaction,
} from '../src/server/postgres.ts';
import { DATA_FILE, hydrateDatabase, readLocalJsonSnapshot } from '../src/server/storage.ts';
import { pgkToToea, toeaToPgNumeric } from '../src/shared/money.ts';

async function main() {
  const dryRun = process.argv.includes('--dry-run');

  if (!fs.existsSync(DATA_FILE)) {
    console.log(`[JoyRide Import] No ${DATA_FILE} file found. Nothing to import.`);
    return;
  }

  const raw = readLocalJsonSnapshot();
  if (!raw) {
    console.error('[JoyRide Import] ERROR: Local JSON snapshot is invalid or unreadable.');
    process.exit(1);
  }

  const { db } = hydrateDatabase(raw);

  // Pre-compute exact minor-unit totals from JSON source for post-import reconciliation
  const srcRiderWalletToea = db.users.reduce((acc, u) => acc + Math.max(0, pgkToToea(u.wallet_balance || 0)), 0);
  const srcDriverWalletToea = db.drivers.reduce((acc, d) => acc + Math.max(0, pgkToToea(d.wallet_balance || 0)), 0);
  const srcDriverCommDueToea = db.drivers.reduce((acc, d) => acc + Math.max(0, pgkToToea(d.commission_due || 0)), 0);
  const srcLedgerDebitsToea = db.ledger_entries
    .filter((l) => l.direction === 'debit')
    .reduce((acc, l) => acc + pgkToToea(l.amount_pgk || 0), 0);
  const srcLedgerCreditsToea = db.ledger_entries
    .filter((l) => l.direction === 'credit')
    .reduce((acc, l) => acc + pgkToToea(l.amount_pgk || 0), 0);

  if (dryRun) {
    console.log('[JoyRide Import] DRY RUN summary (no writes performed):');
    console.log(
      JSON.stringify(
        {
          users: db.users.length,
          drivers: db.drivers.length,
          trips: db.trips.length,
          payments: db.payments.length,
          payouts: db.payouts.length,
          ledger_entries: db.ledger_entries.length,
          admin_accounts: db.admin_accounts.length,
          rider_wallets_total_pgk: toeaToPgNumeric(srcRiderWalletToea),
          driver_wallets_total_pgk: toeaToPgNumeric(srcDriverWalletToea),
          driver_commission_due_pgk: toeaToPgNumeric(srcDriverCommDueToea),
          ledger_debits_pgk: toeaToPgNumeric(srcLedgerDebitsToea),
          ledger_credits_pgk: toeaToPgNumeric(srcLedgerCreditsToea),
          ledger_discrepancy_toea: Math.abs(srcLedgerDebitsToea - srcLedgerCreditsToea),
        },
        null,
        2
      )
    );
    return;
  }

  if (!isPostgresConfigured()) {
    console.error('[JoyRide Import] ERROR: DATABASE_URL is not set or invalid.');
    process.exit(1);
  }

  // Safety backup before importing
  const backupStamp = runDailyBackup(DATA_FILE);
  if (backupStamp) {
    console.log(`[JoyRide Import] Created pre-import encrypted safety backup (${backupStamp}).`);
  }

  const health = await checkPostgresHealth();
  if (!health.connected) {
    console.error(`[JoyRide Import] ERROR: PostgreSQL connection failed: ${health.error}`);
    process.exit(1);
  }

  await ensurePostgresSchema();
  await syncDatabaseToPostgres(db);

  // Upsert remaining normalized tables inside one atomic transaction using exact toea numeric formatting
  await withPgTransaction(async (client) => {
    for (const p of db.payments) {
      await client.query(
        `INSERT INTO payments (id, trip_id, rider_name, driver_id, driver_name, method, amount, gst_amount, driver_earning, admin_commission, tip_amount, status, refunded_amount, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::numeric,$8::numeric,$9::numeric,$10::numeric,$11::numeric,$12,$13::numeric,$14)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, refunded_amount = EXCLUDED.refunded_amount, tip_amount = EXCLUDED.tip_amount`,
        [
          p.id,
          p.trip_id,
          p.rider_name,
          p.driver_id,
          p.driver_name,
          p.method,
          toeaToPgNumeric(pgkToToea(p.amount)),
          toeaToPgNumeric(pgkToToea(p.gst_amount)),
          toeaToPgNumeric(pgkToToea(p.driver_earning)),
          toeaToPgNumeric(pgkToToea(p.admin_commission)),
          toeaToPgNumeric(pgkToToea(p.tip_amount || 0)),
          p.status,
          toeaToPgNumeric(pgkToToea(p.refunded_amount || 0)),
          p.created_at,
        ]
      );
    }

    for (const r of db.ratings) {
      await client.query(
        `INSERT INTO ratings (id, trip_id, from_user_id, from_user_name, to_user_id, stars, comment, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO NOTHING`,
        [r.id, r.trip_id, r.from_user_id, r.from_user_name, r.to_user_id, r.stars, r.comment, r.created_at]
      );
    }

    for (const pr of db.promos) {
      await client.query(
        `INSERT INTO promo_codes (id, code, discount_type, discount_value, max_discount, active, uses, created_at)
         VALUES ($1,$2,$3,$4::numeric,$5::numeric,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET active = EXCLUDED.active, uses = EXCLUDED.uses`,
        [
          pr.id,
          pr.code,
          pr.discount_type,
          toeaToPgNumeric(pgkToToea(pr.discount_value)),
          toeaToPgNumeric(pgkToToea(pr.max_discount)),
          pr.active,
          pr.uses,
          pr.created_at,
        ]
      );
    }

    for (const inc of db.incentives) {
      await client.query(
        `INSERT INTO incentives (id, title, target_trips, bonus_pgk, min_rating, active, created_at)
         VALUES ($1,$2,$3,$4::numeric,$5,$6,$7)
         ON CONFLICT (id) DO NOTHING`,
        [inc.id, inc.title, inc.target_trips, toeaToPgNumeric(pgkToToea(inc.bonus_pgk)), inc.min_rating, inc.active, inc.created_at]
      );
    }

    for (const sch of db.scheduled_trips) {
      await client.query(
        `INSERT INTO scheduled_trips (id, rider_id, rider_name, pickup_lat, pickup_lng, pickup_address, dropoff_lat, dropoff_lng, dropoff_address, vehicle_class, scheduled_for, estimated_fare, status, payload_json, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::numeric,$13,$14::jsonb,$15)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status`,
        [
          sch.id,
          sch.rider_id,
          sch.rider_name,
          sch.pickup_lat,
          sch.pickup_lng,
          sch.pickup_address,
          sch.dropoff_lat,
          sch.dropoff_lng,
          sch.dropoff_address,
          sch.vehicle_class,
          sch.scheduled_for,
          toeaToPgNumeric(pgkToToea(sch.estimated_fare)),
          sch.status,
          JSON.stringify(sch),
          sch.created_at,
        ]
      );
    }

    for (const sos of db.sos_alerts) {
      await client.query(
        `INSERT INTO sos_alerts (id, trip_id, user_id, user_name, user_role, lat, lng, note, emergency_contact, status, acknowledged_at, acknowledged_by, escalated_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, acknowledged_at = EXCLUDED.acknowledged_at, acknowledged_by = EXCLUDED.acknowledged_by, escalated_at = EXCLUDED.escalated_at`,
        [
          sos.id,
          sos.trip_id,
          sos.user_id,
          sos.user_name,
          sos.user_role,
          sos.lat,
          sos.lng,
          sos.note,
          sos.emergency_contact,
          sos.status,
          sos.acknowledged_at || null,
          sos.acknowledged_by || null,
          sos.escalated_at || null,
          sos.created_at,
        ]
      );
    }

    for (const tkt of db.complaints) {
      await client.query(
        `INSERT INTO tickets (id, trip_id, reporter_id, reporter_name, reporter_role, category, subject, details, status, replies, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, replies = EXCLUDED.replies`,
        [
          tkt.id,
          tkt.trip_id,
          tkt.reporter_id,
          tkt.reporter_name,
          tkt.reporter_role,
          tkt.category,
          tkt.subject,
          tkt.details,
          tkt.status,
          JSON.stringify(tkt.replies || []),
          tkt.created_at,
        ]
      );
    }

    for (const n of db.notifications) {
      await client.query(
        `INSERT INTO notifications (id, audience, title, body, channel, sent_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO NOTHING`,
        [n.id, n.audience, n.title, n.body, n.channel, n.sent_by, n.created_at]
      );
    }

    for (const m of db.monthly_milestones) {
      await client.query(
        `INSERT INTO monthly_milestones (id, title, tier, target_earnings_pgk, bonus_pgk, min_rating, active, created_at)
         VALUES ($1,$2,$3,$4::numeric,$5::numeric,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET active = EXCLUDED.active`,
        [
          m.id,
          m.title,
          m.tier,
          toeaToPgNumeric(pgkToToea(m.target_earnings_pgk)),
          toeaToPgNumeric(pgkToToea(m.bonus_pgk)),
          m.min_rating,
          m.active,
          m.created_at,
        ]
      );
    }

    for (const cl of db.milestone_claims) {
      await client.query(
        `INSERT INTO milestone_claims (id, driver_id, driver_name, milestone_id, milestone_title, month_key, bonus_pgk, awarded_by, claimed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::numeric,$8,$9)
         ON CONFLICT (id) DO NOTHING`,
        [
          cl.id,
          cl.driver_id,
          cl.driver_name,
          cl.milestone_id,
          cl.milestone_title,
          cl.month_key,
          toeaToPgNumeric(pgkToToea(cl.bonus_pgk)),
          cl.awarded_by,
          cl.claimed_at,
        ]
      );
    }

    for (const fr of db.fraud_alerts) {
      await client.query(
        `INSERT INTO fraud_alerts (id, type, severity, summary, user_id, driver_id, trip_id, status, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status`,
        [fr.id, fr.type, fr.severity, fr.summary, fr.user_id || null, fr.driver_id || null, fr.trip_id || null, fr.status, fr.created_at]
      );
    }

    for (const wtx of db.wallet_transactions) {
      await client.query(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, description, method, created_at)
         VALUES ($1,$2,$3,$4::numeric,$5,$6,$7)
         ON CONFLICT (id) DO NOTHING`,
        [wtx.id, wtx.user_id, wtx.type, toeaToPgNumeric(pgkToToea(wtx.amount)), wtx.description, wtx.method || 'JoyRide Wallet', wtx.created_at]
      );
    }

    for (const msg of db.messages) {
      await client.query(
        `INSERT INTO trip_messages (id, trip_id, sender_role, sender_name, text, created_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO NOTHING`,
        [msg.id, msg.trip_id, msg.sender_role, msg.sender_name, msg.text, msg.created_at]
      );
    }

    for (const ch of db.otp_challenges) {
      await client.query(
        `INSERT INTO otp_challenges (phone_hash, code_hash, expires_at, attempts, verified)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (phone_hash) DO NOTHING`,
        [ch.phone_hash, ch.code_hash, ch.expires_at, ch.attempts, ch.verified]
      );
    }

    for (const [replayHash, ts] of Object.entries(db.consumed_otp_hashes)) {
      await client.query(
        `INSERT INTO consumed_otp_hashes (replay_hash, consumed_at) VALUES ($1,$2) ON CONFLICT (replay_hash) DO NOTHING`,
        [replayHash, ts]
      );
    }
  });

  // Post-import exact minor-unit reconciliation verification
  const reconRes = await getPgPool().query<{
    users: string;
    drivers: string;
    trips: string;
    rider_wallets: string;
    driver_wallets: string;
    driver_comm_due: string;
    ledger_debits: string;
    ledger_credits: string;
  }>(
    `SELECT
       (SELECT COUNT(*)::text FROM users) AS users,
       (SELECT COUNT(*)::text FROM drivers) AS drivers,
       (SELECT COUNT(*)::text FROM trips) AS trips,
       (SELECT COALESCE(SUM(wallet_balance), 0)::text FROM users) AS rider_wallets,
       (SELECT COALESCE(SUM(wallet_balance), 0)::text FROM drivers) AS driver_wallets,
       (SELECT COALESCE(SUM(COALESCE(commission_due, 0)), 0)::text FROM drivers) AS driver_comm_due,
       (SELECT COALESCE(SUM(amount_pgk), 0)::text FROM ledger_entries WHERE direction = 'debit') AS ledger_debits,
       (SELECT COALESCE(SUM(amount_pgk), 0)::text FROM ledger_entries WHERE direction = 'credit') AS ledger_credits`
  );
  const r = reconRes.rows[0];
  const pgRiderWalletToea = pgkToToea(r?.rider_wallets || 0);
  const pgDriverWalletToea = pgkToToea(r?.driver_wallets || 0);
  const pgLedgerDebitsToea = pgkToToea(r?.ledger_debits || 0);
  const pgLedgerCreditsToea = pgkToToea(r?.ledger_credits || 0);

  console.log('[JoyRide Import] Post-import reconciliation:');
  console.log(
    JSON.stringify(
      {
        users: Number(r?.users || 0),
        drivers: Number(r?.drivers || 0),
        trips: Number(r?.trips || 0),
        rider_wallets_pgk: toeaToPgNumeric(pgRiderWalletToea),
        driver_wallets_pgk: toeaToPgNumeric(pgDriverWalletToea),
        driver_commission_due_pgk: toeaToPgNumeric(pgkToToea(r?.driver_comm_due || 0)),
        ledger_balanced: pgLedgerDebitsToea === pgLedgerCreditsToea,
        ledger_discrepancy_toea: Math.abs(pgLedgerDebitsToea - pgLedgerCreditsToea),
      },
      null,
      2
    )
  );

  if (pgRiderWalletToea < srcRiderWalletToea || pgDriverWalletToea < srcDriverWalletToea) {
    console.warn('[JoyRide Import] WARNING: PostgreSQL wallet totals are lower than JSON source. Review before cutover.');
  }
  if (pgLedgerDebitsToea !== pgLedgerCreditsToea) {
    console.error('[JoyRide Import] ERROR: Post-import ledger imbalance detected!');
    process.exitCode = 1;
  }

  await closePgPool();
}

main().catch((err) => {
  console.error('[JoyRide Import] Fatal error:', err instanceof Error ? err.message : err);
  process.exit(1);
});
