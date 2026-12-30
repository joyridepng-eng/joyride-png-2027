import { describe, expect, it } from 'vitest';
import {
  addPgk,
  buildBalancedTripPaymentLegs,
  computeTripFinancialSplit,
  evaluateCancellationRefundRule,
  extractInclusiveGstToea,
  pgkToToea,
  splitFareExactToea,
  subPgk,
  toeaToPgk,
} from '../../src/shared/money.ts';
import {
  sosSchema,
  startTripSchema,
  tripPaySchema,
  tripRequestSchema,
  walletTopupSchema,
} from '../../src/server/security.ts';
import { isWithinPortMoresbyCityLimits } from '../../src/shared/types.ts';

describe('Rider domain unit tests', () => {
  it('computes exact PGK/toea fare arithmetic without floating-point drift', () => {
    expect(addPgk(0.1, 0.2)).toBe(0.3);
    expect(subPgk(10.0, 3.33)).toBe(6.67);
    expect(pgkToToea(28.5)).toBe(2850);
    expect(toeaToPgk(2850)).toBe(28.5);
  });

  it('extracts PNG IRC 10% GST-inclusive tax and preserves exact 80/20 split across odd amounts', () => {
    expect(extractInclusiveGstToea(1100, 10)).toBe(100);
    for (let toea = 100; toea <= 250; toea++) {
      const split = computeTripFinancialSplit(toeaToPgk(toea), 20, 10);
      expect(split.driver_earning_toea + split.admin_commission_toea).toBe(toea);
    }
  });

  it('splits passenger fares exactly across 1 to 6 passengers without losing a single toea', () => {
    for (let passengers = 1; passengers <= 6; passengers++) {
      const res = splitFareExactToea(33.33, passengers);
      expect(res.shares_pgk).toHaveLength(passengers);
      const sumToea = res.shares_toea.reduce((acc, s) => acc + s, 0);
      expect(sumToea).toBe(3333);
    }
  });

  it('validates booking requests, Port Moresby boundaries, and rejects client-supplied fares', () => {
    const valid = tripRequestSchema.safeParse({
      pickup_lat: -9.478,
      pickup_lng: 147.149,
      pickup_address: 'Town CBD',
      dropoff_lat: -9.455,
      dropoff_lng: 147.188,
      dropoff_address: 'Boroko',
      passenger_name: 'Mary K',
      vehicle_class: 'standard_taxi',
    });
    expect(valid.success).toBe(true);

    // Reject client-supplied fare tampering
    const tampered = tripRequestSchema.safeParse({
      pickup_lat: -9.478,
      pickup_lng: 147.149,
      pickup_address: 'Town CBD',
      dropoff_lat: -9.455,
      dropoff_lng: 147.188,
      dropoff_address: 'Boroko',
      fare: 1,
    });
    expect(tampered.success).toBe(false);

    // Port Moresby city boundary check
    expect(isWithinPortMoresbyCityLimits(-9.478, 147.149)).toBe(true);
    expect(isWithinPortMoresbyCityLimits(-33.8688, 151.2093)).toBe(false);
  });

  it('validates 4-digit Start PIN format, wallet top-ups, payments, and SOS payloads', () => {
    expect(startTripSchema.safeParse({ pin: '4821' }).success).toBe(true);
    expect(startTripSchema.safeParse({ pin: '12' }).success).toBe(false);
    expect(startTripSchema.safeParse({ pin: 'abcd' }).success).toBe(false);

    expect(walletTopupSchema.safeParse({ amount: 50, method: 'BSP KunduPei' }).success).toBe(true);
    expect(walletTopupSchema.safeParse({ amount: -10, method: 'BSP KunduPei' }).success).toBe(false);

    expect(tripPaySchema.safeParse({ method: 'wallet', tip_amount: 5 }).success).toBe(true);
    expect(tripPaySchema.safeParse({ method: 'wallet', tip_amount: -1 }).success).toBe(false);

    expect(sosSchema.safeParse({ lat: -9.478, lng: 147.149, note: 'Need help' }).success).toBe(true);
    expect(sosSchema.safeParse({ lat: Number.NaN, lng: 147.149, note: 'Help' }).success).toBe(false);
  });

  it('applies cancellation & refund policy correctly for unpaid vs captured payments', () => {
    const unpaid = evaluateCancellationRefundRule({
      tripStatus: 'searching',
      paymentStatus: 'unpaid',
      farePgk: 25,
    });
    expect(unpaid.cancellable).toBe(true);
    expect(unpaid.refundable_pgk).toBe(0);

    const paid = evaluateCancellationRefundRule({
      tripStatus: 'accepted',
      paymentStatus: 'paid',
      farePgk: 25,
    });
    expect(paid.cancellable).toBe(true);
    expect(paid.refundable_pgk).toBe(25);
  });

  it('balances double-entry ledger legs across cash, wallet, and mobile money payments', () => {
    for (const debitAccount of [
      'customer_cash',
      'customer_wallet',
      'mobile_money_clearing',
      'stripe_clearing',
    ] as const) {
      const legs = buildBalancedTripPaymentLegs({
        tripId: 'tr_test',
        debitAccount,
        debitLabel: `Test ${debitAccount}`,
        farePgk: 33.5,
        driverEarningPgk: 26.8,
        gstPct: 10,
        tipPgk: 2.0,
      });
      const debit = legs
        .filter((l) => l.direction === 'debit')
        .reduce((a, l) => a + pgkToToea(l.amount_pgk), 0);
      const credit = legs
        .filter((l) => l.direction === 'credit')
        .reduce((a, l) => a + pgkToToea(l.amount_pgk), 0);
      expect(debit).toBe(credit);
    }
  });
});
