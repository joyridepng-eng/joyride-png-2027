import {
  extractInclusiveGstToea,
  pgkToToea,
  toeaToPgk,
} from '../shared/money.ts';
import type {
  DriverDailyRevenueRecord,
  DriverRevenueReport,
  DriverWeeklyRevenueRecord,
} from '../shared/types.ts';
import type { JoyRideDatabase } from './storage.ts';

const POM_OFFSET_MS = 10 * 60 * 60 * 1000; // Pacific/Port_Moresby is fixed UTC+10 (no DST)
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function toPomDate(tsMs: number): Date {
  return new Date(tsMs + POM_OFFSET_MS);
}

export function getPomDateKey(tsMs: number): string {
  const d = toPomDate(tsMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getPomDayStartMs(tsMs: number): number {
  const d = toPomDate(tsMs);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function formatPomShortDate(pomDayMs: number): string {
  const d = new Date(pomDayMs);
  return `${MONTH_NAMES[d.getUTCMonth()]} ${String(d.getUTCDate()).padStart(2, '0')}`;
}

function formatPomFullDayLabel(pomDayMs: number): string {
  const d = new Date(pomDayMs);
  return `${DAY_NAMES[d.getUTCDay()]}, ${String(d.getUTCDate()).padStart(2, '0')} ${MONTH_NAMES[d.getUTCMonth()]}`;
}

function dateKeyFromPomDayMs(pomDayMs: number): string {
  const d = new Date(pomDayMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

interface DayBucketToea {
  trips_count: number;
  gross_toea: number;
  owner_toea: number;
  company_toea: number;
  tips_toea: number;
}

function emptyBucket(): DayBucketToea {
  return { trips_count: 0, gross_toea: 0, owner_toea: 0, company_toea: 0, tips_toea: 0 };
}

function computeTripSharesToea(
  trip: JoyRideDatabase['trips'][number],
  fallbackCompanyPct: number
): {
  gross_toea: number;
  refunded_toea: number;
  net_toea: number;
  owner_toea: number;
  company_toea: number;
  tips_toea: number;
  gst_toea: number;
} {
  const rawGross = Math.max(0, pgkToToea(trip.fare || 0));
  const refunded = Math.max(0, Math.min(rawGross, pgkToToea(trip.refunded_amount || 0)));
  const net = rawGross - refunded;
  const tips = Math.max(0, pgkToToea(trip.tip_amount || 0));
  const companyPct =
    typeof trip.commission_pct_applied === 'number' && Number.isFinite(trip.commission_pct_applied)
      ? Math.max(0, Math.min(100, trip.commission_pct_applied))
      : fallbackCompanyPct;
  const gstPct =
    typeof trip.gst_pct_applied === 'number' && Number.isFinite(trip.gst_pct_applied)
      ? trip.gst_pct_applied
      : 10;

  let company =
    typeof trip.admin_commission === 'number' && Number.isFinite(trip.admin_commission)
      ? Math.max(0, Math.min(rawGross, pgkToToea(trip.admin_commission)))
      : Math.round((rawGross * Math.round(companyPct * 100)) / 10_000);
  let owner =
    typeof trip.driver_earning === 'number' && Number.isFinite(trip.driver_earning)
      ? Math.max(0, Math.min(rawGross, pgkToToea(trip.driver_earning)))
      : rawGross - company;

  // Prorate shares cleanly if a partial refund occurred
  if (refunded > 0 && rawGross > 0) {
    company = Math.round((company * net) / rawGross);
    owner = net - company;
  }

  return {
    gross_toea: rawGross,
    refunded_toea: refunded,
    net_toea: net,
    owner_toea: owner,
    company_toea: company,
    tips_toea: tips,
    gst_toea: extractInclusiveGstToea(net, gstPct),
  };
}

export function computeDriverRevenueReport(
  db: JoyRideDatabase,
  driverId: string,
  nowMs: number = Date.now()
): DriverRevenueReport {
  const configuredCompanyPct = Number(db.pricing?.commission_pct ?? 20);
  const companyPct = Number.isFinite(configuredCompanyPct)
    ? Math.max(0, Math.min(100, Math.round(configuredCompanyPct)))
    : 20;
  const ownerPct = 100 - companyPct;

  const byDate = new Map<string, DayBucketToea>();

  const driverTrips = db.trips.filter(
    (t) =>
      t.driver_id === driverId &&
      (t.status === 'completed' || t.status === 'paid') &&
      t.payment_status !== 'refunded'
  );

  for (const trip of driverTrips) {
    const rawTs = trip.paid_at || trip.completed_at || trip.updated_at || trip.created_at;
    const parsedMs = Date.parse(rawTs);
    if (!Number.isFinite(parsedMs)) continue;

    const dateKey = getPomDateKey(parsedMs);
    const bucket = byDate.get(dateKey) || emptyBucket();
    const shares = computeTripSharesToea(trip, companyPct);

    bucket.trips_count += 1;
    bucket.gross_toea += shares.net_toea;
    bucket.owner_toea += shares.owner_toea;
    bucket.company_toea += shares.company_toea;
    bucket.tips_toea += shares.tips_toea;
    byDate.set(dateKey, bucket);
  }

  const todayPomMs = getPomDayStartMs(nowMs);
  const todayKey = dateKeyFromPomDayMs(todayPomMs);
  const todayDow = new Date(todayPomMs).getUTCDay(); // 0 = Sun, 1 = Mon, ...
  const daysSinceMonday = todayDow === 0 ? 6 : todayDow - 1;
  const currentWeekMondayMs = todayPomMs - daysSinceMonday * DAY_MS;

  const buildDayRecord = (pomDayMs: number, markToday: boolean): DriverDailyRevenueRecord => {
    const key = dateKeyFromPomDayMs(pomDayMs);
    const b = byDate.get(key) || emptyBucket();
    const dow = new Date(pomDayMs).getUTCDay();
    return {
      date: key,
      day_label: markToday && key === todayKey ? 'Today' : DAY_NAMES[dow],
      full_label: formatPomFullDayLabel(pomDayMs),
      trips_count: b.trips_count,
      gross_fare: toeaToPgk(b.gross_toea),
      owner_share: toeaToPgk(b.owner_toea),
      company_share: toeaToPgk(b.company_toea),
      tips: toeaToPgk(b.tips_toea),
    };
  };

  const daily_records: DriverDailyRevenueRecord[] = Array.from({ length: 7 }, (_, i) =>
    buildDayRecord(currentWeekMondayMs + i * DAY_MS, true)
  );

  const recent_days: DriverDailyRevenueRecord[] = Array.from({ length: 7 }, (_, i) =>
    buildDayRecord(todayPomMs - (6 - i) * DAY_MS, true)
  );

  const weekly_records: DriverWeeklyRevenueRecord[] = Array.from({ length: 4 }, (_, idx) => {
    const weeksAgo = 3 - idx;
    const weekStartMs = currentWeekMondayMs - weeksAgo * 7 * DAY_MS;
    const weekEndMs = weekStartMs + 6 * DAY_MS;
    const totals = emptyBucket();
    for (let d = 0; d < 7; d++) {
      const key = dateKeyFromPomDayMs(weekStartMs + d * DAY_MS);
      const b = byDate.get(key);
      if (!b) continue;
      totals.trips_count += b.trips_count;
      totals.gross_toea += b.gross_toea;
      totals.owner_toea += b.owner_toea;
      totals.company_toea += b.company_toea;
      totals.tips_toea += b.tips_toea;
    }
    return {
      week_start: dateKeyFromPomDayMs(weekStartMs),
      week_end: dateKeyFromPomDayMs(weekEndMs),
      label:
        weeksAgo === 0
          ? 'This Week'
          : `${formatPomShortDate(weekStartMs)} – ${formatPomShortDate(weekEndMs)}`,
      trips_count: totals.trips_count,
      gross_fare: toeaToPgk(totals.gross_toea),
      owner_share: toeaToPgk(totals.owner_toea),
      company_share: toeaToPgk(totals.company_toea),
      tips: toeaToPgk(totals.tips_toea),
    };
  });

  const current_week = weekly_records[weekly_records.length - 1];

  return {
    timezone: 'Pacific/Port_Moresby',
    owner_pct: ownerPct,
    company_pct: companyPct,
    current_week,
    daily_records,
    recent_days,
    weekly_records,
  };
}

/**
 * Generates an accurate itemized PNG Driver Earnings Statement in exact integer toea.
 * Separates cash trips (collected physically by driver; 20% commission due) from
 * digital/wallet trips (settled into withdrawable driver wallet).
 */
export function computeDriverEarningsStatement(
  db: JoyRideDatabase,
  driverId: string,
  options?: { from?: string; to?: string }
) {
  const driver = db.drivers.find((d) => d.id === driverId);
  if (!driver) return null;

  const fallbackCompanyPct = Math.max(0, Math.min(100, Math.round(Number(db.pricing?.commission_pct ?? 20))));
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

  let grossToea = 0;
  let refundedToea = 0;
  let netFareToea = 0;
  let driverShareToea = 0;
  let companyShareToea = 0;
  let tipsToea = 0;
  let gstToea = 0;
  let cashCollectedToea = 0;
  let cashCommissionDueToea = 0;
  let digitalSettledToea = 0;

  const itemizedTrips = db.trips
    .filter((t) => {
      if (t.driver_id !== driverId) return false;
      if (t.status !== 'completed' && t.status !== 'paid') return false;
      return inRange(t.paid_at || t.completed_at || t.updated_at || t.created_at);
    })
    .map((t) => {
      const s = computeTripSharesToea(t, fallbackCompanyPct);
      grossToea += s.gross_toea;
      refundedToea += s.refunded_toea;
      netFareToea += s.net_toea;
      driverShareToea += s.owner_toea;
      companyShareToea += s.company_toea;
      tipsToea += s.tips_toea;
      gstToea += s.gst_toea;

      if (t.payment_method === 'cash') {
        cashCollectedToea += s.net_toea + s.tips_toea;
        cashCommissionDueToea += s.company_toea;
      } else if (t.status === 'paid') {
        digitalSettledToea += s.owner_toea + s.tips_toea;
      }

      return {
        trip_id: t.id,
        receipt_number: t.receipt_number || null,
        date: getPomDateKey(Date.parse(t.paid_at || t.completed_at || t.created_at)),
        pickup_address: t.pickup_address,
        dropoff_address: t.dropoff_address,
        payment_method: t.payment_method || 'pending',
        payment_status: t.payment_status,
        gross_fare_pgk: toeaToPgk(s.gross_toea),
        refunded_pgk: toeaToPgk(s.refunded_toea),
        net_fare_pgk: toeaToPgk(s.net_toea),
        gst_included_pgk: toeaToPgk(s.gst_toea),
        driver_share_pgk: toeaToPgk(s.owner_toea),
        company_commission_pgk: toeaToPgk(s.company_toea),
        tip_pgk: toeaToPgk(s.tips_toea),
        driver_total_pgk: toeaToPgk(s.owner_toea + s.tips_toea),
      };
    });

  let payoutsPendingToea = 0;
  let payoutsPaidToea = 0;
  let payoutsRejectedToea = 0;
  const payouts = db.payouts
    .filter((p) => p.driver_id === driverId && inRange(p.created_at))
    .map((p) => {
      const amt = pgkToToea(p.amount);
      if (p.status === 'paid') payoutsPaidToea += amt;
      else if (p.status === 'rejected') payoutsRejectedToea += amt;
      else payoutsPendingToea += amt;
      return {
        payout_id: p.id,
        date: getPomDateKey(Date.parse(p.created_at)),
        method: p.method,
        amount_pgk: toeaToPgk(amt),
        status: p.status,
      };
    });

  return {
    currency: 'PGK' as const,
    timezone: 'Pacific/Port_Moresby',
    driver_id: driver.id,
    driver_name: driver.name,
    vehicle_plate: driver.vehicle_plate,
    period: { from: fromDate || 'all_time', to: toDate || 'present' },
    split_policy: { owner_pct: 100 - fallbackCompanyPct, company_pct: fallbackCompanyPct },
    summary: {
      trips_count: itemizedTrips.length,
      gross_fares_pgk: toeaToPgk(grossToea),
      refunds_pgk: toeaToPgk(refundedToea),
      net_fares_pgk: toeaToPgk(netFareToea),
      net_excl_gst_pgk: toeaToPgk(netFareToea - gstToea),
      gst_included_pgk: toeaToPgk(gstToea),
      driver_share_pgk: toeaToPgk(driverShareToea),
      company_commission_pgk: toeaToPgk(companyShareToea),
      tips_pgk: toeaToPgk(tipsToea),
      total_driver_earnings_pgk: toeaToPgk(driverShareToea + tipsToea),
      cash_collected_by_driver_pgk: toeaToPgk(cashCollectedToea),
      cash_commission_due_pgk: toeaToPgk(cashCommissionDueToea),
      digital_wallet_credits_pgk: toeaToPgk(digitalSettledToea),
      payouts_pending_pgk: toeaToPgk(payoutsPendingToea),
      payouts_paid_pgk: toeaToPgk(payoutsPaidToea),
      payouts_rejected_pgk: toeaToPgk(payoutsRejectedToea),
      current_wallet_balance_pgk: toeaToPgk(pgkToToea(driver.wallet_balance || 0)),
      recorded_commission_due_pgk: toeaToPgk(pgkToToea(driver.commission_due || 0)),
    },
    trips: itemizedTrips,
    payouts,
    generated_at: new Date().toISOString(),
  };
}
