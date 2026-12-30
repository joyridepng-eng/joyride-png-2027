import {
  isWithinPortMoresbyCityLimits,
  type DriverLevel,
  type DriverRecord,
  type TripRecord,
  type UserRole,
} from '../shared/types.ts';

export type DispatchMode = 'live' | 'demo';

export const STALE_LOCATION_THRESHOLD_MS = 90_000; // 90s without GPS ping -> stale (excluded from auto-dispatch)
export const DISCONNECTED_GRACE_MS = 180_000; // 3m without ping & disconnected socket -> offline eligibility pause
export const RAPID_JUMP_WINDOW_SEC = 5.5;
export const RAPID_JUMP_MAX_KM = 5;
export const MAX_IMPLIED_SPEED_KMH = 180;
export const MAX_GPS_ACCURACY_METERS = 500;

export interface MinimalDriverDispatchState {
  id: string;
  user_id?: string;
  status: DriverRecord['status'];
  is_online: boolean;
  lat: number;
  lng: number;
  last_loc_ts?: number | null;
  max_distance_km: number;
  rating: number;
  total_trips?: number;
}

export interface GpsUpdateInput {
  lat: number;
  lng: number;
  accuracy_m?: number;
  heading_deg?: number;
  speed_kmh?: number;
  client_ts?: number;
}

export type GpsValidationResult =
  | {
      ok: true;
      lat: number;
      lng: number;
      accuracy_m: number | null;
      heading_deg: number | null;
      speed_kmh: number | null;
      jump_km: number;
      implied_speed_kmh: number;
    }
  | {
      ok: false;
      code: 'invalid_coords' | 'out_of_bounds' | 'low_accuracy' | 'fake_gps_jump' | 'impossible_speed';
      error: string;
      jump_km?: number;
      elapsed_sec?: number;
      implied_speed_kmh?: number;
    };

export function haversineDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function resolveDispatchMode(
  requested?: string | null,
  nodeEnv: string | undefined = process.env.NODE_ENV
): DispatchMode {
  if (process.env.REQUIRE_STRICT_PROD === 'true') {
    return 'live';
  }
  if (nodeEnv === 'production') {
    if (process.env.ALLOW_DEMO_MODE === 'true') {
      return requested === 'demo' ? 'demo' : 'live';
    }
    return 'live';
  }
  return requested === 'demo' ? 'demo' : 'live';
}

export function computeGpsAgeSec(lastLocTs: number | null | undefined, nowMs = Date.now()): number | null {
  if (typeof lastLocTs !== 'number' || !Number.isFinite(lastLocTs) || lastLocTs <= 0) return null;
  return Math.max(0, Math.round((nowMs - lastLocTs) / 1000));
}

export function isDriverLocationStale(
  driver: Pick<MinimalDriverDispatchState, 'is_online' | 'last_loc_ts'>,
  nowMs = Date.now(),
  thresholdMs = STALE_LOCATION_THRESHOLD_MS
): boolean {
  if (!driver.is_online) return false;
  if (typeof driver.last_loc_ts !== 'number' || !Number.isFinite(driver.last_loc_ts) || driver.last_loc_ts <= 0) {
    return true;
  }
  return nowMs - driver.last_loc_ts > thresholdMs;
}

export function validateDriverGpsUpdate(
  input: GpsUpdateInput,
  prevDriver: Pick<MinimalDriverDispatchState, 'lat' | 'lng' | 'last_loc_ts'>,
  nowMs = Date.now()
): GpsValidationResult {
  const { lat, lng } = input;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { ok: false, code: 'invalid_coords', error: 'GPS latitude and longitude must be finite numbers.' };
  }
  if (!isWithinPortMoresbyCityLimits(lat, lng)) {
    return {
      ok: false,
      code: 'out_of_bounds',
      error: 'GPS coordinates are outside Port Moresby operating boundaries (25 km radius).',
    };
  }
  if (typeof input.accuracy_m === 'number' && Number.isFinite(input.accuracy_m) && input.accuracy_m > MAX_GPS_ACCURACY_METERS) {
    return {
      ok: false,
      code: 'low_accuracy',
      error: `GPS signal accuracy too low (${Math.round(input.accuracy_m)}m > ${MAX_GPS_ACCURACY_METERS}m). Move to open sky and retry.`,
    };
  }

  const normalizedLat = Math.round(lat * 10000) / 10000;
  const normalizedLng = Math.round(lng * 10000) / 10000;
  const hasPrevTs = typeof prevDriver.last_loc_ts === 'number' && prevDriver.last_loc_ts > 0;
  const elapsedSec = hasPrevTs ? Math.max(0.5, (nowMs - (prevDriver.last_loc_ts as number)) / 1000) : 3600;
  const jumpKm = haversineDistanceKm(prevDriver.lat, prevDriver.lng, normalizedLat, normalizedLng);
  const impliedSpeedKmh = hasPrevTs ? Math.round((jumpKm / elapsedSec) * 3600) : 0;

  if (hasPrevTs && elapsedSec <= RAPID_JUMP_WINDOW_SEC && jumpKm > RAPID_JUMP_MAX_KM) {
    return {
      ok: false,
      code: 'fake_gps_jump',
      error: `Fake GPS jump blocked (${jumpKm.toFixed(1)} km in ${elapsedSec.toFixed(1)}s). Admin notified.`,
      jump_km: jumpKm,
      elapsed_sec: elapsedSec,
      implied_speed_kmh: impliedSpeedKmh,
    };
  }
  if (hasPrevTs && jumpKm > 1 && elapsedSec <= 300 && impliedSpeedKmh > MAX_IMPLIED_SPEED_KMH) {
    return {
      ok: false,
      code: 'impossible_speed',
      error: `Impossible vehicle speed detected (${impliedSpeedKmh} km/h over ${jumpKm.toFixed(1)} km). GPS update rejected.`,
      jump_km: jumpKm,
      elapsed_sec: elapsedSec,
      implied_speed_kmh: impliedSpeedKmh,
    };
  }

  const heading =
    typeof input.heading_deg === 'number' && Number.isFinite(input.heading_deg)
      ? Math.round((((input.heading_deg % 360) + 360) % 360) * 10) / 10
      : null;
  const speed =
    typeof input.speed_kmh === 'number' && Number.isFinite(input.speed_kmh)
      ? Math.max(0, Math.min(200, Math.round(input.speed_kmh)))
      : null;

  return {
    ok: true,
    lat: normalizedLat,
    lng: normalizedLng,
    accuracy_m:
      typeof input.accuracy_m === 'number' && Number.isFinite(input.accuracy_m)
        ? Math.max(0, Math.round(input.accuracy_m))
        : null,
    heading_deg: heading,
    speed_kmh: speed,
    jump_km: jumpKm,
    implied_speed_kmh: impliedSpeedKmh,
  };
}

/**
 * Coarsens an idle driver's coordinates to ~110m (3 decimals) when shared with unrelated searching riders.
 * Exact coordinates remain strictly scoped to Admin, the driver themselves, and the rider on an active trip.
 */
export function coarsenLocationForPublicSearch(lat: number, lng: number): { lat: number; lng: number } {
  return {
    lat: Math.round(lat * 1000) / 1000,
    lng: Math.round(lng * 1000) / 1000,
  };
}

export function getActiveTripDriverIdSet(trips: ReadonlyArray<Pick<TripRecord, 'driver_id' | 'status'>>): Set<string> {
  const busy = new Set<string>();
  for (const t of trips) {
    if (t.driver_id && (t.status === 'accepted' || t.status === 'arrived' || t.status === 'started')) {
      busy.add(t.driver_id);
    }
  }
  return busy;
}

export function isDriverDispatchEligible(
  driver: MinimalDriverDispatchState,
  activeTripDriverIds: ReadonlySet<string>,
  nowMs = Date.now(),
  options?: { allowStale?: boolean }
): boolean {
  if (driver.status !== 'approved') return false;
  if (!driver.is_online) return false;
  if (activeTripDriverIds.has(driver.id)) return false;
  if (!isWithinPortMoresbyCityLimits(driver.lat, driver.lng)) return false;
  if (!options?.allowStale && isDriverLocationStale(driver, nowMs)) return false;
  return true;
}

export function getDriverAvailabilityCounts(
  drivers: ReadonlyArray<MinimalDriverDispatchState>,
  activeTripDriverIds: ReadonlySet<string>,
  nowMs = Date.now()
): {
  total: number;
  approved: number;
  online: number;
  available: number;
  busy: number;
  stale: number;
  offline: number;
} {
  let approved = 0;
  let online = 0;
  let available = 0;
  let busy = 0;
  let stale = 0;
  let offline = 0;

  for (const d of drivers) {
    if (d.status === 'approved') approved += 1;
    if (!d.is_online || d.status !== 'approved') {
      offline += 1;
      continue;
    }
    online += 1;
    const isBusy = activeTripDriverIds.has(d.id);
    const isStale = isDriverLocationStale(d, nowMs);
    if (isBusy) {
      busy += 1;
      if (isStale) stale += 1;
    } else if (isStale) {
      stale += 1;
    } else {
      available += 1;
    }
  }

  return { total: drivers.length, approved, online, available, busy, stale, offline };
}

/**
 * Selects the oldest eligible queued trip (strict FIFO by created_at) for an available online driver.
 * Never allocates to offline, unapproved, stale, or already-busy drivers.
 */
export function selectFifoQueuedTripForDriver<T extends TripRecord>(
  trips: ReadonlyArray<T>,
  driver: MinimalDriverDispatchState,
  activeTripDriverIds: ReadonlySet<string>,
  nowMs = Date.now()
): T | null {
  if (!isDriverDispatchEligible(driver, activeTripDriverIds, nowMs)) return null;

  return (
    trips
      .filter(
        (t) =>
          t.status === 'searching' &&
          !t.driver_id &&
          !(t.declined_driver_ids || []).includes(driver.id) &&
          t.distance_km <= driver.max_distance_km
      )
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0] || null
  );
}

/**
 * Selects the closest eligible (approved, online, non-busy, fresh-GPS) driver for a trip.
 */
export function selectBestDriverForTrip<D extends MinimalDriverDispatchState>(
  trip: Pick<TripRecord, 'pickup_lat' | 'pickup_lng' | 'distance_km' | 'declined_driver_ids'>,
  drivers: ReadonlyArray<D>,
  activeTripDriverIds: ReadonlySet<string>,
  getLevel: (d: D) => DriverLevel,
  nowMs = Date.now()
): { driver: D; distance_km: number; level: DriverLevel } | null {
  const declined = new Set(trip.declined_driver_ids || []);
  const levelWeight: Record<DriverLevel, number> = { Gold: 0, Silver: 0.4, Bronze: 0.8 };

  const candidates = drivers
    .filter(
      (d) =>
        !declined.has(d.id) &&
        trip.distance_km <= d.max_distance_km &&
        isDriverDispatchEligible(d, activeTripDriverIds, nowMs)
    )
    .map((d) => ({
      driver: d,
      distance_km: haversineDistanceKm(trip.pickup_lat, trip.pickup_lng, d.lat, d.lng),
      level: getLevel(d),
    }))
    .sort((a, b) => a.distance_km + levelWeight[a.level] - (b.distance_km + levelWeight[b.level]));

  return candidates[0] || null;
}

export interface SocketAuthContext {
  sub: string;
  role: UserRole;
  driverId?: string;
}

export function authorizeSocketRoomJoin(
  session: SocketAuthContext | null | undefined,
  rawRoom: string,
  lookupTrip?: (tripId: string) => Pick<TripRecord, 'rider_id' | 'driver_id'> | undefined
): { ok: true; room: string } | { ok: false; error: string } {
  if (!session) {
    return { ok: false, error: 'Authentication required to subscribe to rooms.' };
  }
  const room = String(rawRoom || '').trim();
  if (!room || room.length > 100 || !/^[a-z]+:[a-zA-Z0-9_-]+$/.test(room)) {
    return { ok: false, error: 'Invalid room name.' };
  }

  const [prefix, targetId] = room.split(':', 2);
  if (session.role === 'admin') {
    if (['role', 'user', 'driver', 'trip', 'dispatch'].includes(prefix)) {
      return { ok: true, room };
    }
    return { ok: false, error: 'Unsupported room namespace.' };
  }

  if (prefix === 'role') {
    if (targetId === session.role) return { ok: true, room };
    return { ok: false, error: 'Cannot subscribe to another role room.' };
  }

  if (prefix === 'user') {
    if (targetId === session.sub) return { ok: true, room };
    return { ok: false, error: 'Cannot subscribe to another user room.' };
  }

  if (prefix === 'driver') {
    if (session.role === 'driver' && session.driverId && targetId === session.driverId) {
      return { ok: true, room };
    }
    return { ok: false, error: 'Cannot subscribe to another driver location room.' };
  }

  if (prefix === 'trip') {
    const trip = lookupTrip?.(targetId);
    if (!trip) return { ok: false, error: 'Trip not found or not accessible.' };
    if (session.role === 'rider' && trip.rider_id === session.sub) return { ok: true, room };
    if (session.role === 'driver' && session.driverId && trip.driver_id === session.driverId) {
      return { ok: true, room };
    }
    return { ok: false, error: 'Not authorized to subscribe to this trip.' };
  }

  return { ok: false, error: 'Room subscription not permitted.' };
}
