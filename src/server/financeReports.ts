import {
  extractInclusiveGstToea,
  pgkToToea,
  splitFareExactToea,
  toeaToPgk,
} from '../shared/money.ts';
import type { ReconciliationSummary, TripRecord } from '../shared/types.ts';
import { getPomDateKey } from './revenue.ts';
import type { JoyRideDatabase } from './storage.ts';

/**
 * Performs comprehensive double-entry reconciliation in exact integer toea:
 * - Global debits vs credits discrepancy
 * - Per-transaction imbalance check (detects any corrupted txn)
 * - Account-level running balances
 * - Wallet liability, driver cash commission due, pending payouts, and refunds totals
 */
export function computeComprehensiveReconciliation(db: JoyRideDatabase): ReconciliationSummary {
  let totalDebitsToea = 0;
  let totalCreditsToea = 0;

  const txnBalance = new Map<string, { debit: number; credit: number }>();
  const accountNetToea: Record<string, number> = {};

  for (const e of db.ledger_entries) {
    const amt = pgkToToea(e.amount_pgk);
    const txn = txnBalance.get(e.transaction_id) || { debit: 0, credit: 0 };
    if (e.direction === 'debit') {
      totalDebitsToea += amt;
      txn.debit += amt;
      accountNetToea[e.account] = (accountNetToea[e.account] || 0) + amt;
    } else {
      totalCreditsToea += amt;
      txn.credit += amt;
      accountNetToea[e.account] = (accountNetToea[e.account] || 0) - amt;
    }
    txnBalance.set(e.transaction_id, txn);
  }

  let unbalancedTxns = 0;
  for (const bal of txnBalance.values()) {
    if (bal.debit !== bal.credit) unbalancedTxns += 1;
  }

  const discrepancyToea = Math.abs(totalDebitsToea - totalCreditsToea);
  const driverWalletsToea = db.drivers.reduce((s, d) => s + pgkToToea(d.wallet_balance || 0), 0);
  const driverCommDueToea = db.drivers.reduce((s, d) => s + pgkToToea(d.commission_due || 0), 0);
  const pendingPayoutsToea = db.payouts
    .filter((p) => p.status === 'pending' || p.status === 'approved')
    .reduce((s, p) => s + pgkToToea(p.amount || 0), 0);
  const riderWalletsToea = db.users
    .filter((u) => u.role === 'rider')
    .reduce((s, u) => s + pgkToToea(u.wallet_balance || 0), 0);
  const refundsTotalToea = db.trips.reduce((s, t) => s + pgkToToea(t.refunded_amount || 0), 0);

  const account_balances_pgk: Record<string, number> = {};
  for (const [k, v] of Object.entries(accountNetToea)) {
    account_balances_pgk[k] = toeaToPgk(v);
  }

  return {
    balanced: discrepancyToea === 0 && unbalancedTxns === 0,
    total_debits_pgk: toeaToPgk(totalDebitsToea),
    total_credits_pgk: toeaToPgk(totalCreditsToea),
    discrepancy_pgk: toeaToPgk(discrepancyToea),
    ledger_entry_count: db.ledger_entries.length,
    transaction_count: txnBalance.size,
    unbalanced_transaction_count: unbalancedTxns,
    driver_wallets_total_pgk: toeaToPgk(driverWalletsToea),
    driver_commission_due_total_pgk: toeaToPgk(driverCommDueToea),
    pending_payouts_total_pgk: toeaToPgk(pendingPayoutsToea),
    rider_wallets_total_pgk: toeaToPgk(riderWalletsToea),
    refunds_total_pgk: toeaToPgk(refundsTotalToea),
    account_balances_pgk,
    verified_webhook_settlements: db.verified_webhook_events.length,
    generated_at: new Date().toISOString(),
  };
}

/**
 * Generates an accurate PNG financial & IRC GST summary report in exact integer toea.
 * Uses the standard 10% GST-inclusive extraction formula: GST = gross * 10 / 110.
 */
export function computeFinancialReport(
  db: JoyRideDatabase,
  options?: { from?: string; to?: string }
) {
  const fromDate = options?.from && /^\d{4}-\d{2}-\d{2}$/.test(options.from) ? options.from : null;
  const toDate = options?.to && /^\d{4}-\d{2}-\d{2}$/.test(options.to) ? options.to : null;

  const inRange = (iso: string): boolean => {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return false;
    const key = getPomDateKey(ms);
    if (fromDate && key < fromDate) return false;
    if (toDate && key > toDate) return false;
    return true;
  };

  let completedCount = 0;
  let paidCount = 0;
  let cancelledCount = 0;
  let grossFaresToea = 0;
  let refundsToea = 0;
  let netFaresToea = 0;
  let gstIncludedToea = 0;
  let driverShareToea = 0;
  let companyCommissionGrossToea = 0;
  let tipsToea = 0;

  const byMethod: Record<string, { count: number; gross_toea: number; refunded_toea: number; tips_toea: number }> = {
    cash: { count: 0, gross_toea: 0, refunded_toea: 0, tips_toea: 0 },
    mobile: { count: 0, gross_toea: 0, refunded_toea: 0, tips_toea: 0 },
    card: { count: 0, gross_toea: 0, refunded_toea: 0, tips_toea: 0 },
    wallet: { count: 0, gross_toea: 0, refunded_toea: 0, tips_toea: 0 },
    unpaid: { count: 0, gross_toea: 0, refunded_toea: 0, tips_toea: 0 },
  };

  for (const t of db.trips) {
    const refTs = t.paid_at || t.completed_at || t.updated_at || t.created_at;
    if (!inRange(refTs)) continue;

    if (t.status === 'cancelled') {
      cancelledCount += 1;
      continue;
    }
    if (t.status !== 'completed' && t.status !== 'paid') continue;

    completedCount += 1;
    if (t.status === 'paid') paidCount += 1;

    const gross = Math.max(0, pgkToToea(t.fare || 0));
    const refunded = Math.max(0, Math.min(gross, pgkToToea(t.refunded_amount || 0)));
    const net = gross - refunded;
    const tip = Math.max(0, pgkToToea(t.tip_amount || 0));
    const gstPct = typeof t.gst_pct_applied === 'number' ? t.gst_pct_applied : (db.pricing.gst_pct ?? 10);
    const gst = extractInclusiveGstToea(net, gstPct);

    const rawComm = Math.max(0, Math.min(gross, pgkToToea(t.admin_commission || 0)));
    const comm = refunded > 0 && gross > 0 ? Math.round((rawComm * net) / gross) : rawComm;
    const drv = net - comm;

    grossFaresToea += gross;
    refundsToea += refunded;
    netFaresToea += net;
    gstIncludedToea += gst;
    driverShareToea += drv;
    companyCommissionGrossToea += comm;
    tipsToea += tip;

    const mKey = t.payment_method && t.status === 'paid' ? t.payment_method : 'unpaid';
    const bucket = byMethod[mKey] || (byMethod[mKey] = { count: 0, gross_toea: 0, refunded_toea: 0, tips_toea: 0 });
    bucket.count += 1;
    bucket.gross_toea += gross;
    bucket.refunded_toea += refunded;
    bucket.tips_toea += tip;
  }

  const payoutTotals: Record<string, { count: number; amount_toea: number }> = {
    pending: { count: 0, amount_toea: 0 },
    approved: { count: 0, amount_toea: 0 },
    paid: { count: 0, amount_toea: 0 },
    rejected: { count: 0, amount_toea: 0 },
  };
  for (const p of db.payouts) {
    if (!inRange(p.created_at)) continue;
    const bucket = payoutTotals[p.status] || (payoutTotals[p.status] = { count: 0, amount_toea: 0 });
    bucket.count += 1;
    bucket.amount_toea += pgkToToea(p.amount || 0);
  }

  const byMethodPgk: Record<string, { count: number; gross_pgk: number; refunded_pgk: number; net_pgk: number; tips_pgk: number }> = {};
  for (const [k, v] of Object.entries(byMethod)) {
    byMethodPgk[k] = {
      count: v.count,
      gross_pgk: toeaToPgk(v.gross_toea),
      refunded_pgk: toeaToPgk(v.refunded_toea),
      net_pgk: toeaToPgk(v.gross_toea - v.refunded_toea),
      tips_pgk: toeaToPgk(v.tips_toea),
    };
  }

  const payoutsPgk: Record<string, { count: number; amount_pgk: number }> = {};
  for (const [k, v] of Object.entries(payoutTotals)) {
    payoutsPgk[k] = { count: v.count, amount_pgk: toeaToPgk(v.amount_toea) };
  }

  const configuredGstPct = db.pricing.gst_pct ?? 10;
  return {
    currency: 'PGK' as const,
    timezone: 'Pacific/Port_Moresby',
    tax_basis: {
      country: 'Papua New Guinea (IRC)',
      gst_rate_pct: configuredGstPct,
      calculation: 'inclusive (gross * rate / (100 + rate))',
      tin_configured: Boolean(process.env.JOYRIDE_PNG_TIN?.trim()),
      note: 'Tips are 100% driver pass-through and excluded from GST calculation.',
    },
    period: { from: fromDate || 'all_time', to: toDate || 'present' },
    trips: {
      completed_count: completedCount,
      paid_count: paidCount,
      cancelled_count: cancelledCount,
      gross_fares_pgk: toeaToPgk(grossFaresToea),
      refunds_total_pgk: toeaToPgk(refundsToea),
      net_fares_pgk: toeaToPgk(netFaresToea),
      net_excl_gst_pgk: toeaToPgk(netFaresToea - gstIncludedToea),
      gst_included_pgk: toeaToPgk(gstIncludedToea),
      driver_share_pgk: toeaToPgk(driverShareToea),
      company_commission_gross_pgk: toeaToPgk(companyCommissionGrossToea),
      company_commission_net_of_gst_pgk: toeaToPgk(Math.max(0, companyCommissionGrossToea - gstIncludedToea)),
      tips_total_pgk: toeaToPgk(tipsToea),
      total_collected_incl_tips_pgk: toeaToPgk(netFaresToea + tipsToea),
    },
    by_payment_method: byMethodPgk,
    payouts: payoutsPgk,
    reconciliation: computeComprehensiveReconciliation(db),
    generated_at: new Date().toISOString(),
  };
}

/**
 * Builds an accurate server-computed receipt for a trip.
 * - Never invents a TIN: labels document "Tax Invoice" only when JOYRIDE_PNG_TIN is configured.
 * - Hides internal 80/20 commission breakdown from riders.
 * - Uses exact integer toea splitting so shares sum strictly to the total payable.
 */
export function buildPassengerTaxReceipt(
  trip: TripRecord,
  options: { viewerRole: 'rider' | 'driver' | 'admin'; defaultGstPct?: number }
) {
  const gstPct = typeof trip.gst_pct_applied === 'number' ? trip.gst_pct_applied : (options.defaultGstPct ?? 10);
  const fareToea = Math.max(0, pgkToToea(trip.fare || 0));
  const tipToea = Math.max(0, pgkToToea(trip.tip_amount || 0));
  const refundedToea = Math.max(0, Math.min(fareToea, pgkToToea(trip.refunded_amount || 0)));
  const gstToea = extractInclusiveGstToea(fareToea, gstPct);
  const netExclGstToea = fareToea - gstToea;
  const totalPayableToea = fareToea + tipToea;
  const split = splitFareExactToea(toeaToPgk(totalPayableToea), trip.split_count || 1);
  const configuredTin = process.env.JOYRIDE_PNG_TIN?.trim() || null;

  return {
    document_type: configuredTin ? 'Tax Invoice' : 'Official Receipt',
    issuer_name: process.env.JOYRIDE_LEGAL_NAME?.trim() || 'JoyRide PNG',
    issuer_tin: configuredTin,
    city: 'Port Moresby, Papua New Guinea',
    currency: 'PGK' as const,
    receipt_number: trip.receipt_number || null,
    trip_id: trip.id,
    issued_at: trip.receipt_generated_at || trip.paid_at || trip.completed_at || trip.created_at,
    status: trip.payment_status,
    payment_method: trip.payment_method,
    rider_name: trip.rider_name,
    driver_name: trip.driver_name,
    vehicle_plate: trip.vehicle_plate,
    vehicle_class: trip.vehicle_class,
    pickup_address: trip.pickup_address,
    dropoff_address: trip.dropoff_address,
    distance_km: trip.distance_km,
    duration_min: trip.duration_min,
    breakdown: {
      base_fare_pgk: toeaToPgk(pgkToToea(trip.base_fare_applied || 0)),
      distance_fare_pgk: toeaToPgk(pgkToToea(trip.distance_fare_applied || 0)),
      duration_fare_pgk: toeaToPgk(pgkToToea(trip.duration_fare_applied || 0)),
      discount_pgk: toeaToPgk(pgkToToea(trip.discount_applied || 0)),
      promo_code: trip.promo_code,
      surge_multiplier: trip.surge_multiplier,
      zone_multiplier: trip.zone_multiplier,
      gross_fare_incl_gst_pgk: toeaToPgk(fareToea),
      net_fare_excl_gst_pgk: toeaToPgk(netExclGstToea),
      gst_rate_pct: gstPct,
      gst_included_pgk: toeaToPgk(gstToea),
      driver_tip_pgk: toeaToPgk(tipToea),
      refunded_pgk: toeaToPgk(refundedToea),
      total_payable_pgk: toeaToPgk(totalPayableToea),
    },
    split: {
      passenger_count: split.count,
      shares_pgk: split.shares_pgk,
    },
    ...(options.viewerRole !== 'rider'
      ? {
          revenue_split: {
            commission_pct: trip.commission_pct_applied,
            driver_share_pgk: toeaToPgk(pgkToToea(trip.driver_earning || 0)),
            company_share_pgk: toeaToPgk(pgkToToea(trip.admin_commission || 0)),
            driver_total_with_tip_pgk: toeaToPgk(pgkToToea(trip.driver_earning || 0) + tipToea),
          },
        }
      : {}),
  };
}
