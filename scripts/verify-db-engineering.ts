import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  addPgk,
  assertBalancedLedgerLegs,
  buildTripSettlementAmounts,
  computeTripFinancialSplit,
  extractInclusiveGstToea,
  mulPgkFactor,
  pgkToToea,
  roundPgk,
  subPgk,
  toeaToPgNumeric,
  toeaToPgk,
} from '../src/shared/money.ts';
import { computeSqlChecksum, disablePostgresFallback, getPgPoolStats } from '../src/server/postgres.ts';
import { decryptBackupPayload, encryptBackupPayload, verifyAndDecryptBackup } from '../src/server/security.ts';
import { LatestSnapshotQueue, createEmptyDatabase, initDatabaseStorage, saveDatabase } from '../src/server/storage.ts';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`  PASS  ${name}`);
}

async function main() {
  console.log('[JoyRide DB Engineering Verification]');

  await test('Exact integer toea arithmetic eliminates float drift', () => {
    assert.equal(addPgk(0.1, 0.2), 0.3);
    assert.equal(subPgk(10.0, 9.9), 0.1);
    assert.equal(pgkToToea('19.99'), 1999);
    assert.equal(toeaToPgk(1999), 19.99);
    assert.equal(toeaToPgNumeric(5), '0.05');
    assert.equal(toeaToPgNumeric(-1250), '-12.50');
    assert.equal(roundPgk(19.995), 20);
    assert.equal(mulPgkFactor(3, 1.15), 3.45);
  });

  await test('80/20 split and inclusive 10% PNG GST conserve every single toea', () => {
    const sampleFares = [1, 3.45, 7.77, 15.33, 27.5, 49.99, 100, 123.45, 999.99];
    for (const fare of sampleFares) {
      const split = computeTripFinancialSplit(fare, 20, 10);
      assert.equal(split.driver_earning_toea + split.admin_commission_toea, split.fare_toea);
      assert.equal(split.gst_toea, extractInclusiveGstToea(split.fare_toea, 10));
      assert.ok(split.driver_earning_toea >= 0);
      assert.ok(split.admin_commission_toea >= 0);
    }

    const settlement = buildTripSettlementAmounts({
      farePgk: 33.33,
      driverEarningPgk: 26.66,
      tipPgk: 5.5,
      gstPct: 10,
    });
    assert.equal(settlement.total_charge_toea, 3883);
    assert.equal(settlement.driver_earning_toea + settlement.admin_commission_toea, settlement.fare_toea);
  });

  await test('Double-entry ledger rejects even 1-toea imbalances', () => {
    assert.doesNotThrow(() =>
      assertBalancedLedgerLegs([
        { direction: 'debit', amount_pgk: 25.0 },
        { direction: 'credit', amount_pgk: 20.0 },
        { direction: 'credit', amount_pgk: 2.73 },
        { direction: 'credit', amount_pgk: 2.27 },
      ])
    );

    assert.throws(
      () =>
        assertBalancedLedgerLegs([
          { direction: 'debit', amount_pgk: 25.0 },
          { direction: 'credit', amount_pgk: 24.99 },
        ]),
      /imbalance/i
    );
  });

  await test('LatestSnapshotQueue coalesces concurrent writes and never loses the newest snapshot', async () => {
    const written: number[] = [];
    let releaseFirst: () => void = () => {};
    let markStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const queue = new LatestSnapshotQueue<number>(async (val) => {
      written.push(val);
      if (val === 1) {
        markStarted();
        await gate;
      }
    });

    queue.enqueue(1);
    await started;
    queue.enqueue(2);
    queue.enqueue(3);
    queue.enqueue(4);
    releaseFirst();
    await queue.flush();

    assert.equal(written[0], 1);
    assert.equal(written[written.length - 1], 4, 'Latest snapshot (4) must be persisted');
    assert.ok(written.length <= 2, `Expected coalescing (<=2 writes), got ${written.length}`);
  });

  await test('Strict production mode refuses missing DATABASE_URL, JSON save, and fallback', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevDbUrl = process.env.DATABASE_URL;
    const prevStrict = process.env.REQUIRE_STRICT_PROD;
    try {
      process.env.NODE_ENV = 'production';
      process.env.REQUIRE_STRICT_PROD = 'true';
      delete process.env.DATABASE_URL;

      assert.throws(() => disablePostgresFallback(), /Refusing to disable PostgreSQL/i);
      assert.throws(() => saveDatabase(createEmptyDatabase()), /without DATABASE_URL/i);
      await assert.rejects(() => initDatabaseStorage(), /DATABASE_URL is missing/i);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
      if (prevStrict === undefined) delete process.env.REQUIRE_STRICT_PROD;
      else process.env.REQUIRE_STRICT_PROD = prevStrict;
    }
  });

  await test('Pool stats helper reports clean idle metrics when unconfigured', () => {
    const stats = getPgPoolStats();
    assert.equal(typeof stats.configured, 'boolean');
    assert.equal(typeof stats.total, 'number');
    assert.equal(typeof stats.idle, 'number');
    assert.equal(typeof stats.waiting, 'number');
  });

  await test('Schema & versioned migration up/down files are paired and enforce key constraints', () => {
    const schemaSql = fs.readFileSync(path.resolve(process.cwd(), 'joyride/backend/schema.sql'), 'utf8');
    const migUp = fs.readFileSync(
      path.resolve(process.cwd(), 'joyride/backend/migrations/002_financial_integrity_hardening.sql'),
      'utf8'
    );
    const migDown = fs.readFileSync(
      path.resolve(process.cwd(), 'joyride/backend/migrations/002_financial_integrity_hardening.down.sql'),
      'utf8'
    );

    assert.equal(computeSqlChecksum(migUp).length, 64);
    assert.equal(computeSqlChecksum(migUp), computeSqlChecksum(migUp));
    assert.ok(migUp.includes('schema_migrations'), 'Missing schema_migrations');
    assert.ok(migUp.includes('ledger_idempotency'), 'Missing ledger_idempotency');
    assert.ok(migUp.includes('idx_trips_one_active_per_rider'), 'Missing one-active-trip partial unique index');
    assert.ok(migUp.includes('idx_payments_trip_unique'), 'Missing unique payment per trip index');
    assert.ok(migUp.includes('chk_drivers_wallet_non_negative'), 'Missing non-negative driver wallet constraint');
    assert.ok(migUp.includes('chk_users_wallet_non_negative'), 'Missing non-negative rider wallet constraint');
    assert.ok(migDown.includes('DROP INDEX IF EXISTS idx_trips_one_active_per_rider'), 'Rollback missing index drop');
    assert.ok(schemaSql.includes('commission_due'), 'Baseline schema missing commission_due');
    assert.ok(schemaSql.includes('wallet_settled'), 'Baseline schema missing wallet_settled');
  });

  await test('AES-256-GCM backup encrypt / verify / decrypt round-trip and tamper rejection', () => {
    const sample = JSON.stringify({
      backup_source: 'postgresql',
      exported_at: '2026-12-28T00:00:00.000Z',
      snapshot: { schema_version: 2, users: [], drivers: [], trips: [] },
    });
    const encrypted = encryptBackupPayload(sample);
    assert.notEqual(encrypted, sample);

    const meta = verifyAndDecryptBackup(encrypted);
    assert.equal(meta.valid, true);
    assert.equal(meta.checksum?.length, 64);

    const dec = decryptBackupPayload(encrypted);
    assert.equal(dec.valid, true);
    assert.equal(dec.payload, sample);

    // Tamper 1 character -> must reject
    const tampered = encrypted.slice(0, -2) + (encrypted.endsWith('AA') ? 'BB' : 'AA');
    assert.equal(verifyAndDecryptBackup(tampered).valid, false);
    assert.equal(decryptBackupPayload(tampered).valid, false);
  });

  console.log(`\n[JoyRide DB Engineering Verification] ALL ${passed}/${passed} checks passed.`);
}

main().catch((err) => {
  console.error('[JoyRide DB Engineering Verification] FAILED:', err);
  process.exit(1);
});
