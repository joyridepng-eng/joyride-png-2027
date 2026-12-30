import { describe, expect, it } from 'vitest';
import {
  STALE_LOCATION_THRESHOLD_MS,
  coarsenLocationForPublicSearch,
  computeGpsAgeSec,
  getActiveTripDriverIdSet,
  getDriverAvailabilityCounts,
  isDriverDispatchEligible,
  isDriverLocationStale,
  resolveDispatchMode,
  selectBestDriverForTrip,
  selectFifoQueuedTripForDriver,
  validateDriverGpsUpdate,
  type MinimalDriverDispatchState,
} from '../../src/server/dispatchEngine.ts';
import { computeDriverEarningsStatement } from '../../src/server/revenue.ts';
import { createEmptyDatabase } from '../../src/server/storage.ts';
import { createDemoDrivers, toDriverRecord } from '../../src/lib/demoDrivers.ts';
import type { TripRecord } from '../../src/shared/types.ts';

function makeDriver(overrides: Partial<MinimalDriverDispatchState>): MinimalDriverDispatchState {
  return {
    id: 'drv_test',
    user_id: 'usr_drv_test',
    status: 'approved',
    is_online: true,
    lat: -9.478,
    lng: 147.149,
    last_loc_ts: 1_760_000_000_000,
    max_distance_km: 15,
    rating: 4.8,
    total_trips: 40,
    ...overrides,
  };
}

function makeTrip(overrides: Partial<TripRecord>): TripRecord {
  const iso = '2026-12-28T10:00:00.000Z';
  return {
    id: 'tr_1',
    rider_id: 'rid_1',
    rider_name: 'Test Rider',
    rider_phone: '+675 7100 0001',
    driver_id: null,
    driver_name: null,
    driver_phone: null,
    driver_avatar: null,
    vehicle_type: null,
    vehicle_class: 'standard_taxi',
    vehicle_plate: null,
    driver_rating: null,
    pickup_lat: -9.478,
    pickup_lng: 147.149,
    pickup_address: 'Town',
    dropoff_lat: -9.455,
    dropoff_lng: 147.188,
    dropoff_address: 'Boroko',
    zone_name: 'Town',
    status: 'searching',
    pin_verified: false,
    share_code: 'JR-1001',
    split_count: 1,
    search_radius_km: 10,
    fare: 25,
    gst_amount: 2.27,
    surge_multiplier: 1,
    zone_multiplier: 1,
    vehicle_multiplier: 1,
    base_fare_applied: 5,
    distance_fare_applied: 20,
    duration_fare_applied: 0,
    discount_applied: 0,
    promo_code: null,
    driver_earning: 20,
    admin_commission: 5,
    commission_pct_applied: 20,
    distance_km: 4.2,
    duration_min: 10,
    payment_method: 'cash',
    payment_status: 'unpaid',
    rider_rated: false,
    created_at: iso,
    updated_at: iso,
    ...overrides,
  };
}

describe('Driver & Dispatch domain unit tests', () => {
  const nowMs = 1_760_000_000_000;

  it('defaults dispatch mode to live in both production and dev', () => {
    expect(resolveDispatchMode(undefined, 'production')).toBe('live');
    expect(resolveDispatchMode('', 'production')).toBe('live');
    expect(resolveDispatchMode('foo', 'development')).toBe('live');
    expect(resolveDispatchMode('demo', 'development')).toBe('demo');
  });

  it('validates Port Moresby GPS updates and rejects out-of-bounds, inaccurate, and spoofed jumps', () => {
    const prev = { lat: -9.478, lng: 147.149, last_loc_ts: nowMs - 10_000 };

    const valid = validateDriverGpsUpdate(
      { lat: -9.477, lng: 147.15, accuracy_m: 15, heading_deg: 90, speed_kmh: 32 },
      prev,
      nowMs
    );
    expect(valid.ok).toBe(true);

    expect(validateDriverGpsUpdate({ lat: Number.NaN, lng: 147.149 }, prev, nowMs).ok).toBe(false);
    expect(validateDriverGpsUpdate({ lat: -33.8688, lng: 151.2093 }, prev, nowMs).ok).toBe(false);
    expect(validateDriverGpsUpdate({ lat: -9.477, lng: 147.15, accuracy_m: 900 }, prev, nowMs).ok).toBe(false);

    const jump = validateDriverGpsUpdate(
      { lat: -9.38, lng: 147.20 },
      { lat: -9.478, lng: 147.149, last_loc_ts: nowMs - 3_000 },
      nowMs
    );
    expect(jump.ok).toBe(false);
    if (!jump.ok) expect(jump.code).toBe('fake_gps_jump');

    const tooFast = validateDriverGpsUpdate(
      { lat: -9.38, lng: 147.20 },
      { lat: -9.478, lng: 147.149, last_loc_ts: nowMs - 60_000 },
      nowMs
    );
    expect(tooFast.ok).toBe(false);
    if (!tooFast.ok) expect(tooFast.code).toBe('impossible_speed');
  });

  it('detects GPS signal loss / stale locations cleanly', () => {
    expect(isDriverLocationStale({ is_online: false, last_loc_ts: null }, nowMs)).toBe(false);
    expect(isDriverLocationStale({ is_online: true, last_loc_ts: null }, nowMs)).toBe(true);
    expect(
      isDriverLocationStale({ is_online: true, last_loc_ts: nowMs - STALE_LOCATION_THRESHOLD_MS - 500 }, nowMs)
    ).toBe(true);
    expect(isDriverLocationStale({ is_online: true, last_loc_ts: nowMs - 20_000 }, nowMs)).toBe(false);
    expect(computeGpsAgeSec(nowMs - 45_000, nowMs)).toBe(45);
  });

  it('coarsens idle driver coordinates for public rider map discovery', () => {
    expect(coarsenLocationForPublicSearch(-9.47842, 147.14968)).toEqual({
      lat: -9.478,
      lng: 147.15,
    });
  });

  it('computes accurate availability counts and excludes offline, pending, stale, and busy drivers', () => {
    const drivers = [
      makeDriver({ id: 'd_ok', last_loc_ts: nowMs - 3_000 }),
      makeDriver({ id: 'd_busy', last_loc_ts: nowMs - 3_000 }),
      makeDriver({ id: 'd_stale', last_loc_ts: nowMs - 200_000 }),
      makeDriver({ id: 'd_off', is_online: false }),
      makeDriver({ id: 'd_pend', status: 'pending' }),
    ];
    const busy = getActiveTripDriverIdSet([{ driver_id: 'd_busy', status: 'accepted' }]);
    const counts = getDriverAvailabilityCounts(drivers, busy, nowMs);
    expect(counts).toEqual({
      total: 5,
      approved: 4,
      online: 3,
      available: 1,
      busy: 1,
      stale: 1,
      offline: 2,
    });
    expect(isDriverDispatchEligible(drivers[0], busy, nowMs)).toBe(true);
    expect(isDriverDispatchEligible(drivers[1], busy, nowMs)).toBe(false);
    expect(isDriverDispatchEligible(drivers[2], busy, nowMs)).toBe(false);
    expect(isDriverDispatchEligible(drivers[3], busy, nowMs)).toBe(false);
    expect(isDriverDispatchEligible(drivers[4], busy, nowMs)).toBe(false);
  });

  it('preserves FIFO queued trip allocation and blocks assigning a second active trip to a busy driver', () => {
    const driver = makeDriver({ id: 'd_free', max_distance_km: 12, last_loc_ts: nowMs - 2_000 });
    const trips = [
      makeTrip({ id: 't_late', created_at: '2026-12-28T10:05:00.000Z', distance_km: 3 }),
      makeTrip({ id: 't_declined', created_at: '2026-12-28T10:00:00.000Z', distance_km: 3, declined_driver_ids: ['d_free'] }),
      makeTrip({ id: 't_early', created_at: '2026-12-28T10:02:00.000Z', distance_km: 5 }),
    ];
    expect(selectFifoQueuedTripForDriver(trips, driver, new Set(), nowMs)?.id).toBe('t_early');
    expect(selectFifoQueuedTripForDriver(trips, driver, new Set(['d_free']), nowMs)).toBeNull();

    const best = selectBestDriverForTrip(
      { pickup_lat: -9.478, pickup_lng: 147.149, distance_km: 4, declined_driver_ids: ['d_skip'] },
      [
        makeDriver({ id: 'd_skip', last_loc_ts: nowMs - 2_000 }),
        makeDriver({ id: 'd_stale', last_loc_ts: nowMs - 250_000 }),
        makeDriver({ id: 'd_good', lat: -9.47, lng: 147.155, last_loc_ts: nowMs - 2_000 }),
      ],
      new Set(),
      () => 'Gold',
      nowMs
    );
    expect(best?.driver.id).toBe('d_good');
  });

  it('tags demo drivers with is_demo: true so they are never mixed with real drivers', () => {
    const demos = createDemoDrivers();
    expect(demos).toHaveLength(10);
    expect(demos.map(toDriverRecord).every((d) => d.is_demo === true)).toBe(true);
  });

  it('computes driver earnings statements with exact toea and prorated refunds', () => {
    const db = createEmptyDatabase();
    db.drivers.push({
      id: 'drv_1',
      user_id: 'usr_drv_1',
      name: 'Test Driver',
      phone_encrypted: '',
      avatar_url: '',
      vehicle_type: 'Toyota Mark II',
      vehicle_class: 'standard_taxi',
      vehicle_plate: 'TST-001',
      license_number_encrypted: '',
      license_expiry: '2028-01-01',
      insurance_expiry: '2028-01-01',
      license_doc_name: 'lic.pdf',
      vehicle_doc_name: 'veh.pdf',
      photo_verified: true,
      status: 'approved',
      auto_accept: false,
      max_distance_km: 15,
      is_online: true,
      flagged_for_review: false,
      lat: -9.478,
      lng: 147.149,
      last_loc_ts: Date.now(),
      rating: 4.9,
      rating_count: 10,
      total_trips: 2,
      today_earnings: 0,
      weekly_earnings: 0,
      monthly_earnings: 0,
      wallet_balance: 0,
    });
    db.trips.push(
      makeTrip({
        id: 'tr_paid',
        driver_id: 'drv_1',
        status: 'paid',
        payment_status: 'paid',
        fare: 40,
        driver_earning: 32,
        admin_commission: 8,
        gst_amount: 3.64,
        tip_amount: 5,
        paid_at: '2026-12-28T10:30:00.000Z',
      }),
      makeTrip({
        id: 'tr_part_refund',
        driver_id: 'drv_1',
        status: 'paid',
        payment_status: 'partial_refund',
        fare: 20,
        driver_earning: 16,
        admin_commission: 4,
        refunded_amount: 10,
        paid_at: '2026-12-28T11:00:00.000Z',
      })
    );
    const stmt = computeDriverEarningsStatement(db, 'drv_1');
    expect(stmt).not.toBeNull();
    expect(stmt!.summary.trips_count).toBe(2);
    expect(stmt!.summary.total_driver_earnings_pgk).toBe(45); // 32 + 5 tip + 8 prorated
  });
});
