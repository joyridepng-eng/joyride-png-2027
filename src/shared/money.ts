/**
 * Exact integer minor-unit monetary arithmetic for Papua New Guinea Kina (PGK).
 * 1 PGK = 100 toea. All additions, subtractions, percentage splits, GST extraction,
 * and ledger balancing execute on exact integer toea to eliminate IEEE-754 float drift.
 */

export const TOEA_PER_PGK = 100;

/**
 * Converts a PGK decimal number or numeric string to exact integer toea.
 * Uses string-normalized rounding to avoid binary float artifacts like 19.995 * 100.
 */
export function pgkToToea(value: number | string | null | undefined): number {
  if (value === null || value === undefined || value === '') return 0;
  const num = typeof value === 'string' ? Number(value.trim()) : value;
  if (!Number.isFinite(num)) {
    throw new Error(`Invalid PGK monetary amount: ${String(value)}`);
  }
  const sign = num < 0 ? -1 : 1;
  // Normalize via EPSILON guard so 1.005 * 100 -> 101 cleanly
  const absToea = Math.round((Math.abs(num) + Number.EPSILON) * TOEA_PER_PGK);
  if (!Number.isSafeInteger(absToea)) {
    throw new Error(`PGK amount exceeds safe integer range: ${String(value)}`);
  }
  return sign * absToea;
}

/**
 * Converts integer toea back to a 2-decimal PGK numeric value for JSON/API responses.
 */
export function toeaToPgk(toea: number): number {
  if (!Number.isFinite(toea) || !Number.isSafeInteger(Math.round(toea))) {
    throw new Error(`Invalid integer toea amount: ${String(toea)}`);
  }
  return Math.round(toea) / TOEA_PER_PGK;
}

/**
 * Formats integer toea as an exact SQL NUMERIC(12,2) decimal string (e.g. "12.50").
 */
export function toeaToPgNumeric(toea: number): string {
  const intToea = Math.round(toea);
  if (!Number.isSafeInteger(intToea)) {
    throw new Error(`Invalid integer toea amount for SQL: ${String(toea)}`);
  }
  const sign = intToea < 0 ? '-' : '';
  const abs = Math.abs(intToea);
  const kina = Math.floor(abs / TOEA_PER_PGK);
  const remainder = String(abs % TOEA_PER_PGK).padStart(2, '0');
  return `${sign}${kina}.${remainder}`;
}

export function roundPgk(value: number | string | null | undefined): number {
  return toeaToPgk(pgkToToea(value));
}

export function addPgk(...values: Array<number | string | null | undefined>): number {
  let totalToea = 0;
  for (const v of values) {
    totalToea += pgkToToea(v);
  }
  return toeaToPgk(totalToea);
}

export function subPgk(a: number | string, b: number | string): number {
  return toeaToPgk(pgkToToea(a) - pgkToToea(b));
}

export function mulPgkFactor(amountPgk: number | string, factor: number): number {
  if (!Number.isFinite(factor)) {
    throw new Error(`Invalid monetary multiplier: ${String(factor)}`);
  }
  // Scale factor to 1e6 integer basis to avoid float multiplication drift
  const scaledFactor = Math.round(factor * 1_000_000);
  const baseToea = pgkToToea(amountPgk);
  const resultToea = Math.round((baseToea * scaledFactor) / 1_000_000);
  return toeaToPgk(resultToea);
}

export function calcPctToea(amountToea: number, pct: number): number {
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
    throw new Error(`Invalid percentage value: ${String(pct)}`);
  }
  // Basis points (0.01% precision -> 10,000 bp = 100%)
  const bp = Math.round(pct * 100);
  return Math.round((amountToea * bp) / 10_000);
}

/**
 * Extracts GST-inclusive tax component in integer toea.
 * For PNG 10% GST included in gross fare: gst = round(fare * 10 / 110).
 */
export function extractInclusiveGstToea(grossFareToea: number, gstPct: number): number {
  if (!Number.isFinite(gstPct) || gstPct <= 0) return 0;
  const gstBp = Math.round(gstPct * 100);
  return Math.round((grossFareToea * gstBp) / (10_000 + gstBp));
}

export interface TripFinancialSplitToea {
  fare_toea: number;
  gst_toea: number;
  admin_commission_toea: number;
  driver_earning_toea: number;
  commission_net_of_gst_toea: number;
  fare_pgk: number;
  gst_pgk: number;
  admin_commission_pgk: number;
  driver_earning_pgk: number;
}

/**
 * Computes exact conserved PGK trip financials in integer toea.
 * Guarantees: driver_earning_toea + admin_commission_toea === fare_toea (0 toea drift).
 */
export function computeTripFinancialSplit(
  grossFarePgk: number | string,
  commissionPct = 20,
  gstPct = 10
): TripFinancialSplitToea {
  const fare_toea = Math.max(0, pgkToToea(grossFarePgk));
  const clampedCommission = Math.max(0, Math.min(100, commissionPct));
  const clampedGst = Math.max(0, Math.min(50, gstPct));

  const gst_toea = extractInclusiveGstToea(fare_toea, clampedGst);
  const admin_commission_toea = calcPctToea(fare_toea, clampedCommission);
  const driver_earning_toea = fare_toea - admin_commission_toea;
  const commission_net_of_gst_toea = Math.max(0, admin_commission_toea - gst_toea);

  return {
    fare_toea,
    gst_toea,
    admin_commission_toea,
    driver_earning_toea,
    commission_net_of_gst_toea,
    fare_pgk: toeaToPgk(fare_toea),
    gst_pgk: toeaToPgk(gst_toea),
    admin_commission_pgk: toeaToPgk(admin_commission_toea),
    driver_earning_pgk: toeaToPgk(driver_earning_toea),
  };
}

/**
 * Verifies double-entry ledger balance strictly in integer toea (0 toea tolerance).
 */
export function assertBalancedLedgerLegs(
  legs: Array<{ direction: 'debit' | 'credit'; amount_pgk: number | string }>
): { debit_toea: number; credit_toea: number } {
  let debit_toea = 0;
  let credit_toea = 0;
  for (const leg of legs) {
    const amt = pgkToToea(leg.amount_pgk);
    if (amt < 0) {
      throw new Error(`Negative ledger entry amount rejected: ${leg.amount_pgk}`);
    }
    if (leg.direction === 'debit') debit_toea += amt;
    else credit_toea += amt;
  }
  if (debit_toea !== credit_toea) {
    throw new Error(
      `Double-entry ledger imbalance rejected: debits=${toeaToPgNumeric(debit_toea)} credits=${toeaToPgNumeric(credit_toea)} PGK`
    );
  }
  return { debit_toea, credit_toea };
}

/**
 * Computes consistent 80/20 + tip settlement legs for a trip payment in exact integer toea.
 * - Digital / wallet trips: credit driver_payable (driver_earning + tip) so driver can withdraw earnings.
 * - Cash trips: driver physically holds 100% cash from rider, so ledger records customer_cash -> driver_payable
 *   AND separately tracks company commission due (zero double-crediting to driver's withdrawable wallet).
 */
export function buildTripSettlementAmounts(params: {
  farePgk: number | string;
  driverEarningPgk: number | string;
  tipPgk?: number | string;
  gstPct?: number;
}): {
  fare_toea: number;
  driver_earning_toea: number;
  admin_commission_toea: number;
  gst_toea: number;
  commission_net_of_gst_toea: number;
  tip_toea: number;
  total_charge_toea: number;
} {
  const fare_toea = Math.max(0, pgkToToea(params.farePgk));
  const rawDriverToea = Math.max(0, Math.min(fare_toea, pgkToToea(params.driverEarningPgk)));
  const admin_commission_toea = fare_toea - rawDriverToea;
  const gst_toea = extractInclusiveGstToea(fare_toea, params.gstPct ?? 10);
  const commission_net_of_gst_toea = Math.max(0, admin_commission_toea - gst_toea);
  const tip_toea = Math.max(0, pgkToToea(params.tipPgk ?? 0));
  const total_charge_toea = fare_toea + tip_toea;

  return {
    fare_toea,
    driver_earning_toea: rawDriverToea,
    admin_commission_toea,
    gst_toea,
    commission_net_of_gst_toea,
    tip_toea,
    total_charge_toea,
  };
}

/**
 * Splits a PGK monetary total across N passengers in exact integer toea.
 * Remainder toea are assigned +1 to the first `remainder` passengers so that
 * shares_toea.reduce((a, b) => a + b, 0) === total_toea ALWAYS holds (0 toea drift).
 */
export function splitFareExactToea(
  totalPgk: number | string,
  splitCount: number
): {
  total_toea: number;
  count: number;
  shares_toea: number[];
  shares_pgk: number[];
  per_person_min_pgk: number;
  per_person_max_pgk: number;
} {
  const total_toea = Math.max(0, pgkToToea(totalPgk));
  const count = Math.max(1, Math.min(20, Math.floor(Number(splitCount) || 1)));
  const base = Math.floor(total_toea / count);
  const remainder = total_toea - base * count;
  const shares_toea = Array.from({ length: count }, (_, idx) => (idx < remainder ? base + 1 : base));
  const shares_pgk = shares_toea.map(toeaToPgk);
  return {
    total_toea,
    count,
    shares_toea,
    shares_pgk,
    per_person_min_pgk: toeaToPgk(base),
    per_person_max_pgk: toeaToPgk(remainder > 0 ? base + 1 : base),
  };
}

/**
 * Single authoritative builder for balanced double-entry trip settlement legs.
 * Handles edge-case GST rates (e.g., commission_pct < 9.09%) so debits === credits strictly in integer toea.
 */
export function buildBalancedTripPaymentLegs(params: {
  tripId: string;
  debitAccount:
    | 'customer_wallet'
    | 'customer_cash'
    | 'mobile_money_clearing'
    | 'stripe_clearing';
  debitLabel: string;
  farePgk: number | string;
  driverEarningPgk: number | string;
  tipPgk?: number | string;
  gstPct?: number;
}): Array<{
  account:
    | 'customer_wallet'
    | 'customer_cash'
    | 'mobile_money_clearing'
    | 'stripe_clearing'
    | 'driver_payable'
    | 'platform_commission'
    | 'gst_payable';
  direction: 'debit' | 'credit';
  amount_pgk: number;
  description: string;
}> {
  const s = buildTripSettlementAmounts({
    farePgk: params.farePgk,
    driverEarningPgk: params.driverEarningPgk,
    tipPgk: params.tipPgk ?? 0,
    gstPct: params.gstPct ?? 10,
  });
  const totalCharge = toeaToPgk(s.total_charge_toea);
  const tipPgk = toeaToPgk(s.tip_toea);
  const legs: Array<{
    account:
      | 'customer_wallet'
      | 'customer_cash'
      | 'mobile_money_clearing'
      | 'stripe_clearing'
      | 'driver_payable'
      | 'platform_commission'
      | 'gst_payable';
    direction: 'debit' | 'credit';
    amount_pgk: number;
    description: string;
  }> = [
    {
      account: params.debitAccount,
      direction: 'debit',
      amount_pgk: totalCharge,
      description:
        s.tip_toea > 0
          ? `${params.debitLabel} (fare + K ${toeaToPgNumeric(s.tip_toea)} tip) · ${params.tripId}`
          : `${params.debitLabel} · ${params.tripId}`,
    },
    {
      account: 'driver_payable',
      direction: 'credit',
      amount_pgk: toeaToPgk(s.driver_earning_toea),
      description: `Driver share · ${params.tripId}`,
    },
  ];
  if (s.commission_net_of_gst_toea > 0) {
    legs.push({
      account: 'platform_commission',
      direction: 'credit',
      amount_pgk: toeaToPgk(s.commission_net_of_gst_toea),
      description: `Platform commission (net of GST) · ${params.tripId}`,
    });
  }
  if (s.gst_toea > 0) {
    legs.push({
      account: 'gst_payable',
      direction: 'credit',
      amount_pgk: toeaToPgk(s.gst_toea),
      description: `PNG GST liability (10% inclusive) · ${params.tripId}`,
    });
  }
  const creditedSoFar = s.driver_earning_toea + s.commission_net_of_gst_toea + s.gst_toea;
  if (creditedSoFar > s.fare_toea) {
    legs.push({
      account: 'platform_commission',
      direction: 'debit',
      amount_pgk: toeaToPgk(creditedSoFar - s.fare_toea),
      description: `GST adjustment · ${params.tripId}`,
    });
  } else if (creditedSoFar < s.fare_toea) {
    legs.push({
      account: 'platform_commission',
      direction: 'credit',
      amount_pgk: toeaToPgk(s.fare_toea - creditedSoFar),
      description: `Rounding reconciliation · ${params.tripId}`,
    });
  }
  if (s.tip_toea > 0) {
    legs.push({
      account: 'driver_payable',
      direction: 'credit',
      amount_pgk: tipPgk,
      description: `100% Driver Tip · ${params.tripId}`,
    });
  }
  assertBalancedLedgerLegs(legs);
  return legs;
}

/**
 * Evaluates cancellation & refund eligibility using JoyRide PNG's pay-at-dropoff policy.
 * - Unpaid trips cancelled before trip start incur K 0.00 fee and K 0.00 refund (no charge occurred).
 * - Trips in `started` / `completed` cannot be cancelled.
 * - Only captured (`paid` / `partial_refund`) trips are eligible for monetary refunds, capped at remaining paid balance.
 */
export function evaluateCancellationRefundRule(params: {
  tripStatus: string;
  paymentStatus: string;
  farePgk: number | string;
  refundedPgk?: number | string;
}): {
  cancellable: boolean;
  cancellation_fee_pgk: number;
  refundable_pgk: number;
  reason: string;
} {
  const fareToea = Math.max(0, pgkToToea(params.farePgk));
  const refundedToea = Math.max(0, pgkToToea(params.refundedPgk ?? 0));
  const isPaid = params.paymentStatus === 'paid' || params.paymentStatus === 'partial_refund';

  if (params.tripStatus === 'searching' || params.tripStatus === 'accepted' || params.tripStatus === 'arrived') {
    return {
      cancellable: true,
      cancellation_fee_pgk: 0,
      refundable_pgk: isPaid ? toeaToPgk(Math.max(0, fareToea - refundedToea)) : 0,
      reason: isPaid
        ? 'Pre-start cancellation: 100% of remaining captured prepayment is refundable.'
        : 'Pay-at-dropoff booking cancelled before trip start: no charge and no refund required.',
    };
  }
  if (params.tripStatus === 'paid') {
    return {
      cancellable: false,
      cancellation_fee_pgk: 0,
      refundable_pgk: isPaid ? toeaToPgk(Math.max(0, fareToea - refundedToea)) : 0,
      reason: 'Paid trip cannot be cancelled; use Finance refund workflow for dispute adjustments.',
    };
  }
  if (params.tripStatus === 'cancelled') {
    return {
      cancellable: false,
      cancellation_fee_pgk: 0,
      refundable_pgk: isPaid ? toeaToPgk(Math.max(0, fareToea - refundedToea)) : 0,
      reason: isPaid
        ? 'Cancelled trip had a captured payment eligible for refund.'
        : 'Trip is already cancelled with no captured payment.',
    };
  }
  return {
    cancellable: false,
    cancellation_fee_pgk: 0,
    refundable_pgk: 0,
    reason: `Trip in status '${params.tripStatus}' cannot be cancelled.`,
  };
}

