import assert from 'node:assert/strict';
import {
  addPgk,
  assertBalancedLedgerLegs,
  buildBalancedTripPaymentLegs,
  computeTripFinancialSplit,
  evaluateCancellationRefundRule,
  extractInclusiveGstToea,
  mulPgkFactor,
  pgkToToea,
  splitFareExactToea,
  subPgk,
  toeaToPgk,
} from '../src/shared/money.ts';
import {
  computeDriverEarningsStatement,
  computeDriverRevenueReport,
} from '../src/server/revenue.ts';
import {
  buildPassengerTaxReceipt,
  computeComprehensiveReconciliation,
  computeFinancialReport,
} from '../src/server/financeReports.ts';
import { createEmptyDatabase } from '../src/server/storage.ts';
import type { TripRecord } from '../src/shared/types.ts';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error('       ', err instanceof Error ? err.message : String(err));
  }
}

function makeTrip(overrides: Partial<TripRecord> = {}): TripRecord {
  const split = computeTripFinancialSplit(overrides.fare ?? 55, overrides.commission_pct_applied ?? 20, overrides.gst_pct_applied ?? 10);
  const now = new Date().toISOString();
  return {
    id: 'trip_fin_test',
    rider_id: 'rider_1',
    rider_name: 'Mary K',
    rider_phone: '+675 7123 4567',
    driver_id: 'drv_1',
    driver_name: 'John K',
    driver_phone: '+675 7234 5678',
    driver_avatar: null,
    driver_photo_verified: true,
    vehicle_type: 'Toyota Corolla',
    vehicle_class: 'standard_taxi',
    vehicle_plate: 'BAA-123',
    driver_rating: 4.9,
    pickup_lat: -9.478,
    pickup_lng: 147.149,
    pickup_address: 'Port Moresby Town',
    dropoff_lat: -9.461,
    dropoff_lng: 147.194,
    dropoff_address: 'Boroko Market',
    zone_name: 'Port Moresby CBD',
    status: 'paid',
    start_pin: '1234',
    pin_verified: true,
    share_code: 'JR-TEST',
    split_count: 1,
    search_radius_km: 5,
    fare: split.fare_pgk,
    gst_amount: split.gst_pgk,
    gst_pct_applied: 10,
    surge_multiplier: 1,
    zone_multiplier: 1,
    vehicle_multiplier: 1,
    base_fare_applied: 5,
    distance_fare_applied: Math.max(0, subPgk(split.fare_pgk, 5)),
    duration_fare_applied: 0,
    discount_applied: 0,
    promo_code: null,
    driver_earning: split.driver_earning_pgk,
    admin_commission: split.admin_commission_pgk,
    commission_pct_applied: 20,
    distance_km: 6.5,
    duration_min: 14,
    payment_method: 'wallet',
    payment_status: 'paid',
    tip_amount: 0,
    refunded_amount: 0,
    receipt_number: 'RCP-20261228-FTEST',
    receipt_generated_at: now,
    paid_at: now,
    completed_at: now,
    rider_rated: false,
    fraud_flagged: false,
    fraud_reason: null,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function makeFixtureDb() {
  const db = createEmptyDatabase();
  db.pricing.commission_pct = 20;
  db.pricing.gst_pct = 10;
  db.drivers.push({
    id: 'drv_1',
    user_id: 'u_drv_1',
    name: 'John K',
    username: 'johnk',
    phone_encrypted: 'enc',
    phone_hash: 'hash',
    avatar: null,
    photo_verified: true,
    vehicle_type: 'Toyota Corolla',
    vehicle_class: 'standard_taxi',
    vehicle_plate: 'BAA-123',
    license_no: 'PNG-100',
    status: 'approved',
    is_online: true,
    auto_accept: false,
    max_distance_km: 15,
    lat: -9.478,
    lng: 147.149,
    rating: 4.9,
    rating_count: 10,
    total_trips: 2,
    wallet_balance: 85.0,
    commission_due: 10.0,
    today_earnings: 125.0,
    weekly_earnings: 125.0,
    monthly_earnings: 125.0,
    documents: [],
    created_at: new Date().toISOString(),
  } as unknown as typeof db.drivers[number]);
  db.users.push({
    id: 'rider_1',
    name: 'Mary K',
    username: 'maryk',
    phone_encrypted: 'enc',
    phone_hash: 'hash2',
    role: 'rider',
    wallet_balance: 200.0,
    cancel_count: 0,
    created_at: new Date().toISOString(),
  } as unknown as typeof db.users[number]);
  return db;
}

async function main() {
  console.log('=== JoyRide PNG Financial Integrity Test Suite ===');

  await test('Exact PGK <-> toea arithmetic avoids IEEE-754 drift', () => {
    assert.equal(addPgk(0.1, 0.2), 0.3);
    assert.equal(subPgk(19.99, 10.0), 9.99);
    assert.equal(pgkToToea('1.005'), 101);
    assert.equal(mulPgkFactor(12.35, 1.5), 18.53);
  });

  await test('PNG IRC 10% GST-inclusive extraction formula (gross * 10 / 110)', () => {
    assert.equal(toeaToPgk(extractInclusiveGstToea(pgkToToea(110), 10)), 10.0);
    assert.equal(toeaToPgk(extractInclusiveGstToea(pgkToToea(55), 10)), 5.0);
    assert.equal(toeaToPgk(extractInclusiveGstToea(pgkToToea(22), 10)), 2.0);
    assert.equal(toeaToPgk(extractInclusiveGstToea(pgkToToea(25), 10)), 2.27);
    const net25 = subPgk(25, toeaToPgk(extractInclusiveGstToea(pgkToToea(25), 10)));
    assert.equal(net25, 22.73);
    assert.equal(addPgk(net25, 2.27), 25.0);
  });

  await test('80/20 revenue split conserves every single toea across 200 odd amounts', () => {
    for (let toea = 100; toea < 300; toea++) {
      const fare = toeaToPgk(toea);
      const split = computeTripFinancialSplit(fare, 20, 10);
      assert.equal(
        split.driver_earning_toea + split.admin_commission_toea,
        split.fare_toea,
        `Drift at K ${fare.toFixed(2)}`
      );
      assert.ok(split.gst_toea >= 0 && split.gst_toea <= split.fare_toea);
    }
    const split100 = computeTripFinancialSplit(100, 20, 10);
    assert.equal(split100.driver_earning_pgk, 80.0);
    assert.equal(split100.admin_commission_pgk, 20.0);
    assert.equal(split100.gst_pgk, 9.09);
  });

  await test('Passenger fare splitting conserves exact total across 1..6 passengers', () => {
    const s3 = splitFareExactToea(10.0, 3);
    assert.deepEqual(s3.shares_pgk, [3.34, 3.33, 3.33]);
    assert.equal(s3.shares_toea.reduce((a, b) => a + b, 0), 1000);

    for (let n = 1; n <= 6; n++) {
      for (const amt of [7.77, 10.0, 25.01, 55.55, 100.0, 143.99]) {
        const res = splitFareExactToea(amt, n);
        assert.equal(res.shares_toea.reduce((a, b) => a + b, 0), pgkToToea(amt));
        assert.equal(res.shares_pgk.length, n);
      }
    }
  });

  await test('buildBalancedTripPaymentLegs balances across all payment methods, tips, and low-commission GST edge cases', () => {
    const methods: Array<'customer_cash' | 'customer_wallet' | 'mobile_money_clearing' | 'stripe_clearing'> = [
      'customer_cash',
      'customer_wallet',
      'mobile_money_clearing',
      'stripe_clearing',
    ];
    for (const debitAccount of methods) {
      for (const tip of [0, 2.5, 10.33]) {
        for (const commPct of [20, 10, 5, 0]) {
          const split = computeTripFinancialSplit(55.55, commPct, 10);
          const legs = buildBalancedTripPaymentLegs({
            tripId: `t_${debitAccount}_${commPct}`,
            debitAccount,
            debitLabel: 'Test payment',
            farePgk: split.fare_pgk,
            driverEarningPgk: split.driver_earning_pgk,
            tipPgk: tip,
            gstPct: 10,
          });
          const check = assertBalancedLedgerLegs(legs);
          assert.equal(check.debit_toea, check.credit_toea);
          const customerDebit = legs.find((l) => l.account === debitAccount && l.direction === 'debit');
          assert.ok(customerDebit);
          assert.equal(pgkToToea(customerDebit.amount_pgk), pgkToToea(55.55) + pgkToToea(tip));
          if (commPct >= 10) {
            assert.equal(check.debit_toea, pgkToToea(55.55) + pgkToToea(tip));
          } else {
            assert.ok(
              legs.some((l) => l.account === 'platform_commission' && l.direction === 'debit'),
              `Expected GST shortfall adjustment debit when commission=${commPct}%`
            );
          }
        }
      }
    }
  });

  await test('Cancellation & refund policy enforces pay-at-dropoff and captured-payment rules', () => {
    const unpaidSearching = evaluateCancellationRefundRule({
      tripStatus: 'searching',
      paymentStatus: 'unpaid',
      farePgk: 30,
    });
    assert.equal(unpaidSearching.cancellable, true);
    assert.equal(unpaidSearching.cancellation_fee_pgk, 0);
    assert.equal(unpaidSearching.refundable_pgk, 0);

    const prepaidAccepted = evaluateCancellationRefundRule({
      tripStatus: 'accepted',
      paymentStatus: 'paid',
      farePgk: 30,
    });
    assert.equal(prepaidAccepted.cancellable, true);
    assert.equal(prepaidAccepted.refundable_pgk, 30);

    const paidTrip = evaluateCancellationRefundRule({
      tripStatus: 'paid',
      paymentStatus: 'paid',
      farePgk: 50,
      refundedPgk: 15,
    });
    assert.equal(paidTrip.cancellable, false);
    assert.equal(paidTrip.refundable_pgk, 35);

    const startedTrip = evaluateCancellationRefundRule({
      tripStatus: 'started',
      paymentStatus: 'unpaid',
      farePgk: 40,
    });
    assert.equal(startedTrip.cancellable, false);
    assert.equal(startedTrip.refundable_pgk, 0);
  });

  await test('Driver revenue report & itemized earnings statement use exact toea and prorate partial refunds', () => {
    const db = makeFixtureDb();
    db.trips.push(
      makeTrip({ id: 't_digital', fare: 100, driver_earning: 80, admin_commission: 20, payment_method: 'wallet', tip_amount: 5, refunded_amount: 0 }),
      makeTrip({ id: 't_cash', fare: 50, driver_earning: 40, admin_commission: 10, payment_method: 'cash', tip_amount: 0, refunded_amount: 0 }),
      makeTrip({ id: 't_part_ref', fare: 40, driver_earning: 32, admin_commission: 8, payment_method: 'mobile', payment_status: 'partial_refund', refunded_amount: 20 }),
      makeTrip({ id: 't_full_ref', fare: 30, driver_earning: 24, admin_commission: 6, payment_method: 'card', payment_status: 'refunded', refunded_amount: 30 })
    );
    const report = computeDriverRevenueReport(db, 'drv_1');
    // Net fares excluding fully refunded trip: 100 + 50 + (40 - 20) = 170
    assert.equal(report.current_week.trips_count, 3);
    assert.equal(report.current_week.gross_fare, 170.0);
    assert.equal(report.current_week.owner_share, 136.0);
    assert.equal(report.current_week.company_share, 34.0);
    assert.equal(report.current_week.tips, 5.0);

    const stmt = computeDriverEarningsStatement(db, 'drv_1');
    assert.ok(stmt);
    assert.equal(stmt.summary.gross_fares_pgk, 220.0);
    assert.equal(stmt.summary.refunds_pgk, 50.0);
    assert.equal(stmt.summary.net_fares_pgk, 170.0);
    assert.equal(stmt.summary.driver_share_pgk, 136.0);
    assert.equal(stmt.summary.company_commission_pgk, 34.0);
    assert.equal(stmt.summary.tips_pgk, 5.0);
    assert.equal(stmt.summary.total_driver_earnings_pgk, 141.0);
    assert.equal(stmt.summary.cash_collected_by_driver_pgk, 50.0);
    assert.equal(stmt.summary.cash_commission_due_pgk, 10.0);
    assert.equal(stmt.summary.digital_wallet_credits_pgk, 101.0); // 80 + 5 + 16
  });

  await test('Reconciliation verifies balanced ledger and flags a 1-toea imbalance', () => {
    const db = makeFixtureDb();
    const legs = buildBalancedTripPaymentLegs({
      tripId: 't_bal',
      debitAccount: 'customer_wallet',
      debitLabel: 'Wallet payment',
      farePgk: 55,
      driverEarningPgk: 44,
      tipPgk: 5,
      gstPct: 10,
    });
    const now = new Date().toISOString();
    legs.forEach((l, i) => {
      db.ledger_entries.push({
        id: `led_bal_${i}`,
        transaction_id: 'txn_ok',
        reference_type: 'trip_payment',
        reference_id: 't_bal',
        account: l.account,
        direction: l.direction,
        amount_pgk: l.amount_pgk,
        description: l.description,
        created_at: now,
      });
    });

    const okRec = computeComprehensiveReconciliation(db);
    assert.equal(okRec.balanced, true);
    assert.equal(okRec.discrepancy_pgk, 0);
    assert.equal(okRec.unbalanced_transaction_count, 0);
    assert.equal(okRec.driver_commission_due_total_pgk, 10);

    // Inject 1-toea discrepancy
    db.ledger_entries.push({
      id: 'led_bad_1',
      transaction_id: 'txn_bad',
      reference_type: 'trip_payment',
      reference_id: 't_bad',
      account: 'platform_commission',
      direction: 'credit',
      amount_pgk: 0.01,
      description: 'Injected 1-toea drift',
      created_at: now,
    });
    const badRec = computeComprehensiveReconciliation(db);
    assert.equal(badRec.balanced, false);
    assert.equal(badRec.discrepancy_pgk, 0.01);
    assert.equal(badRec.unbalanced_transaction_count, 1);
  });

  await test('Financial report aggregates GST-inclusive totals, payment methods, and payouts accurately', () => {
    const db = makeFixtureDb();
    db.trips.push(
      makeTrip({ id: 't1', fare: 110, gst_amount: 10, driver_earning: 88, admin_commission: 22, payment_method: 'card', tip_amount: 10 }),
      makeTrip({ id: 't2', fare: 55, gst_amount: 5, driver_earning: 44, admin_commission: 11, payment_method: 'cash', refunded_amount: 0 }),
      makeTrip({ id: 't3', fare: 33, gst_amount: 3, driver_earning: 26.4, admin_commission: 6.6, payment_method: 'mobile', payment_status: 'refunded', refunded_amount: 33 })
    );
    const report = computeFinancialReport(db);
    assert.equal(report.trips.gross_fares_pgk, 198.0);
    assert.equal(report.trips.refunds_total_pgk, 33.0);
    assert.equal(report.trips.net_fares_pgk, 165.0);
    assert.equal(report.trips.gst_included_pgk, 15.0);
    assert.equal(report.trips.net_excl_gst_pgk, 150.0);
    assert.equal(report.trips.tips_total_pgk, 10.0);
    assert.equal(report.trips.total_collected_incl_tips_pgk, 175.0);
    assert.equal(report.by_payment_method.card.gross_pgk, 110.0);
    assert.equal(report.by_payment_method.cash.net_pgk, 55.0);
    assert.equal(report.by_payment_method.mobile.net_pgk, 0.0);
  });

  await test('Passenger Tax Receipt hides 80/20 split from riders and never fabricates a TIN', () => {
    const prevTin = process.env.JOYRIDE_PNG_TIN;
    const prevName = process.env.JOYRIDE_LEGAL_NAME;
    try {
      delete process.env.JOYRIDE_PNG_TIN;
      delete process.env.JOYRIDE_LEGAL_NAME;
      const trip = makeTrip({ fare: 110, tip_amount: 5, split_count: 3 });

      const riderReceipt = buildPassengerTaxReceipt(trip, { viewerRole: 'rider', defaultGstPct: 10 });
      assert.equal(riderReceipt.document_type, 'Official Receipt');
      assert.equal(riderReceipt.issuer_tin, null);
      assert.equal(riderReceipt.breakdown.net_fare_excl_gst_pgk, 100.0);
      assert.equal(riderReceipt.breakdown.gst_included_pgk, 10.0);
      assert.equal(riderReceipt.breakdown.total_payable_pgk, 115.0);
      assert.deepEqual(riderReceipt.split.shares_pgk, [38.34, 38.33, 38.33]);
      assert.equal('revenue_split' in riderReceipt, false);

      process.env.JOYRIDE_PNG_TIN = '500123456';
      process.env.JOYRIDE_LEGAL_NAME = 'JoyRide PNG Ltd';
      const adminReceipt = buildPassengerTaxReceipt(trip, { viewerRole: 'admin', defaultGstPct: 10 });
      assert.equal(adminReceipt.document_type, 'Tax Invoice');
      assert.equal(adminReceipt.issuer_tin, '500123456');
      assert.equal(adminReceipt.issuer_name, 'JoyRide PNG Ltd');
      assert.ok('revenue_split' in adminReceipt && adminReceipt.revenue_split?.driver_share_pgk === 88.0);
    } finally {
      if (prevTin === undefined) delete process.env.JOYRIDE_PNG_TIN;
      else process.env.JOYRIDE_PNG_TIN = prevTin;
      if (prevName === undefined) delete process.env.JOYRIDE_LEGAL_NAME;
      else process.env.JOYRIDE_LEGAL_NAME = prevName;
    }
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
