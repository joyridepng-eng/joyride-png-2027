import {
  DEFAULT_MONTHLY_MILESTONES,
  normalizeVehicleClass,
  type DriverLeaderboardEntry,
  type DriverLevel,
  type MonthlyLeaderboardResponse,
} from '../shared/types.ts';
import type { JoyRideDatabase, StoredDriver } from './storage.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function getMonthKeyFromDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  if (!y || !m) return monthKey;
  const dt = new Date(Date.UTC(y, m - 1, 1));
  return dt.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function getAvailableMonths(): { key: string; label: string }[] {
  const now = new Date();
  const list: { key: string; label: string }[] = [];
  for (let i = 0; i < 4; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const key = getMonthKeyFromDate(d);
    list.push({ key, label: formatMonthLabel(key) });
  }
  return list;
}

export function computeMonthlyLeaderboardData(
  db: JoyRideDatabase,
  computeDriverLevel: (driver: StoredDriver) => DriverLevel,
  rawMonthKey?: string,
  viewerDriverId?: string
): MonthlyLeaderboardResponse {
  const currentKey = getMonthKeyFromDate(new Date());
  const month_key =
    rawMonthKey && /^\d{4}-(0[1-9]|1[0-2])$/.test(rawMonthKey) ? rawMonthKey : currentKey;
  const milestones = [...(db.monthly_milestones || DEFAULT_MONTHLY_MILESTONES)]
    .filter((m) => m.active)
    .sort((a, b) => a.target_earnings_pgk - b.target_earnings_pgk);

  const monthClaims = (db.milestone_claims || []).filter((c) => c.month_key === month_key);
  const completedMonthTrips = db.trips.filter(
    (t) =>
      (t.status === 'completed' || t.status === 'paid') &&
      t.driver_id &&
      typeof t.created_at === 'string' &&
      t.created_at.slice(0, 7) === month_key
  );

  const earningsByDriver = new Map<string, number>();
  const tripsByDriver = new Map<string, number>();
  for (const tr of completedMonthTrips) {
    if (!tr.driver_id) continue;
    earningsByDriver.set(tr.driver_id, round2((earningsByDriver.get(tr.driver_id) || 0) + tr.driver_earning));
    tripsByDriver.set(tr.driver_id, (tripsByDriver.get(tr.driver_id) || 0) + 1);
  }

  const bonusesByDriver = new Map<string, number>();
  for (const cl of monthClaims) {
    bonusesByDriver.set(cl.driver_id, round2((bonusesByDriver.get(cl.driver_id) || 0) + cl.bonus_pgk));
  }

  const eligibleDrivers = db.drivers.filter((d) => d.status === 'approved');
  const rawEntries = eligibleDrivers.map((d) => {
    const linkedUser = db.users.find((u) => u.id === d.user_id);
    const tripSum = earningsByDriver.get(d.id) || 0;
    const month_earnings_pgk =
      month_key === currentKey ? round2(Math.max(tripSum, d.monthly_earnings || 0)) : round2(tripSum);
    const month_trips = tripsByDriver.get(d.id) || 0;
    const month_bonuses_pgk = bonusesByDriver.get(d.id) || 0;
    const unlocked = milestones.filter(
      (m) => month_earnings_pgk >= m.target_earnings_pgk && d.rating >= m.min_rating
    );
    const highest = unlocked.length > 0 ? unlocked[unlocked.length - 1].title : null;

    return {
      rank: 0,
      driver_id: d.id,
      name: d.name,
      username: d.username || linkedUser?.username,
      avatar_url: d.avatar_url,
      vehicle_type: d.vehicle_type,
      vehicle_class: normalizeVehicleClass(d.vehicle_class),
      vehicle_plate: d.vehicle_plate,
      level: computeDriverLevel(d),
      rating: d.rating,
      month_earnings_pgk,
      month_trips,
      month_bonuses_pgk,
      highest_milestone_title: highest,
      milestones_achieved: unlocked.length,
      is_me: viewerDriverId ? d.id === viewerDriverId : undefined,
    } as DriverLeaderboardEntry;
  });

  rawEntries.sort((a, b) => {
    if (b.month_earnings_pgk !== a.month_earnings_pgk) return b.month_earnings_pgk - a.month_earnings_pgk;
    if (b.month_trips !== a.month_trips) return b.month_trips - a.month_trips;
    return b.rating - a.rating;
  });

  const entries = rawEntries.map((entry, idx) => ({ ...entry, rank: idx + 1 }));
  const my_entry = viewerDriverId ? entries.find((e) => e.driver_id === viewerDriverId) || null : null;
  const my_claimed_milestone_ids = viewerDriverId
    ? monthClaims.filter((c) => c.driver_id === viewerDriverId).map((c) => c.milestone_id)
    : [];

  const total_pool_earnings_pgk = round2(entries.reduce((s, e) => s + e.month_earnings_pgk, 0));
  const total_bonuses_paid_pgk = round2(monthClaims.reduce((s, c) => s + c.bonus_pgk, 0));

  return {
    month_key,
    month_label: formatMonthLabel(month_key),
    available_months: getAvailableMonths(),
    total_partners: entries.length,
    total_pool_earnings_pgk,
    total_bonuses_paid_pgk,
    milestones,
    entries,
    my_entry,
    my_claimed_milestone_ids,
    recent_claims: monthClaims.slice(0, 20),
  };
}
