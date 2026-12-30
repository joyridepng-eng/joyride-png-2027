import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Pool, type PoolClient } from 'pg';
import {
  assertBalancedLedgerLegs,
  buildBalancedTripPaymentLegs,
  buildTripSettlementAmounts,
  pgkToToea,
  toeaToPgNumeric,
  toeaToPgk,
} from '../shared/money.ts';
import type {
  AuditLogRecord,
  LedgerAccount,
  LedgerEntryRecord,
  PayoutRecord,
  TripRecord,
  WalletTransaction,
} from '../shared/types.ts';
import { computeAuditHash, isStrictProductionMode } from './security.ts';

let pgPool: Pool | null = null;
let schemaInitialized = false;
let postgresFallbackDisabled = false;

export function isValidPostgresUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') return false;
    if (!parsed.hostname || parsed.hostname.toLowerCase() === 'base') return false;
    return true;
  } catch {
    return false;
  }
}

export function disablePostgresFallback(): void {
  if (isStrictProductionMode()) {
    throw new Error('[FATAL] Refusing to disable PostgreSQL or fall back to local JSON storage in production.');
  }
  postgresFallbackDisabled = true;
  schemaInitialized = false;
  if (pgPool) {
    void pgPool.end().catch(() => {
      // ignore close errors during dev fallback
    });
    pgPool = null;
  }
}

export function isPostgresConfigured(): boolean {
  if (postgresFallbackDisabled) return false;
  return isValidPostgresUrl(process.env.DATABASE_URL?.trim() || '');
}

function buildSslConfig(): false | { rejectUnauthorized: boolean } {
  const rawUrl = process.env.DATABASE_URL?.trim() || '';
  const sslEnv = (process.env.DATABASE_SSL || '').trim().toLowerCase();
  if (sslEnv === 'false' || sslEnv === '0' || sslEnv === 'disable') {
    if (isStrictProductionMode() && !/@(localhost|127\.0\.0\.1)(:|\/)/i.test(rawUrl)) {
      console.warn('[PostgreSQL TLS] DATABASE_SSL=false set in production for remote host — verify private VPC encryption.');
    }
    return false;
  }
  const isLocalHost = /@(localhost|127\.0\.0\.1|postgres)(:|\/)/i.test(rawUrl);
  if (sslEnv === 'true' || sslEnv === '1' || sslEnv === 'require' || !isLocalHost || process.env.NODE_ENV === 'production') {
    return {
      rejectUnauthorized: process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'true',
    };
  }
  return false;
}

export function getPgPool(): Pool {
  if (!isPostgresConfigured()) {
    throw new Error('DATABASE_URL is not configured.');
  }
  if (!pgPool) {
    const max = Math.max(2, Math.min(50, Number(process.env.PG_POOL_MAX || 12) || 12));
    const min = Math.max(0, Math.min(max, Number(process.env.PG_POOL_MIN || 0) || 0));
    const idleTimeoutMillis = Math.max(5_000, Number(process.env.PG_IDLE_TIMEOUT_MS || 30_000) || 30_000);
    const connectionTimeoutMillis = Math.max(2_000, Number(process.env.PG_CONN_TIMEOUT_MS || 8_000) || 8_000);
    const statementTimeoutMs = Math.max(1_000, Number(process.env.PG_STATEMENT_TIMEOUT_MS || 15_000) || 15_000);

    pgPool = new Pool({
      connectionString: process.env.DATABASE_URL!.trim(),
      ssl: buildSslConfig(),
      min,
      max,
      idleTimeoutMillis,
      connectionTimeoutMillis,
      statement_timeout: statementTimeoutMs,
      idle_in_transaction_session_timeout: 15_000,
      application_name: 'joyride-png-backend',
    });
    pgPool.on('error', (err) => {
      console.error('[Postgres Pool] Unexpected idle client error:', err.message);
    });
  }
  return pgPool;
}

export function getPgPoolStats(): {
  configured: boolean;
  active: boolean;
  total: number;
  idle: number;
  waiting: number;
} {
  return {
    configured: isPostgresConfigured(),
    active: Boolean(pgPool),
    total: pgPool?.totalCount ?? 0,
    idle: pgPool?.idleCount ?? 0,
    waiting: pgPool?.waitingCount ?? 0,
  };
}

export async function closePgPool(): Promise<void> {
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
    schemaInitialized = false;
  }
}

export async function checkPostgresHealth(): Promise<{
  configured: boolean;
  connected: boolean;
  latency_ms?: number;
  error?: string;
}> {
  if (!isPostgresConfigured()) {
    return { configured: false, connected: false };
  }
  const started = Date.now();
  try {
    await getPgPool().query('SELECT 1 AS ok');
    return {
      configured: true,
      connected: true,
      latency_ms: Date.now() - started,
    };
  } catch (err) {
    return {
      configured: true,
      connected: false,
      latency_ms: Date.now() - started,
      error: err instanceof Error ? err.message : 'PostgreSQL health probe failed',
    };
  }
}

export function computeSqlChecksum(sql: string): string {
  return crypto.createHash('sha256').update(sql, 'utf8').digest('hex');
}

export async function ensurePostgresSchema(): Promise<void> {
  if (!isPostgresConfigured() || schemaInitialized) return;
  const schemaPath = path.resolve(process.cwd(), 'joyride/backend/schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(9042027)');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query(
      `INSERT INTO schema_migrations (version, description, checksum, applied_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (version) DO UPDATE SET checksum = EXCLUDED.checksum`,
      ['001_baseline_schema', 'JoyRide PNG baseline schema with financial constraints & indexes', computeSqlChecksum(sql)]
    );
    await client.query('COMMIT');
    schemaInitialized = true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.query('SELECT pg_advisory_unlock(9042027)').catch(() => {});
    client.release();
  }
}

export async function withPgTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPgPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}

export interface BalancedLedgerLegInput {
  account: LedgerAccount;
  direction: 'debit' | 'credit';
  amount_pgk: number;
  description: string;
}

export async function insertBalancedLedgerEntriesTx(
  client: PoolClient,
  params: {
    reference_type: LedgerEntryRecord['reference_type'];
    reference_id: string;
    idempotency_key?: string;
    legs: BalancedLedgerLegInput[];
  }
): Promise<{ transaction_id: string; entries: LedgerEntryRecord[]; deduplicated?: boolean }> {
  // Exact 0-toea balance check (eliminates float drift)
  assertBalancedLedgerLegs(params.legs);

  const txnId = `txn_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  if (params.idempotency_key) {
    const lockRes = await client.query<{ transaction_id: string }>(
      `INSERT INTO ledger_idempotency (idempotency_key, transaction_id, reference_type, reference_id, created_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING transaction_id`,
      [params.idempotency_key, txnId, params.reference_type, params.reference_id]
    );
    if (!lockRes.rowCount) {
      const existingRes = await client.query<{ transaction_id: string }>(
        `SELECT transaction_id FROM ledger_idempotency WHERE idempotency_key = $1`,
        [params.idempotency_key]
      );
      const existingTxnId = existingRes.rows[0]?.transaction_id || txnId;
      return { transaction_id: existingTxnId, entries: [], deduplicated: true };
    }
  }

  const createdAt = new Date().toISOString();
  const entries: LedgerEntryRecord[] = [];

  for (let idx = 0; idx < params.legs.length; idx++) {
    const l = params.legs[idx];
    const amtToea = pgkToToea(l.amount_pgk);
    if (amtToea <= 0) continue;
    const entry: LedgerEntryRecord = {
      id: `led_${Date.now().toString(36)}_${idx}_${crypto.randomBytes(2).toString('hex')}`,
      transaction_id: txnId,
      idempotency_key: params.idempotency_key,
      reference_type: params.reference_type,
      reference_id: params.reference_id,
      account: l.account,
      direction: l.direction,
      amount_pgk: toeaToPgk(amtToea),
      description: l.description,
      created_at: createdAt,
    };
    await client.query(
      `INSERT INTO ledger_entries (id, transaction_id, idempotency_key, reference_type, reference_id, account, direction, amount_pgk, description, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        entry.id,
        entry.transaction_id,
        entry.idempotency_key || null,
        entry.reference_type,
        entry.reference_id,
        entry.account,
        entry.direction,
        toeaToPgNumeric(amtToea),
        entry.description,
        entry.created_at,
      ]
    );
    entries.push(entry);
  }

  return { transaction_id: txnId, entries };
}

export async function appendHashChainedAuditTx(
  client: PoolClient,
  params: {
    actor_id: string;
    actor_name: string;
    actor_role: string;
    action: string;
    target_id: string;
    details: string;
    ip: string;
  }
): Promise<AuditLogRecord> {
  // Serialize audit chain tip inside transaction using advisory lock so prev_hash never forks under concurrency
  await client.query(`SELECT pg_advisory_xact_lock(9042026)`);
  const prevRes = await client.query<{ entry_hash: string }>(
    `SELECT entry_hash FROM audit_logs ORDER BY created_at DESC LIMIT 1`
  );
  const prevHash = prevRes.rows[0]?.entry_hash || 'GENESIS';
  const entry: AuditLogRecord = {
    id: `aud_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
    actor_id: params.actor_id,
    actor_name: params.actor_name,
    actor_role: params.actor_role,
    action: params.action,
    target_id: params.target_id,
    details: params.details.slice(0, 260),
    ip: params.ip,
    prev_hash: prevHash,
    created_at: new Date().toISOString(),
  };
  entry.entry_hash = computeAuditHash(prevHash, entry);
  await client.query(
    `INSERT INTO audit_logs (id, actor_id, actor_name, actor_role, action, target_id, details, ip, prev_hash, entry_hash, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      entry.id,
      entry.actor_id,
      entry.actor_name,
      entry.actor_role,
      entry.action,
      entry.target_id,
      entry.details,
      entry.ip,
      entry.prev_hash,
      entry.entry_hash,
      entry.created_at,
    ]
  );
  return entry;
}

export async function recordIdempotencyTx(
  client: PoolClient,
  key: string | null,
  statusCode: number,
  body: unknown
): Promise<void> {
  if (!key) return;
  await client.query(
    `INSERT INTO idempotency_keys (key, status_code, response_json, created_at)
     VALUES ($1, $2, $3::jsonb, NOW())
     ON CONFLICT (key) DO NOTHING`,
    [key, statusCode, JSON.stringify(body)]
  );
}

/**
 * Checks whether a verified webhook event ID matches a specific trip payment (prevents cross-trip replay).
 */
export async function verifyWebhookEventForTrip(params: {
  eventId: string;
  tripId: string;
  userId: string;
  minAmountPgk: number;
}): Promise<boolean> {
  if (!isPostgresConfigured()) return false;
  const minToea = pgkToToea(params.minAmountPgk);
  const res = await getPgPool().query<{
    event_type: string | null;
    trip_id: string | null;
    user_id: string | null;
    amount_toea: string | null;
  }>(
    `SELECT event_type, trip_id, user_id, amount_toea
     FROM verified_webhook_events
     WHERE event_id = $1
     LIMIT 1`,
    [params.eventId]
  );
  const row = res.rows[0];
  if (!row) return false;
  if (row.event_type !== 'trip.payment.succeeded') return false;
  if (row.trip_id !== params.tripId || row.user_id !== params.userId) return false;
  const paidToea = row.amount_toea !== null ? Number(row.amount_toea) : 0;
  return paidToea >= minToea;
}

/**
 * Atomically executes a driver payout hold inside a PostgreSQL transaction.
 * Double-guarded against negative wallet balances via SELECT ... FOR UPDATE AND conditional UPDATE WHERE wallet_balance >= amount.
 */
export async function executePgPayoutRequestTx(params: {
  driverId: string;
  amount: number;
  method: PayoutRecord['method'];
  accountRef: string;
  idemKey: string | null;
}): Promise<
  | { ok: false; status: number; error: string }
  | {
      ok: true;
      replayed?: boolean;
      replayBody?: unknown;
      payout: PayoutRecord;
      walletTx: WalletTransaction;
      ledgerEntries: LedgerEntryRecord[];
      ledgerTxnId: string;
      newDriverBalance: number;
    }
> {
  return withPgTransaction(async (client) => {
    if (params.idemKey) {
      const idemRes = await client.query<{ status_code: number; response_json: unknown }>(
        `SELECT status_code, response_json FROM idempotency_keys WHERE key = $1 FOR UPDATE`,
        [params.idemKey]
      );
      if (idemRes.rowCount && idemRes.rowCount > 0) {
        return {
          ok: false,
          status: 409,
          error: 'Duplicate payout request intercepted by idempotency lock.',
        };
      }
    }

    const amountToea = pgkToToea(params.amount);
    if (amountToea < 1000) {
      return { ok: false, status: 400, error: 'Minimum payout request is K 10.00.' };
    }
    const amount = toeaToPgk(amountToea);
    const amountSql = toeaToPgNumeric(amountToea);

    const drvRes = await client.query<{
      id: string;
      user_id: string;
      name: string;
      wallet_balance: string;
      phone_encrypted: string;
    }>(
      `SELECT id, user_id, name, wallet_balance, phone_encrypted FROM drivers WHERE id = $1 FOR UPDATE`,
      [params.driverId]
    );
    const drv = drvRes.rows[0];
    if (!drv) {
      return { ok: false, status: 404, error: 'Driver profile not found.' };
    }

    // Atomic conditional debit prevents negative balances even under extreme concurrency
    const debitRes = await client.query<{ wallet_balance: string }>(
      `UPDATE drivers
       SET wallet_balance = wallet_balance - $1::numeric
       WHERE id = $2 AND wallet_balance >= $1::numeric
       RETURNING wallet_balance`,
      [amountSql, drv.id]
    );
    if (!debitRes.rows[0]) {
      return { ok: false, status: 400, error: 'Requested amount exceeds available wallet balance.' };
    }
    const newDriverBalance = toeaToPgk(pgkToToea(debitRes.rows[0].wallet_balance));

    const requiresDualApproval = amountToea >= 20000;
    const nowIso = new Date().toISOString();
    const payout: PayoutRecord = {
      id: `pout_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      driver_id: drv.id,
      driver_name: drv.name || 'JoyRide Driver',
      driver_phone: params.accountRef,
      amount,
      method: params.method,
      account_ref: params.accountRef,
      status: 'pending',
      requires_dual_approval: requiresDualApproval,
      approved_by: null,
      second_approved_by: null,
      created_at: nowIso,
      updated_at: nowIso,
    };
    await client.query(
      `INSERT INTO payouts (id, driver_id, driver_name, driver_phone, amount, method, account_ref, status, requires_dual_approval, approved_by, second_approved_by, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5::numeric, $6, $7, $8, $9, NULL, NULL, $10, $10)`,
      [
        payout.id,
        payout.driver_id,
        payout.driver_name,
        payout.driver_phone,
        amountSql,
        payout.method,
        payout.account_ref,
        payout.status,
        Boolean(payout.requires_dual_approval),
        nowIso,
      ]
    );

    const walletTx: WalletTransaction = {
      id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      user_id: drv.user_id,
      type: 'payout',
      amount: -amount,
      description: `Payout requested via ${params.method}${requiresDualApproval ? ' (Dual-Approval Required)' : ''}`,
      method: params.method,
      created_at: nowIso,
    };
    await client.query(
      `INSERT INTO wallet_transactions (id, user_id, type, amount, description, method, created_at)
       VALUES ($1, $2, $3, $4::numeric, $5, $6, $7)`,
      [walletTx.id, walletTx.user_id, walletTx.type, toeaToPgNumeric(-amountToea), walletTx.description, params.method, nowIso]
    );

    const ledger = await insertBalancedLedgerEntriesTx(client, {
      reference_type: 'driver_payout',
      reference_id: payout.id,
      idempotency_key: params.idemKey || undefined,
      legs: [
        { account: 'driver_payable', direction: 'debit', amount_pgk: amount, description: `Driver withdrawal hold · ${drv.id}` },
        { account: 'payout_settlement', direction: 'credit', amount_pgk: amount, description: `Pending payout settlement · ${params.method}` },
      ],
    });

    await recordIdempotencyTx(client, params.idemKey, 201, { payout, ledger_txn_id: ledger.transaction_id });
    return {
      ok: true,
      payout,
      walletTx,
      ledgerEntries: ledger.entries,
      ledgerTxnId: ledger.transaction_id,
      newDriverBalance,
    };
  });
}

/**
 * Atomically executes a payout approval / rejection / settlement with row-level locking.
 */
export async function executePgPayoutDecisionTx(params: {
  payoutId: string;
  nextStatus: 'approved' | 'paid' | 'rejected';
  adminSubRole: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  ip: string;
}): Promise<
  | { ok: false; status: number; error: string }
  | {
      ok: true;
      payout: PayoutRecord;
      ledgerEntries: LedgerEntryRecord[];
      auditEntry: AuditLogRecord;
      restoredDriverBalance?: number;
    }
> {
  return withPgTransaction(async (client) => {
    const pRes = await client.query<{
      id: string;
      driver_id: string;
      driver_name: string;
      driver_phone: string;
      amount: string;
      method: PayoutRecord['method'];
      account_ref: string;
      status: PayoutRecord['status'];
      requires_dual_approval: boolean;
      approved_by: string | null;
      second_approved_by: string | null;
      created_at: Date;
    }>(`SELECT * FROM payouts WHERE id = $1 FOR UPDATE`, [params.payoutId]);
    const row = pRes.rows[0];
    if (!row) {
      return { ok: false, status: 404, error: 'Payout not found.' };
    }
    const amountToea = pgkToToea(row.amount);
    const amount = toeaToPgk(amountToea);
    const amountSql = toeaToPgNumeric(amountToea);

    if (row.status === 'paid' || row.status === 'rejected') {
      return { ok: false, status: 409, error: `Payout ${row.id} is already finalized (${row.status}).` };
    }

    if (params.nextStatus === 'paid' && (row.requires_dual_approval || amountToea >= 20000)) {
      if (params.adminSubRole !== 'super_admin') {
        return {
          ok: false,
          status: 403,
          error: 'High-value payouts (K 200.00+) require Operations Manager final authorization.',
        };
      }
    }

    let approvedBy = row.approved_by;
    let secondApprovedBy = row.second_approved_by;
    if (params.nextStatus === 'approved') {
      approvedBy = params.actorName || 'Finance Admin';
    }
    if (params.nextStatus === 'paid' && (row.requires_dual_approval || amountToea >= 20000)) {
      secondApprovedBy = params.actorName || 'Operations Manager';
    }

    const updatedAt = new Date().toISOString();
    const updRes = await client.query(
      `UPDATE payouts
       SET status = $1, approved_by = $2, second_approved_by = $3, updated_at = $4
       WHERE id = $5 AND status IN ('pending', 'approved')`,
      [params.nextStatus, approvedBy, secondApprovedBy, updatedAt, row.id]
    );
    if (!updRes.rowCount) {
      return { ok: false, status: 409, error: `Payout ${row.id} state changed concurrently.` };
    }

    let ledgerEntries: LedgerEntryRecord[] = [];
    let restoredDriverBalance: number | undefined;
    if (params.nextStatus === 'rejected') {
      const drvRes = await client.query<{ wallet_balance: string }>(
        `UPDATE drivers
         SET wallet_balance = wallet_balance + $1::numeric
         WHERE id = $2
         RETURNING wallet_balance`,
        [amountSql, row.driver_id]
      );
      if (drvRes.rows[0]) {
        restoredDriverBalance = toeaToPgk(pgkToToea(drvRes.rows[0].wallet_balance));
      }
      const ledger = await insertBalancedLedgerEntriesTx(client, {
        reference_type: 'driver_payout',
        reference_id: `${row.id}:reversal`,
        idempotency_key: `payout_reversal:${row.id}`,
        legs: [
          { account: 'payout_settlement', direction: 'debit', amount_pgk: amount, description: `Reversed rejected payout ${row.id}` },
          { account: 'driver_payable', direction: 'credit', amount_pgk: amount, description: `Restored driver wallet · ${row.driver_id}` },
        ],
      });
      ledgerEntries = ledger.entries;
    }

    const auditEntry = await appendHashChainedAuditTx(client, {
      actor_id: params.actorId,
      actor_name: params.actorName,
      actor_role: params.actorRole,
      action: 'UPDATE_PAYOUT',
      target_id: row.id,
      details: `${row.driver_name} K ${amountSql} -> ${params.nextStatus}`,
      ip: params.ip,
    });

    const payout: PayoutRecord = {
      id: row.id,
      driver_id: row.driver_id,
      driver_name: row.driver_name,
      driver_phone: row.driver_phone,
      amount,
      method: row.method,
      account_ref: row.account_ref,
      status: params.nextStatus,
      requires_dual_approval: row.requires_dual_approval,
      approved_by: approvedBy,
      second_approved_by: secondApprovedBy,
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      updated_at: updatedAt,
    };

    return { ok: true, payout, ledgerEntries, auditEntry, restoredDriverBalance };
  });
}

/**
 * Atomically executes a trip refund inside PostgreSQL with row-level locks on trip, rider wallet, payments, and ledger.
 */
export async function executePgRefundTx(params: {
  tripId: string;
  requestedAmount?: number;
  reason: string;
  adminSubRole: string;
  actorId: string;
  actorName: string;
  actorRole: string;
  ip: string;
  idemKey: string | null;
}): Promise<
  | { ok: false; status: number; error: string }
  | {
      ok: true;
      refunded: number;
      totalRefunded: number;
      paymentStatus: 'refunded' | 'partial_refund';
      newRiderWalletBalance?: number;
      walletTx?: WalletTransaction;
      ledgerEntries: LedgerEntryRecord[];
      ledgerTxnId: string;
      auditEntry: AuditLogRecord;
    }
> {
  return withPgTransaction(async (client) => {
    if (params.idemKey) {
      const idemRes = await client.query<{ status_code: number }>(
        `SELECT status_code FROM idempotency_keys WHERE key = $1 FOR UPDATE`,
        [params.idemKey]
      );
      if (idemRes.rowCount && idemRes.rowCount > 0) {
        return { ok: false, status: 409, error: 'Duplicate refund intercepted by idempotency lock.' };
      }
    }

    const tripRes = await client.query<{
      id: string;
      rider_id: string;
      rider_name: string;
      fare: string;
      refunded_amount: string;
      payment_status: string;
    }>(`SELECT id, rider_id, rider_name, fare, refunded_amount, payment_status FROM trips WHERE id = $1 FOR UPDATE`, [params.tripId]);
    const trip = tripRes.rows[0];
    if (!trip) {
      return { ok: false, status: 404, error: 'Trip not found.' };
    }
    if (trip.payment_status !== 'paid' && trip.payment_status !== 'partial_refund') {
      return { ok: false, status: 409, error: 'Only paid trips can be refunded. Unpaid or cancelled trips have no captured charge.' };
    }

    const fareToea = pgkToToea(trip.fare);
    const alreadyRefundedToea = pgkToToea(trip.refunded_amount || 0);
    const amountToea = params.requestedAmount !== undefined ? pgkToToea(params.requestedAmount) : fareToea - alreadyRefundedToea;

    if (amountToea <= 0 || alreadyRefundedToea + amountToea > fareToea) {
      return { ok: false, status: 400, error: 'Refund exceeds remaining refundable trip fare.' };
    }
    if (amountToea >= 10000 && params.adminSubRole !== 'super_admin') {
      return {
        ok: false,
        status: 403,
        error: 'High-value refunds (K 100.00+) require Operations Manager authorization.',
      };
    }

    const amount = toeaToPgk(amountToea);
    const amountSql = toeaToPgNumeric(amountToea);
    const totalRefundedToea = alreadyRefundedToea + amountToea;
    const totalRefundedSql = toeaToPgNumeric(totalRefundedToea);
    const totalRefunded = toeaToPgk(totalRefundedToea);
    const paymentStatus: 'refunded' | 'partial_refund' = totalRefundedToea >= fareToea ? 'refunded' : 'partial_refund';

    const nowIso = new Date().toISOString();
    const riderRes = await client.query<{ wallet_balance: string }>(
      `UPDATE users
       SET wallet_balance = wallet_balance + $1::numeric
       WHERE id = $2
       RETURNING wallet_balance`,
      [amountSql, trip.rider_id]
    );
    let newRiderWalletBalance: number | undefined;
    let walletTx: WalletTransaction | undefined;
    if (riderRes.rows[0]) {
      newRiderWalletBalance = toeaToPgk(pgkToToea(riderRes.rows[0].wallet_balance));
      walletTx = {
        id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        user_id: trip.rider_id,
        type: 'refund',
        amount,
        description: `Refund for ${trip.id}: ${params.reason}`,
        method: 'JoyRide Wallet',
        created_at: nowIso,
      };
      await client.query(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, description, method, created_at)
         VALUES ($1, $2, $3, $4::numeric, $5, $6, $7)`,
        [walletTx.id, walletTx.user_id, walletTx.type, amountSql, walletTx.description, 'JoyRide Wallet', nowIso]
      );
    }

    const ledger = await insertBalancedLedgerEntriesTx(client, {
      reference_type: 'refund',
      reference_id: trip.id,
      idempotency_key: params.idemKey || undefined,
      legs: [
        { account: 'refund_expense', direction: 'debit', amount_pgk: amount, description: `Refund ${trip.id}: ${params.reason}` },
        { account: 'customer_wallet', direction: 'credit', amount_pgk: amount, description: `Refund credit to ${trip.rider_id}` },
      ],
    });

    await client.query(
      `UPDATE trips SET refunded_amount = $1::numeric, payment_status = $2, updated_at = $3 WHERE id = $4`,
      [totalRefundedSql, paymentStatus, nowIso, trip.id]
    );
    await client.query(
      `UPDATE payments SET refunded_amount = $1::numeric, status = $2 WHERE trip_id = $3`,
      [totalRefundedSql, paymentStatus, trip.id]
    );

    const auditEntry = await appendHashChainedAuditTx(client, {
      actor_id: params.actorId,
      actor_name: params.actorName,
      actor_role: params.actorRole,
      action: 'REFUND_ISSUED',
      target_id: trip.id,
      details: `Refunded K ${amountSql} to ${trip.rider_name} (${params.reason}) [${ledger.transaction_id}]`,
      ip: params.ip,
    });

    await recordIdempotencyTx(client, params.idemKey, 200, { refunded: amount, ledger_txn_id: ledger.transaction_id });
    return {
      ok: true,
      refunded: amount,
      totalRefunded,
      paymentStatus,
      newRiderWalletBalance,
      walletTx,
      ledgerEntries: ledger.entries,
      ledgerTxnId: ledger.transaction_id,
      auditEntry,
    };
  });
}

/**
 * Atomically executes a rider wallet top-up inside PostgreSQL.
 */
export async function executePgWalletTopupTx(params: {
  userId: string;
  amount: number;
  method: string;
  description: string;
  idemKey: string | null;
  referenceType?: LedgerEntryRecord['reference_type'];
  referenceId?: string;
}): Promise<
  | { ok: false; status: number; error: string }
  | {
      ok: true;
      newBalance: number;
      walletTx: WalletTransaction;
      ledgerEntries: LedgerEntryRecord[];
      ledgerTxnId: string;
    }
> {
  return withPgTransaction(async (client) => {
    if (params.idemKey) {
      const idemRes = await client.query<{ status_code: number }>(
        `SELECT status_code FROM idempotency_keys WHERE key = $1 FOR UPDATE`,
        [params.idemKey]
      );
      if (idemRes.rowCount && idemRes.rowCount > 0) {
        return { ok: false, status: 409, error: 'Duplicate wallet top-up intercepted.' };
      }
    }
    const amountToea = pgkToToea(params.amount);
    if (amountToea <= 0) {
      return { ok: false, status: 400, error: 'Top-up amount must be positive.' };
    }
    const amount = toeaToPgk(amountToea);
    const amountSql = toeaToPgNumeric(amountToea);

    const userRes = await client.query<{ wallet_balance: string }>(
      `UPDATE users
       SET wallet_balance = wallet_balance + $1::numeric
       WHERE id = $2
       RETURNING wallet_balance`,
      [amountSql, params.userId]
    );
    if (!userRes.rows[0]) {
      return { ok: false, status: 404, error: 'User not found.' };
    }
    const newBalance = toeaToPgk(pgkToToea(userRes.rows[0].wallet_balance));
    const nowIso = new Date().toISOString();
    const walletTx: WalletTransaction = {
      id: `wtx_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      user_id: params.userId,
      type: 'topup',
      amount,
      description: params.description,
      method: params.method,
      created_at: nowIso,
    };
    await client.query(
      `INSERT INTO wallet_transactions (id, user_id, type, amount, description, method, created_at)
       VALUES ($1, $2, $3, $4::numeric, $5, $6, $7)`,
      [walletTx.id, walletTx.user_id, walletTx.type, amountSql, walletTx.description, params.method, nowIso]
    );
    const clearingAccount: LedgerAccount =
      /visa|stripe|card/i.test(params.method) ? 'stripe_clearing' : 'mobile_money_clearing';
    const ledger = await insertBalancedLedgerEntriesTx(client, {
      reference_type: params.referenceType || 'wallet_topup',
      reference_id: params.referenceId || walletTx.id,
      idempotency_key: params.idemKey || undefined,
      legs: [
        { account: clearingAccount, direction: 'debit', amount_pgk: amount, description: `Settlement · ${params.method}` },
        { account: 'customer_wallet', direction: 'credit', amount_pgk: amount, description: `Rider wallet credit · ${params.userId}` },
      ],
    });
    await recordIdempotencyTx(client, params.idemKey, 201, { balance: newBalance, transaction: walletTx, ledger_txn_id: ledger.transaction_id });
    return { ok: true, newBalance, walletTx, ledgerEntries: ledger.entries, ledgerTxnId: ledger.transaction_id };
  });
}

/**
 * Atomically executes a trip payment with PostgreSQL row-level locking on trip, rider wallet, driver wallet, and GST-aware balanced ledger.
 * - Digital/wallet trips credit driver_earning + tip to drivers.wallet_balance ONCE (guarded by wallet_settled).
 * - Cash trips do NOT double-credit drivers.wallet_balance; they record admin_commission into drivers.commission_due instead.
 */
export async function executePgTripPaymentTx(params: {
  tripId: string;
  actorRole: string;
  actorSub: string;
  actorDriverId?: string;
  method: 'cash' | 'mobile' | 'card' | 'wallet';
  tipAmount: number;
  gstPct?: number;
  idemKey: string | null;
  receiptNumber: string;
}): Promise<
  | { ok: false; status: number; error: string }
  | {
      ok: true;
      paidAt: string;
      receiptNumber: string;
      totalCharge: number;
      newRiderBalance?: number;
      newDriverBalance?: number;
      newDriverCommissionDue?: number;
      walletTxs: WalletTransaction[];
      ledgerEntries: LedgerEntryRecord[];
      ledgerTxnId: string;
    }
> {
  return withPgTransaction(async (client) => {
    const tRes = await client.query<{
      id: string;
      rider_id: string;
      driver_id: string | null;
      dropoff_address: string;
      status: string;
      payment_status: string;
      fare: string;
      driver_earning: string;
      receipt_number: string | null;
      wallet_settled: boolean;
    }>(
      `SELECT id, rider_id, driver_id, dropoff_address, status, payment_status, fare, driver_earning, receipt_number, COALESCE(wallet_settled, FALSE) AS wallet_settled
       FROM trips WHERE id = $1 FOR UPDATE`,
      [params.tripId]
    );
    const t = tRes.rows[0];
    if (!t) return { ok: false, status: 404, error: 'Trip not found.' };
    if (params.actorRole === 'rider' && t.rider_id !== params.actorSub) {
      return { ok: false, status: 403, error: 'Not authorized to pay for this trip.' };
    }
    if (params.actorRole === 'driver' && t.driver_id !== params.actorDriverId) {
      return { ok: false, status: 403, error: 'Only the assigned driver can confirm cash/payment for this trip.' };
    }
    if (t.status === 'paid' || t.payment_status === 'paid') {
      return { ok: false, status: 409, error: 'Duplicate payment prevented: this trip is already paid.' };
    }
    if (t.status !== 'completed') {
      return { ok: false, status: 400, error: `Invalid state transition from '${t.status}' to 'paid'.` };
    }

    const amounts = buildTripSettlementAmounts({
      farePgk: t.fare,
      driverEarningPgk: t.driver_earning,
      tipPgk: params.tipAmount,
      gstPct: params.gstPct ?? 10,
    });

    const totalCharge = toeaToPgk(amounts.total_charge_toea);
    const totalChargeSql = toeaToPgNumeric(amounts.total_charge_toea);
    const tip = toeaToPgk(amounts.tip_toea);
    const tipSql = toeaToPgNumeric(amounts.tip_toea);
    const driverEarning = toeaToPgk(amounts.driver_earning_toea);
    const commissionNet = toeaToPgk(amounts.commission_net_of_gst_toea);
    const gstAmount = toeaToPgk(amounts.gst_toea);
    const adminCommissionSql = toeaToPgNumeric(amounts.admin_commission_toea);
    const driverEarningSql = toeaToPgNumeric(amounts.driver_earning_toea);

    const paidAt = new Date().toISOString();
    const receiptNumber = t.receipt_number || params.receiptNumber;
    const walletTxs: WalletTransaction[] = [];

    let newRiderBalance: number | undefined;
    if (params.method === 'wallet') {
      const debitRes = await client.query<{ wallet_balance: string }>(
        `UPDATE users
         SET wallet_balance = wallet_balance - $1::numeric
         WHERE id = $2 AND wallet_balance >= $1::numeric
         RETURNING wallet_balance`,
        [totalChargeSql, t.rider_id]
      );
      if (!debitRes.rows[0]) {
        return {
          ok: false,
          status: 400,
          error:
            amounts.tip_toea > 0
              ? `Insufficient JoyRide Wallet balance for fare + K ${tipSql} tip. Top up or pick another method.`
              : 'Insufficient JoyRide Wallet balance. Top up or pick another method.',
        };
      }
      newRiderBalance = toeaToPgk(pgkToToea(debitRes.rows[0].wallet_balance));
      const wtx: WalletTransaction = {
        id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        user_id: t.rider_id,
        type: 'trip_payment',
        amount: -totalCharge,
        description:
          amounts.tip_toea > 0
            ? `Trip payment + K ${tipSql} tip · ${t.dropoff_address}`
            : `Trip payment · ${t.dropoff_address}`,
        method: 'JoyRide Wallet',
        created_at: paidAt,
      };
      await client.query(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, description, method, created_at)
         VALUES ($1, $2, $3, $4::numeric, $5, $6, $7)`,
        [wtx.id, wtx.user_id, wtx.type, toeaToPgNumeric(-amounts.total_charge_toea), wtx.description, 'JoyRide Wallet', paidAt]
      );
      walletTxs.push(wtx);
    }

    let newDriverBalance: number | undefined;
    let newDriverCommissionDue: number | undefined;
    if (t.driver_id && !t.wallet_settled) {
      if (params.method === 'cash') {
        // Cash trip: driver physically collects 100% fare + tip; track 20% commission due without double-crediting wallet
        const totalEarnSql = toeaToPgNumeric(amounts.driver_earning_toea + amounts.tip_toea);
        const dRes = await client.query<{
          user_id: string;
          wallet_balance: string;
          commission_due: string;
        }>(
          `UPDATE drivers
           SET commission_due = COALESCE(commission_due, 0) + $1::numeric,
               today_earnings = today_earnings + $2::numeric,
               weekly_earnings = weekly_earnings + $2::numeric,
               monthly_earnings = monthly_earnings + $2::numeric
           WHERE id = $3
           RETURNING user_id, wallet_balance, commission_due`,
          [adminCommissionSql, totalEarnSql, t.driver_id]
        );
        if (dRes.rows[0]) {
          newDriverBalance = toeaToPgk(pgkToToea(dRes.rows[0].wallet_balance));
          newDriverCommissionDue = toeaToPgk(pgkToToea(dRes.rows[0].commission_due));
        }
      } else {
        // Digital/wallet trip: platform collected funds, so credit driver's withdrawable wallet ONCE
        const creditToea = amounts.driver_earning_toea + amounts.tip_toea;
        const creditSql = toeaToPgNumeric(creditToea);
        const dRes = await client.query<{
          user_id: string;
          wallet_balance: string;
        }>(
          `UPDATE drivers
           SET wallet_balance = wallet_balance + $1::numeric,
               today_earnings = today_earnings + $1::numeric,
               weekly_earnings = weekly_earnings + $1::numeric,
               monthly_earnings = monthly_earnings + $1::numeric
           WHERE id = $2
           RETURNING user_id, wallet_balance`,
          [creditSql, t.driver_id]
        );
        if (dRes.rows[0]) {
          newDriverBalance = toeaToPgk(pgkToToea(dRes.rows[0].wallet_balance));
          const drvMethod = params.method === 'wallet' ? 'JoyRide Wallet' : params.method.toUpperCase();
          const earnTx: WalletTransaction = {
            id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            user_id: dRes.rows[0].user_id,
            type: 'trip_earning',
            amount: toeaToPgk(creditToea),
            description:
              amounts.tip_toea > 0
                ? `Driver share K ${driverEarningSql} + K ${tipSql} tip · ${t.id}`
                : `Driver share K ${driverEarningSql} · ${t.id}`,
            method: drvMethod,
            created_at: paidAt,
          };
          await client.query(
            `INSERT INTO wallet_transactions (id, user_id, type, amount, description, method, created_at)
             VALUES ($1, $2, $3, $4::numeric, $5, $6, $7)`,
            [earnTx.id, earnTx.user_id, earnTx.type, creditSql, earnTx.description, drvMethod, paidAt]
          );
          walletTxs.push(earnTx);
        }
      }
    }

    await client.query(
      `UPDATE trips
       SET status = 'paid', payment_method = $1, payment_status = 'paid', tip_amount = $2::numeric,
           receipt_number = COALESCE(receipt_number, $3), wallet_settled = TRUE, updated_at = $4
       WHERE id = $5`,
      [params.method, tipSql, receiptNumber, paidAt, t.id]
    );
    await client.query(
      `UPDATE payments
       SET method = $1, status = 'paid', tip_amount = $2::numeric, amount = $3::numeric,
           driver_earning = $4::numeric + $2::numeric
       WHERE trip_id = $5`,
      [params.method, tipSql, totalChargeSql, driverEarningSql, t.id]
    );

    const debitAccount: LedgerAccount =
      params.method === 'wallet'
        ? 'customer_wallet'
        : params.method === 'mobile'
        ? 'mobile_money_clearing'
        : params.method === 'card'
        ? 'stripe_clearing'
        : 'customer_cash';

    const legs: BalancedLedgerLegInput[] = buildBalancedTripPaymentLegs({
      tripId: t.id,
      debitAccount,
      debitLabel: `Customer ${params.method} payment`,
      farePgk: t.fare,
      driverEarningPgk: t.driver_earning,
      tipPgk: tip,
      gstPct: params.gstPct ?? 10,
    });

    const ledger = await insertBalancedLedgerEntriesTx(client, {
      reference_type: 'trip_payment',
      reference_id: t.id,
      idempotency_key: params.idemKey || `trip_pay:${t.id}`,
      legs,
    });

    return {
      ok: true,
      paidAt,
      receiptNumber,
      totalCharge,
      newRiderBalance,
      newDriverBalance,
      newDriverCommissionDue,
      walletTxs,
      ledgerEntries: ledger.entries,
      ledgerTxnId: ledger.transaction_id,
    };
  });
}

/**
 * Atomically records a verified payment webhook event (bound to trip/user/amount) and settles wallet/trip inside one transaction.
 */
export async function executePgWebhookPaymentTx(params: {
  eventId: string;
  provider: 'stripe' | 'cellmoni' | 'kundupei';
  eventType: 'wallet.topup.succeeded' | 'trip.payment.succeeded';
  userId: string;
  tripId?: string;
  amountPgk: number;
  rawPayload: string;
  gstPct?: number;
  receiptNumber?: string;
}): Promise<
  | { ok: false; status: number; error: string }
  | {
      ok: true;
      deduplicated?: boolean;
      ignored?: boolean;
      newRiderBalance?: number;
      newDriverBalance?: number;
      ledgerTxnId?: string;
      ledgerEntries: LedgerEntryRecord[];
      walletTxs: WalletTransaction[];
      paidAt?: string;
    }
> {
  return withPgTransaction(async (client) => {
    const amountToea = pgkToToea(params.amountPgk);
    if (amountToea <= 0) {
      return { ok: false, status: 400, error: 'Webhook amount must be positive.' };
    }
    const payloadHash = computeSqlChecksum(params.rawPayload);

    const insRes = await client.query(
      `INSERT INTO verified_webhook_events (event_id, provider, event_type, user_id, trip_id, amount_pgk, amount_toea, payload_hash, created_at)
       VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8, NOW())
       ON CONFLICT (event_id) DO NOTHING`,
      [
        params.eventId,
        params.provider,
        params.eventType,
        params.userId,
        params.tripId || null,
        toeaToPgNumeric(amountToea),
        amountToea,
        payloadHash,
      ]
    );
    if (!insRes.rowCount) {
      return { ok: true, deduplicated: true, ledgerEntries: [], walletTxs: [] };
    }

    const clearingAccount: LedgerAccount = params.provider === 'stripe' ? 'stripe_clearing' : 'mobile_money_clearing';
    const amountPgk = toeaToPgk(amountToea);
    const amountSql = toeaToPgNumeric(amountToea);
    const nowIso = new Date().toISOString();

    if (params.eventType === 'wallet.topup.succeeded') {
      const uRes = await client.query<{ wallet_balance: string }>(
        `UPDATE users SET wallet_balance = wallet_balance + $1::numeric WHERE id = $2 RETURNING wallet_balance`,
        [amountSql, params.userId]
      );
      if (!uRes.rows[0]) {
        throw new Error('Referenced account not found.');
      }
      const wtx: WalletTransaction = {
        id: `wtx_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        user_id: params.userId,
        type: 'topup',
        amount: amountPgk,
        description: `Verified ${params.provider.toUpperCase()} settlement (${params.eventId})`,
        method: params.provider,
        created_at: nowIso,
      };
      await client.query(
        `INSERT INTO wallet_transactions (id, user_id, type, amount, description, method, created_at)
         VALUES ($1, $2, $3, $4::numeric, $5, $6, $7)`,
        [wtx.id, wtx.user_id, wtx.type, amountSql, wtx.description, params.provider, nowIso]
      );
      const ledger = await insertBalancedLedgerEntriesTx(client, {
        reference_type: 'webhook_settlement',
        reference_id: params.eventId,
        idempotency_key: `webhook:${params.eventId}`,
        legs: [
          { account: clearingAccount, direction: 'debit', amount_pgk: amountPgk, description: `Verified ${params.provider} webhook ${params.eventId}` },
          { account: 'customer_wallet', direction: 'credit', amount_pgk: amountPgk, description: `Verified wallet credit · ${params.userId}` },
        ],
      });
      return {
        ok: true,
        newRiderBalance: toeaToPgk(pgkToToea(uRes.rows[0].wallet_balance)),
        ledgerTxnId: ledger.transaction_id,
        ledgerEntries: ledger.entries,
        walletTxs: [wtx],
        paidAt: nowIso,
      };
    }

    if (params.eventType === 'trip.payment.succeeded' && params.tripId) {
      const tRes = await client.query<{
        id: string;
        rider_id: string;
        driver_id: string | null;
        status: string;
        fare: string;
        driver_earning: string;
        receipt_number: string | null;
        wallet_settled: boolean;
      }>(
        `SELECT id, rider_id, driver_id, status, fare, driver_earning, receipt_number, COALESCE(wallet_settled, FALSE) AS wallet_settled
         FROM trips WHERE id = $1 FOR UPDATE`,
        [params.tripId]
      );
      const t = tRes.rows[0];
      if (!t) return { ok: false, status: 404, error: 'Trip not found.' };
      if (t.rider_id !== params.userId) return { ok: false, status: 409, error: 'Webhook user_id does not match trip rider.' };
      const fareToea = pgkToToea(t.fare);
      if (amountToea < fareToea) {
        return {
          ok: false,
          status: 409,
          error: `Reconciliation mismatch: webhook amount K ${amountSql} < trip fare K ${toeaToPgNumeric(fareToea)}.`,
        };
      }
      if (t.status !== 'completed') {
        return { ok: true, ignored: true, ledgerEntries: [], walletTxs: [] };
      }

      const method = params.provider === 'stripe' ? 'card' : 'mobile';
      const tipToea = Math.max(0, amountToea - fareToea);
      const driverEarningToea = pgkToToea(t.driver_earning);
      const walletTxs: WalletTransaction[] = [];
      let newDriverBalance: number | undefined;

      if (t.driver_id && !t.wallet_settled) {
        const creditToea = driverEarningToea + tipToea;
        const creditSql = toeaToPgNumeric(creditToea);
        const dRes = await client.query<{ user_id: string; wallet_balance: string }>(
          `UPDATE drivers
           SET wallet_balance = wallet_balance + $1::numeric,
               today_earnings = today_earnings + $1::numeric,
               weekly_earnings = weekly_earnings + $1::numeric,
               monthly_earnings = monthly_earnings + $1::numeric
           WHERE id = $2
           RETURNING user_id, wallet_balance`,
          [creditSql, t.driver_id]
        );
        if (dRes.rows[0]) {
          newDriverBalance = toeaToPgk(pgkToToea(dRes.rows[0].wallet_balance));
          const wtx: WalletTransaction = {
            id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            user_id: dRes.rows[0].user_id,
            type: 'trip_earning',
            amount: toeaToPgk(creditToea),
            description: `Verified ${params.provider.toUpperCase()} trip earning · ${t.id}`,
            method: params.provider,
            created_at: nowIso,
          };
          await client.query(
            `INSERT INTO wallet_transactions (id, user_id, type, amount, description, method, created_at)
             VALUES ($1, $2, $3, $4::numeric, $5, $6, $7)`,
            [wtx.id, wtx.user_id, wtx.type, creditSql, wtx.description, params.provider, nowIso]
          );
          walletTxs.push(wtx);
        }
      }

      const receiptNumber = t.receipt_number || params.receiptNumber || `RCP-${nowIso.slice(0, 10).replace(/-/g, '')}-${t.id.slice(-5).toUpperCase()}`;
      await client.query(
        `UPDATE trips SET status = 'paid', payment_method = $1, payment_status = 'paid', tip_amount = $2::numeric,
         receipt_number = COALESCE(receipt_number, $3), wallet_settled = TRUE, updated_at = $4 WHERE id = $5`,
        [method, toeaToPgNumeric(tipToea), receiptNumber, nowIso, t.id]
      );
      await client.query(
        `UPDATE payments SET method = $1, status = 'paid', tip_amount = $2::numeric, amount = $3::numeric,
         driver_earning = $4::numeric WHERE trip_id = $5`,
        [method, toeaToPgNumeric(tipToea), amountSql, toeaToPgNumeric(driverEarningToea + tipToea), t.id]
      );

      const legs: BalancedLedgerLegInput[] = buildBalancedTripPaymentLegs({
        tripId: t.id,
        debitAccount: clearingAccount,
        debitLabel: `Verified ${params.provider} trip payment`,
        farePgk: t.fare,
        driverEarningPgk: t.driver_earning,
        tipPgk: toeaToPgk(tipToea),
        gstPct: params.gstPct ?? 10,
      });

      const ledger = await insertBalancedLedgerEntriesTx(client, {
        reference_type: 'webhook_settlement',
        reference_id: t.id,
        idempotency_key: `webhook:${params.eventId}`,
        legs,
      });

      return {
        ok: true,
        newDriverBalance,
        ledgerTxnId: ledger.transaction_id,
        ledgerEntries: ledger.entries,
        walletTxs,
        paidAt: nowIso,
      };
    }

    return { ok: true, ignored: true, ledgerEntries: [], walletTxs: [] };
  });
}

/**
 * Exports a full consistent snapshot of PostgreSQL state for encrypted backups.
 */
export async function exportPostgresBackupSnapshot(): Promise<string> {
  if (!isPostgresConfigured()) {
    throw new Error('PostgreSQL is not configured.');
  }
  const pool = getPgPool();
  const snapshotRes = await pool.query<{ snapshot: unknown }>(
    `SELECT snapshot FROM joyride_state_store WHERE id = 'primary' LIMIT 1`
  );
  const tableCounts = await pool.query<{ table_name: string; row_count: string }>(
    `SELECT 'users' AS table_name, COUNT(*)::text AS row_count FROM users
     UNION ALL SELECT 'drivers', COUNT(*)::text FROM drivers
     UNION ALL SELECT 'trips', COUNT(*)::text FROM trips
     UNION ALL SELECT 'payments', COUNT(*)::text FROM payments
     UNION ALL SELECT 'payouts', COUNT(*)::text FROM payouts
     UNION ALL SELECT 'ledger_entries', COUNT(*)::text FROM ledger_entries
     UNION ALL SELECT 'audit_logs', COUNT(*)::text FROM audit_logs`
  );
  return JSON.stringify({
    backup_source: 'postgresql',
    exported_at: new Date().toISOString(),
    table_counts: Object.fromEntries(tableCounts.rows.map((r) => [r.table_name, Number(r.row_count)])),
    snapshot: snapshotRes.rows[0]?.snapshot ?? null,
  });
}

/**
 * Persists full JoyRide database state atomically into PostgreSQL (normalized core tables + JSONB state store).
 */
export async function syncDatabaseToPostgres(database: {
  schema_version: number;
  users: Array<{
    id: string;
    name: string;
    username?: string;
    phone_encrypted: string;
    phone_hash: string;
    email: string;
    role: string;
    admin_sub_role?: string;
    password_hash: string;
    phone_verified: boolean;
    is_blocked: boolean;
    avatar_url?: string;
    wallet_balance: number;
    referral_code: string;
    emergency_contact: string;
    saved_places: unknown[];
    device_id?: string;
    cancel_count: number;
    failed_login_attempts: number;
    locked_until: number | null;
    token_version: number;
    created_at: string;
  }>;
  drivers: Array<{
    id: string;
    user_id: string;
    name: string;
    username?: string;
    phone_encrypted: string;
    avatar_url: string;
    operator_type?: string;
    vehicle_type: string;
    vehicle_class: string;
    vehicle_plate: string;
    license_number_encrypted: string;
    license_expiry: string;
    insurance_expiry: string;
    license_doc_name: string;
    vehicle_doc_name: string;
    photo_verified: boolean;
    status: string;
    auto_accept: boolean;
    max_distance_km: number;
    is_online: boolean;
    flagged_for_review: boolean;
    lat: number;
    lng: number;
    last_loc_ts: number;
    rating: number;
    rating_count: number;
    total_trips: number;
    today_earnings: number;
    weekly_earnings: number;
    monthly_earnings: number;
    wallet_balance: number;
    commission_due?: number;
  }>;
  trips: TripRecord[];
  payouts: PayoutRecord[];
  pricing: unknown;
  admin_accounts: Array<{
    id: string;
    name: string;
    username?: string;
    email: string;
    sub_role: string;
    active: boolean;
    mfa_enabled: boolean;
    password_hash: string;
    phone_encrypted?: string;
    failed_login_attempts: number;
    locked_until: number | null;
    created_by?: string;
    created_at: string;
  }>;
  audit_logs: AuditLogRecord[];
  ledger_entries: LedgerEntryRecord[];
  verified_webhook_events: string[];
  admin_token_version: number;
  admin_failed_attempts: number;
  admin_locked_until: number | null;
  emergency_shutdown: boolean;
  admin_claim_hash?: string;
  last_backup_at?: string | null;
}): Promise<void> {
  if (!isPostgresConfigured()) return;
  await ensurePostgresSchema();
  await withPgTransaction(async (client) => {
    for (const u of database.users) {
      await client.query(
        `INSERT INTO users (id, name, username, phone_encrypted, phone_hash, email, role, admin_sub_role, password_hash, phone_verified, is_blocked, avatar_url, wallet_balance, referral_code, emergency_contact, saved_places, device_id, cancel_count, failed_login_attempts, locked_until, token_version, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::numeric,$14,$15,$16::jsonb,$17,$18,$19,$20,$21,$22)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           username = EXCLUDED.username,
           phone_encrypted = EXCLUDED.phone_encrypted,
           phone_hash = EXCLUDED.phone_hash,
           email = EXCLUDED.email,
           phone_verified = EXCLUDED.phone_verified,
           is_blocked = EXCLUDED.is_blocked,
           avatar_url = EXCLUDED.avatar_url,
           wallet_balance = EXCLUDED.wallet_balance,
           emergency_contact = EXCLUDED.emergency_contact,
           saved_places = EXCLUDED.saved_places,
           device_id = EXCLUDED.device_id,
           cancel_count = EXCLUDED.cancel_count,
           failed_login_attempts = EXCLUDED.failed_login_attempts,
           locked_until = EXCLUDED.locked_until,
           token_version = EXCLUDED.token_version`,
        [
          u.id,
          u.name,
          u.username || null,
          u.phone_encrypted,
          u.phone_hash,
          u.email,
          u.role,
          u.admin_sub_role || null,
          u.password_hash,
          u.phone_verified,
          u.is_blocked,
          u.avatar_url || null,
          toeaToPgNumeric(Math.max(0, pgkToToea(u.wallet_balance))),
          u.referral_code,
          u.emergency_contact,
          JSON.stringify(u.saved_places || []),
          u.device_id || null,
          u.cancel_count || 0,
          u.failed_login_attempts || 0,
          u.locked_until,
          u.token_version || 1,
          u.created_at,
        ]
      );
    }

    for (const d of database.drivers) {
      await client.query(
        `INSERT INTO drivers (id, user_id, name, username, phone_encrypted, avatar_url, operator_type, vehicle_type, vehicle_class, vehicle_plate, license_number_encrypted, license_expiry, insurance_expiry, license_doc_name, vehicle_doc_name, photo_verified, status, auto_accept, max_distance_km, is_online, flagged_for_review, lat, lng, last_loc_ts, rating, rating_count, total_trips, today_earnings, weekly_earnings, monthly_earnings, wallet_balance, commission_due)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28::numeric,$29::numeric,$30::numeric,$31::numeric,$32::numeric)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           username = EXCLUDED.username,
           phone_encrypted = EXCLUDED.phone_encrypted,
           avatar_url = EXCLUDED.avatar_url,
           operator_type = EXCLUDED.operator_type,
           vehicle_type = EXCLUDED.vehicle_type,
           vehicle_class = EXCLUDED.vehicle_class,
           vehicle_plate = EXCLUDED.vehicle_plate,
           license_expiry = EXCLUDED.license_expiry,
           insurance_expiry = EXCLUDED.insurance_expiry,
           photo_verified = EXCLUDED.photo_verified,
           status = EXCLUDED.status,
           auto_accept = EXCLUDED.auto_accept,
           max_distance_km = EXCLUDED.max_distance_km,
           is_online = EXCLUDED.is_online,
           flagged_for_review = EXCLUDED.flagged_for_review,
           lat = EXCLUDED.lat,
           lng = EXCLUDED.lng,
           last_loc_ts = EXCLUDED.last_loc_ts,
           rating = EXCLUDED.rating,
           rating_count = EXCLUDED.rating_count,
           total_trips = EXCLUDED.total_trips,
           today_earnings = EXCLUDED.today_earnings,
           weekly_earnings = EXCLUDED.weekly_earnings,
           monthly_earnings = EXCLUDED.monthly_earnings,
           wallet_balance = EXCLUDED.wallet_balance,
           commission_due = EXCLUDED.commission_due`,
        [
          d.id,
          d.user_id,
          d.name,
          d.username || null,
          d.phone_encrypted,
          d.avatar_url,
          d.operator_type || 'licensed_taxi',
          d.vehicle_type,
          d.vehicle_class,
          d.vehicle_plate,
          d.license_number_encrypted,
          d.license_expiry,
          d.insurance_expiry,
          d.license_doc_name,
          d.vehicle_doc_name,
          d.photo_verified,
          d.status,
          d.auto_accept,
          d.max_distance_km,
          d.is_online,
          d.flagged_for_review,
          d.lat,
          d.lng,
          d.last_loc_ts || 0,
          d.rating,
          d.rating_count,
          d.total_trips,
          toeaToPgNumeric(Math.max(0, pgkToToea(d.today_earnings))),
          toeaToPgNumeric(Math.max(0, pgkToToea(d.weekly_earnings))),
          toeaToPgNumeric(Math.max(0, pgkToToea(d.monthly_earnings))),
          toeaToPgNumeric(Math.max(0, pgkToToea(d.wallet_balance))),
          toeaToPgNumeric(Math.max(0, pgkToToea(d.commission_due ?? 0))),
        ]
      );
    }

    for (const t of database.trips) {
      const fareToea = Math.max(0, pgkToToea(t.fare || 0));
      const adminCommToea = Math.max(0, Math.min(fareToea, pgkToToea(t.admin_commission || 0)));
      const driverEarnToea = fareToea - adminCommToea;
      await client.query(
        `INSERT INTO trips (id, rider_id, rider_name, rider_phone, driver_id, driver_name, driver_phone, vehicle_class, pickup_lat, pickup_lng, pickup_address, dropoff_lat, dropoff_lng, dropoff_address, status, start_pin, pin_verified, fare, gst_amount, surge_multiplier, driver_earning, admin_commission, distance_km, duration_min, payment_method, payment_status, tip_amount, refunded_amount, receipt_number, fraud_flagged, wallet_settled, payload_json, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::numeric,$19::numeric,$20,$21::numeric,$22::numeric,$23,$24,$25,$26,$27::numeric,$28::numeric,$29,$30,$31,$32::jsonb,$33,$34)
         ON CONFLICT (id) DO UPDATE SET
           driver_id = EXCLUDED.driver_id,
           driver_name = EXCLUDED.driver_name,
           driver_phone = EXCLUDED.driver_phone,
           status = EXCLUDED.status,
           pin_verified = EXCLUDED.pin_verified,
           fare = EXCLUDED.fare,
           gst_amount = EXCLUDED.gst_amount,
           driver_earning = EXCLUDED.driver_earning,
           admin_commission = EXCLUDED.admin_commission,
           payment_method = EXCLUDED.payment_method,
           payment_status = EXCLUDED.payment_status,
           tip_amount = EXCLUDED.tip_amount,
           refunded_amount = EXCLUDED.refunded_amount,
           receipt_number = EXCLUDED.receipt_number,
           fraud_flagged = EXCLUDED.fraud_flagged,
           wallet_settled = EXCLUDED.wallet_settled,
           payload_json = EXCLUDED.payload_json,
           updated_at = EXCLUDED.updated_at`,
        [
          String(t.id),
          String(t.rider_id),
          String(t.rider_name || ''),
          String(t.rider_phone || ''),
          t.driver_id ? String(t.driver_id) : null,
          t.driver_name ? String(t.driver_name) : null,
          t.driver_phone ? String(t.driver_phone) : null,
          String(t.vehicle_class || 'standard_taxi'),
          Number(t.pickup_lat),
          Number(t.pickup_lng),
          String(t.pickup_address || ''),
          Number(t.dropoff_lat),
          Number(t.dropoff_lng),
          String(t.dropoff_address || ''),
          String(t.status || 'searching'),
          String(t.start_pin || '0000').slice(0, 4).padEnd(4, '0'),
          Boolean(t.pin_verified),
          toeaToPgNumeric(fareToea),
          toeaToPgNumeric(Math.max(0, pgkToToea(t.gst_amount || 0))),
          Number(t.surge_multiplier || 1),
          toeaToPgNumeric(driverEarnToea),
          toeaToPgNumeric(adminCommToea),
          Math.max(0, Number(t.distance_km || 0)),
          Math.max(0, Math.round(Number(t.duration_min || 1))),
          t.payment_method ? String(t.payment_method) : null,
          String(t.payment_status || 'unpaid'),
          toeaToPgNumeric(Math.max(0, pgkToToea(t.tip_amount || 0))),
          toeaToPgNumeric(Math.max(0, Math.min(fareToea, pgkToToea(t.refunded_amount || 0)))),
          t.receipt_number ? String(t.receipt_number) : null,
          Boolean(t.fraud_flagged),
          Boolean((t as TripRecord & { wallet_settled?: boolean }).wallet_settled),
          JSON.stringify(t),
          String(t.created_at || new Date().toISOString()),
          String(t.updated_at || new Date().toISOString()),
        ]
      );
    }

    for (const p of database.payouts) {
      await client.query(
        `INSERT INTO payouts (id, driver_id, driver_name, driver_phone, amount, method, account_ref, status, requires_dual_approval, approved_by, second_approved_by, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5::numeric,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO UPDATE SET
           status = EXCLUDED.status,
           approved_by = EXCLUDED.approved_by,
           second_approved_by = EXCLUDED.second_approved_by,
           updated_at = EXCLUDED.updated_at`,
        [
          p.id,
          p.driver_id,
          p.driver_name,
          p.driver_phone,
          toeaToPgNumeric(Math.max(1, pgkToToea(p.amount))),
          p.method,
          p.account_ref,
          p.status,
          Boolean(p.requires_dual_approval),
          p.approved_by || null,
          p.second_approved_by || null,
          p.created_at,
          p.updated_at,
        ]
      );
    }

    for (const adm of database.admin_accounts) {
      await client.query(
        `INSERT INTO admin_accounts (id, name, username, email, sub_role, active, mfa_enabled, password_hash, phone_encrypted, failed_login_attempts, locked_until, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           username = EXCLUDED.username,
           email = EXCLUDED.email,
           sub_role = EXCLUDED.sub_role,
           active = EXCLUDED.active,
           mfa_enabled = EXCLUDED.mfa_enabled,
           password_hash = EXCLUDED.password_hash,
           phone_encrypted = EXCLUDED.phone_encrypted,
           failed_login_attempts = EXCLUDED.failed_login_attempts,
           locked_until = EXCLUDED.locked_until`,
        [
          adm.id,
          adm.name,
          adm.username || null,
          adm.email,
          adm.sub_role,
          adm.active,
          adm.mfa_enabled,
          adm.password_hash,
          adm.phone_encrypted || null,
          adm.failed_login_attempts || 0,
          adm.locked_until,
          adm.created_by || null,
          adm.created_at,
        ]
      );
    }

    for (const l of database.ledger_entries.slice(0, 200)) {
      const amtToea = pgkToToea(l.amount_pgk);
      if (amtToea <= 0) continue;
      await client.query(
        `INSERT INTO ledger_entries (id, transaction_id, idempotency_key, reference_type, reference_id, account, direction, amount_pgk, description, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::numeric,$9,$10)
         ON CONFLICT (id) DO NOTHING`,
        [
          l.id,
          l.transaction_id,
          l.idempotency_key || null,
          l.reference_type,
          l.reference_id,
          l.account,
          l.direction,
          toeaToPgNumeric(amtToea),
          l.description,
          l.created_at,
        ]
      );
    }

    for (const a of database.audit_logs.slice(0, 150)) {
      await client.query(
        `INSERT INTO audit_logs (id, actor_id, actor_name, actor_role, action, target_id, details, ip, prev_hash, entry_hash, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (id) DO NOTHING`,
        [
          a.id,
          a.actor_id,
          a.actor_name,
          a.actor_role,
          a.action,
          a.target_id,
          a.details,
          a.ip,
          a.prev_hash || 'GENESIS',
          a.entry_hash || '',
          a.created_at,
        ]
      );
    }

    for (const eventId of database.verified_webhook_events.slice(0, 200)) {
      await client.query(
        `INSERT INTO verified_webhook_events (event_id, provider) VALUES ($1, 'verified') ON CONFLICT (event_id) DO NOTHING`,
        [eventId]
      );
    }

    await client.query(
      `INSERT INTO joyride_state_store (id, schema_version, pricing, system_flags, snapshot, updated_at)
       VALUES ('primary', $1, $2::jsonb, $3::jsonb, $4::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET
         schema_version = EXCLUDED.schema_version,
         pricing = EXCLUDED.pricing,
         system_flags = EXCLUDED.system_flags,
         snapshot = EXCLUDED.snapshot,
         updated_at = NOW()`,
      [
        database.schema_version,
        JSON.stringify(database.pricing),
        JSON.stringify({
          admin_token_version: database.admin_token_version,
          admin_failed_attempts: database.admin_failed_attempts,
          admin_locked_until: database.admin_locked_until,
          emergency_shutdown: database.emergency_shutdown,
          admin_claim_hash: database.admin_claim_hash,
          last_backup_at: database.last_backup_at,
        }),
        JSON.stringify(database),
      ]
    );
  });
}

export async function loadDatabaseSnapshotFromPostgres<T>(): Promise<T | null> {
  if (!isPostgresConfigured()) return null;
  await ensurePostgresSchema();
  const res = await getPgPool().query<{ snapshot: T }>(
    `SELECT snapshot FROM joyride_state_store WHERE id = 'primary' LIMIT 1`
  );
  return res.rows[0]?.snapshot ?? null;
}
