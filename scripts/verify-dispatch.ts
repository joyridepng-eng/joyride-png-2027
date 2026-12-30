import assert from 'node:assert/strict';
import {
  authorizeSocketRoomJoin,
  coarsenLocationForPublicSearch,
  computeGpsAgeSec,
  getActiveTripDriverIdSet,
  getDriverAvailabilityCounts,
  isDriverDispatchEligible,
  isDriverLocationStale,
  resolveDispatchMode,
  selectBestDriverForTrip,
  selectFifoQueuedTripForDriver,
  STALE_LOCATION_THRESHOLD_MS,
  validateDriverGpsUpdate,
  type MinimalDriverDispatchState,
} from '../src/server/dispatchEngine.ts';
import { createDemoDrivers, toDriverRecord } from '../src/lib/demoDrivers.ts';
import type { TripRecord } from '../src/shared/types.ts';

function runTest(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`PASS  ${name}`);
    });
}

function makeTrip(overrides: Partial<TripRecord>): TripRecord {
  const now = '2026-12-28T10:00:00.000Z';
  return {
    id: 'trip_1',
    rider_id: 'rider_1',
    rider_name: 'Mary K',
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
    pickup_address: 'Town CBD',
    dropoff_lat: -9.45,
    dropoff_lng: 147.19,
    dropoff_address: 'Boroko',
    zone_name: 'Town',
    status: 'searching',
    pin_verified: false,
    share_code: 'JR-0001',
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
    distance_km: 4.5,
    duration_min: 10,
    payment_method: 'cash',
    payment_status: 'unpaid',
    rider_rated: false,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
}

function makeDriver(overrides: Partial<MinimalDriverDispatchState>): MinimalDriverDispatchState {
  return {
    id: 'drv_1',
    user_id: 'user_drv_1',
    status: 'approved',
    is_online: true,
    lat: -9.478,
    lng: 147.149,
    last_loc_ts: Date.now(),
    max_distance_km: 15,
    rating: 4.9,
    total_trips: 50,
    ...overrides,
  };
}

async function main() {
  const nowMs = 1_760_000_000_000;

  await runTest('1. resolveDispatchMode defaults strictly to live and locks live in production unless ALLOW_DEMO_MODE=true', () => {
    const prevAllow = process.env.ALLOW_DEMO_MODE;
    const prevStrict = process.env.REQUIRE_STRICT_PROD;
    delete process.env.ALLOW_DEMO_MODE;
    delete process.env.REQUIRE_STRICT_PROD;
    try {
      assert.equal(resolveDispatchMode(undefined, 'production'), 'live');
      assert.equal(resolveDispatchMode('', 'production'), 'live');
      assert.equal(resolveDispatchMode('unknown', 'production'), 'live');
      assert.equal(resolveDispatchMode(null, 'development'), 'live');
      assert.equal(resolveDispatchMode('demo', 'development'), 'demo');
      assert.equal(resolveDispatchMode('demo', 'production'), 'live');
      process.env.ALLOW_DEMO_MODE = 'true';
      assert.equal(resolveDispatchMode('demo', 'production'), 'demo');
      process.env.REQUIRE_STRICT_PROD = 'true';
      assert.equal(resolveDispatchMode('demo', 'production'), 'live');
    } finally {
      if (prevAllow === undefined) delete process.env.ALLOW_DEMO_MODE;
      else process.env.ALLOW_DEMO_MODE = prevAllow;
      if (prevStrict === undefined) delete process.env.REQUIRE_STRICT_PROD;
      else process.env.REQUIRE_STRICT_PROD = prevStrict;
    }
  });

  await runTest('2. validateDriverGpsUpdate accepts valid Port Moresby coords and rejects invalid/out-of-bounds/low-accuracy', () => {
    const prev = { lat: -9.478, lng: 147.149, last_loc_ts: nowMs - 10_000 };

    const ok = validateDriverGpsUpdate(
      { lat: -9.477, lng: 147.151, accuracy_m: 12, heading_deg: 375, speed_kmh: 34.4 },
      prev,
      nowMs
    );
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.heading_deg, 15);
      assert.equal(ok.speed_kmh, 34);
      assert.equal(ok.accuracy_m, 12);
    }

    const nan = validateDriverGpsUpdate({ lat: Number.NaN, lng: 147.149 }, prev, nowMs);
    assert.equal(nan.ok, false);
    if (!nan.ok) assert.equal(nan.code, 'invalid_coords');

    // Sydney coordinates — outside 25 km Port Moresby limits
    const outside = validateDriverGpsUpdate({ lat: -33.8688, lng: 151.2093 }, prev, nowMs);
    assert.equal(outside.ok, false);
    if (!outside.ok) assert.equal(outside.code, 'out_of_bounds');

    const inaccurate = validateDriverGpsUpdate(
      { lat: -9.477, lng: 147.151, accuracy_m: 750 },
      prev,
      nowMs
    );
    assert.equal(inaccurate.ok, false);
    if (!inaccurate.ok) assert.equal(inaccurate.code, 'low_accuracy');
  });

  await runTest('3. validateDriverGpsUpdate blocks rapid fake GPS jump and impossible speed', () => {
    // 10+ km jump inside 3 seconds (Port Moresby Town -> 9 Mile/Gerehu far north)
    const rapid = validateDriverGpsUpdate(
      { lat: -9.38, lng: 147.20 },
      { lat: -9.478, lng: 147.149, last_loc_ts: nowMs - 3_000 },
      nowMs
    );
    assert.equal(rapid.ok, false);
    if (!rapid.ok) assert.equal(rapid.code, 'fake_gps_jump');

    // 12+ km jump in 60 seconds (> 700 km/h implied speed)
    const fast = validateDriverGpsUpdate(
      { lat: -9.38, lng: 147.20 },
      { lat: -9.478, lng: 147.149, last_loc_ts: nowMs - 60_000 },
      nowMs
    );
    assert.equal(fast.ok, false);
    if (!fast.ok) assert.equal(fast.code, 'impossible_speed');
  });

  await runTest('4. stale GPS detection treats offline as non-stale and old/missing online pings as stale', () => {
    assert.equal(isDriverLocationStale({ is_online: false, last_loc_ts: null }, nowMs), false);
    assert.equal(isDriverLocationStale({ is_online: true, last_loc_ts: null }, nowMs), true);
    assert.equal(
      isDriverLocationStale({ is_online: true, last_loc_ts: nowMs - (STALE_LOCATION_THRESHOLD_MS + 1_000) }, nowMs),
      true
    );
    assert.equal(isDriverLocationStale({ is_online: true, last_loc_ts: nowMs - 15_000 }, nowMs), false);
    assert.equal(computeGpsAgeSec(nowMs - 42_000, nowMs), 42);
    assert.equal(computeGpsAgeSec(null, nowMs), null);
  });

  await runTest('5. coarsenLocationForPublicSearch hides exact idle driver pin to ~110m', () => {
    const rough = coarsenLocationForPublicSearch(-9.47842, 147.14968);
    assert.equal(rough.lat, -9.478);
    assert.equal(rough.lng, 147.15);
  });

  await runTest('6. availability counts & dispatch eligibility prevent offline, stale, pending, and busy assignments', () => {
    const drivers: MinimalDriverDispatchState[] = [
      makeDriver({ id: 'd_avail', is_online: true, last_loc_ts: nowMs - 5_000 }),
      makeDriver({ id: 'd_busy', is_online: true, last_loc_ts: nowMs - 5_000 }),
      makeDriver({ id: 'd_stale', is_online: true, last_loc_ts: nowMs - 180_000 }),
      makeDriver({ id: 'd_off', is_online: false, last_loc_ts: nowMs - 5_000 }),
      makeDriver({ id: 'd_pending', status: 'pending', is_online: true, last_loc_ts: nowMs - 5_000 }),
    ];
    const busySet = getActiveTripDriverIdSet([
      { driver_id: 'd_busy', status: 'started' },
      { driver_id: 'd_off', status: 'completed' },
    ]);

    const counts = getDriverAvailabilityCounts(drivers, busySet, nowMs);
    assert.deepEqual(counts, {
      total: 5,
      approved: 4,
      online: 3,
      available: 1,
      busy: 1,
      stale: 1,
      offline: 2,
    });

    assert.equal(isDriverDispatchEligible(drivers[0], busySet, nowMs), true);
    assert.equal(isDriverDispatchEligible(drivers[1], busySet, nowMs), false);
    assert.equal(isDriverDispatchEligible(drivers[2], busySet, nowMs), false);
    assert.equal(isDriverDispatchEligible(drivers[3], busySet, nowMs), false);
    assert.equal(isDriverDispatchEligible(drivers[4], busySet, nowMs), false);
  });

  await runTest('7. selectFifoQueuedTripForDriver enforces strict FIFO and never double-assigns a busy driver', () => {
    const driver = makeDriver({ id: 'd_free', max_distance_km: 10, last_loc_ts: nowMs - 5_000 });
    const trips: TripRecord[] = [
      makeTrip({ id: 't_new', created_at: '2026-12-28T10:05:00.000Z', distance_km: 3 }),
      makeTrip({ id: 't_old_declined', created_at: '2026-12-28T10:00:00.000Z', distance_km: 3, declined_driver_ids: ['d_free'] }),
      makeTrip({ id: 't_old_far', created_at: '2026-12-28T10:01:00.000Z', distance_km: 25 }),
      makeTrip({ id: 't_old_ok', created_at: '2026-12-28T10:02:00.000Z', distance_km: 6 }),
      makeTrip({ id: 't_mid_ok', created_at: '2026-12-28T10:03:00.000Z', distance_km: 4 }),
    ];

    const picked = selectFifoQueuedTripForDriver(trips, driver, new Set(), nowMs);
    assert.equal(picked?.id, 't_old_ok');

    // Already busy driver cannot receive a second active trip
    assert.equal(selectFifoQueuedTripForDriver(trips, driver, new Set(['d_free']), nowMs), null);
    // Offline driver cannot receive queued trip
    assert.equal(
      selectFifoQueuedTripForDriver(trips, { ...driver, is_online: false }, new Set(), nowMs),
      null
    );
  });

  await runTest('8. selectBestDriverForTrip skips offline/busy/stale/declined drivers', () => {
    const trip = {
      pickup_lat: -9.478,
      pickup_lng: 147.149,
      distance_km: 4,
      declined_driver_ids: ['d_declined'],
    };
    const drivers: MinimalDriverDispatchState[] = [
      makeDriver({ id: 'd_declined', lat: -9.478, lng: 147.149, last_loc_ts: nowMs - 2_000 }),
      makeDriver({ id: 'd_busy', lat: -9.478, lng: 147.149, last_loc_ts: nowMs - 2_000 }),
      makeDriver({ id: 'd_stale', lat: -9.478, lng: 147.149, last_loc_ts: nowMs - 200_000 }),
      makeDriver({ id: 'd_valid', lat: -9.46, lng: 147.16, last_loc_ts: nowMs - 2_000 }),
    ];
    const best = selectBestDriverForTrip(trip, drivers, new Set(['d_busy']), () => 'Gold', nowMs);
    assert.equal(best?.driver.id, 'd_valid');
  });

  await runTest('9. authorizeSocketRoomJoin isolates roles, users, drivers, and trips', () => {
    const lookupTrip = (id: string) =>
      id === 'trip_123' ? { rider_id: 'rider_a', driver_id: 'drv_a' } : undefined;

    assert.equal(authorizeSocketRoomJoin(null, 'role:admin', lookupTrip).ok, false);

    const rider = { sub: 'rider_a', role: 'rider' as const };
    assert.equal(authorizeSocketRoomJoin(rider, 'role:rider', lookupTrip).ok, true);
    assert.equal(authorizeSocketRoomJoin(rider, 'role:admin', lookupTrip).ok, false);
    assert.equal(authorizeSocketRoomJoin(rider, 'user:rider_a', lookupTrip).ok, true);
    assert.equal(authorizeSocketRoomJoin(rider, 'user:rider_b', lookupTrip).ok, false);
    assert.equal(authorizeSocketRoomJoin(rider, 'driver:drv_a', lookupTrip).ok, false);
    assert.equal(authorizeSocketRoomJoin(rider, 'trip:trip_123', lookupTrip).ok, true);
    assert.equal(authorizeSocketRoomJoin(rider, 'trip:other', lookupTrip).ok, false);

    const driver = { sub: 'user_drv_a', role: 'driver' as const, driverId: 'drv_a' };
    assert.equal(authorizeSocketRoomJoin(driver, 'driver:drv_a', lookupTrip).ok, true);
    assert.equal(authorizeSocketRoomJoin(driver, 'driver:drv_b', lookupTrip).ok, false);
    assert.equal(authorizeSocketRoomJoin(driver, 'trip:trip_123', lookupTrip).ok, true);
    assert.equal(authorizeSocketRoomJoin(driver, 'role:admin', lookupTrip).ok, false);

    const admin = { sub: 'admin_1', role: 'admin' as const };
    assert.equal(authorizeSocketRoomJoin(admin, 'role:admin', lookupTrip).ok, true);
    assert.equal(authorizeSocketRoomJoin(admin, 'driver:drv_b', lookupTrip).ok, true);
    assert.equal(authorizeSocketRoomJoin(admin, 'trip:trip_123', lookupTrip).ok, true);
    assert.equal(authorizeSocketRoomJoin(admin, 'invalid:room:name', lookupTrip).ok, false);
  });

  await runTest('10. demo driver records are always explicitly tagged with is_demo: true', () => {
    const demos = createDemoDrivers();
    assert.equal(demos.length, 10);
    const converted = demos.map(toDriverRecord);
    assert.equal(converted.every((d) => d.is_demo === true), true);
  });

  console.log('\nALL 10 DISPATCH & GPS VERIFICATION CHECKS PASSED');
}

main().catch((err) => {
  console.error('FAIL:', err);
  process.exit(1);
});
