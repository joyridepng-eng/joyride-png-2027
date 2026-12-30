import { z } from 'zod';
import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import helmet from 'helmet';
import { Server as SocketIOServer } from 'socket.io';
import { createServer as createViteServer } from 'vite';
import { JoyRideCache, runDailyBackup, saveEncryptedBackupBlob, verifyLatestBackup } from './src/server/cache.ts';
import {
  ADMIN_ACTION_ROLES,
  evaluateGoogleAdminAuthorization,
  isAdminSubRoleAllowed,
  resolveEffectiveAdminSubRole,
} from './src/server/adminPolicy.ts';
import { redactSensitiveString, safeLogError, safeLogInfo, safeLogWarn } from './src/server/logger.ts';
import {
  computeMonthlyLeaderboardData,
  formatMonthLabel,
  getMonthKeyFromDate,
} from './src/server/leaderboard.ts';
import { computeDriverEarningsStatement, computeDriverRevenueReport } from './src/server/revenue.ts';
import {
  buildPassengerTaxReceipt,
  computeComprehensiveReconciliation,
  computeFinancialReport,
} from './src/server/financeReports.ts';
import {
  DISCONNECTED_GRACE_MS,
  STALE_LOCATION_THRESHOLD_MS,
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
  validateDriverGpsUpdate,
} from './src/server/dispatchEngine.ts';
import { getProductionReadinessAsync } from './src/server/readiness.ts';
import {
  checkPostgresHealth,
  closePgPool,
  executePgPayoutDecisionTx,
  executePgPayoutRequestTx,
  executePgRefundTx,
  executePgTripPaymentTx,
  executePgWalletTopupTx,
  executePgWebhookPaymentTx,
  exportPostgresBackupSnapshot,
  getPgPoolStats,
  isPostgresConfigured,
  verifyWebhookEventForTrip,
} from './src/server/postgres.ts';
import {
  addPgk,
  assertBalancedLedgerLegs,
  buildBalancedTripPaymentLegs,
  buildTripSettlementAmounts,
  computeTripFinancialSplit,
  evaluateCancellationRefundRule,
  mulPgkFactor,
  pgkToToea,
  roundPgk,
  subPgk,
  toeaToPgk,
} from './src/shared/money.ts';
import {
  DATA_FILE,
  createEmptyDatabase,
  flushPostgresStorage,
  getStorageMode,
  initDatabaseStorage,
  saveDatabase,
  type JoyRideDatabase,
  type StoredAdminAccount,
  type StoredDriver,
  type StoredUser,
} from './src/server/storage.ts';
import {
  checkOtpRateLimits,
  dispatchPngSms,
  getCarrierGatewayStatuses,
  getRecentSmsLogs,
  getSmsGatewayConfigSummary,
  normalizePngPhone,
} from './src/server/smsGateway.ts';
import {
  adminCreateSchema,
  adminRegisterDriverSchema,
  complaintPatchSchema,
  computeAuditHash,
  containsMaliciousInput,
  decryptField,
  driverPayoutRequestSchema,
  driverStatusPatchSchema,
  encryptField,
  estimateSchema,
  fraudPatchSchema,
  hashLookupKey,
  hashPasswordBcrypt,
  assistantChatSchema,
  assistantEscalateSchema,
  incentiveCreateSchema,
  isOriginAllowedByPolicy,
  isValidUploadFilename,
  locationSchema,
  loginSchema,
  maskPhone,
  notificationCreateSchema,
  otpSendSchema,
  otpVerifySchema,
  paymentWebhookSchema,
  payoutPatchSchema,
  pricingUpdateSchema,
  promoCreateSchema,
  refundRequestSchema,
  riderGoogleAuthSchema,
  sanitizeCsvCell,
  savedPlaceSchema,
  signAccessToken,
  signDocumentAccessToken,
  signRefreshToken,
  sosPatchSchema,
  sosSchema,
  startTripSchema,
  strongPasswordSchema,
  ticketCreateSchema,
  tripMessageSchema,
  tripPaySchema,
  tripRateSchema,
  tripRequestSchema,
  validateProductionEnvironment,
  verifyAccessToken,
  verifyAuditChain,
  verifyDocumentAccessToken,
  verifyFirebaseIdToken,
  verifyPasswordBcrypt,
  verifyRefreshToken,
  verifyWebhookSignature,
  walletTopupSchema,
  isStrictProductionMode,
  type AccessTokenPayload,
} from './src/server/security.ts';
import { runJoyRideAssistant } from './src/server/gemini.ts';
import {
  DEFAULT_CAB_CATEGORIES,
  DEFAULT_MONTHLY_MILESTONES,
  PORT_MORESBY_CITY_PLACES,
  PORT_MORESBY_PLACES,
  VEHICLE_CLASSES,
  getCabCategoryLabel,
  isWithinPortMoresbyCityLimits,
  normalizeOperatorType,
  normalizeVehicleClass,
  type AdminAccountRecord,
  type AdminSubRole,
  type AuditLogRecord,
  type ComplaintRecord,
  type DriverApprovalStatus,
  type DriverLeaderboardEntry,
  type DriverLevel,
  type DriverOperatorType,
  type DriverRecord,
  type ErrorLogRecord,
  type FareEstimate,
  type FraudAlertRecord,
  type IncentiveRule,
  type LedgerAccount,
  type LedgerEntryRecord,
  type MilestoneClaimRecord,
  type MilestoneTier,
  type MonthlyBonusMilestone,
  type MonthlyLeaderboardResponse,
  type PaymentMethod,
  type PaymentRecord,
  type PayoutRecord,
  type PlaceSuggestion,
  type PricingSettings,
  type PromoCodeRecord,
  type PushNotificationRecord,
  type RatingRecord,
  type ReconciliationSummary,
  type SavedPlaceRecord,
  type ScheduledTripRecord,
  type ServiceTierMode,
  type SocketSyncLog,
  type SosAlertRecord,
  type TripMessage,
  type TripRecord,
  type TripStatus,
  type UserRecord,
  type UserRole,
  type VehicleClass,
  type WalletTransaction,
} from './src/shared/types.ts';

interface AuthedRequest extends Request {
  session?: AccessTokenPayload;
  rawBody?: string;
}

const DEFAULT_APP_PORT = Number(process.env.DEFAULT_APP_PORT || 3000);
const RAW_PORT = Number(process.env.PORT || DEFAULT_APP_PORT);
const PORT =
  (process.env.NGINX_PORT && String(RAW_PORT) === process.env.NGINX_PORT) ||
  (process.env.NODE_ENV !== 'production' && RAW_PORT === 8080)
    ? DEFAULT_APP_PORT
    : Number.isFinite(RAW_PORT) && RAW_PORT > 0
    ? RAW_PORT
    : DEFAULT_APP_PORT;
const cache = new JoyRideCache();

process.on('uncaughtException', (err) => {
  safeLogError('uncaughtException', err);
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  safeLogError('unhandledRejection', reason);
});

const VALID_TRANSITIONS: Record<TripStatus, TripStatus[]> = {
  searching: ['accepted', 'cancelled'],
  accepted: ['arrived', 'cancelled'],
  arrived: ['started', 'cancelled'],
  started: ['completed'],
  completed: ['paid'],
  paid: [],
  cancelled: [],
};

function round2(n: number): number {
  return roundPgk(n);
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeDriverLevel(d: StoredDriver): DriverLevel {
  if (d.rating >= 4.85 && d.total_trips >= 120) return 'Gold';
  if (d.rating >= 4.65 && d.total_trips >= 50) return 'Silver';
  return 'Bronze';
}

function detectPortMoresbyZone(lat: number, lng: number, pricing: PricingSettings) {
  let closest = pricing.zones[0] || { zone: 'Port Moresby Central', multiplier: 1.0, lat: -9.4438, lng: 147.1803, demand_score: 50 };
  let minD = Number.POSITIVE_INFINITY;
  for (const z of pricing.zones) {
    const d = haversineKm(lat, lng, z.lat, z.lng);
    if (d < minD) {
      minD = d;
      closest = z;
    }
  }
  return minD <= 4.5 ? closest : { zone: 'Port Moresby NCD', multiplier: 1.0, lat, lng, demand_score: 40 };
}

function computeEffectiveSurge(dbRef: JoyRideDatabase): number {
  if (!dbRef.pricing.auto_surge_enabled) {
    return round2(Math.max(1, dbRef.pricing.manual_surge_multiplier));
  }
  const activeDemand = dbRef.trips.filter((t) => ['searching', 'accepted', 'started'].includes(t.status)).length;
  const onlineSupply = Math.max(
    1,
    dbRef.drivers.filter((d) => d.status === 'approved' && d.is_online).length
  );
  const ratio = activeDemand / onlineSupply;
  let autoSurge = 1.0;
  if (ratio >= 2.0) autoSurge = 1.6;
  else if (ratio >= 1.2) autoSurge = 1.35;
  else if (ratio >= 0.75) autoSurge = 1.15;
  return round2(Math.max(autoSurge, dbRef.pricing.manual_surge_multiplier));
}

// Single Source of Truth: Fare Calculation STRICTLY in Backend
function calculateFareBackend(
  pickupLat: number,
  pickupLng: number,
  dropoffLat: number,
  dropoffLng: number,
  vehicleClass: VehicleClass,
  dbRef: JoyRideDatabase,
  promo?: PromoCodeRecord | null,
  serviceMode: ServiceTierMode = 'instant',
  charterHours = 2,
  routeOverride?: { distance_km: number; duration_min: number }
): FareEstimate {
  const pricing = dbRef.pricing;
  const straightKm = haversineKm(pickupLat, pickupLng, dropoffLat, dropoffLng);
  const distance_km = round2(
    Math.max(0.8, routeOverride ? routeOverride.distance_km : straightKm * 1.28)
  );
  const duration_min = Math.max(
    4,
    Math.round(routeOverride ? routeOverride.duration_min : (distance_km / 24) * 60)
  );

  const normalizedClass = normalizeVehicleClass(vehicleClass);
  const vehCfg =
    pricing.vehicle_multipliers?.[normalizedClass] ||
    pricing.vehicle_multipliers?.standard_taxi ||
    DEFAULT_CAB_CATEGORIES[normalizedClass];
  const zoneInfo = detectPortMoresbyZone(pickupLat, pickupLng, pricing);
  const surge_multiplier = computeEffectiveSurge(dbRef);

  const per_km_rate = mulPgkFactor(pricing.per_km, vehCfg.multiplier);
  const base_fare = mulPgkFactor(pricing.base_fare || 0, vehCfg.multiplier);
  const distance_fare = mulPgkFactor(distance_km, per_km_rate);
  const duration_fare = mulPgkFactor(duration_min * (pricing.per_min || 0), vehCfg.multiplier);
  const effectiveCharterHours = serviceMode === 'charter' ? Math.max(1, Math.min(12, Math.round(charterHours || 2))) : 0;
  const charter_fee =
    serviceMode === 'charter' ? mulPgkFactor(effectiveCharterHours * 45, vehCfg.multiplier) : 0;

  const baseSum = addPgk(addPgk(base_fare, distance_fare), addPgk(duration_fare, charter_fee));
  const raw_total = mulPgkFactor(baseSum, zoneInfo.multiplier * surge_multiplier);
  const effectiveMin = Math.max(pricing.min_fare || 0, vehCfg.min_fare || 0);
  const min_fare_applied = effectiveMin > 0 && raw_total < effectiveMin;
  const subtotal = Math.max(effectiveMin, raw_total);

  let discount = 0;
  let promo_code: string | null = null;
  if (promo && promo.active) {
    promo_code = promo.code;
    if (promo.discount_type === 'percent') {
      discount = Math.min(roundPgk(promo.max_discount), mulPgkFactor(subtotal, promo.discount_value / 100));
    } else {
      discount = Math.min(roundPgk(promo.max_discount), roundPgk(promo.discount_value));
    }
  }

  const floorFare = min_fare_applied && !promo ? effectiveMin : 1;
  const fare = roundPgk(Math.max(floorFare, subPgk(subtotal, discount)));
  const gstPct = pricing.gst_pct ?? 10;
  const commissionPct = typeof pricing.commission_pct === 'number' ? pricing.commission_pct : 20;
  const split = computeTripFinancialSplit(fare, commissionPct, gstPct);
  const gst_amount = toeaToPgk(split.gst_toea);
  const admin_commission = toeaToPgk(split.admin_commission_toea);
  const driver_earning = toeaToPgk(split.driver_earning_toea);

  return {
    distance_km,
    duration_min,
    vehicle_class: normalizedClass,
    vehicle_multiplier: vehCfg.multiplier,
    zone_name: zoneInfo.zone,
    zone_multiplier: zoneInfo.multiplier,
    surge_multiplier,
    base_fare,
    distance_fare,
    duration_fare,
    gst_amount,
    gst_pct: gstPct,
    net_excl_gst_pgk: toeaToPgk(split.fare_toea - split.gst_toea),
    min_fare_applied,
    discount,
    promo_code,
    fare,
    driver_earning,
    admin_commission,
    commission_pct: commissionPct,
    per_km_rate,
    pricing_model: 'distance_per_km' as const,
    service_mode: serviceMode,
    charter_hours: serviceMode === 'charter' ? effectiveCharterHours : undefined,
    charter_fee: serviceMode === 'charter' ? charter_fee : undefined,
    currency: 'PGK',
  };
}

function calculateMeteredTripFare(
  trip: TripRecord,
  distanceKm: number,
  durationMin: number,
  dbRef: JoyRideDatabase
) {
  const pricing = dbRef.pricing;
  const normalizedClass = normalizeVehicleClass(trip.vehicle_class);
  const vehCfg =
    pricing.vehicle_multipliers?.[normalizedClass] ||
    pricing.vehicle_multipliers?.standard_taxi ||
    DEFAULT_CAB_CATEGORIES[normalizedClass];
  const vehMultiplier = trip.vehicle_multiplier || vehCfg.multiplier;
  const per_km_rate = mulPgkFactor(pricing.per_km, vehMultiplier);
  const base_fare =
    typeof trip.base_fare_applied === 'number'
      ? roundPgk(trip.base_fare_applied)
      : mulPgkFactor(pricing.base_fare || 0, vehMultiplier);
  const distance_fare = mulPgkFactor(Math.max(0, distanceKm), per_km_rate);
  const duration_fare = mulPgkFactor(Math.max(0, durationMin) * (pricing.per_min || 0), vehMultiplier);
  const effectiveCharterHours =
    trip.service_mode === 'charter' ? Math.max(1, Math.min(12, Math.round(trip.charter_hours || 2))) : 0;
  const charter_fee =
    trip.service_mode === 'charter' ? mulPgkFactor(effectiveCharterHours * 45, vehMultiplier) : 0;

  const baseSum = addPgk(addPgk(base_fare, distance_fare), addPgk(duration_fare, charter_fee));
  const raw_total = mulPgkFactor(baseSum, (trip.zone_multiplier || 1) * (trip.surge_multiplier || 1));
  const effectiveMin = Math.max(pricing.min_fare || 0, vehCfg.min_fare || 0);
  const subtotal = Math.max(effectiveMin, raw_total);
  const discount = roundPgk(trip.discount_applied || 0);
  const floorFare = !trip.promo_code && effectiveMin > 0 ? effectiveMin : 1;
  const fare = roundPgk(Math.max(floorFare, subPgk(subtotal, discount)));
  const gstPct = typeof trip.gst_pct_applied === 'number' ? trip.gst_pct_applied : (pricing.gst_pct ?? 10);
  const commissionPct =
    typeof trip.commission_pct_applied === 'number' ? trip.commission_pct_applied : (pricing.commission_pct ?? 20);
  const split = computeTripFinancialSplit(fare, commissionPct, gstPct);
  const gst_amount = toeaToPgk(split.gst_toea);
  const admin_commission = toeaToPgk(split.admin_commission_toea);
  const driver_earning = toeaToPgk(split.driver_earning_toea);

  return {
    fare,
    base_fare,
    distance_fare,
    duration_fare,
    gst_amount,
    driver_earning,
    admin_commission,
    per_km_rate,
  };
}

function buildReceiptNumber(tripId: string): string {
  const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const suffix = tripId.replace(/[^a-zA-Z0-9]/g, '').slice(-5).toUpperCase();
  return `RCP-${datePart}-${suffix}`;
}

let db: JoyRideDatabase = createEmptyDatabase();
const connectedDriverSockets = new Map<string, Set<string>>();
const staleNotifiedDrivers = new Set<string>();

function isDriverSocketConnected(driverId: string): boolean {
  const set = connectedDriverSockets.get(driverId);
  return Boolean(set && set.size > 0);
}

function getActiveDriverTrip(driverId: string): TripRecord | undefined {
  return db.trips.find(
    (t) => t.driver_id === driverId && ['accepted', 'arrived', 'started'].includes(t.status)
  );
}

function isDriverBusy(driverId: string): boolean {
  return Boolean(getActiveDriverTrip(driverId));
}

// =========================================================
// DOUBLE-ENTRY IMMUTABLE FINANCIAL LEDGER & IDEMPOTENCY
// =========================================================
function recordBalancedLedgerTx(params: {
  reference_type: LedgerEntryRecord['reference_type'];
  reference_id: string;
  idempotency_key?: string;
  legs: { account: LedgerAccount; direction: 'debit' | 'credit'; amount_pgk: number; description: string }[];
}): string {
  assertBalancedLedgerLegs(params.legs);
  const txnId = `txn_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const createdAt = new Date().toISOString();
  const entries: LedgerEntryRecord[] = params.legs
    .filter((l) => pgkToToea(l.amount_pgk) > 0)
    .map((l, idx) => ({
      id: `led_${Date.now().toString(36)}_${idx}_${crypto.randomBytes(2).toString('hex')}`,
      transaction_id: txnId,
      idempotency_key: params.idempotency_key,
      reference_type: params.reference_type,
      reference_id: params.reference_id,
      account: l.account,
      direction: l.direction,
      amount_pgk: toeaToPgk(pgkToToea(l.amount_pgk)),
      description: l.description,
      created_at: createdAt,
    }));
  db.ledger_entries.unshift(...entries);
  if (db.ledger_entries.length > 2000) db.ledger_entries.length = 2000;
  return txnId;
}

function computeReconciliation(): ReconciliationSummary {
  return computeComprehensiveReconciliation(db);
}

function getIdempotencyKey(req: Request, scope: string): string | null {
  const raw =
    String(req.headers['idempotency-key'] || req.body?.idempotency_key || '')
      .trim()
      .slice(0, 80);
  if (!raw || raw.length < 4) return null;
  return `${scope}:${raw}`;
}

function lookupIdempotency(key: string | null): { status: number; body: unknown } | null {
  if (!key) return null;
  const hit = db.idempotency_records[key];
  return hit ? { status: hit.status, body: hit.body } : null;
}

function recordIdempotency(key: string | null, status: number, body: unknown): void {
  if (!key) return;
  db.idempotency_records[key] = { status, body, created_at: new Date().toISOString() };
  const keys = Object.keys(db.idempotency_records);
  if (keys.length > 500) {
    delete db.idempotency_records[keys[0]];
  }
}

function sanitizeUser(u: StoredUser, includeFullPhone = false): UserRecord {
  const plainPhone = decryptField(u.phone_encrypted);
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    phone: includeFullPhone ? plainPhone : maskPhone(plainPhone),
    masked_phone: maskPhone(plainPhone),
    email: u.email,
    role: u.role,
    admin_sub_role: u.admin_sub_role,
    phone_verified: u.phone_verified,
    is_blocked: u.is_blocked,
    avatar_url: u.avatar_url,
    wallet_balance: u.wallet_balance,
    referral_code: u.referral_code,
    emergency_contact: u.emergency_contact,
    saved_places: u.saved_places || [],
    created_at: u.created_at,
  };
}

function sanitizeDriver(d: StoredDriver, includeDocuments = false): DriverRecord {
  const plainPhone = decryptField(d.phone_encrypted);
  const linkedUser = db.users.find((u) => u.id === d.user_id);
  const activeTrip = getActiveDriverTrip(d.id);
  const isBusy = Boolean(d.is_online && activeTrip);
  const availabilityStatus: DriverRecord['availability_status'] = !d.is_online
    ? 'offline'
    : activeTrip
    ? 'busy'
    : 'available';
  const base: DriverRecord = {
    id: d.id,
    user_id: d.user_id,
    name: d.name,
    username: d.username || linkedUser?.username,
    phone: maskPhone(plainPhone),
    masked_phone: maskPhone(plainPhone),
    avatar_url: d.avatar_url,
    operator_type: normalizeOperatorType(d.operator_type),
    vehicle_type: d.vehicle_type,
    vehicle_class: normalizeVehicleClass(d.vehicle_class),
    vehicle_plate: d.vehicle_plate,
    license_expiry: d.license_expiry,
    insurance_expiry: d.insurance_expiry,
    photo_verified: d.photo_verified,
    status: d.status,
    level: computeDriverLevel(d),
    auto_accept: d.auto_accept,
    max_distance_km: d.max_distance_km,
    is_online: d.is_online,
    is_busy: isBusy,
    availability_status: availabilityStatus,
    active_trip_status: activeTrip?.status || null,
    flagged_for_review: d.flagged_for_review,
    lat: d.lat,
    lng: d.lng,
    last_loc_ts: d.last_loc_ts || null,
    gps_stale: isDriverLocationStale(d),
    gps_age_sec: computeGpsAgeSec(d.last_loc_ts),
    socket_connected: isDriverSocketConnected(d.id),
    is_demo: false,
    rating: d.rating,
    rating_count: d.rating_count,
    total_trips: d.total_trips,
    today_earnings: d.today_earnings,
    weekly_earnings: d.weekly_earnings,
    monthly_earnings: d.monthly_earnings,
    wallet_balance: d.wallet_balance,
  };
  if (includeDocuments) {
    base.license_number = decryptField(d.license_number_encrypted);
    base.license_doc_name = d.license_doc_name;
    base.vehicle_doc_name = d.vehicle_doc_name;
  }
  return base;
}

function sanitizeTripForRole(trip: TripRecord, role: UserRole): TripRecord {
  // Never expose start_pin to drivers; only rider and admin see the 4-digit start PIN!
  if (role === 'driver') {
    const { start_pin: _pin, ...withoutPin } = trip;
    return withoutPin;
  }
  return trip;
}

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) return fwd.split(',')[0].trim();
  return req.ip || '127.0.0.1';
}

function logAudit(req: AuthedRequest, action: string, targetId: string, details: string): void {
  const prevEntry = db.audit_logs.find((a) => Boolean(a.entry_hash));
  const prevHash = prevEntry?.entry_hash || 'GENESIS';
  const entry: AuditLogRecord = {
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    actor_id: req.session?.sub || 'unknown',
    actor_name: req.session?.name || 'Admin',
    actor_role: req.session?.adminSubRole || req.session?.role || 'admin',
    action,
    target_id: targetId,
    details: redactSensitiveString(details).slice(0, 260),
    ip: getClientIp(req),
    prev_hash: prevHash,
    created_at: new Date().toISOString(),
  };
  entry.entry_hash = computeAuditHash(prevHash, entry);
  db.audit_logs.unshift(entry);
  if (db.audit_logs.length > 300) db.audit_logs.length = 300;
}

function recordErrorLog(route: string, message: string, level: 'error' | 'warn' = 'error'): void {
  db.error_logs.unshift({
    id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    level,
    route,
    message: redactSensitiveString(message).slice(0, 300),
    created_at: new Date().toISOString(),
  });
  if (db.error_logs.length > 80) db.error_logs.length = 80;
}

export async function createJoyRideServer(options?: {
  mountFrontend?: boolean;
  startBackgroundTimers?: boolean;
}) {
  const mountFrontend = options?.mountFrontend ?? true;
  const startBackgroundTimers = options?.startBackgroundTimers ?? true;
  const envStatus = validateProductionEnvironment();
  db = await initDatabaseStorage();
  if (mountFrontend) {
    console.log(
      `[JoyRide Startup] Storage=${getStorageMode()} Firebase=${envStatus.firebase_configured ? envStatus.firebase_project_id : 'missing'} Webhooks=${envStatus.payment_webhooks_configured} SMS=${envStatus.sms_gateway_configured}`
    );
  }
  const activeTimers: NodeJS.Timeout[] = [];
  const app = express();
  const httpServer = http.createServer(app);

  const isProdRuntime = process.env.NODE_ENV === 'production' || isStrictProductionMode();
  // Build strict CORS allowlist (APP_URL + ALLOWED_ORIGINS; localhost only outside production)
  const envOrigins = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const allowedOriginSet = new Set<string>([
    ...envOrigins,
    ...(process.env.APP_URL ? [process.env.APP_URL.trim()] : []),
    ...(!isProdRuntime ? ['http://localhost:3000', 'http://127.0.0.1:3000'] : []),
  ]);

  const isOriginAllowed = (origin: string | undefined, hostHeader?: string): boolean =>
    isOriginAllowedByPolicy({
      origin,
      allowedOrigins: allowedOriginSet,
      hostHeader,
      strictProduction: isStrictProductionMode(),
    });

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (isOriginAllowed(origin)) return callback(null, true);
        return callback(new Error('CORS origin denied'));
      },
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    },
    allowRequest: (req, callback) => {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isOriginAllowed(origin, req.headers.host)) {
        return callback('CORS origin denied', false);
      }
      return callback(null, true);
    },
  });

  io.engine.on('connection_error', (err) => {
    safeLogWarn('socket:engine', `${err.code || 'ERR'}: ${err.message || 'Socket.io connection error'}`);
  });

  app.set('trust proxy', 1);

  // Enforce HTTPS behind TLS-terminating proxy in strict production (keeps internal health probes working)
  if (isStrictProductionMode()) {
    app.use((req, res, next) => {
      if (req.path === '/livez' || req.path === '/readyz' || req.path === '/health' || req.path === '/api/health') {
        return next();
      }
      const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
      if (forwardedProto === 'http') {
        if (req.method === 'GET' || req.method === 'HEAD') {
          const safeHost = String(req.headers.host || '').replace(/[^a-zA-Z0-9.:-]/g, '');
          if (safeHost) {
            return res.redirect(301, `https://${safeHost}${req.originalUrl}`);
          }
        }
        return res.status(426).json({ error: 'HTTPS is required in production.' });
      }
      return next();
    });
  }

  // Enterprise Security Headers + Content Security Policy (Leaflet/OSM/Esri/Mapbox + OSRM + Socket.io + Firebase Auth safe)
  const customMapTileOrigins: string[] = [];
  for (const rawTpl of [process.env.VITE_MAP_TILE_URL, process.env.VITE_MAP_LABELS_URL]) {
    const clean = (rawTpl || '').trim();
    if (!clean) continue;
    try {
      const u = new URL(clean.replace(/\{[a-z]\}/gi, 'a'));
      if (u.protocol === 'https:' || (!isStrictProductionMode() && u.protocol === 'http:')) {
        customMapTileOrigins.push(u.origin);
      }
    } catch {
      // ignore malformed tile template URL
    }
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: [
            "'self'",
            "'unsafe-inline'",
            'https://apis.google.com',
            'https://www.gstatic.com',
            'https://accounts.google.com',
          ],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
          imgSrc: [
            "'self'",
            'data:',
            'blob:',
            'https://tile.openstreetmap.org',
            'https://*.tile.openstreetmap.org',
            'https://server.arcgisonline.com',
            'https://services.arcgisonline.com',
            'https://*.arcgisonline.com',
            'https://*.basemaps.cartocdn.com',
            'https://*.mapbox.com',
            'https://*.googleusercontent.com',
            ...customMapTileOrigins,
          ],
          connectSrc: [
            "'self'",
            'ws:',
            'wss:',
            'https://tile.openstreetmap.org',
            'https://*.tile.openstreetmap.org',
            'https://server.arcgisonline.com',
            'https://services.arcgisonline.com',
            'https://*.arcgisonline.com',
            'https://router.project-osrm.org',
            'https://nominatim.openstreetmap.org',
            'https://*.basemaps.cartocdn.com',
            'https://api.mapbox.com',
            'https://events.mapbox.com',
            'https://*.tiles.mapbox.com',
            'https://*.mapbox.com',
            'https://*.googleapis.com',
            'https://*.firebaseio.com',
            'https://*.firebaseapp.com',
            'https://firestore.googleapis.com',
            'https://identitytoolkit.googleapis.com',
            'https://securetoken.googleapis.com',
            'https://accounts.google.com',
            ...customMapTileOrigins,
          ],
          workerSrc: ["'self'", 'blob:'],
          childSrc: ["'self'", 'blob:'],
          objectSrc: ["'none'"],
          baseUri: ["'self'"],
          formAction: ["'self'"],
          frameSrc: ["'self'", 'https://*.firebaseapp.com', 'https://accounts.google.com', 'https://*.google.com'],
          frameAncestors: isStrictProductionMode() ? ["'self'", ...Array.from(allowedOriginSet)] : ['*'],
          upgradeInsecureRequests: isStrictProductionMode() ? [] : null,
        },
      },
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      crossOriginEmbedderPolicy: false,
      frameguard: false,
    })
  );

  // Strict CORS middleware for our 3 app origins
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!isOriginAllowed(origin, req.headers.host)) {
        return res.status(403).json({ error: 'Origin not allowed.' });
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type,Authorization,Idempotency-Key,X-JoyRide-Signature,X-JoyRide-Timestamp,X-Webhook-Timestamp,X-Bootstrap-Token'
      );
      if (req.method === 'OPTIONS') return res.sendStatus(204);
    }
    return next();
  });

  app.use(
    express.json({
      limit: '512kb',
      verify: (req, _res, buf) => {
        (req as AuthedRequest).rawBody = buf.toString('utf8');
      },
    })
  );

  // Defense-in-depth input guard (paired with Zod strict schemas & safe React text bindings)
  app.use('/api', (req, res, next) => {
    if (containsMaliciousInput(req.body) || containsMaliciousInput(req.query)) {
      recordErrorLog(req.path, `Blocked suspicious input payload from ${getClientIp(req)}`, 'warn');
      return res.status(400).json({ error: 'Invalid input characters detected.' });
    }
    return next();
  });

  // Rate limiters: 100 req / 15 min per IP on general API mutations, plus dedicated endpoint limiters
  const apiRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 100,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) =>
      req.path === '/drivers/location' ||
      req.path === '/webhooks/payment' ||
      (req.method === 'GET' &&
        (req.path.startsWith('/health') ||
          req.path.startsWith('/live/') ||
          req.path.startsWith('/sync/') ||
          req.path.startsWith('/routes/'))),
    message: { error: 'Too many requests. Please wait a few minutes and try again.' },
  });

  const loginRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 5,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many login attempts. Please wait 1 minute before retrying.' },
  });

  const otpVerifyLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many verification code attempts. Please wait a few minutes.' },
  });

  const refreshRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many session refresh requests. Please retry shortly.' },
  });

  const webhookRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many webhook requests.' },
  });

  const sosRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many emergency alerts submitted in the last minute.' },
  });

  const locationRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'GPS update rate exceeded. Slow down location polling.' },
  });

  const registerRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many driver registration attempts. Please wait a few minutes and try again.' },
  });

  app.use('/api', apiRateLimiter);

  function broadcastEvent(event: string, payload: Record<string, unknown>, summary: string) {
    const entry: SocketSyncLog = {
      id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      event,
      summary,
      timestamp: new Date().toISOString(),
      payload,
    };
    db.sync_logs.unshift(entry);
    if (db.sync_logs.length > 60) db.sync_logs.length = 60;
    console.log(`[Socket.io] ${event} -> ${summary}`);

    // Admin-only audit/dispatch event log
    io.to('role:admin').emit('sync:log', entry);

    const adminOnlyEvents = new Set([
      'fraud:alert',
      'sos:alert',
      'sos:escalated',
      'sms:provider_alert',
      'driver:registered',
      'ticket:created',
      'payout:requested',
      'system:emergency_shutdown',
    ]);
    if (adminOnlyEvents.has(event)) {
      io.to('role:admin').emit(event, payload);
      return;
    }

    if (event === 'ticket:updated') {
      const ticket = payload.ticket as ComplaintRecord | undefined;
      let emitter = io.to('role:admin');
      if (ticket?.reporter_id) {
        emitter = emitter.to(`user:${ticket.reporter_id}`);
      }
      emitter.emit(event, payload);
      return;
    }

    if (event === 'trip:offer') {
      const targetDriverId = String(payload.driver_id || '');
      let emitter = io.to('role:admin');
      if (targetDriverId) emitter = emitter.to(`driver:${targetDriverId}`);
      emitter.emit(event, payload);
      return;
    }

    if (event === 'trip:requested' || event === 'payout:updated') {
      io.to('role:admin').to('role:driver').emit(event, payload);
      return;
    }

    if (event === 'trip:accepted' || event === 'trip:status_changed' || event === 'trip:meter_update' || event === 'trip:receipt_generated') {
      const trip = payload.trip as TripRecord | undefined;
      let emitter = io.to('role:admin');
      if (trip?.driver_id) {
        emitter = emitter.to(`driver:${trip.driver_id}`);
      } else {
        emitter = emitter.to('role:driver');
      }
      if (trip?.rider_id) {
        emitter = emitter.to(`user:${trip.rider_id}`);
      }
      emitter.emit(event, payload);
      return;
    }

    if (event === 'driver:location_update') {
      const drvId = String(payload.driver_id || '');
      const activeTrip = db.trips.find(
        (t) => t.driver_id === drvId && ['accepted', 'arrived', 'started'].includes(t.status)
      );
      // Exact telemetry strictly for Admin + owning driver + active trip rider
      let exactEmitter = io.to('role:admin');
      if (drvId) exactEmitter = exactEmitter.to(`driver:${drvId}`);
      if (activeTrip?.rider_id) {
        exactEmitter = exactEmitter.to(`user:${activeTrip.rider_id}`);
      }
      exactEmitter.emit(event, payload);

      // Idle online drivers share ONLY coarsened (~110m) pins with searching riders (no exact private GPS)
      if (!activeTrip && payload.is_online && typeof payload.lat === 'number' && typeof payload.lng === 'number') {
        const coarse = coarsenLocationForPublicSearch(payload.lat, payload.lng);
        io.to('role:rider').emit(event, {
          driver_id: drvId,
          lat: coarse.lat,
          lng: coarse.lng,
          is_online: true,
          is_busy: false,
          availability_status: 'available',
          gps_stale: Boolean(payload.gps_stale),
          is_demo: false,
        });
      }
      return;
    }

    if (event === 'trip:message') {
      const msg = payload.message as TripMessage | undefined;
      const trip = msg ? db.trips.find((t) => t.id === msg.trip_id) : undefined;
      let emitter = io.to('role:admin');
      if (trip?.rider_id) emitter = emitter.to(`user:${trip.rider_id}`);
      if (trip?.driver_id) {
        const drv = db.drivers.find((d) => d.id === trip.driver_id);
        if (drv) emitter = emitter.to(`user:${drv.user_id}`);
      }
      emitter.emit(event, payload);
      return;
    }

    if (event === 'notification:push') {
      const notif = payload.notification as PushNotificationRecord | undefined;
      if (notif?.audience === 'riders') {
        io.to('role:rider').to('role:admin').emit(event, payload);
      } else if (notif?.audience === 'drivers') {
        io.to('role:driver').to('role:admin').emit(event, payload);
      } else {
        io.to('role:rider').to('role:driver').to('role:admin').emit(event, payload);
      }
      return;
    }

    // Shared map/pricing updates (driver:online_status, pricing:updated, trip:rated)
    io.to('role:rider').to('role:driver').to('role:admin').emit(event, payload);
  }

  function createFraudAlert(alert: Omit<FraudAlertRecord, 'id' | 'status' | 'created_at'>) {
    const rec: FraudAlertRecord = {
      ...alert,
      id: `frd_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      status: 'open',
      created_at: new Date().toISOString(),
    };
    db.fraud_alerts.unshift(rec);
    if (db.fraud_alerts.length > 100) db.fraud_alerts.length = 100;
    broadcastEvent('fraud:alert', { alert: rec }, `Fraud Alert [${rec.type}]: ${rec.summary}`);
    return rec;
  }

  function requireAuth(allowedRoles?: UserRole[], allowedAdminSubRoles?: AdminSubRole[]) {
    return (req: AuthedRequest, res: Response, next: NextFunction) => {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      const payload = verifyAccessToken(token);
      if (!payload) {
        return res.status(401).json({ error: 'Session expired or unauthorized. Please sign in.' });
      }
      if (allowedRoles && !allowedRoles.includes(payload.role)) {
        return res.status(403).json({ error: 'Insufficient permissions for this action.' });
      }
      // Verify live token_version for BOTH users and admins (enforces immediate revocation!)
      if (payload.role !== 'admin') {
        const user = db.users.find((u) => u.id === payload.sub);
        if (!user || user.token_version !== payload.tv || user.is_blocked) {
          return res.status(401).json({ error: 'Session revoked or account disabled.' });
        }
      } else {
        if (payload.tv !== db.admin_token_version) {
          return res.status(401).json({ error: 'Admin session revoked. Please sign in again.' });
        }
        const namedAdmin = db.admin_accounts.find((a) => a.id === payload.sub);
        if (namedAdmin && !namedAdmin.active) {
          return res.status(403).json({ error: 'This administrator account has been deactivated.' });
        }
        const effectiveSubRole = namedAdmin ? namedAdmin.sub_role : payload.adminSubRole || 'super_admin';
        payload.adminSubRole = effectiveSubRole;
        if (allowedAdminSubRoles && !isAdminSubRoleAllowed(effectiveSubRole, allowedAdminSubRoles)) {
          return res.status(403).json({
            error:
              allowedAdminSubRoles.length === 1 && allowedAdminSubRoles[0] === 'super_admin'
                ? 'Operations Manager permission required for this action.'
                : `Admin role "${effectiveSubRole}" does not have permission for this action.`,
          });
        }
      }
      req.session = payload;
      return next();
    };
  }

  // =========================================================
  // SOCKET.IO ENGINE (Role-verified rooms + live revocation enforcement)
  // =========================================================
  const isSocketSessionActive = (session: AccessTokenPayload | null): boolean => {
    if (!session) return false;
    if (session.role === 'admin') {
      if (session.tv !== db.admin_token_version) return false;
      const namedAdmin = db.admin_accounts.find((a) => a.id === session.sub);
      return !namedAdmin || namedAdmin.active;
    }
    const u = db.users.find((usr) => usr.id === session.sub);
    return Boolean(u && !u.is_blocked && u.token_version === session.tv);
  };

  const disconnectRevokedSockets = (predicate?: (session: AccessTokenPayload) => boolean): void => {
    for (const socket of io.sockets.sockets.values()) {
      const sess = socket.data?.session as AccessTokenPayload | undefined;
      if (!sess) continue;
      if (predicate) {
        if (predicate(sess)) {
          socket.disconnect(true);
        }
        continue;
      }
      const rawTok = String(socket.data?.authToken || '');
      const fresh = rawTok ? verifyAccessToken(rawTok) : null;
      if (!isSocketSessionActive(fresh)) {
        socket.disconnect(true);
      }
    }
  };

  // Periodically prune sockets whose JWT expired or whose session/account was revoked
  if (startBackgroundTimers) {
    const pruneTimer = setInterval(() => disconnectRevokedSockets(), 30_000);
    pruneTimer.unref();
    activeTimers.push(pruneTimer);
  }

  // Socket.io handshake authentication middleware (rejects invalid/expired/revoked tokens;
  // in production, unauthenticated sockets are rejected outright)
  io.use((socket, next) => {
    const authToken = String(socket.handshake.auth?.token || '').trim();
    if (!authToken) {
      if (process.env.NODE_ENV === 'production') {
        return next(new Error('Unauthorized: authentication token required.'));
      }
      // Dev-only isolated guest channel (strictly no access to protected driver/rider/admin rooms)
      socket.data.session = null;
      socket.data.authToken = '';
      return next();
    }
    const verified = verifyAccessToken(authToken);
    if (!verified || !isSocketSessionActive(verified)) {
      return next(new Error('Unauthorized: invalid, expired, or revoked token.'));
    }
    socket.data.session = verified;
    socket.data.authToken = authToken;
    return next();
  });

  io.on('connection', (socket) => {
    const verified = (socket.data.session as AccessTokenPayload | null) || null;
    const authToken = String(socket.data.authToken || '');

    if (verified) {
      socket.join(`role:${verified.role}`);
      socket.join(`user:${verified.sub}`);
      if (verified.role === 'driver' && verified.driverId) {
        socket.join(`driver:${verified.driverId}`);
        let sockSet = connectedDriverSockets.get(verified.driverId);
        if (!sockSet) {
          sockSet = new Set();
          connectedDriverSockets.set(verified.driverId, sockSet);
        }
        const wasDisconnected = sockSet.size === 0;
        sockSet.add(socket.id);
        staleNotifiedDrivers.delete(verified.driverId);

        if (wasDisconnected) {
          const drv = db.drivers.find((d) => d.id === verified.driverId);
          if (drv) {
            io.to('role:admin').emit('driver:presence', {
              driver_id: drv.id,
              socket_connected: true,
              is_online: drv.is_online,
              gps_stale: isDriverLocationStale(drv),
              gps_age_sec: computeGpsAgeSec(drv.last_loc_ts),
              timestamp: new Date().toISOString(),
            });
          }
        }
      }
      socket.emit('connection:ack', {
        authenticated: true,
        role: verified.role,
        server_time: new Date().toISOString(),
      });
    } else {
      socket.join('role:guest');
      socket.emit('connection:ack', {
        authenticated: false,
        role: 'guest',
        server_time: new Date().toISOString(),
      });
    }

    // Re-verify live token & session validity on every incoming client socket event
    socket.use((_packet, next) => {
      if (!authToken) return next(new Error('Authentication required for socket events'));
      const fresh = verifyAccessToken(authToken);
      if (!isSocketSessionActive(fresh)) {
        socket.disconnect(true);
        return next(new Error('Session expired or revoked'));
      }
      socket.data.session = fresh;
      return next();
    });

    // Authorized room subscriptions (prevents cross-user / cross-driver / unauthorized trip snooping)
    socket.on('room:join', (roomName: unknown, ack?: (res: { ok: boolean; room?: string; error?: string }) => void) => {
      const check = authorizeSocketRoomJoin(
        socket.data.session as AccessTokenPayload | null,
        String(roomName || ''),
        (tripId) => db.trips.find((t) => t.id === tripId)
      );
      if (check.ok === false) {
        ack?.({ ok: false, error: check.error });
        return;
      }
      socket.join(check.room);
      ack?.({ ok: true, room: check.room });
    });

    socket.on('room:leave', (roomName: unknown) => {
      const room = String(roomName || '').trim();
      const sess = socket.data.session as AccessTokenPayload | null;
      if (!room || !sess) return;
      // Do not allow leaving identity rooms accidentally
      if (room === `role:${sess.role}` || room === `user:${sess.sub}`) return;
      socket.leave(room);
    });

    socket.on('disconnect', () => {
      if (verified?.role === 'driver' && verified.driverId) {
        const sockSet = connectedDriverSockets.get(verified.driverId);
        if (sockSet) {
          sockSet.delete(socket.id);
          if (sockSet.size === 0) {
            connectedDriverSockets.delete(verified.driverId);
            const drv = db.drivers.find((d) => d.id === verified.driverId);
            if (drv) {
              io.to('role:admin').emit('driver:presence', {
                driver_id: drv.id,
                socket_connected: false,
                is_online: drv.is_online,
                gps_stale: isDriverLocationStale(drv),
                gps_age_sec: computeGpsAgeSec(drv.last_loc_ts),
                timestamp: new Date().toISOString(),
              });
            }
          }
        }
      }
    });
  });

  // =========================================================
  // HEALTH, HEATMAP & SYNC INSPECTOR
  // =========================================================
  const healthHandler = async (_req: Request, res: Response) => {
    const pgHealth = await checkPostgresHealth();
    const smsSummary = getSmsGatewayConfigSummary();
    const readiness = getProductionReadinessAsync ? await getProductionReadinessAsync() : null;
    const isDegraded = pgHealth.configured && !pgHealth.connected;

    res.status(isDegraded ? 503 : 200).json({
      status: isDegraded ? 'degraded' : 'ok',
      service: 'JoyRide PNG Enterprise Backend',
      city: 'Port Moresby, PNG',
      currency: 'PGK',
      storage_mode: getStorageMode(),
      database: {
        configured: pgHealth.configured,
        connected: pgHealth.configured ? pgHealth.connected : true,
        latency_ms: pgHealth.latency_ms ?? null,
        pool: getPgPoolStats(),
      },
      cache: {
        hit_rate_pct: cache.getHitRate(),
        hits: cache.hits,
        misses: cache.misses,
      },
      gateways: {
        sms: smsSummary,
        payment_webhooks_configured: Boolean(
          process.env.PAYMENT_WEBHOOK_SECRET?.trim() ||
            process.env.STRIPE_WEBHOOK_SECRET?.trim() ||
            process.env.CELLMONI_WEBHOOK_SECRET?.trim() ||
            process.env.KUNDUPEI_WEBHOOK_SECRET?.trim()
        ),
        firebase_configured: envStatus.firebase_configured,
      },
      readiness_score: readiness ? `${readiness.ready_count}/${readiness.total_count}` : null,
      cache_hit_rate_pct: cache.getHitRate(),
      surge_multiplier: computeEffectiveSurge(db),
      last_backup_at: db.last_backup_at || null,
      timestamp: new Date().toISOString(),
    });
  };
  app.get('/livez', (_req, res) => {
    res.status(200).json({ status: 'alive', uptime_sec: Math.round(process.uptime()), timestamp: new Date().toISOString() });
  });
  app.get('/readyz', async (_req, res) => {
    const pgHealth = await checkPostgresHealth();
    const strictProd = isStrictProductionMode();
    const dbReady = strictProd ? pgHealth.configured && pgHealth.connected : !pgHealth.configured || pgHealth.connected;
    res.status(dbReady ? 200 : 503).json({
      status: dbReady ? 'ready' : 'not_ready',
      storage_mode: getStorageMode(),
      database_connected: pgHealth.configured ? pgHealth.connected : !strictProd,
      timestamp: new Date().toISOString(),
    });
  });
  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);

  app.get('/api/sync/logs', requireAuth(['admin']), (_req, res) => {
    res.json({ logs: db.sync_logs.slice(0, 40) });
  });

  app.get('/api/heatmap', (_req, res) => {
    res.json({
      zones: db.pricing.zones,
      surge_multiplier: computeEffectiveSurge(db),
    });
  });

  app.get('/api/trips/share/:shareCode', (req, res) => {
    const code = String(req.params.shareCode || '').toUpperCase();
    const trip = db.trips.find((t) => t.share_code === code);
    if (!trip) return res.status(404).json({ error: 'Shared trip link not found.' });
    const driver = trip.driver_id ? db.drivers.find((d) => d.id === trip.driver_id) : null;
    res.json({
      share_code: trip.share_code,
      status: trip.status,
      pickup_address: trip.pickup_address,
      dropoff_address: trip.dropoff_address,
      vehicle_plate: trip.vehicle_plate,
      driver_name: trip.driver_name,
      driver_lat: driver?.lat ?? trip.pickup_lat,
      driver_lng: driver?.lng ?? trip.pickup_lng,
      updated_at: trip.updated_at,
    });
  });

  // =========================================================
  // AUTH SECURITY ROUTES (JWT 15m/7d Rotation + Reuse Detection, bcrypt-12, OTP Abuse Guard, Admin MFA)
  // =========================================================
  function issueTokenPair(user: StoredUser, driverId?: string) {
    const sid = `ses_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const jti = `rt_${Date.now().toString(36)}_${crypto.randomBytes(8).toString('hex')}`;
    const access_token = signAccessToken({
      sub: user.id,
      role: user.role,
      adminSubRole: user.admin_sub_role,
      name: user.name,
      driverId,
      tv: user.token_version,
      sid,
    });
    const refresh_token = signRefreshToken({
      sub: user.id,
      tv: user.token_version,
      sid,
      jti,
      typ: 'refresh',
    });
    db.active_refresh_jtis[jti] = {
      user_id: user.id,
      expires_at: Date.now() + 7 * 24 * 60 * 60 * 1000,
    };
    saveDatabase(db);
    return { access_token, refresh_token, token: access_token };
  }

  app.post('/api/auth/otp/send', async (req, res) => {
    const parsed = otpSendSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid PNG phone required.' });
    }
    const { normalized, valid } = normalizePngPhone(parsed.data.phone);
    if (!valid) {
      return res.status(400).json({
        error: 'Enter a valid PNG mobile number (+675 7xxx Digicel/Telikom or +675 8xxx Vodafone).',
      });
    }
    const phoneHash = hashLookupKey(normalized);
    const rateCheck = checkOtpRateLimits({
      phoneHash,
      ip: getClientIp(req),
      deviceId: parsed.data.device_id,
    });
    if (!rateCheck.allowed) {
      createFraudAlert({
        type: 'sms_abuse',
        severity: 'medium',
        summary: `OTP rate limit triggered from IP ${getClientIp(req)} (${maskPhone(normalized)})`,
      });
      saveDatabase(db);
      return res.status(429).json({ error: rateCheck.reason, retry_after_sec: rateCheck.retry_after_sec });
    }

    const code = String(crypto.randomInt(100000, 999999));
    const codeHash = hashPasswordBcrypt(code);

    db.otp_challenges = db.otp_challenges.filter((c) => c.phone_hash !== phoneHash);
    db.otp_challenges.push({
      phone_hash: phoneHash,
      code_hash: codeHash,
      expires_at: Date.now() + 5 * 60 * 1000,
      attempts: 0,
      verified: false,
    });
    saveDatabase(db);

    const smsText = `JoyRide PNG OTP: ${code}. Valid for 5 mins. Do not share this code.`;
    const delivery = await dispatchPngSms({
      to: normalized,
      message: smsText,
      category: 'otp',
      preferredCarrier: parsed.data.carrier || 'auto',
    });

    if (delivery.blocked_by_limit) {
      recordErrorLog('/api/auth/otp/send', 'Daily SMS spending limit reached', 'warn');
      saveDatabase(db);
      return res.status(429).json({ error: 'Daily SMS quota reached. Please try again later.' });
    }

    if (delivery.all_providers_failed) {
      recordErrorLog('/api/auth/otp/send', `All SMS gateways failed for ${delivery.carrier_label}`, 'error');
      broadcastEvent(
        'sms:provider_alert',
        { carrier: delivery.carrier, carrier_label: delivery.carrier_label },
        `CRITICAL: All PNG SMS gateways failed for ${delivery.carrier_label}`
      );
      saveDatabase(db);
      return res.status(503).json({ error: 'SMS delivery is temporarily unavailable. Please retry shortly.' });
    }

    // Never return raw OTP in REST response and NEVER emit preview hints in production or to guests.
    if (process.env.NODE_ENV !== 'production' && !isStrictProductionMode() && delivery.mode === 'preview_relay') {
      io.to('role:admin').emit('sms:preview', {
        to: delivery.to_masked,
        carrier: delivery.carrier,
        carrier_label: delivery.carrier_label,
        message: 'OTP preview dispatched (code hidden in broadcast)',
        sent_at: new Date().toISOString(),
      });
    }
    return res.json({
      sent: true,
      carrier: delivery.carrier,
      carrier_label: delivery.carrier_label,
      delivery_mode: delivery.mode,
      expires_in_sec: 300,
      max_attempts: 3,
    });
  });

  app.post('/api/auth/otp/verify', otpVerifyLimiter, (req, res) => {
    const parsed = otpVerifySchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid OTP format.' });
    }
    const { normalized } = normalizePngPhone(parsed.data.phone);
    const phoneHash = hashLookupKey(normalized);
    const replayKey = hashLookupKey(`${phoneHash}:${parsed.data.code}`);
    if (db.consumed_otp_hashes[replayKey]) {
      return res.status(400).json({ error: 'This OTP code has already been used. Request a new code.' });
    }
    const challenge = db.otp_challenges.find((c) => c.phone_hash === phoneHash);
    if (!challenge) {
      return res.status(400).json({ error: 'Invalid or expired OTP. Please request a new code.' });
    }
    if (Date.now() > challenge.expires_at) {
      db.otp_challenges = db.otp_challenges.filter((c) => c.phone_hash !== phoneHash);
      saveDatabase(db);
      return res.status(400).json({ error: 'OTP expired (5 min limit). Please request a new code.' });
    }
    if (challenge.attempts >= 3) {
      return res.status(429).json({ error: 'Maximum 3 OTP attempts exceeded. Request a new code.' });
    }
    challenge.attempts += 1;
    if (!verifyPasswordBcrypt(parsed.data.code, challenge.code_hash)) {
      saveDatabase(db);
      return res.status(400).json({ error: `Incorrect OTP. ${3 - challenge.attempts} attempts remaining.` });
    }
    challenge.verified = true;
    db.consumed_otp_hashes[replayKey] = Date.now();
    saveDatabase(db);
    return res.json({ verified: true });
  });

  // General Public Rider Auth — Open to ANY Google account
  app.post('/api/auth/rider/google', loginRateLimiter, async (req, res) => {
    const parsed = riderGoogleAuthSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Valid Google Sign-In token is required.' });
    }
    const verified = await verifyFirebaseIdToken(parsed.data.firebase_id_token);
    if (!verified || !verified.sub) {
      return res.status(401).json({ error: 'Unable to verify Google Sign-In session. Please try again.' });
    }
    const email = (verified.email || `${verified.sub}@google-user.local`).trim().toLowerCase();
    const placeholderPhone = `gmail:${verified.sub}`;

    let rider = db.users.find(
      (u) =>
        u.email.toLowerCase() === email ||
        u.phone_hash === hashLookupKey(placeholderPhone)
    );
    if (rider && rider.role !== 'rider') {
      return res.status(403).json({
        error: 'This email is already registered to a Driver account. Use a separate Google account for Rider access.',
      });
    }
    if (rider && rider.is_blocked) {
      return res.status(403).json({ error: 'This rider account has been suspended by JoyRide PNG Admin.' });
    }

    if (!rider) {
      const userId = `usr_gmail_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const displayName = (verified.name || email.split('@')[0] || 'JoyRide Passenger').slice(0, 80);
      const firstWord = displayName.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 6) || 'POM';
      const referralCode = `JOY-${firstWord}${crypto.randomInt(10, 99)}`;

      let startingWallet = 0;
      const refInput = parsed.data.referral_code?.trim().toUpperCase();
      if (refInput) {
        const referrer = db.users.find((u) => u.referral_code === refInput && u.role === 'rider');
        if (referrer) {
          startingWallet = 5.0;
          referrer.wallet_balance = round2(referrer.wallet_balance + 5.0);
          db.wallet_transactions.unshift(
            {
              id: `wtx_${Date.now()}_r1`,
              user_id: referrer.id,
              type: 'referral_bonus',
              amount: 5.0,
              description: `Referral credit: ${displayName} joined JoyRide PNG`,
              created_at: new Date().toISOString(),
            },
            {
              id: `wtx_${Date.now()}_r2`,
              user_id: userId,
              type: 'referral_bonus',
              amount: 5.0,
              description: `Welcome referral credit (${refInput})`,
              created_at: new Date().toISOString(),
            }
          );
          recordBalancedLedgerTx({
            reference_type: 'referral_bonus',
            reference_id: userId,
            legs: [
              { account: 'promo_referral_expense', direction: 'debit', amount_pgk: 10.0, description: `Referral bonus (${refInput})` },
              { account: 'customer_wallet', direction: 'credit', amount_pgk: 5.0, description: `Referrer credit · ${referrer.id}` },
              { account: 'customer_wallet', direction: 'credit', amount_pgk: 5.0, description: `New rider welcome credit · ${userId}` },
            ],
          });
        }
      }

      rider = {
        id: userId,
        name: displayName,
        phone_encrypted: encryptField('Not linked'),
        phone_hash: hashLookupKey(placeholderPhone),
        email,
        role: 'rider',
        phone_verified: true,
        is_blocked: false,
        avatar_url: verified.picture,
        wallet_balance: startingWallet,
        referral_code: referralCode,
        emergency_contact: '+675 320 0000',
        saved_places: [],
        device_id: parsed.data.device_id,
        cancel_count: 0,
        failed_login_attempts: 0,
        locked_until: null,
        token_version: 1,
        password_hash: hashPasswordBcrypt(crypto.randomBytes(24).toString('hex')),
        created_at: new Date().toISOString(),
      };
      db.users.push(rider);
    } else {
      if (verified.name && rider.name !== verified.name) rider.name = verified.name;
      if (verified.picture) rider.avatar_url = verified.picture;
      if (parsed.data.device_id) rider.device_id = parsed.data.device_id;
    }

    saveDatabase(db);
    const tokens = issueTokenPair(rider);
    return res.json({
      ...tokens,
      user: sanitizeUser(rider, true),
      driver: null,
    });
  });

  function applyRiderReferralBonus(
    rider: StoredUser,
    rawCode: string
  ): { ok: true; message: string; bonus_pgk: number } | { ok: false; status: number; error: string } {
    const code = rawCode.trim().toUpperCase();
    if (code.length < 3 || code.length > 32) {
      return { ok: false, status: 400, error: 'Enter a valid referral code (e.g. JOY-POM12).' };
    }
    const alreadyClaimed = db.wallet_transactions.some(
      (tx) =>
        tx.user_id === rider.id &&
        tx.type === 'referral_bonus' &&
        tx.description.startsWith('Welcome referral credit')
    );
    if (alreadyClaimed) {
      return { ok: false, status: 409, error: 'A referral credit has already been applied to this session.' };
    }
    if (rider.referral_code && rider.referral_code.toUpperCase() === code) {
      return { ok: false, status: 400, error: 'You cannot apply your own referral code.' };
    }
    const referrer = db.users.find(
      (u) => u.referral_code?.toUpperCase() === code && u.role === 'rider' && u.id !== rider.id
    );
    if (!referrer) {
      return { ok: false, status: 404, error: 'Referral code not found. Check the code and try again.' };
    }

    const bonus = 5.0;
    const nowIso = new Date().toISOString();
    referrer.wallet_balance = round2((referrer.wallet_balance || 0) + bonus);
    rider.wallet_balance = round2((rider.wallet_balance || 0) + bonus);

    db.wallet_transactions.unshift(
      {
        id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}_r1`,
        user_id: referrer.id,
        type: 'referral_bonus',
        amount: bonus,
        description: `Referral credit: ${rider.name} joined JoyRide PNG`,
        created_at: nowIso,
      },
      {
        id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}_r2`,
        user_id: rider.id,
        type: 'referral_bonus',
        amount: bonus,
        description: `Welcome referral credit (${code})`,
        created_at: nowIso,
      }
    );

    recordBalancedLedgerTx({
      reference_type: 'referral_bonus',
      reference_id: rider.id,
      legs: [
        { account: 'promo_referral_expense', direction: 'debit', amount_pgk: bonus * 2, description: `Referral bonus (${code})` },
        { account: 'customer_wallet', direction: 'credit', amount_pgk: bonus, description: `Referrer credit · ${referrer.id}` },
        { account: 'customer_wallet', direction: 'credit', amount_pgk: bonus, description: `Guest rider welcome credit · ${rider.id}` },
      ],
    });

    broadcastEvent(
      'wallet:updated',
      { user_id: referrer.id, wallet_balance: referrer.wallet_balance },
      `Referral bonus +K ${bonus.toFixed(2)} credited to ${referrer.name}`
    );
    broadcastEvent(
      'wallet:updated',
      { user_id: rider.id, wallet_balance: rider.wallet_balance },
      `Welcome referral credit +K ${bonus.toFixed(2)} applied`
    );

    return {
      ok: true,
      bonus_pgk: bonus,
      message: `Referral code ${code} applied! K ${bonus.toFixed(2)} added to your wallet.`,
    };
  }

  // Frictionless Guest Rider Session — No Google Sign-In or account required
  app.post('/api/auth/rider/guest', loginRateLimiter, (req, res) => {
    const rawGuestId = typeof req.body?.guest_id === 'string' ? req.body.guest_id.trim() : '';
    const guestId = /^[a-zA-Z0-9_-]{8,64}$/.test(rawGuestId)
      ? rawGuestId
      : `gst_${crypto.randomBytes(8).toString('hex')}`;
    const rawDeviceId = typeof req.body?.device_id === 'string' ? req.body.device_id.trim().slice(0, 80) : undefined;
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 60) : '';
    const rawReferral = typeof req.body?.referral_code === 'string' ? req.body.referral_code.trim() : '';

    const placeholderKey = `guest:${guestId}`;
    const guestHash = hashLookupKey(placeholderKey);
    let rider = db.users.find((u) => u.phone_hash === guestHash);

    if (rider && rider.role !== 'rider') {
      return res.status(403).json({ error: 'Invalid guest session identifier.' });
    }
    if (rider && rider.is_blocked) {
      return res.status(403).json({ error: 'This guest session has been suspended by JoyRide PNG Admin.' });
    }

    if (!rider) {
      const userId = `usr_guest_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
      const suffix = guestId.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() || crypto.randomInt(1000, 9999).toString();
      const displayName = rawName || `Guest ${suffix}`;
      const referralCode = `JOY-G${suffix}${crypto.randomInt(10, 99)}`;

      rider = {
        id: userId,
        name: displayName,
        phone_encrypted: encryptField('Guest session'),
        phone_hash: guestHash,
        email: `${guestId}@guest.joyridepng.local`,
        role: 'rider',
        phone_verified: true,
        is_blocked: false,
        wallet_balance: 0,
        referral_code: referralCode,
        emergency_contact: '+675 320 0000',
        saved_places: [],
        device_id: rawDeviceId,
        cancel_count: 0,
        failed_login_attempts: 0,
        locked_until: null,
        token_version: 1,
        password_hash: hashPasswordBcrypt(crypto.randomBytes(24).toString('hex')),
        created_at: new Date().toISOString(),
      };
      db.users.push(rider);
    } else if (rawDeviceId) {
      rider.device_id = rawDeviceId;
    }

    let referralApplied = false;
    let referralMessage: string | undefined;
    if (rawReferral) {
      const refRes = applyRiderReferralBonus(rider, rawReferral);
      if (refRes.ok) {
        referralApplied = true;
        referralMessage = refRes.message;
      } else {
        referralMessage = refRes.error;
      }
    }

    saveDatabase(db);
    const tokens = issueTokenPair(rider);
    return res.json({
      ...tokens,
      guest_id: guestId,
      user: sanitizeUser(rider, true),
      driver: null,
      referral_applied: referralApplied,
      referral_message: referralMessage,
    });
  });

  // Optional Referral Code credit (K 5.00) applied from Rider booking summary
  app.post('/api/rider/apply-referral', requireAuth(['rider']), (req: AuthedRequest, res) => {
    const rawCode = typeof req.body?.referral_code === 'string' ? req.body.referral_code.trim() : '';
    const rider = db.users.find((u) => u.id === req.session?.sub);
    if (!rider) {
      return res.status(404).json({ error: 'Rider session not found.' });
    }
    const result = applyRiderReferralBonus(rider, rawCode);
    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    saveDatabase(db);
    return res.json({
      applied: true,
      bonus_pgk: result.bonus_pgk,
      balance: rider.wallet_balance,
      message: result.message,
      user: sanitizeUser(rider, true),
    });
  });

  app.post('/api/auth/register', registerRateLimiter, (_req, res) => {
    return res.status(403).json({
      error: 'Public registration is disabled. Driver accounts must be registered by JoyRide PNG Admin, and riders can book directly as a guest on the Rider app.',
    });
  });

  app.post('/api/auth/login', loginRateLimiter, (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Username or phone number and password are required.' });
    }
    const rawIdentifier = (parsed.data.identifier || parsed.data.username || parsed.data.phone || '').trim();
    const identifierLower = rawIdentifier.toLowerCase();
    const { normalized } = normalizePngPhone(rawIdentifier);
    const lookupRaw = hashLookupKey(rawIdentifier);
    const lookupNorm = hashLookupKey(normalized);
    const user = db.users.find(
      (u) =>
        u.username?.toLowerCase() === identifierLower ||
        u.phone_hash === lookupRaw ||
        u.phone_hash === lookupNorm ||
        u.email.toLowerCase() === identifierLower
    );
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }
    if (user.locked_until && Date.now() < user.locked_until) {
      const minsLeft = Math.ceil((user.locked_until - Date.now()) / 60000);
      return res.status(423).json({
        error: `Account temporarily locked due to failed logins. Try again in ${minsLeft} minute(s).`,
      });
    }
    if (!verifyPasswordBcrypt(parsed.data.password, user.password_hash)) {
      user.failed_login_attempts += 1;
      if (user.failed_login_attempts >= 5) {
        user.locked_until = Date.now() + 15 * 60 * 1000;
        user.failed_login_attempts = 0;
        saveDatabase(db);
        return res.status(423).json({
          error: 'Account locked for 15 minutes after 5 failed login attempts.',
        });
      }
      saveDatabase(db);
      return res.status(401).json({ error: 'Invalid credentials.' });
    }
    if (user.is_blocked) {
      return res.status(403).json({ error: 'This account has been suspended by JoyRide PNG Admin.' });
    }
    if (user.role === 'rider') {
      return res.status(403).json({
        error: 'Riders must sign in using their Google account on the Rider app.',
      });
    }
    if (user.role !== 'driver') {
      return res.status(403).json({
        error: 'Only registered JoyRide PNG cab, taxi, and ride-share drivers can sign in here.',
      });
    }

    user.failed_login_attempts = 0;
    user.locked_until = null;
    if (parsed.data.device_id) user.device_id = parsed.data.device_id;
    saveDatabase(db);

    const driver = db.drivers.find((d) => d.user_id === user.id) || null;
    if (!driver) {
      return res.status(403).json({ error: 'Driver profile not found. Only drivers registered by JoyRide PNG Admin can sign in.' });
    }
    const tokens = issueTokenPair(user, driver.id);
    return res.json({
      ...tokens,
      user: sanitizeUser(user, true),
      driver: sanitizeDriver(driver),
    });
  });

  // Strict Refresh Token Rotation + Reuse Detection
  app.post('/api/auth/refresh', refreshRateLimiter, (req, res) => {
    const refreshToken = String(req.body?.refresh_token || '');
    const decoded = verifyRefreshToken(refreshToken);
    if (!decoded) return res.status(401).json({ error: 'Invalid or expired refresh token.' });

    const user = db.users.find((u) => u.id === decoded.sub);
    if (!user || user.is_blocked) {
      return res.status(401).json({ error: 'Refresh token revoked. Please sign in again.' });
    }

    // Reuse detection: if an already-rotated jti is replayed, revoke ALL sessions immediately!
    if (db.used_refresh_jtis[decoded.jti]) {
      user.token_version += 1;
      for (const [k, v] of Object.entries(db.active_refresh_jtis)) {
        if (v.user_id === user.id) delete db.active_refresh_jtis[k];
      }
      disconnectRevokedSockets((s) => s.sub === user.id);
      createFraudAlert({
        type: 'token_reuse',
        severity: 'high',
        user_id: user.id,
        summary: `Refresh token reuse detected for ${user.name} — revoked all active sessions immediately.`,
      });
      saveDatabase(db);
      return res.status(401).json({ error: 'Security alert: refresh token reuse detected. All sessions revoked.' });
    }

    if (user.token_version !== decoded.tv || !db.active_refresh_jtis[decoded.jti]) {
      return res.status(401).json({ error: 'Refresh token revoked or already rotated. Please sign in again.' });
    }

    // Prune stale refresh JTIs (> 7 days) so revocation maps stay bounded
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    for (const [k, v] of Object.entries(db.used_refresh_jtis)) {
      if (!v || v.used_at < cutoff) delete db.used_refresh_jtis[k];
    }

    // Rotate: mark old jti consumed, issue brand-new pair, and persist immediately
    delete db.active_refresh_jtis[decoded.jti];
    db.used_refresh_jtis[decoded.jti] = { user_id: user.id, used_at: Date.now() };
    const driver = db.drivers.find((d) => d.user_id === user.id);
    const tokens = issueTokenPair(user, driver?.id);
    saveDatabase(db);
    return res.json(tokens);
  });

  app.post('/api/auth/logout-all', requireAuth(['rider', 'driver', 'admin']), (req: AuthedRequest, res) => {
    if (req.session?.role === 'admin') {
      db.admin_token_version += 1;
      disconnectRevokedSockets((s) => s.role === 'admin');
      logAudit(req, 'ADMIN_LOGOUT_ALL', 'admin_sessions', 'Revoked all active Admin sessions immediately');
      saveDatabase(db);
    } else {
      const user = db.users.find((u) => u.id === req.session?.sub);
      if (user) {
        user.token_version += 1;
        for (const [k, v] of Object.entries(db.active_refresh_jtis)) {
          if (v.user_id === user.id) delete db.active_refresh_jtis[k];
        }
        disconnectRevokedSockets((s) => s.sub === user.id);
        saveDatabase(db);
      }
    }
    return res.json({ logged_out_all_devices: true });
  });

  // =========================================================
  // ADMIN AUTH (Controlled Bootstrap, Progressive Lockout, Verified Firebase Google, Multi-Admin RBAC)
  // =========================================================
  app.get('/api/auth/admin/status', (_req, res) => {
    const hasEnvPasscode = Boolean(process.env.JOYRIDE_ADMIN_PASSCODE?.trim());
    const hasEnvEmail = Boolean(
      process.env.JOYRIDE_ADMIN_EMAIL?.trim() || process.env.JOYRIDE_ADMIN_EMAILS?.trim()
    );
    const hasClaimed = Boolean(db.admin_claim_hash);
    const hasNamedAdmins = db.admin_accounts.some((a) => a.active);
    res.json({
      configured: hasEnvPasscode || hasClaimed || hasNamedAdmins,
      requires_claim: !hasEnvPasscode && !hasClaimed && !hasNamedAdmins,
      has_named_admins: hasNamedAdmins,
      has_env_email: hasEnvEmail,
      has_env_passcode: hasEnvPasscode,
      mfa_enforced: false,
      bootstrap_token_required: process.env.NODE_ENV === 'production',
    });
  });

  app.post('/api/auth/admin/claim', loginRateLimiter, (req, res) => {
    if (process.env.JOYRIDE_ADMIN_PASSCODE?.trim()) {
      return res.status(409).json({ error: 'Admin passcode is managed via server environment.' });
    }
    if (db.admin_claim_hash || db.admin_accounts.some((a) => a.sub_role === 'super_admin' && a.active)) {
      return res.status(409).json({ error: 'Initial Operations Manager already provisioned. Please sign in.' });
    }
    // In production, block public claim unless one-time JOYRIDE_BOOTSTRAP_TOKEN is verified
    if (process.env.NODE_ENV === 'production') {
      const expectedBootstrap = process.env.JOYRIDE_BOOTSTRAP_TOKEN?.trim() || '';
      const providedBootstrap = String(req.headers['x-bootstrap-token'] || req.body?.bootstrap_token || '').trim();
      if (!expectedBootstrap || !providedBootstrap) {
        return res.status(403).json({ error: 'Initial admin claim requires one-time server bootstrap token in production.' });
      }
      const a = Buffer.from(providedBootstrap);
      const b = Buffer.from(expectedBootstrap);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(403).json({ error: 'Invalid bootstrap provisioning token.' });
      }
    }

    const parsedPass = strongPasswordSchema.safeParse(req.body?.password);
    if (!parsedPass.success) {
      return res.status(400).json({ error: parsedPass.error.issues[0]?.message || 'Strong 12+ character password required.' });
    }
    db.admin_claim_hash = hashPasswordBcrypt(parsedPass.data);
    saveDatabase(db);

    const token = signAccessToken({
      sub: 'usr_admin_pom',
      role: 'admin',
      adminSubRole: 'super_admin',
      name: 'Port Moresby Operations Manager',
      tv: db.admin_token_version,
      sid: `adm_${Date.now()}`,
      mfa: true,
    });
    return res.status(201).json({
      token,
      access_token: token,
      admin_sub_role: 'super_admin',
    });
  });

  // Development-only direct Operations Hub session (strictly blocked in production)
  app.post('/api/auth/admin/dev-session', (_req, res) => {
    if (process.env.NODE_ENV === 'production' || isStrictProductionMode()) {
      return res.status(403).json({ error: 'Direct dev admin session is disabled in production.' });
    }
    const token = signAccessToken({
      sub: 'usr_admin_dev_preview',
      role: 'admin',
      adminSubRole: 'super_admin',
      name: 'Operations Manager (Dev)',
      tv: db.admin_token_version,
      sid: `adm_dev_${Date.now()}`,
      mfa: true,
    });
    return res.json({
      token,
      access_token: token,
      admin_sub_role: 'super_admin',
      name: 'Operations Manager (Dev)',
      dev_mode: true,
    });
  });

  app.post('/api/auth/admin/login', loginRateLimiter, async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const username = String(req.body?.username || '').trim().toLowerCase();
    const identifier = username || email;
    const password = String(req.body?.password || '');
    const firebaseIdToken = String(req.body?.firebase_id_token || '').trim();
    const requestedSubRole = (['super_admin', 'support', 'finance'].includes(req.body?.admin_sub_role)
      ? req.body.admin_sub_role
      : 'super_admin') as AdminSubRole;

    // 1. Verified Firebase Google Sign-In (single authoritative adminPolicy.ts check)
    if (firebaseIdToken) {
      const verified = await verifyFirebaseIdToken(firebaseIdToken);
      if (!verified || !verified.email_verified) {
        console.warn('[Admin Google Auth] Rejected token: missing/unverified Firebase ID token.');
        return res.status(401).json({ error: 'Verified Google account required.' });
      }
      const decision = evaluateGoogleAdminAuthorization(
        verified.email,
        db.admin_accounts,
        requestedSubRole
      );
      if (decision.authorized === false) {
        recordErrorLog('/api/auth/admin/login', `Unauthorized Google admin attempt from ${getClientIp(req)}`, 'warn');
        saveDatabase(db);
        return res.status(403).json({ error: decision.reason });
      }
      const token = signAccessToken({
        sub: decision.subject,
        role: 'admin',
        adminSubRole: decision.sub_role,
        name: decision.name,
        tv: db.admin_token_version,
        sid: `adm_${Date.now()}`,
        mfa: true,
      });
      return res.json({
        token,
        access_token: token,
        admin_sub_role: decision.sub_role,
        email: decision.email,
        name: decision.name,
        mfa_verified: true,
      });
    }

    // 2. Named Admin Account Sign-In (username or email, server-enforced sub_role)
    if (identifier) {
      const envEmail = process.env.JOYRIDE_ADMIN_EMAIL?.trim().toLowerCase();
      const envPasscode = process.env.JOYRIDE_ADMIN_PASSCODE?.trim();
      const adminAcc = db.admin_accounts.find(
        (a) =>
          a.active &&
          (a.email.toLowerCase() === identifier || (a.username || '').toLowerCase() === identifier)
      );

      if (envEmail && envPasscode && identifier === envEmail) {
        if (db.admin_locked_until && Date.now() < db.admin_locked_until) {
          const minsLeft = Math.ceil((db.admin_locked_until - Date.now()) / 60000);
          return res.status(423).json({ error: `Admin console locked after failed attempts. Retry in ${minsLeft} minute(s).` });
        }
        const a = Buffer.from(password);
        const b = Buffer.from(envPasscode);
        const validEnvPass = a.length === b.length && crypto.timingSafeEqual(a, b);
        if (validEnvPass) {
          db.admin_failed_attempts = 0;
          db.admin_locked_until = null;
          saveDatabase(db);
          const envSubRole = resolveEffectiveAdminSubRole({
            baseSubRole: adminAcc ? adminAcc.sub_role : 'super_admin',
            requestedSubRole,
            isNamedAccount: Boolean(adminAcc),
          });
          const token = signAccessToken({
            sub: adminAcc ? adminAcc.id : 'usr_admin_pom',
            role: 'admin',
            adminSubRole: envSubRole,
            name: adminAcc ? adminAcc.name : 'Operations Manager',
            tv: db.admin_token_version,
            sid: `adm_${Date.now()}`,
          });
          return res.json({
            token,
            access_token: token,
            admin_sub_role: envSubRole,
          });
        }
        // If env passcode didn't match, fall through to check provisioned bcrypt admin_accounts before failing!
      }

      if (!adminAcc) {
        if (envEmail && identifier === envEmail) {
          db.admin_failed_attempts += 1;
          if (db.admin_failed_attempts >= 5) {
            db.admin_locked_until = Date.now() + 15 * 60 * 1000;
            db.admin_failed_attempts = 0;
          }
          saveDatabase(db);
        }
        const hasAnyNamedAdmins = db.admin_accounts.some((a) => a.active);
        if (!hasAnyNamedAdmins) {
          return res.status(401).json({
            error: envEmail
              ? 'No matching administrator account found. Use your configured operations email, leave email/username blank with the server passcode, or sign in with Google.'
              : 'No named administrator accounts exist yet in this database. Leave email/username blank and enter the server passcode, or sign in with your authorized Google account.',
          });
        }
        return res.status(401).json({ error: 'Invalid administrator credentials.' });
      }
      if (adminAcc.locked_until && Date.now() < adminAcc.locked_until) {
        const minsLeft = Math.ceil((adminAcc.locked_until - Date.now()) / 60000);
        return res.status(423).json({ error: `Admin account locked. Retry in ${minsLeft} minute(s).` });
      }
      if (!verifyPasswordBcrypt(password, adminAcc.password_hash)) {
        adminAcc.failed_login_attempts += 1;
        if (adminAcc.failed_login_attempts >= 5) {
          adminAcc.locked_until = Date.now() + 15 * 60 * 1000;
          adminAcc.failed_login_attempts = 0;
        }
        saveDatabase(db);
        return res.status(401).json({ error: 'Invalid administrator credentials.' });
      }
      adminAcc.failed_login_attempts = 0;
      adminAcc.locked_until = null;
      db.admin_failed_attempts = 0;
      db.admin_locked_until = null;
      saveDatabase(db);

      const token = signAccessToken({
        sub: adminAcc.id,
        role: 'admin',
        adminSubRole: adminAcc.sub_role,
        name: adminAcc.name,
        tv: db.admin_token_version,
        sid: `adm_${Date.now()}`,
      });
      return res.json({
        token,
        access_token: token,
        admin_sub_role: adminAcc.sub_role,
      });
    }

    // 3. Master Admin Passcode / Claimed Password Login (progressive lockout)
    if (db.admin_locked_until && Date.now() < db.admin_locked_until) {
      const minsLeft = Math.ceil((db.admin_locked_until - Date.now()) / 60000);
      return res.status(423).json({ error: `Admin console locked after failed attempts. Retry in ${minsLeft} minute(s).` });
    }

    const envPasscode = process.env.JOYRIDE_ADMIN_PASSCODE?.trim();
    const superAdmins = db.admin_accounts.filter((a) => a.active && a.sub_role === 'super_admin');
    if (!envPasscode && !db.admin_claim_hash && superAdmins.length === 0) {
      return res.status(400).json({ error: 'Admin password not yet set. Claim access first.' });
    }

    let validPass = false;
    if (envPasscode) {
      const a = Buffer.from(password);
      const b = Buffer.from(envPasscode);
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) validPass = true;
    }
    if (!validPass && db.admin_claim_hash && verifyPasswordBcrypt(password, db.admin_claim_hash)) {
      validPass = true;
    }
    if (!validPass && superAdmins.some((a) => verifyPasswordBcrypt(password, a.password_hash))) {
      validPass = true;
    }

    if (!validPass) {
      db.admin_failed_attempts += 1;
      if (db.admin_failed_attempts >= 5) {
        db.admin_locked_until = Date.now() + 15 * 60 * 1000;
        db.admin_failed_attempts = 0;
      }
      saveDatabase(db);
      return res.status(401).json({ error: 'Invalid admin password.' });
    }

    db.admin_failed_attempts = 0;
    db.admin_locked_until = null;
    saveDatabase(db);

    const masterSubRole = resolveEffectiveAdminSubRole({
      baseSubRole: 'super_admin',
      requestedSubRole,
      isNamedAccount: false,
    });
    const token = signAccessToken({
      sub: 'usr_admin_pom',
      role: 'admin',
      adminSubRole: masterSubRole,
      name: `JoyRide Admin (${masterSubRole})`,
      tv: db.admin_token_version,
      sid: `adm_${Date.now()}`,
    });
    return res.json({
      token,
      access_token: token,
      admin_sub_role: masterSubRole,
    });
  });

  // =========================================================
  // WALLET, SAVED PLACES, SCHEDULED TRIPS, SOS & TICKETS
  // =========================================================
  app.get('/api/wallet/transactions', requireAuth(['rider', 'driver']), (req: AuthedRequest, res) => {
    const user = db.users.find((u) => u.id === req.session?.sub);
    const driver = req.session?.driverId ? db.drivers.find((d) => d.id === req.session?.driverId) : null;
    const txs = db.wallet_transactions.filter((t) => t.user_id === req.session?.sub);
    res.json({
      balance: driver ? driver.wallet_balance : user?.wallet_balance ?? 0,
      transactions: txs,
    });
  });

  app.post('/api/wallet/topup', requireAuth(['rider']), async (req: AuthedRequest, res) => {
    const idemKey = getIdempotencyKey(req, `topup:${req.session?.sub}`);
    const existing = lookupIdempotency(idemKey);
    if (existing) return res.status(existing.status).json(existing.body);

    const parsed = walletTopupSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid PGK top-up amount required.' });
    }
    // Fail closed in production: external card & PNG mobile money top-ups must settle via signed webhook only
    if (process.env.NODE_ENV === 'production') {
      return res.status(402).json({
        error: 'Direct simulated wallet top-ups are disabled in production. Complete settlement via Digicel CellMoni, BSP KunduPei, or Visa/Stripe webhook checkout.',
      });
    }
    const user = db.users.find((u) => u.id === req.session?.sub);
    if (!user) return res.status(404).json({ error: 'User not found.' });
    const amount = roundPgk(parsed.data.amount);

    let tx: WalletTransaction;
    let ledger_txn_id: string;
    if (isPostgresConfigured()) {
      const pgRes = await executePgWalletTopupTx({
        userId: user.id,
        amount,
        method: parsed.data.method,
        description: `Wallet top-up via ${parsed.data.method}`,
        idemKey,
      });
      if (pgRes.ok === false) {
        return res.status(pgRes.status).json({ error: pgRes.error });
      }
      user.wallet_balance = pgRes.newBalance;
      tx = pgRes.walletTx;
      ledger_txn_id = pgRes.ledgerTxnId;
      db.wallet_transactions.unshift(tx);
      db.ledger_entries.unshift(...pgRes.ledgerEntries);
      if (db.ledger_entries.length > 2000) db.ledger_entries.length = 2000;
    } else {
      user.wallet_balance = addPgk(user.wallet_balance, amount);
      tx = {
        id: `wtx_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        user_id: user.id,
        type: 'topup',
        amount,
        description: `Wallet top-up via ${parsed.data.method}`,
        method: parsed.data.method,
        created_at: new Date().toISOString(),
      };
      db.wallet_transactions.unshift(tx);
      const clearingAccount: LedgerAccount =
        parsed.data.method === 'Visa / Mastercard' || parsed.data.method === 'Visa / Stripe Card'
          ? 'stripe_clearing'
          : 'mobile_money_clearing';
      ledger_txn_id = recordBalancedLedgerTx({
        reference_type: 'wallet_topup',
        reference_id: tx.id,
        idempotency_key: idemKey || undefined,
        legs: [
          { account: clearingAccount, direction: 'debit', amount_pgk: amount, description: `Settlement · ${parsed.data.method}` },
          { account: 'customer_wallet', direction: 'credit', amount_pgk: amount, description: `Rider wallet credit · ${user.id}` },
        ],
      });
    }
    const responseBody = { balance: user.wallet_balance, transaction: tx, ledger_txn_id };
    recordIdempotency(idemKey, 201, responseBody);
    saveDatabase(db, { skipPgSnapshot: isPostgresConfigured() });
    res.status(201).json(responseBody);
  });

  // Cryptographically verified Payment Provider Webhook (Stripe / Digicel CellMoni / BSP KunduPei)
  app.post('/api/webhooks/payment', webhookRateLimiter, async (req: AuthedRequest, res) => {
    const signature = String(
      req.headers['x-joyride-signature'] ||
        req.headers['stripe-signature'] ||
        req.headers['x-cellmoni-signature'] ||
        req.headers['x-kundupei-signature'] ||
        ''
    );
    const timestampHeader = String(
      req.headers['x-joyride-timestamp'] || req.headers['x-webhook-timestamp'] || ''
    );
    const parsed = paymentWebhookSchema.safeParse(req.body);
    const providerHint = parsed.success ? parsed.data.provider : undefined;
    const rawBody = req.rawBody || JSON.stringify(req.body || {});
    if (!verifyWebhookSignature(rawBody, signature, providerHint, timestampHeader || undefined)) {
      recordErrorLog('/api/webhooks/payment', `Rejected invalid payment webhook signature from ${getClientIp(req)}`, 'warn');
      saveDatabase(db);
      return res.status(401).json({ error: 'Invalid payment webhook signature.' });
    }
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid webhook payload.' });
    }
    const evt = parsed.data;
    if (db.verified_webhook_events.includes(evt.event_id)) {
      return res.status(200).json({ received: true, deduplicated: true, event_id: evt.event_id });
    }

    const user = db.users.find((u) => u.id === evt.user_id);
    if (!user) return res.status(404).json({ error: 'Referenced account not found.' });

    const amount = roundPgk(evt.amount_pgk);
    const clearingAccount: LedgerAccount = evt.provider === 'stripe' ? 'stripe_clearing' : 'mobile_money_clearing';

    if (isPostgresConfigured()) {
      const webhookTrip = evt.trip_id ? db.trips.find((t) => t.id === evt.trip_id) : undefined;
      const pgRes = await executePgWebhookPaymentTx({
        eventId: evt.event_id,
        provider: evt.provider,
        eventType: evt.event_type,
        userId: evt.user_id,
        tripId: evt.trip_id,
        amountPgk: amount,
        rawPayload: rawBody,
        gstPct: typeof webhookTrip?.gst_pct_applied === 'number' ? webhookTrip.gst_pct_applied : (db.pricing.gst_pct ?? 10),
        receiptNumber: evt.trip_id ? buildReceiptNumber(evt.trip_id) : undefined,
      });
      if (pgRes.ok === false) {
        return res.status(pgRes.status).json({ error: pgRes.error });
      }
      if (pgRes.deduplicated) {
        return res.status(200).json({ received: true, deduplicated: true, event_id: evt.event_id });
      }
      if (pgRes.ignored) {
        return res.status(200).json({ received: true, ignored: true });
      }
      if (typeof pgRes.newRiderBalance === 'number') {
        user.wallet_balance = pgRes.newRiderBalance;
      }
      if (pgRes.walletTxs.length > 0) {
        db.wallet_transactions.unshift(...pgRes.walletTxs);
      }
      if (pgRes.ledgerEntries.length > 0) {
        db.ledger_entries.unshift(...pgRes.ledgerEntries);
        if (db.ledger_entries.length > 2000) db.ledger_entries.length = 2000;
      }
      db.verified_webhook_events.unshift(evt.event_id);

      if (evt.event_type === 'wallet.topup.succeeded') {
        saveDatabase(db, { skipPgSnapshot: true });
        return res.status(200).json({
          received: true,
          event_id: evt.event_id,
          ledger_txn_id: pgRes.ledgerTxnId,
          balance: user.wallet_balance,
        });
      }

      if (evt.event_type === 'trip.payment.succeeded' && evt.trip_id) {
        const trip = db.trips.find((t) => t.id === evt.trip_id);
        if (trip) {
          const tipToea = Math.max(0, pgkToToea(amount) - pgkToToea(trip.fare));
          const tipPgk = toeaToPgk(tipToea);
          const paidIso = pgRes.paidAt || new Date().toISOString();
          trip.status = 'paid';
          trip.payment_status = 'paid';
          trip.payment_method = evt.provider === 'stripe' ? 'card' : 'mobile';
          trip.tip_amount = tipPgk;
          trip.paid_at = paidIso;
          const wasWalletSettled = Boolean(trip.wallet_settled);
          trip.wallet_settled = true;
          trip.receipt_number = trip.receipt_number || buildReceiptNumber(trip.id);
          trip.receipt_generated_at = trip.receipt_generated_at || paidIso;
          trip.updated_at = paidIso;
          const payment = db.payments.find((p) => p.trip_id === trip.id);
          if (payment) {
            payment.method = trip.payment_method;
            payment.status = 'paid';
            payment.tip_amount = tipPgk;
            payment.amount = amount;
            payment.driver_earning = addPgk(trip.driver_earning, tipPgk);
          }
          const drv = trip.driver_id ? db.drivers.find((d) => d.id === trip.driver_id) : undefined;
          if (drv && typeof pgRes.newDriverBalance === 'number') {
            drv.wallet_balance = pgRes.newDriverBalance;
            if (!wasWalletSettled) {
              const totalEarn = addPgk(trip.driver_earning, tipPgk);
              drv.today_earnings = addPgk(drv.today_earnings, totalEarn);
              drv.weekly_earnings = addPgk(drv.weekly_earnings, totalEarn);
              drv.monthly_earnings = addPgk(drv.monthly_earnings, totalEarn);
            }
          }
          saveDatabase(db, { skipPgSnapshot: true });
          const safeTrip = sanitizeTripForRole(trip, 'driver');
          const sanitizedDriver = drv ? sanitizeDriver(drv) : undefined;
          broadcastEvent(
            'trip:status_changed',
            { trip: safeTrip, payment, driver: sanitizedDriver },
            `Webhook settled trip ${trip.id} via ${evt.provider.toUpperCase()} (K ${amount.toFixed(2)})`
          );
          broadcastEvent(
            'trip:receipt_generated',
            {
              trip: safeTrip,
              receipt_number: trip.receipt_number,
              stage: 'paid',
              payment,
              driver: sanitizedDriver,
            },
            `Paid receipt ${trip.receipt_number} synced for Rider, Driver & Admin (${evt.provider.toUpperCase()})`
          );
          return res.status(200).json({
            received: true,
            event_id: evt.event_id,
            ledger_txn_id: pgRes.ledgerTxnId,
            trip_status: trip.status,
          });
        }
      }
      saveDatabase(db, { skipPgSnapshot: true });
      return res.status(200).json({ received: true, event_id: evt.event_id, ledger_txn_id: pgRes.ledgerTxnId });
    }

    if (evt.event_type === 'wallet.topup.succeeded') {
      user.wallet_balance = addPgk(user.wallet_balance, amount);
      const tx: WalletTransaction = {
        id: `wtx_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
        user_id: user.id,
        type: 'topup',
        amount,
        description: `Verified ${evt.provider.toUpperCase()} settlement (${evt.event_id})`,
        method: evt.provider,
        created_at: new Date().toISOString(),
      };
      db.wallet_transactions.unshift(tx);
      const ledger_txn_id = recordBalancedLedgerTx({
        reference_type: 'webhook_settlement',
        reference_id: evt.event_id,
        idempotency_key: `webhook:${evt.event_id}`,
        legs: [
          { account: clearingAccount, direction: 'debit', amount_pgk: amount, description: `Verified ${evt.provider} webhook ${evt.event_id}` },
          { account: 'customer_wallet', direction: 'credit', amount_pgk: amount, description: `Verified wallet credit · ${user.id}` },
        ],
      });
      db.verified_webhook_events.unshift(evt.event_id);
      saveDatabase(db);
      return res.status(200).json({ received: true, event_id: evt.event_id, ledger_txn_id, balance: user.wallet_balance });
    }

    if (evt.event_type === 'trip.payment.succeeded' && evt.trip_id) {
      const trip = db.trips.find((t) => t.id === evt.trip_id);
      if (!trip) return res.status(404).json({ error: 'Trip not found.' });
      if (trip.rider_id !== evt.user_id) {
        return res.status(409).json({ error: 'Webhook user_id does not match trip rider.' });
      }
      const fareToea = pgkToToea(trip.fare);
      const amountToea = pgkToToea(amount);
      if (amountToea < fareToea) {
        return res.status(409).json({ error: `Reconciliation mismatch: webhook amount K ${amount.toFixed(2)} < trip fare K ${trip.fare.toFixed(2)}.` });
      }
      if (trip.status === 'completed') {
        const tipToea = Math.max(0, amountToea - fareToea);
        const tipPgk = toeaToPgk(tipToea);
        const paidIso = new Date().toISOString();
        trip.status = 'paid';
        trip.payment_status = 'paid';
        trip.payment_method = evt.provider === 'stripe' ? 'card' : 'mobile';
        trip.tip_amount = tipPgk;
        trip.paid_at = paidIso;
        trip.receipt_number = trip.receipt_number || buildReceiptNumber(trip.id);
        trip.receipt_generated_at = trip.receipt_generated_at || paidIso;
        trip.updated_at = paidIso;

        const drv = trip.driver_id ? db.drivers.find((d) => d.id === trip.driver_id) : undefined;
        if (drv && !trip.wallet_settled) {
          const creditPgk = addPgk(trip.driver_earning, tipPgk);
          drv.wallet_balance = addPgk(drv.wallet_balance, creditPgk);
          drv.today_earnings = addPgk(drv.today_earnings, creditPgk);
          drv.weekly_earnings = addPgk(drv.weekly_earnings, creditPgk);
          drv.monthly_earnings = addPgk(drv.monthly_earnings, creditPgk);
          db.wallet_transactions.unshift({
            id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            user_id: drv.user_id,
            type: 'trip_earning',
            amount: creditPgk,
            description: `Verified ${evt.provider.toUpperCase()} trip earning · ${trip.id}`,
            method: evt.provider,
            created_at: paidIso,
          });
          trip.wallet_settled = true;
        }

        const payment = db.payments.find((p) => p.trip_id === trip.id);
        if (payment) {
          payment.method = trip.payment_method;
          payment.status = 'paid';
          payment.tip_amount = tipPgk;
          payment.amount = amount;
          payment.driver_earning = addPgk(trip.driver_earning, tipPgk);
        }
        const webhookGstPct = typeof trip.gst_pct_applied === 'number' ? trip.gst_pct_applied : (db.pricing.gst_pct ?? 10);
        const legs = buildBalancedTripPaymentLegs({
          tripId: trip.id,
          debitAccount: clearingAccount,
          debitLabel: `Verified ${evt.provider} trip payment`,
          farePgk: trip.fare,
          driverEarningPgk: trip.driver_earning,
          tipPgk,
          gstPct: webhookGstPct,
        });
        const ledger_txn_id = recordBalancedLedgerTx({
          reference_type: 'webhook_settlement',
          reference_id: trip.id,
          idempotency_key: `webhook:${evt.event_id}`,
          legs,
        });
        db.verified_webhook_events.unshift(evt.event_id);
        saveDatabase(db);
        const safeTrip = sanitizeTripForRole(trip, 'driver');
        const sanitizedDriver = drv ? sanitizeDriver(drv) : undefined;
        broadcastEvent(
          'trip:status_changed',
          { trip: safeTrip, payment, driver: sanitizedDriver },
          `Webhook settled trip ${trip.id} via ${evt.provider.toUpperCase()} (K ${amount.toFixed(2)})`
        );
        broadcastEvent(
          'trip:receipt_generated',
          {
            trip: safeTrip,
            receipt_number: trip.receipt_number,
            stage: 'paid',
            payment,
            driver: sanitizedDriver,
          },
          `Paid receipt ${trip.receipt_number} synced for Rider, Driver & Admin (${evt.provider.toUpperCase()})`
        );
        return res.status(200).json({ received: true, event_id: evt.event_id, ledger_txn_id, trip_status: trip.status });
      }
    }
    return res.status(200).json({ received: true, ignored: true });
  });

  app.post('/api/rider/saved-places', requireAuth(['rider']), (req: AuthedRequest, res) => {
    const user = db.users.find((u) => u.id === req.session?.sub);
    if (!user) return res.status(404).json({ error: 'Rider not found.' });
    const parsedPlace = savedPlaceSchema.safeParse(req.body);
    if (!parsedPlace.success) {
      return res.status(400).json({ error: parsedPlace.error.issues[0]?.message || 'Valid Port Moresby landmark name and coordinates required.' });
    }
    const { label, name, suburb, lat, lng } = parsedPlace.data;
    const place: SavedPlaceRecord = { id: `sp_${Date.now()}`, label, name, suburb, lat, lng };
    user.saved_places = [place, ...user.saved_places.filter((p) => p.label !== label)].slice(0, 8);
    saveDatabase(db);
    res.status(201).json({ saved_places: user.saved_places });
  });

  app.get('/api/rider/scheduled-trips', requireAuth(['rider']), (req: AuthedRequest, res) => {
    res.json({ scheduled_trips: db.scheduled_trips.filter((s) => s.rider_id === req.session?.sub) });
  });

  app.delete('/api/rider/scheduled-trips/:id', requireAuth(['rider']), (req: AuthedRequest, res) => {
    const item = db.scheduled_trips.find((s) => s.id === req.params.id && s.rider_id === req.session?.sub);
    if (!item) return res.status(404).json({ error: 'Scheduled ride not found.' });
    item.status = 'cancelled';
    saveDatabase(db);
    res.json({ scheduled_trip: item });
  });

  app.post('/api/sos', sosRateLimiter, requireAuth(['rider', 'driver']), async (req: AuthedRequest, res) => {
    const parsed = sosSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid GPS coordinates required for SOS.' });
    const user = db.users.find((u) => u.id === req.session?.sub);
    const emergencyContact = user?.emergency_contact || '+675 320 0000';
    const alert: SosAlertRecord = {
      id: `sos_${Date.now()}`,
      trip_id: parsed.data.trip_id || null,
      user_id: req.session?.sub || '',
      user_name: req.session?.name || 'User',
      user_role: req.session?.role || 'rider',
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      note: parsed.data.note || 'Emergency SOS triggered from JoyRide PNG app',
      emergency_contact: emergencyContact,
      status: 'active',
      created_at: new Date().toISOString(),
    };
    db.sos_alerts.unshift(alert);
    saveDatabase(db);

    // Dispatch Emergency SOS SMS via Digicel PNG / Vodafone PNG / Telikom PNG network
    const smsResult = await dispatchPngSms({
      to: emergencyContact,
      message: `URGENT JoyRide PNG SOS: ${alert.user_name} needs help near (${alert.lat.toFixed(4)}, ${alert.lng.toFixed(4)}). ${alert.note}`,
      category: 'sos',
    });

    broadcastEvent(
      'sos:alert',
      { alert, sms_carrier: smsResult.carrier_label },
      `EMERGENCY SOS by ${alert.user_name} (${alert.lat.toFixed(4)}, ${alert.lng.toFixed(4)}) · SMS via ${smsResult.carrier_label}`
    );
    res.status(201).json({ alert, sms_carrier: smsResult.carrier_label });
  });

  app.get('/api/tickets', requireAuth(['rider', 'driver']), (req: AuthedRequest, res) => {
    res.json({ tickets: db.complaints.filter((c) => c.reporter_id === req.session?.sub) });
  });

  app.post('/api/tickets', requireAuth(['rider', 'driver']), (req: AuthedRequest, res) => {
    const parsedTicket = ticketCreateSchema.safeParse(req.body);
    if (!parsedTicket.success) {
      return res.status(400).json({ error: parsedTicket.error.issues[0]?.message || 'Subject and details are required.' });
    }
    const { subject, details, category, trip_id } = parsedTicket.data;
    const ticket: ComplaintRecord = {
      id: `tkt_${Date.now()}`,
      trip_id: trip_id || null,
      category,
      reporter_id: req.session?.sub || '',
      reporter_name: req.session?.name || 'User',
      reporter_role: req.session?.role || 'rider',
      subject,
      details,
      status: 'open',
      replies: [],
      created_at: new Date().toISOString(),
    };
    db.complaints.unshift(ticket);
    saveDatabase(db);
    broadcastEvent('ticket:created', { ticket }, `New ${category} ticket from ${ticket.reporter_name}`);
    res.status(201).json({ ticket });
  });

  // =========================================================
  // JOYRIDE AI ASSISTANT (Server-side Gemini + Admin Escalation)
  // =========================================================
  const assistantLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Too many AI Assistant messages. Please wait a moment and try again.' },
  });

  function getOptionalSession(req: express.Request): AccessTokenPayload | null {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) return null;
    const payload = verifyAccessToken(token);
    if (!payload) return null;
    if (payload.role === 'admin') {
      if (payload.tv !== db.admin_token_version) return null;
      return payload;
    }
    const user = db.users.find((u) => u.id === payload.sub);
    if (!user || user.token_version !== payload.tv || user.is_blocked) return null;
    return payload;
  }

  app.post('/api/assistant/chat', assistantLimiter, async (req, res) => {
    const parsed = assistantChatSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid assistant message.' });
    }
    const session = getOptionalSession(req);
    const { portal, message, history, trip_id, guest_name } = parsed.data;

    const ownerSharePct = Math.round(Math.max(0, 100 - (db.pricing.commission_pct ?? 20)));
    const companySharePct = Math.round(db.pricing.commission_pct ?? 20);
    const onlineDriversCount = db.drivers.filter(
      (d) => d.status === 'approved' && d.is_online && !isDriverBusy(d.id)
    ).length;
    const queuedTripsCount = db.trips.filter((t) => t.status === 'searching' && !t.driver_id).length;

    let activeTripSummary: string | null = null;
    let driverSummary: string | null = null;
    let riderWalletBalance: number | null = null;
    let userName = guest_name || session?.name || undefined;

    if (session?.role === 'rider') {
      const riderUser = db.users.find((u) => u.id === session.sub);
      if (riderUser) {
        userName = userName || riderUser.name;
        riderWalletBalance = riderUser.wallet_balance;
      }
      const trip =
        (trip_id && db.trips.find((t) => t.id === trip_id && t.rider_id === session.sub)) ||
        db.trips.find(
          (t) => t.rider_id === session.sub && ['searching', 'accepted', 'arrived', 'started', 'completed'].includes(t.status)
        );
      if (trip) {
        activeTripSummary = `Trip ${trip.id} is "${trip.status}" (${trip.pickup_address} -> ${trip.dropoff_address}), Fare K ${trip.fare.toFixed(2)}, Start PIN ${trip.start_pin || 'available in app'}${trip.driver_name ? `, Driver: ${trip.driver_name} (${trip.vehicle_plate || ''})` : ', no driver assigned yet'}.`;
      }
    } else if (session?.role === 'driver') {
      const drv = db.drivers.find((d) => d.id === session.driverId || d.user_id === session.sub);
      if (drv) {
        userName = drv.name;
        const busy = isDriverBusy(drv.id);
        const ageSec = drv.last_loc_ts ? Math.max(0, Math.round((Date.now() - drv.last_loc_ts) / 1000)) : null;
        driverSummary = `Status: ${drv.status}, ${drv.is_online ? (busy ? 'ONLINE (BUSY)' : 'ONLINE (AVAILABLE)') : 'OFFLINE'}, Vehicle: ${drv.vehicle_type} (${drv.vehicle_plate}), Level: ${computeDriverLevel(drv)}, Wallet: K ${drv.wallet_balance.toFixed(2)}, Today earnings: K ${drv.today_earnings.toFixed(2)}, Total trips: ${drv.total_trips}, Last phone GPS ping: ${ageSec !== null ? `${ageSec}s ago` : 'none recorded yet'}.`;
        const trip = getActiveDriverTrip(drv.id);
        if (trip) {
          activeTripSummary = `Active trip ${trip.id} is "${trip.status}" (${trip.pickup_address} -> ${trip.dropoff_address}), Rider: ${trip.rider_name}, Owner net earning: K ${trip.driver_earning.toFixed(2)} of K ${trip.fare.toFixed(2)} fare.`;
        }
      }
    }

    try {
      const result = await runJoyRideAssistant({
        message,
        history,
        context: {
          portal,
          isAuthenticated: Boolean(session),
          userName,
          perKmRate: db.pricing.per_km ?? 3,
          ownerSharePct,
          companySharePct,
          onlineDriversCount,
          queuedTripsCount,
          activeTripSummary,
          driverSummary,
          riderWalletBalance,
        },
      });
      res.json(result);
    } catch (err) {
      const statusCode = (err as { statusCode?: number })?.statusCode || 502;
      const errMsg = err instanceof Error ? err.message : 'Unable to reach AI Assistant.';
      res.status(statusCode).json({ error: errMsg });
    }
  });

  app.post('/api/assistant/escalate', assistantLimiter, (req, res) => {
    const parsed = assistantEscalateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid escalation details.' });
    }
    const session = getOptionalSession(req);
    const { portal, category, subject, details, escalation_reason, trip_id, contact_name, contact_info, transcript } =
      parsed.data;

    const reporterId = session?.sub || `anon_${portal}_${Date.now()}`;
    const reporterRole = session?.role || portal;
    const baseName = session?.name || contact_name || (portal === 'driver' ? 'Unregistered Driver' : 'Guest Rider');
    const reporterName = !session && contact_info ? `${baseName} (${contact_info})` : baseName;

    const normalizedTranscript = (transcript || []).map((t) => ({
      role: t.role,
      text: t.text,
      created_at: t.created_at || new Date().toISOString(),
    }));

    const ticket: ComplaintRecord = {
      id: `tkt_ai_${Date.now()}`,
      trip_id: trip_id || null,
      category,
      reporter_id: reporterId,
      reporter_name: reporterName,
      reporter_role: reporterRole,
      subject,
      details,
      status: 'open',
      replies: [],
      source: 'ai_escalation',
      escalation_reason: escalation_reason || 'Beyond AI Assistant jurisdiction — escalated to Administration.',
      assistant_transcript: normalizedTranscript,
      created_at: new Date().toISOString(),
    };
    db.complaints.unshift(ticket);
    saveDatabase(db);
    broadcastEvent(
      'ticket:created',
      { ticket },
      `[AI Escalated] ${category.toUpperCase()} ticket ${ticket.id} from ${ticket.reporter_name} (${ticket.reporter_role}): ${ticket.subject}`
    );
    res.status(201).json({ ticket });
  });

  app.get('/api/notifications', requireAuth(['rider', 'driver', 'admin']), (req: AuthedRequest, res) => {
    const role = req.session?.role || 'rider';
    const items = db.notifications.filter(
      (n) =>
        n.audience === 'all' ||
        (role === 'rider' && n.audience === 'riders') ||
        (role === 'driver' && n.audience === 'drivers') ||
        role === 'admin'
    );
    res.json({ notifications: items.slice(0, 20) });
  });

  // =========================================================
  // DRIVERS ROUTES (Redis-style cache, GPS Spoof Blocker, Levels, Earnings Chart)
  // =========================================================
  app.get('/api/drivers/nearby', (req, res) => {
    const lat = Number(req.query.lat ?? -9.4438);
    const lng = Number(req.query.lng ?? 147.1803);
    const cacheKey = `nearby:${lat.toFixed(3)}:${lng.toFixed(3)}`;
    const cached = cache.get<DriverRecord[]>(cacheKey);
    if (cached) {
      return res.json({ drivers: cached, cached: true, dispatch_mode: 'live' });
    }
    const nowMs = Date.now();
    const levelWeight: Record<DriverLevel, number> = { Gold: 0, Silver: 0.4, Bronze: 0.8 };
    const nearby = db.drivers
      .filter((d) => d.status === 'approved' && d.is_online && !isDriverLocationStale(d, nowMs))
      .map((d) => {
        const dist = round2(haversineKm(lat, lng, d.lat, d.lng) * 1.25);
        const safe = sanitizeDriver(d);
        const coarse = coarsenLocationForPublicSearch(safe.lat, safe.lng);
        return {
          ...safe,
          lat: coarse.lat,
          lng: coarse.lng,
          phone: '',
          masked_phone: '',
          is_demo: false,
          distance_km: dist,
          eta_min: Math.max(2, Math.round((dist / 24) * 60)),
        };
      })
      .sort((a, b) => (a.distance_km || 0) + levelWeight[a.level] - ((b.distance_km || 0) + levelWeight[b.level]));
    cache.set(cacheKey, nearby, 4000);
    res.json({ drivers: nearby, cached: false, dispatch_mode: 'live' });
  });

  app.get('/api/drivers/me', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const driver = db.drivers.find((d) => d.id === req.session?.driverId);
    if (!driver) return res.status(404).json({ error: 'Driver profile not found.' });
    const ratings = db.ratings.filter((r) => r.to_user_id === driver.user_id);
    const payouts = db.payouts.filter((p) => p.driver_id === driver.id);
    const transactions = db.wallet_transactions.filter((t) => t.user_id === driver.user_id);
    const driverBusy = isDriverBusy(driver.id);
    const pendingTrips =
      driver.is_online && driver.status === 'approved' && !driverBusy
        ? db.trips
            .filter(
              (t) =>
                t.status === 'searching' &&
                t.distance_km <= driver.max_distance_km &&
                !(t.declined_driver_ids || []).includes(driver.id)
            )
            .sort((a, b) => {
              const aOffered = a.offered_driver_id === driver.id ? 0 : 1;
              const bOffered = b.offered_driver_id === driver.id ? 0 : 1;
              if (aOffered !== bOffered) return aOffered - bOffered;
              return Date.parse(b.created_at) - Date.parse(a.created_at);
            })
            .map((t) => sanitizeTripForRole(t, 'driver'))
        : [];
    const activeTripRaw = getActiveDriverTrip(driver.id) || null;
    const awaitingPaymentTripRaw =
      db.trips.find((t) => t.driver_id === driver.id && t.status === 'completed') || null;

    // Document expiry alerts (< 30 days)
    const docAlerts: string[] = [];
    const nowMs = Date.now();
    const checkExpiry = (label: string, iso?: string) => {
      if (!iso) return;
      const daysLeft = Math.ceil((new Date(iso).getTime() - nowMs) / (1000 * 60 * 60 * 24));
      if (daysLeft <= 30) {
        docAlerts.push(`${label} expires in ${Math.max(0, daysLeft)} day(s) (${iso}). Renew via MVIL.`);
      }
    };
    checkExpiry('PNG Driver License', driver.license_expiry);
    checkExpiry('Vehicle Insurance / Rego', driver.insurance_expiry);

    const revenue_report = computeDriverRevenueReport(db, driver.id);
    const driverPayments = db.payments.filter((p) => p.driver_id === driver.id && p.status === 'paid');
    const nowDate = new Date();
    const daily = revenue_report.recent_days.map((day) => ({
      label: day.day_label,
      amount: day.owner_share,
    }));
    const weekly = revenue_report.weekly_records.map((wk, idx) => ({
      label: idx === revenue_report.weekly_records.length - 1 ? 'This Wk' : `Wk ${idx + 1}`,
      amount: wk.owner_share,
    }));
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthly = Array.from({ length: 4 }, (_, idx) => {
      const mDate = new Date(nowDate.getFullYear(), nowDate.getMonth() - (3 - idx), 1);
      const ymPrefix = `${mDate.getFullYear()}-${String(mDate.getMonth() + 1).padStart(2, '0')}`;
      const amount = round2(
        driverPayments
          .filter((p) => p.created_at.startsWith(ymPrefix))
          .reduce((sum, p) => sum + p.driver_earning, 0)
      );
      return { label: monthNames[mDate.getMonth()], amount };
    });

    res.json({
      driver: sanitizeDriver(driver),
      ratings,
      payouts,
      transactions,
      incentives: db.incentives.filter((i) => i.active),
      doc_alerts: docAlerts,
      pending_trips: pendingTrips,
      active_trip: activeTripRaw ? sanitizeTripForRole(activeTripRaw, 'driver') : null,
      awaiting_payment_trip: awaitingPaymentTripRaw ? sanitizeTripForRole(awaitingPaymentTripRaw, 'driver') : null,
      revenue_report,
      earnings_chart: {
        daily,
        weekly,
        monthly,
      },
    });
  });

  // =========================================================
  // MONTHLY DRIVER EARNINGS LEADERBOARD & BONUS MILESTONES
  // =========================================================
  function computeMonthlyLeaderboard(rawMonthKey?: string, viewerDriverId?: string): MonthlyLeaderboardResponse {
    return computeMonthlyLeaderboardData(db, computeDriverLevel, rawMonthKey, viewerDriverId);
  }

  function awardMilestoneBonus(
    req: AuthedRequest,
    driver: StoredDriver,
    milestone: MonthlyBonusMilestone,
    month_key: string,
    awarded_by: 'driver_claim' | 'admin_award'
  ): { claim?: MilestoneClaimRecord; error?: string; status?: number } {
    if (driver.status !== 'approved') {
      return { error: 'Driver must be approved to receive monthly milestone bonuses.', status: 403 };
    }
    const already = db.milestone_claims.find(
      (c) => c.driver_id === driver.id && c.milestone_id === milestone.id && c.month_key === month_key
    );
    if (already) {
      return { error: `"${milestone.title}" bonus has already been claimed for ${formatMonthLabel(month_key)}.`, status: 409 };
    }

    const board = computeMonthlyLeaderboard(month_key, driver.id);
    const entry = board.entries.find((e) => e.driver_id === driver.id);
    const currentEarnings = entry?.month_earnings_pgk || 0;
    if (awarded_by === 'driver_claim') {
      if (currentEarnings < milestone.target_earnings_pgk) {
        return {
          error: `Earn K ${(milestone.target_earnings_pgk - currentEarnings).toFixed(2)} more this month to unlock ${milestone.title}.`,
          status: 400,
        };
      }
      if (driver.rating < milestone.min_rating) {
        return {
          error: `A minimum driver rating of ${milestone.min_rating.toFixed(1)}★ is required for ${milestone.title}.`,
          status: 400,
        };
      }
    }

    const bonus = round2(milestone.bonus_pgk);
    driver.wallet_balance = round2(driver.wallet_balance + bonus);

    const claim: MilestoneClaimRecord = {
      id: `mcl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      driver_id: driver.id,
      driver_name: driver.name,
      milestone_id: milestone.id,
      milestone_title: milestone.title,
      month_key,
      bonus_pgk: bonus,
      awarded_by,
      claimed_at: new Date().toISOString(),
    };
    db.milestone_claims.unshift(claim);

    db.wallet_transactions.unshift({
      id: `wtx_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      user_id: driver.user_id,
      type: 'incentive',
      amount: bonus,
      description: `Monthly Milestone Bonus: ${milestone.title} (${formatMonthLabel(month_key)})`,
      method: 'Leaderboard Milestone',
      created_at: claim.claimed_at,
    });

    recordBalancedLedgerTx({
      reference_type: 'referral_bonus',
      reference_id: claim.id,
      legs: [
        {
          account: 'promo_referral_expense',
          direction: 'debit',
          amount_pgk: bonus,
          description: `Monthly milestone bonus (${milestone.title}) for ${driver.name}`,
        },
        {
          account: 'driver_payable',
          direction: 'credit',
          amount_pgk: bonus,
          description: `Wallet bonus credit to ${driver.name} (${month_key})`,
        },
      ],
    });

    logAudit(
      req,
      awarded_by === 'admin_award' ? 'ADMIN_AWARD_MILESTONE' : 'CLAIM_MILESTONE_BONUS',
      claim.id,
      `${driver.name} received +K ${bonus.toFixed(2)} for ${milestone.title} (${month_key})`
    );
    saveDatabase(db);
    broadcastEvent(
      'wallet:updated',
      { user_id: driver.user_id, driver_id: driver.id, wallet_balance: driver.wallet_balance },
      `${driver.name} earned +K ${bonus.toFixed(2)} (${milestone.title})`
    );
    broadcastEvent(
      'leaderboard:updated',
      { month_key, claim },
      `Monthly leaderboard bonus awarded: ${driver.name} · ${milestone.title}`
    );
    return { claim };
  }

  app.get('/api/driver/leaderboard', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const month = typeof req.query.month === 'string' ? req.query.month : undefined;
    const leaderboard = computeMonthlyLeaderboard(month, req.session?.driverId);
    res.json({ leaderboard });
  });

  app.post('/api/driver/leaderboard/milestones/:id/claim', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const driver = db.drivers.find((d) => d.id === req.session?.driverId);
    if (!driver) return res.status(404).json({ error: 'Driver profile not found.' });
    const milestone = db.monthly_milestones.find((m) => m.id === req.params.id && m.active);
    if (!milestone) return res.status(404).json({ error: 'Milestone not found or inactive.' });

    const currentMonth = getMonthKeyFromDate(new Date());
    const result = awardMilestoneBonus(req, driver, milestone, currentMonth, 'driver_claim');
    if (result.error) return res.status(result.status || 400).json({ error: result.error });

    res.status(201).json({
      claim: result.claim,
      driver: sanitizeDriver(driver),
      leaderboard: computeMonthlyLeaderboard(currentMonth, driver.id),
    });
  });

  app.patch('/api/drivers/preferences', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const driver = db.drivers.find((d) => d.id === req.session?.driverId);
    if (!driver) return res.status(404).json({ error: 'Driver profile not found.' });
    if (typeof req.body?.auto_accept === 'boolean') driver.auto_accept = req.body.auto_accept;
    if (typeof req.body?.max_distance_km === 'number' && req.body.max_distance_km >= 2 && req.body.max_distance_km <= 80) {
      driver.max_distance_km = Math.round(req.body.max_distance_km);
    }
    if (typeof req.body?.photo_verified === 'boolean') driver.photo_verified = req.body.photo_verified;
    saveDatabase(db);
    res.json({ driver: sanitizeDriver(driver) });
  });

  app.post('/api/drivers/toggle-online', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const driver = db.drivers.find((d) => d.id === req.session?.driverId);
    if (!driver) return res.status(404).json({ error: 'Driver profile not found.' });
    if (driver.status !== 'approved') {
      return res.status(403).json({ error: `Cannot go online while status is "${driver.status}".` });
    }
    driver.is_online = typeof req.body?.is_online === 'boolean' ? req.body.is_online : !driver.is_online;
    cache.delPrefix('nearby:');
    let autoAllocatedTrip: TripRecord | null = null;
    if (driver.is_online && !isDriverBusy(driver.id)) {
      autoAllocatedTrip = autoAllocateNextQueuedTripToDriver(driver, 'driver_went_online');
    }
    saveDatabase(db);

    const sanitized = sanitizeDriver(driver);
    broadcastEvent(
      'driver:online_status',
      {
        driver_id: driver.id,
        name: driver.name,
        is_online: driver.is_online,
        is_busy: sanitized.is_busy,
        availability_status: sanitized.availability_status,
        lat: driver.lat,
        lng: driver.lng,
        last_loc_ts: driver.last_loc_ts || null,
        status: driver.status,
      },
      `${driver.name} (${driver.vehicle_plate}) is now ${driver.is_online ? (sanitized.is_busy ? 'ONLINE (BUSY)' : 'ONLINE (AVAILABLE)') : 'OFFLINE'}`
    );
    if (autoAllocatedTrip) {
      broadcastAutoAllocatedTrip(autoAllocatedTrip, driver, 'driver_went_online');
    }
    res.json({ driver: sanitized, auto_allocated_trip: autoAllocatedTrip ? sanitizeTripForRole(autoAllocatedTrip, 'driver') : null });
  });

  // GPS Update with Port Moresby boundary enforcement, accuracy check, and Fake GPS Spoof Protection + Live Trip Metering
  app.post('/api/drivers/location', locationRateLimiter, requireAuth(['driver']), (req: AuthedRequest, res) => {
    const parsed = locationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid Port Moresby lat/lng coordinates required.' });
    }
    const driver = db.drivers.find((d) => d.id === req.session?.driverId);
    if (!driver) return res.status(404).json({ error: 'Driver profile not found.' });

    const nowMs = Date.now();
    const validation = validateDriverGpsUpdate(parsed.data, driver, nowMs);
    if (validation.ok === false) {
      if (validation.code === 'fake_gps_jump' || validation.code === 'impossible_speed') {
        createFraudAlert({
          type: 'fake_gps',
          severity: 'high',
          driver_id: driver.id,
          summary: `Blocked ${validation.code} by ${driver.name}: ${validation.error}`,
        });
        saveDatabase(db);
      }
      return res.status(400).json({ error: validation.error, code: validation.code });
    }

    const prevLat = driver.lat;
    const prevLng = driver.lng;
    driver.lat = validation.lat;
    driver.lng = validation.lng;
    driver.last_loc_ts = nowMs;
    staleNotifiedDrivers.delete(driver.id);
    cache.delPrefix('nearby:');

    const activeTrip = getActiveDriverTrip(driver.id);
    if (activeTrip) {
      syncTripDriverTelemetry(activeTrip, driver, prevLat, prevLng);
    }
    if (activeTrip && activeTrip.status === 'started') {
      const meterPrevLat = activeTrip.meter_last_lat ?? activeTrip.pickup_lat;
      const meterPrevLng = activeTrip.meter_last_lng ?? activeTrip.pickup_lng;
      const segmentKm = haversineKm(meterPrevLat, meterPrevLng, driver.lat, driver.lng);
      if (segmentKm >= 0.01 && segmentKm <= 25) {
        activeTrip.actual_distance_km = round2((activeTrip.actual_distance_km || 0) + segmentKm * 1.12);
        activeTrip.meter_last_lat = driver.lat;
        activeTrip.meter_last_lng = driver.lng;
      }
      const startedMs = activeTrip.started_at ? Date.parse(activeTrip.started_at) : nowMs;
      const elapsedMin = Math.max(1, Math.round((nowMs - startedMs) / 60000));
      activeTrip.actual_duration_min = elapsedMin;
      const meterCalc = calculateMeteredTripFare(
        activeTrip,
        activeTrip.actual_distance_km || 0,
        elapsedMin,
        db
      );
      activeTrip.live_meter_fare = meterCalc.fare;
      activeTrip.updated_at = new Date().toISOString();
      broadcastEvent(
        'trip:meter_update',
        { trip: sanitizeTripForRole(activeTrip, 'driver') },
        `Live meter ${activeTrip.id}: ${(activeTrip.actual_distance_km || 0).toFixed(2)} km · ${elapsedMin} min · K ${meterCalc.fare.toFixed(2)}`
      );
    }

    let autoAllocatedTrip: TripRecord | null = null;
    if (driver.status === 'approved' && driver.is_online && !activeTrip) {
      autoAllocatedTrip = autoAllocateNextQueuedTripToDriver(driver, 'gps_synced');
    }

    saveDatabase(db);
    const sanitized = sanitizeDriver(driver);
    const effectiveTrip = autoAllocatedTrip || activeTrip;
    if (driver.status === 'approved' && driver.is_online) {
      broadcastEvent(
        'driver:location_update',
        {
          driver_id: driver.id,
          name: driver.name,
          vehicle_plate: driver.vehicle_plate,
          vehicle_type: driver.vehicle_type,
          lat: driver.lat,
          lng: driver.lng,
          last_loc_ts: nowMs,
          is_online: driver.is_online,
          is_busy: sanitized.is_busy,
          availability_status: sanitized.availability_status,
          gps_stale: false,
          gps_age_sec: 0,
          socket_connected: sanitized.socket_connected,
          is_demo: false,
          trip_id: effectiveTrip?.id || null,
          trip_status: effectiveTrip?.status || null,
          rider_id: effectiveTrip?.rider_id || null,
          heading_deg: validation.heading_deg ?? effectiveTrip?.driver_heading_deg ?? null,
          speed_kmh: validation.speed_kmh ?? null,
          driver_distance_km: effectiveTrip?.driver_distance_km ?? null,
          driver_eta_min: effectiveTrip?.driver_eta_min ?? null,
          driver_updated_at: effectiveTrip?.driver_updated_at ?? new Date().toISOString(),
        },
        effectiveTrip
          ? `${driver.name} (${driver.vehicle_plate}) moving on ${effectiveTrip.id} [${effectiveTrip.status}] (${driver.lat.toFixed(4)}, ${driver.lng.toFixed(4)})`
          : `${driver.name} (${driver.vehicle_plate}) live on Admin map (${driver.lat.toFixed(4)}, ${driver.lng.toFixed(4)})`
      );
    }
    if (autoAllocatedTrip) {
      broadcastAutoAllocatedTrip(autoAllocatedTrip, driver, 'gps_synced');
    }
    res.json({
      driver: sanitized,
      trip: effectiveTrip ? sanitizeTripForRole(effectiveTrip, 'driver') : null,
      auto_allocated_trip: autoAllocatedTrip ? sanitizeTripForRole(autoAllocatedTrip, 'driver') : null,
    });
  });

  const telemetryPointSchema = z.object({
    role: z.enum(['rider', 'driver']).optional(),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    heading: z.number().nullable().optional(),
    speed: z.number().nullable().optional(),
    accuracy: z.number().nullable().optional(),
    status: z.enum(['offline', 'online', 'en_route', 'on_trip']).optional(),
    recordedAt: z.string().datetime(),
  });

  const telemetryBatchSchema = z.object({
    points: z.array(telemetryPointSchema).min(1).max(250),
  });

  // Batched offline/foreground telemetry sync for both Rider & Driver Capacitor apps
  app.post('/api/telemetry/batch', locationRateLimiter, requireAuth(['rider', 'driver']), (req: AuthedRequest, res) => {
    const parsed = telemetryBatchSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid telemetry batch payload.' });
    }

    const sessionRole = req.session?.role;
    const orderedPoints = [...parsed.data.points].sort(
      (a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt)
    );

    if (sessionRole === 'driver') {
      const driver = db.drivers.find((d) => d.id === req.session?.driverId);
      if (!driver) return res.status(404).json({ error: 'Driver profile not found.' });

      let acceptedCount = 0;
      const rejected: Array<{ recordedAt: string; code: string; error: string }> = [];

      for (const pt of orderedPoints) {
        const nowMs = Date.parse(pt.recordedAt) || Date.now();
        const validation = validateDriverGpsUpdate(
          { lat: pt.lat, lng: pt.lng, accuracy_m: pt.accuracy ?? undefined },
          driver,
          nowMs
        );
        if (validation.ok === false) {
          if (validation.code === 'fake_gps_jump' || validation.code === 'impossible_speed') {
            createFraudAlert({
              type: 'fake_gps',
              severity: 'high',
              driver_id: driver.id,
              summary: `Blocked ${validation.code} in telemetry batch by ${driver.name}: ${validation.error}`,
            });
          }
          rejected.push({ recordedAt: pt.recordedAt, code: validation.code || 'invalid_gps', error: validation.error });
          continue;
        }

        const prevLat = driver.lat;
        const prevLng = driver.lng;
        driver.lat = validation.lat;
        driver.lng = validation.lng;
        driver.last_loc_ts = Math.max(driver.last_loc_ts || 0, nowMs);
        staleNotifiedDrivers.delete(driver.id);
        acceptedCount += 1;

        const activeTrip = getActiveDriverTrip(driver.id);
        if (activeTrip) {
          syncTripDriverTelemetry(activeTrip, driver, prevLat, prevLng);
        }
        if (activeTrip && activeTrip.status === 'started') {
          const meterPrevLat = activeTrip.meter_last_lat ?? activeTrip.pickup_lat;
          const meterPrevLng = activeTrip.meter_last_lng ?? activeTrip.pickup_lng;
          const segmentKm = haversineKm(meterPrevLat, meterPrevLng, driver.lat, driver.lng);
          if (segmentKm >= 0.01 && segmentKm <= 25) {
            activeTrip.actual_distance_km = round2((activeTrip.actual_distance_km || 0) + segmentKm * 1.12);
            activeTrip.meter_last_lat = driver.lat;
            activeTrip.meter_last_lng = driver.lng;
          }
        }
      }

      if (acceptedCount > 0) {
        cache.delPrefix('nearby:');
        saveDatabase(db);
      }

      return res.status(202).json({ acceptedCount, rejected });
    }

    return res.status(202).json({
      acceptedCount: orderedPoints.length,
      role: 'rider',
      radarExposed: false,
    });
  });
  app.post('/api/drivers/payout', requireAuth(['driver']), async (req: AuthedRequest, res) => {
    const idemKey = getIdempotencyKey(req, `payout:${req.session?.driverId}`);
    const existing = lookupIdempotency(idemKey);
    if (existing) return res.status(existing.status).json(existing.body);

    if (db.emergency_shutdown) {
      return res.status(503).json({ error: 'Payout requests are temporarily paused by JoyRide Operations.' });
    }
    const driver = db.drivers.find((d) => d.id === req.session?.driverId);
    if (!driver) return res.status(404).json({ error: 'Driver profile not found.' });

    const parsedPayout = driverPayoutRequestSchema.safeParse(req.body);
    if (!parsedPayout.success) {
      return res.status(400).json({ error: parsedPayout.error.issues[0]?.message || 'Valid payout amount and method required.' });
    }
    const amount = roundPgk(parsedPayout.data.amount);
    const amountToea = pgkToToea(amount);
    const method = parsedPayout.data.method;
    const account_ref = (parsedPayout.data.account_ref || maskPhone(decryptField(driver.phone_encrypted))).slice(0, 64);

    if (amountToea <= 0 || amountToea > pgkToToea(driver.wallet_balance)) {
      return res.status(400).json({ error: 'Requested amount exceeds available wallet balance.' });
    }

    let payout: PayoutRecord;
    let ledger_txn_id: string;
    if (isPostgresConfigured()) {
      const txResult = await executePgPayoutRequestTx({
        driverId: driver.id,
        amount,
        method,
        accountRef: account_ref,
        idemKey,
      });
      if (txResult.ok === false) {
        return res.status(txResult.status).json({ error: txResult.error });
      }
      driver.wallet_balance = txResult.newDriverBalance;
      payout = txResult.payout;
      ledger_txn_id = txResult.ledgerTxnId;
      db.payouts.unshift(payout);
      db.wallet_transactions.unshift(txResult.walletTx);
      db.ledger_entries.unshift(...txResult.ledgerEntries);
      if (db.ledger_entries.length > 2000) db.ledger_entries.length = 2000;
    } else {
      driver.wallet_balance = subPgk(driver.wallet_balance, amount);
      const requiresDualApproval = amount >= 200;
      payout = {
        id: `pout_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        driver_id: driver.id,
        driver_name: driver.name,
        driver_phone: maskPhone(decryptField(driver.phone_encrypted)),
        amount,
        method,
        account_ref,
        status: 'pending',
        requires_dual_approval: requiresDualApproval,
        approved_by: null,
        second_approved_by: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      db.payouts.unshift(payout);
      db.wallet_transactions.unshift({
        id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        user_id: driver.user_id,
        type: 'payout',
        amount: -amount,
        description: `Payout requested via ${method}${requiresDualApproval ? ' (Dual-Approval Required)' : ''}`,
        method,
        created_at: new Date().toISOString(),
      });
      ledger_txn_id = recordBalancedLedgerTx({
        reference_type: 'driver_payout',
        reference_id: payout.id,
        idempotency_key: idemKey || undefined,
        legs: [
          { account: 'driver_payable', direction: 'debit', amount_pgk: amount, description: `Driver withdrawal hold · ${driver.id}` },
          { account: 'payout_settlement', direction: 'credit', amount_pgk: amount, description: `Pending payout settlement · ${method}` },
        ],
      });
    }

    const responseBody = { payout, driver: sanitizeDriver(driver), ledger_txn_id };
    recordIdempotency(idemKey, 201, responseBody);
    saveDatabase(db, { skipPgSnapshot: isPostgresConfigured() });
    broadcastEvent('payout:requested', { payout }, `${driver.name} requested K ${amount.toFixed(2)} payout`);
    res.status(201).json(responseBody);
  });

  app.get('/api/drivers/statement', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const driverId = req.session?.driverId;
    if (!driverId) return res.status(404).json({ error: 'Driver profile not found.' });
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : undefined;
    const statement = computeDriverEarningsStatement(db, driverId, { from, to });
    if (!statement) return res.status(404).json({ error: 'Driver profile not found.' });
    res.json({ statement });
  });

  // =========================================================
  // TRIPS ROUTES (Backend-only Fare, PIN Verification, Fraud Checks, Scheduled Rides)
  // =========================================================
  const POM_SUBURB_COORDS: Array<{ name: string; suburb: string; lat: number; lng: number }> = [
    { name: 'Waigani', suburb: 'Waigani', lat: -9.4355, lng: 147.185 },
    { name: 'Boroko', suburb: 'Boroko', lat: -9.4612, lng: 147.1943 },
    { name: 'Gordons', suburb: 'Gordons', lat: -9.4452, lng: 147.1972 },
    { name: 'Hohola', suburb: 'Hohola', lat: -9.4465, lng: 147.1775 },
    { name: 'Konedobu', suburb: 'Konedobu', lat: -9.4698, lng: 147.1544 },
    { name: 'Port Moresby Town / CBD', suburb: 'Town / CBD', lat: -9.4789, lng: 147.1494 },
    { name: 'Ela Beach', suburb: 'Town / CBD', lat: -9.4822, lng: 147.1526 },
    { name: '7 Mile', suburb: '7 Mile', lat: -9.4434, lng: 147.22 },
    { name: '6 Mile', suburb: '6 Mile', lat: -9.4515, lng: 147.209 },
    { name: '8 Mile', suburb: '8 Mile', lat: -9.4235, lng: 147.225 },
    { name: '9 Mile', suburb: '9 Mile', lat: -9.4035, lng: 147.232 },
    { name: 'Gerehu', suburb: 'Gerehu', lat: -9.3854, lng: 147.1636 },
    { name: 'Korobosea', suburb: 'Korobosea', lat: -9.4709, lng: 147.1883 },
    { name: 'Taurama', suburb: 'Taurama', lat: -9.4835, lng: 147.2114 },
    { name: 'Badili', suburb: 'Badili', lat: -9.4835, lng: 147.1765 },
    { name: 'Koki', suburb: 'Koki', lat: -9.4812, lng: 147.1715 },
    { name: 'Sabama', suburb: 'Sabama', lat: -9.4788, lng: 147.1835 },
    { name: 'Tokarara', suburb: 'Tokarara', lat: -9.4285, lng: 147.164 },
    { name: 'Morata', suburb: 'Morata', lat: -9.412, lng: 147.158 },
    { name: 'June Valley', suburb: 'Tokarara', lat: -9.4225, lng: 147.162 },
    { name: 'Erima', suburb: 'Erima', lat: -9.4445, lng: 147.2045 },
    { name: 'Rainbow', suburb: 'Rainbow', lat: -9.396, lng: 147.168 },
    { name: 'Hanuabada', suburb: 'Hanuabada', lat: -9.4618, lng: 147.1475 },
    { name: 'Manu Autoport', suburb: 'Korobosea', lat: -9.4658, lng: 147.189 },
    { name: '4 Mile', suburb: 'Boroko', lat: -9.4545, lng: 147.1912 },
  ];

  async function searchPortMoresbyCityPlaces(rawQ: string): Promise<PlaceSuggestion[]> {
    const cleanQ = rawQ.trim();
    if (!cleanQ) {
      return PORT_MORESBY_CITY_PLACES.slice(0, 12);
    }
    const qLower = cleanQ.toLowerCase();
    const cacheKey = `places_suggest:${qLower}`;
    const cached = cache.get<PlaceSuggestion[]>(cacheKey);
    if (cached) {
      return cached;
    }

    const baseCatalog: PlaceSuggestion[] = [
      ...PORT_MORESBY_CITY_PLACES,
      ...POM_SUBURB_COORDS.filter(
        (s) => !PORT_MORESBY_CITY_PLACES.some((p) => p.name.toLowerCase() === s.name.toLowerCase())
      ).map((s) => ({
        id: `suburb-${s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
        name: s.name,
        suburb: s.suburb,
        address: `${s.name}, Port Moresby`,
        lat: s.lat,
        lng: s.lng,
        source: 'suburb' as const,
      })),
    ];

    const localMatches = baseCatalog
      .map((place) => {
        const nameLower = place.name.toLowerCase();
        const suburbLower = place.suburb.toLowerCase();
        const addrLower = place.address.toLowerCase();
        let score = 0;
        if (nameLower === qLower) score = 100;
        else if (nameLower.startsWith(qLower)) score = 90;
        else if (nameLower.includes(qLower)) score = 75;
        else if (suburbLower.startsWith(qLower) || suburbLower === qLower) score = 65;
        else if (suburbLower.includes(qLower) || addrLower.includes(qLower)) score = 50;
        else if (qLower.length >= 3 && qLower.includes(nameLower)) score = 40;
        return { place, score };
      })
      .filter((entry) => entry.score > 0 && isWithinPortMoresbyCityLimits(entry.place.lat, entry.place.lng))
      .sort((a, b) => b.score - a.score || a.place.name.localeCompare(b.place.name))
      .map((entry) => entry.place);

    const osmMatches: PlaceSuggestion[] = [];
    if (cleanQ.length >= 2) {
      try {
        const osmUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(
          `${cleanQ}, Port Moresby, Papua New Guinea`
        )}&viewbox=147.10,-9.52,147.27,-9.34&bounded=1&countrycodes=pg&limit=8&addressdetails=1`;
        const resp = await fetch(osmUrl, {
          headers: { 'User-Agent': 'JoyRidePNG/1.0 (Port Moresby Dispatch)' },
          signal: AbortSignal.timeout(2500),
        });
        if (resp.ok) {
          const list = (await resp.json()) as Array<{
            place_id?: number;
            lat?: string;
            lon?: string;
            name?: string;
            display_name?: string;
            address?: {
              suburb?: string;
              city_district?: string;
              neighbourhood?: string;
              road?: string;
              quarter?: string;
            };
          }>;
          for (const item of list) {
            const lat = Number(item.lat);
            const lng = Number(item.lon);
            if (!isWithinPortMoresbyCityLimits(lat, lng)) continue;
            const suburb =
              item.address?.suburb ||
              item.address?.neighbourhood ||
              item.address?.quarter ||
              item.address?.city_district ||
              'Port Moresby';
            const roadPart = item.address?.road || '';
            const displayLabel =
              item.name ||
              roadPart ||
              (item.display_name ? item.display_name.split(',')[0].trim() : cleanQ);
            const addressParts = [roadPart, suburb, 'Port Moresby', 'Papua New Guinea'].filter(Boolean);
            const uniqueAddress = Array.from(new Set(addressParts)).join(', ');
            osmMatches.push({
              id: `osm-${item.place_id || `${lat.toFixed(4)}-${lng.toFixed(4)}`}`,
              name: displayLabel,
              suburb,
              address: uniqueAddress || item.display_name || `${displayLabel}, ${suburb}`,
              lat: Math.round(lat * 100000) / 100000,
              lng: Math.round(lng * 100000) / 100000,
              source: 'osm',
            });
          }
        }
      } catch {
        // Graceful fallback to local curated city-limit catalog when offline
      }
    }

    // Prioritize real OpenStreetMap Nominatim results so the map never shows conflicting/guessed pins.
    // Only fall back to curated Port Moresby landmarks when OSM is unavailable or returns fewer than 3 matches.
    const merged: PlaceSuggestion[] = [];
    const seenCandidate = (candidate: PlaceSuggestion) =>
      merged.some(
        (existing) =>
          (existing.name.toLowerCase() === candidate.name.toLowerCase() &&
            haversineKm(existing.lat, existing.lng, candidate.lat, candidate.lng) < 0.25) ||
          (existing.name.toLowerCase() === candidate.name.toLowerCase() &&
            existing.suburb.toLowerCase() === candidate.suburb.toLowerCase())
      );

    for (const candidate of osmMatches) {
      if (!seenCandidate(candidate)) {
        merged.push(candidate);
      }
      if (merged.length >= 10) break;
    }

    if (merged.length < 3) {
      for (const candidate of localMatches) {
        if (!seenCandidate(candidate)) {
          merged.push(candidate);
        }
        if (merged.length >= 8) break;
      }
    }

    cache.set(cacheKey, merged, cleanQ.length >= 2 ? 15 * 60 * 1000 : 60 * 60 * 1000);
    return merged;
  }

  app.get('/api/places/suggest', async (req, res) => {
    const rawQ = String(req.query.q || '').trim().slice(0, 140);
    const suggestions = await searchPortMoresbyCityPlaces(rawQ);
    res.json({
      suggestions,
      city_limits: {
        city: 'Port Moresby (NCD)',
        radius_km: 25,
      },
    });
  });

  app.get('/api/places/geocode', async (req, res) => {
    const rawQ = String(req.query.q || '').trim();
    if (rawQ.length < 2 || rawQ.length > 140) {
      return res.json({ match: null, suggestions: [] });
    }
    const suggestions = await searchPortMoresbyCityPlaces(rawQ);
    const top = suggestions[0] || null;
    return res.json({
      match: top
        ? {
            lat: top.lat,
            lng: top.lng,
            name: top.name,
            suburb: top.suburb,
            address: top.address,
            source: top.source,
          }
        : null,
      suggestions,
    });
  });

  app.get('/api/places/reverse', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || !isWithinPortMoresbyCityLimits(lat, lng)) {
      return res.status(400).json({ error: 'Coordinates must be within Port Moresby city limits (NCD).' });
    }

    const rLat = Math.round(lat * 100000) / 100000;
    const rLng = Math.round(lng * 100000) / 100000;
    const cacheKey = `reverse:${rLat.toFixed(4)},${rLng.toFixed(4)}`;
    const cached = cache.get<{
      lat: number;
      lng: number;
      name: string;
      road: string;
      suburb: string;
      address: string;
      label: string;
      source: string;
    }>(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    let nearestPlace = PORT_MORESBY_CITY_PLACES[0];
    let nearestDist = haversineKm(rLat, rLng, nearestPlace.lat, nearestPlace.lng);
    for (const p of PORT_MORESBY_CITY_PLACES.slice(1)) {
      const d = haversineKm(rLat, rLng, p.lat, p.lng);
      if (d < nearestDist) {
        nearestPlace = p;
        nearestDist = d;
      }
    }

    try {
      const revUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${rLat}&lon=${rLng}&zoom=18&addressdetails=1`;
      const resp = await fetch(revUrl, {
        headers: {
          'User-Agent': 'JoyRidePNG/1.0 (Port Moresby Dispatch)',
          'Accept-Language': 'en',
        },
        signal: AbortSignal.timeout(3000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          name?: string;
          display_name?: string;
          address?: {
            house_number?: string;
            road?: string;
            pedestrian?: string;
            residential?: string;
            highway?: string;
            footway?: string;
            suburb?: string;
            neighbourhood?: string;
            quarter?: string;
            city_district?: string;
          };
        };
        const addr = data.address || {};
        const road =
          addr.road || addr.pedestrian || addr.residential || addr.highway || addr.footway || '';
        const suburb =
          addr.suburb || addr.neighbourhood || addr.quarter || addr.city_district || nearestPlace.suburb;
        const streetName =
          data.name && road && data.name.toLowerCase() !== road.toLowerCase()
            ? `${data.name} (${road})`
            : addr.house_number && road
            ? `${addr.house_number} ${road}`
            : road || data.name || `Near ${nearestPlace.name}`;
        const addressParts = Array.from(
          new Set([streetName, suburb, 'Port Moresby', 'Papua New Guinea'].filter(Boolean))
        );
        const result = {
          lat: rLat,
          lng: rLng,
          name: streetName,
          road: road || streetName,
          suburb,
          address: addressParts.join(', '),
          label: `${streetName}, ${suburb}`,
          source: 'nominatim',
        };
        cache.set(cacheKey, result, 10 * 60 * 1000);
        return res.json(result);
      }
    } catch {
      // Fallback to nearest Port Moresby landmark & suburb when Nominatim is unreachable
    }

    const fallback = {
      lat: rLat,
      lng: rLng,
      name: `Near ${nearestPlace.name}`,
      road: `Near ${nearestPlace.name}`,
      suburb: nearestPlace.suburb,
      address: `${nearestPlace.address}`,
      label: `Near ${nearestPlace.name}, ${nearestPlace.suburb}`,
      source: 'fallback',
    };
    cache.set(cacheKey, fallback, 5 * 60 * 1000);
    return res.json(fallback);
  });

  async function resolveOsrmRoute(fromLat: number, fromLng: number, toLat: number, toLng: number) {
    const cacheKey = `osrm:${fromLat.toFixed(4)},${fromLng.toFixed(4)}:${toLat.toFixed(4)},${toLng.toFixed(4)}`;
    const cached = cache.get<{
      coordinates: [number, number][];
      distance_km: number;
      duration_min: number;
      source: 'osrm' | 'fallback';
    }>(cacheKey);
    if (cached) {
      return cached;
    }

    const fallbackCoords: [number, number][] = [
      [fromLat, fromLng],
      [toLat, toLng],
    ];
    const straightKm = round2(Math.max(0.8, haversineKm(fromLat, fromLng, toLat, toLng) * 1.28));
    const fallbackDuration = Math.max(4, Math.round((straightKm / 24) * 60));

    try {
      const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`;
      const resp = await fetch(osrmUrl, { signal: AbortSignal.timeout(3500) });
      if (resp.ok) {
        const data = (await resp.json()) as {
          code?: string;
          routes?: Array<{
            distance?: number;
            duration?: number;
            geometry?: { coordinates?: [number, number][] };
          }>;
        };
        const route = data.routes?.[0];
        const coords = route?.geometry?.coordinates;
        if (data.code === 'Ok' && Array.isArray(coords) && coords.length >= 2) {
          const latLngs: [number, number][] = coords.map(([lng, lat]) => [lat, lng]);
          const result = {
            coordinates: latLngs,
            distance_km: route?.distance ? round2(Math.max(0.5, route.distance / 1000)) : straightKm,
            duration_min: route?.duration ? Math.max(2, Math.round(route.duration / 60)) : fallbackDuration,
            source: 'osrm' as const,
          };
          cache.set(cacheKey, result, 15 * 60 * 1000);
          return result;
        }
      }
    } catch {
      // Graceful fallback when OSRM is unreachable
    }

    const fallbackResult = {
      coordinates: fallbackCoords,
      distance_km: straightKm,
      duration_min: fallbackDuration,
      source: 'fallback' as const,
    };
    cache.set(cacheKey, fallbackResult, 60 * 1000);
    return fallbackResult;
  }

  app.get('/api/routes/driving', async (req, res) => {
    const fromLat = Number(req.query.from_lat);
    const fromLng = Number(req.query.from_lng);
    const toLat = Number(req.query.to_lat);
    const toLng = Number(req.query.to_lng);
    if (
      !Number.isFinite(fromLat) ||
      !Number.isFinite(fromLng) ||
      !Number.isFinite(toLat) ||
      !Number.isFinite(toLng) ||
      fromLat < -12 ||
      fromLat > -6 ||
      toLat < -12 ||
      toLat > -6 ||
      fromLng < 144 ||
      fromLng > 150 ||
      toLng < 144 ||
      toLng > 150
    ) {
      return res.status(400).json({ error: 'Valid Port Moresby coordinates are required.' });
    }

    const result = await resolveOsrmRoute(fromLat, fromLng, toLat, toLng);
    return res.json(result);
  });

  app.get('/api/roads/port-moresby', async (_req, res) => {
    interface RoadCorridorDef {
      id: string;
      name: string;
      classification: 'national_highway' | 'registered_arterial';
      badge: string;
      waypoints: [number, number][];
    }
    interface RoadCorridorResponse {
      id: string;
      name: string;
      classification: 'national_highway' | 'registered_arterial';
      badge: string;
      coordinates: [number, number][];
    }

    const cacheKey = 'pom:national_roads_v1';
    const cached = cache.get<{ roads: RoadCorridorResponse[]; city: string }>(cacheKey);
    if (cached) {
      return res.json(cached);
    }

    const corridors: RoadCorridorDef[] = [
      {
        id: 'hubert-murray-hwy',
        name: 'Hubert Murray Highway',
        classification: 'national_highway',
        badge: 'National Highway',
        waypoints: [
          [-9.4835, 147.1765], // Badili
          [-9.4682, 147.1905], // 3 Mile / Manu
          [-9.4596, 147.1932], // Boroko
          [-9.4545, 147.1912], // 4 Mile
          [-9.4445, 147.2045], // Erima
          [-9.4515, 147.2090], // 6 Mile
          [-9.4434, 147.2200], // 7 Mile
          [-9.4035, 147.2320], // 9 Mile (Magi / Hubert Murray corridor)
        ],
      },
      {
        id: 'poreporena-fwy',
        name: 'Poreporena Freeway',
        classification: 'national_highway',
        badge: 'National Route',
        waypoints: [
          [-9.4698, 147.1544], // Konedobu
          [-9.4585, 147.1670], // Burns Peak corridor
          [-9.4465, 147.1775], // Hohola
          [-9.4379, 147.1837], // Waigani
        ],
      },
      {
        id: 'waigani-drive',
        name: 'Waigani Drive & Gerehu Corridor',
        classification: 'registered_arterial',
        badge: 'Registered Arterial',
        waypoints: [
          [-9.4465, 147.1775], // Hohola
          [-9.4350, 147.1865], // Holiday Inn / Waigani
          [-9.4292, 147.1778], // Waigani Market
          [-9.4066, 147.1704], // UPNG Waigani
          [-9.3854, 147.1636], // Gerehu
        ],
      },
      {
        id: 'sir-john-guise-dr',
        name: 'Sir John Guise Drive',
        classification: 'registered_arterial',
        badge: 'Registered Street',
        waypoints: [
          [-9.4379, 147.1837], // Vision City
          [-9.4355, 147.1850], // Waigani Central
          [-9.4316, 147.1889], // Waigani Gov Offices
        ],
      },
      {
        id: 'morea-tobo-rd',
        name: 'Morea Tobo Road (Airport Link)',
        classification: 'registered_arterial',
        badge: 'Registered Arterial',
        waypoints: [
          [-9.4445, 147.2045], // Erima
          [-9.4420, 147.2175], // Jacksons Domestic
          [-9.4434, 147.2200], // Jacksons International
          [-9.4472, 147.2116], // Airways
        ],
      },
      {
        id: 'taurama-rd',
        name: 'Taurama Road',
        classification: 'registered_arterial',
        badge: 'Registered Street',
        waypoints: [
          [-9.4682, 147.1920], // 3 Mile / PIH
          [-9.4709, 147.1883], // PMGH Korobosea
          [-9.4835, 147.2114], // Taurama Aquatic
        ],
      },
      {
        id: 'champion-ela-cbd',
        name: 'Champion Parade & Ela Beach Road',
        classification: 'registered_arterial',
        badge: 'CBD Registered Streets',
        waypoints: [
          [-9.4698, 147.1544], // Konedobu
          [-9.4754, 147.1476], // Town Wharf / Champion Parade
          [-9.4822, 147.1526], // Ela Beach Rd
          [-9.4812, 147.1715], // Koki
        ],
      },
      {
        id: 'wards-cameron-rd',
        name: 'Wards Road & Cameron Road (Gordons)',
        classification: 'registered_arterial',
        badge: 'Registered Streets',
        waypoints: [
          [-9.4465, 147.1775], // Hohola (Cameron Rd)
          [-9.4452, 147.1972], // Gordons Market
          [-9.4470, 147.1986], // Gordons Plaza (Wards Rd)
          [-9.4596, 147.1932], // Boroko
        ],
      },
    ];

    const snapCorridor = async (c: RoadCorridorDef): Promise<RoadCorridorResponse> => {
      try {
        const coordString = c.waypoints.map(([lat, lng]) => `${lng},${lat}`).join(';');
        const url = `https://router.project-osrm.org/route/v1/driving/${coordString}?overview=full&geometries=geojson`;
        const resp = await fetch(url, { signal: AbortSignal.timeout(3000) });
        if (resp.ok) {
          const data = (await resp.json()) as {
            code?: string;
            routes?: Array<{ geometry?: { coordinates?: [number, number][] } }>;
          };
          const raw = data.routes?.[0]?.geometry?.coordinates;
          if (data.code === 'Ok' && Array.isArray(raw) && raw.length >= 2) {
            return {
              id: c.id,
              name: c.name,
              classification: c.classification,
              badge: c.badge,
              coordinates: raw.map(([lng, lat]) => [lat, lng]),
            };
          }
        }
      } catch {
        // Fallback to exact corridor waypoints
      }
      return {
        id: c.id,
        name: c.name,
        classification: c.classification,
        badge: c.badge,
        coordinates: c.waypoints,
      };
    };

    const roads = await Promise.all(corridors.map(snapCorridor));
    const payload = { roads, city: 'Port Moresby (NCD)' };
    cache.set(cacheKey, payload, 24 * 60 * 60 * 1000);
    return res.json(payload);
  });

  app.get('/api/pricing/public', (_req, res) => {
    const commission_pct = round2(db.pricing.commission_pct);
    const driver_share_pct = round2(Math.max(0, 100 - commission_pct));
    res.json({
      pricing_model: 'distance_per_km',
      commission_pct,
      company_share_pct: commission_pct,
      driver_share_pct,
      owner_share_pct: driver_share_pct,
      base_fare: db.pricing.base_fare,
      per_km: db.pricing.per_km,
      per_min: db.pricing.per_min,
      min_fare: db.pricing.min_fare,
      currency: 'PGK',
    });
  });

  app.post('/api/trips/estimate', async (req, res) => {
    const parsed = estimateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid route coordinates.' });
    }
    const {
      pickup_lat,
      pickup_lng,
      dropoff_lat,
      dropoff_lng,
      vehicle_class,
      promo_code,
      service_mode,
      charter_hours,
    } = parsed.data;
    if (!isWithinPortMoresbyCityLimits(pickup_lat, pickup_lng) || !isWithinPortMoresbyCityLimits(dropoff_lat, dropoff_lng)) {
      return res.status(400).json({
        error: 'JoyRide PNG rides are limited to Port Moresby city limits (within 25 km of NCD city centre).',
      });
    }
    const promoInput = (promo_code || '').toUpperCase();
    const promo = promoInput ? db.promos.find((p) => p.code === promoInput && p.active) || null : null;
    const osrmRoute = await resolveOsrmRoute(pickup_lat, pickup_lng, dropoff_lat, dropoff_lng);

    const estimate = calculateFareBackend(
      pickup_lat,
      pickup_lng,
      dropoff_lat,
      dropoff_lng,
      vehicle_class,
      db,
      promo,
      service_mode,
      charter_hours,
      osrmRoute
    );
    const all_classes = VEHICLE_CLASSES.map((vc) => ({
      vehicle_class: vc,
      ...db.pricing.vehicle_multipliers[vc],
      estimate: calculateFareBackend(
        pickup_lat,
        pickup_lng,
        dropoff_lat,
        dropoff_lng,
        vc,
        db,
        promo,
        service_mode,
        charter_hours,
        osrmRoute
      ),
    }));
    res.json({
      estimate,
      all_classes,
      route_source: osrmRoute.source,
      pricing: { ...db.pricing, active_surge_multiplier: computeEffectiveSurge(db) },
      promo_valid: promoInput ? Boolean(promo) : null,
    });
  });

  function offerTripToNextDriver(trip: TripRecord): StoredDriver | null {
    const activeDriverIds = getActiveTripDriverIdSet(db.trips);
    const best = selectBestDriverForTrip(trip, db.drivers, activeDriverIds, computeDriverLevel, Date.now());
    if (!best) {
      trip.offered_driver_id = null;
      trip.offer_expires_at = null;
      return null;
    }
    trip.offered_driver_id = best.driver.id;
    trip.offer_expires_at = new Date(Date.now() + 30_000).toISOString();
    const etaMin = Math.max(2, Math.round((best.distance_km / 28) * 60));
    broadcastEvent(
      'trip:offer',
      {
        trip: sanitizeTripForRole(trip, 'driver'),
        driver_id: best.driver.id,
        eta_min: etaMin,
        offer_expires_at: trip.offer_expires_at,
      },
      `Dispatch offered ${trip.id} to ${best.driver.name} (ETA ${etaMin} min, 30s window)`
    );
    return best.driver;
  }

  app.post('/api/trips/request', requireAuth(['rider']), async (req: AuthedRequest, res) => {
    if (db.emergency_shutdown) {
      return res.status(503).json({ error: 'JoyRide PNG dispatch is temporarily paused for emergency maintenance.' });
    }
    // Explicitly reject any attempt by frontend to tamper with fare/earnings
    if ('fare' in req.body || 'driver_earning' in req.body || 'admin_commission' in req.body) {
      return res.status(400).json({ error: 'Fare is calculated exclusively by the backend.' });
    }
    const parsed = tripRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid trip request.' });
    }
    const input = parsed.data;
    if (
      !isWithinPortMoresbyCityLimits(input.pickup_lat, input.pickup_lng) ||
      !isWithinPortMoresbyCityLimits(input.dropoff_lat, input.dropoff_lng)
    ) {
      return res.status(400).json({
        error: 'JoyRide PNG rides are available within Port Moresby city limits (NCD) only.',
      });
    }
    const rider = db.users.find((u) => u.id === req.session?.sub);
    if (!rider) return res.status(404).json({ error: 'Rider account not found.' });
    if (rider.is_blocked) return res.status(403).json({ error: 'Your account is blocked.' });

    const providedPassengerName = input.passenger_name?.trim() || '';
    const isGuestPlaceholder = /^guest\s+[a-z0-9]{4,}$/i.test(rider.name.trim());
    const resolvedRiderName = providedPassengerName || (isGuestPlaceholder ? '' : rider.name.trim());
    if (resolvedRiderName.length < 2) {
      return res.status(400).json({ error: 'Please enter your name before requesting a ride.' });
    }
    if (providedPassengerName && rider.role === 'rider' && rider.name !== providedPassengerName) {
      rider.name = providedPassengerName;
    }

    const resolvedServiceMode: ServiceTierMode =
      input.scheduled_for ? 'scheduled' : input.service_mode === 'charter' ? 'charter' : 'instant';
    const resolvedCharterHours = resolvedServiceMode === 'charter' ? input.charter_hours || 2 : undefined;
    const resolvedCharterStops =
      resolvedServiceMode === 'charter' && input.charter_stops ? input.charter_stops.trim() : undefined;

    const promoInput = (input.promo_code || '').toUpperCase();
    const promo = promoInput ? db.promos.find((p) => p.code === promoInput && p.active) || null : null;
    const osrmRoute = await resolveOsrmRoute(
      input.pickup_lat,
      input.pickup_lng,
      input.dropoff_lat,
      input.dropoff_lng
    );
    const estimate = calculateFareBackend(
      input.pickup_lat,
      input.pickup_lng,
      input.dropoff_lat,
      input.dropoff_lng,
      input.vehicle_class,
      db,
      promo,
      resolvedServiceMode,
      resolvedCharterHours,
      osrmRoute
    );

    // Handle Scheduled Ride Booking
    if (input.scheduled_for) {
      const sched: ScheduledTripRecord = {
        id: `sch_${Date.now().toString(36)}`,
        rider_id: rider.id,
        rider_name: resolvedRiderName,
        pickup_lat: input.pickup_lat,
        pickup_lng: input.pickup_lng,
        pickup_address: input.pickup_address,
        dropoff_lat: input.dropoff_lat,
        dropoff_lng: input.dropoff_lng,
        dropoff_address: input.dropoff_address,
        vehicle_class: input.vehicle_class,
        service_mode: 'scheduled',
        charter_stops: resolvedCharterStops,
        scheduled_for: input.scheduled_for,
        estimated_fare: estimate.fare,
        status: 'scheduled',
        created_at: new Date().toISOString(),
      };
      db.scheduled_trips.unshift(sched);
      saveDatabase(db);
      return res.status(201).json({ scheduled_trip: sched });
    }

    const existingActive = db.trips.find(
      (t) =>
        t.rider_id === rider.id &&
        ['searching', 'accepted', 'arrived', 'started', 'completed'].includes(t.status)
    );
    if (existingActive) {
      return res.status(409).json({ error: 'You already have an active trip.', trip: existingActive });
    }

    if (promo) promo.uses += 1;

    // Unrealistic trip distance fraud flag (> 80km inside Port Moresby)
    const fraudFlagged = estimate.distance_km > 80;
    const fraudReason = fraudFlagged ? `Unrealistic Port Moresby distance (${estimate.distance_km} km)` : null;

    const startPin = String(crypto.randomInt(1000, 9999));
    const shareCode = `POM-${crypto.randomInt(1000, 9999)}`;
    const now = new Date().toISOString();

    const trip: TripRecord = {
      id: `trip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      rider_id: rider.id,
      rider_name: resolvedRiderName,
      rider_phone: maskPhone(decryptField(rider.phone_encrypted)),
      driver_id: null,
      driver_name: null,
      driver_phone: null,
      driver_avatar: null,
      driver_photo_verified: false,
      vehicle_type: null,
      vehicle_class: input.vehicle_class,
      vehicle_plate: null,
      driver_rating: null,
      pickup_lat: input.pickup_lat,
      pickup_lng: input.pickup_lng,
      pickup_address: input.pickup_address,
      dropoff_lat: input.dropoff_lat,
      dropoff_lng: input.dropoff_lng,
      dropoff_address: input.dropoff_address,
      zone_name: estimate.zone_name,
      status: 'searching',
      start_pin: startPin,
      pin_verified: false,
      share_code: shareCode,
      split_count: input.split_count,
      search_radius_km: 5,
      fare: estimate.fare,
      gst_amount: estimate.gst_amount,
      gst_pct_applied: estimate.gst_pct ?? (db.pricing.gst_pct ?? 10),
      surge_multiplier: estimate.surge_multiplier,
      zone_multiplier: estimate.zone_multiplier,
      vehicle_multiplier: estimate.vehicle_multiplier,
      base_fare_applied: estimate.base_fare,
      distance_fare_applied: estimate.distance_fare,
      duration_fare_applied: estimate.duration_fare,
      discount_applied: estimate.discount,
      promo_code: estimate.promo_code,
      driver_earning: estimate.driver_earning,
      admin_commission: estimate.admin_commission,
      commission_pct_applied: estimate.commission_pct,
      distance_km: estimate.distance_km,
      duration_min: estimate.duration_min,
      payment_method: null,
      payment_status: 'unpaid',
      rider_rated: false,
      fraud_flagged: fraudFlagged,
      fraud_reason: fraudReason,
      service_mode: resolvedServiceMode,
      charter_hours: resolvedCharterHours,
      charter_stops: resolvedCharterStops,
      created_at: now,
      updated_at: now,
    };

    db.trips.unshift(trip);
    if (fraudFlagged && fraudReason) {
      createFraudAlert({ type: 'unrealistic_trip', severity: 'medium', trip_id: trip.id, user_id: rider.id, summary: fraudReason });
    }

    // Check for Auto-Accept among AVAILABLE (non-busy, fresh-GPS) approved online drivers
    const activeDriverIds = getActiveTripDriverIdSet(db.trips);
    const autoDriver = db.drivers
      .filter(
        (d) =>
          d.auto_accept &&
          trip.distance_km <= d.max_distance_km &&
          isDriverDispatchEligible(d, activeDriverIds, Date.now())
      )
      .sort((a, b) => {
        const distA = haversineKm(trip.pickup_lat, trip.pickup_lng, a.lat, a.lng);
        const distB = haversineKm(trip.pickup_lat, trip.pickup_lng, b.lat, b.lng);
        return distA - distB || b.rating - a.rating;
      })[0];

    if (autoDriver) {
      trip.status = 'accepted';
      trip.driver_id = autoDriver.id;
      trip.driver_name = autoDriver.name;
      trip.driver_phone = maskPhone(decryptField(autoDriver.phone_encrypted));
      trip.driver_avatar = autoDriver.avatar_url;
      trip.driver_photo_verified = autoDriver.photo_verified;
      trip.vehicle_type = autoDriver.vehicle_type;
      trip.vehicle_plate = autoDriver.vehicle_plate;
      trip.driver_rating = autoDriver.rating;
      syncTripDriverTelemetry(trip, autoDriver);
      cache.delPrefix('nearby:');
      saveDatabase(db);
      const sanitizedAuto = sanitizeDriver(autoDriver);
      broadcastEvent('trip:accepted', { trip: sanitizeTripForRole(trip, 'driver'), driver: sanitizedAuto }, `${autoDriver.name} auto-accepted ${trip.id}`);
      broadcastEvent('trip:status_changed', { trip: sanitizeTripForRole(trip, 'driver'), driver: sanitizedAuto }, `Trip ${trip.id} auto-accepted`);
      broadcastEvent(
        'driver:online_status',
        {
          driver_id: autoDriver.id,
          name: autoDriver.name,
          is_online: autoDriver.is_online,
          is_busy: true,
          availability_status: 'busy',
          lat: autoDriver.lat,
          lng: autoDriver.lng,
          status: autoDriver.status,
        },
        `${autoDriver.name} (${autoDriver.vehicle_plate}) is now BUSY on ${trip.id}`
      );
      return res.status(201).json({ trip, queued_for_dispatch: false });
    }

    const availableDriversCount = db.drivers.filter(
      (d) =>
        trip.distance_km <= d.max_distance_km &&
        isDriverDispatchEligible(d, activeDriverIds, Date.now())
    ).length;
    const queuedForDispatch = availableDriversCount === 0;

    trip.declined_driver_ids = [];
    offerTripToNextDriver(trip);
    saveDatabase(db);
    // Broadcast trip:requested WITHOUT start_pin to drivers
    broadcastEvent(
      'trip:requested',
      { trip: sanitizeTripForRole(trip, 'driver'), queued_for_dispatch: queuedForDispatch },
      `New ${getCabCategoryLabel(input.vehicle_class)} booking by ${rider.name}: ${trip.pickup_address} -> ${trip.dropoff_address} (K ${trip.fare.toFixed(2)})${queuedForDispatch ? ' — queued for next available driver' : ''}`
    );
    broadcastEvent(
      'trip:status_changed',
      { trip: sanitizeTripForRole(trip, 'driver'), queued_for_dispatch: queuedForDispatch },
      `Trip ${trip.id} status -> ${queuedForDispatch ? 'searching (queued for next available driver)' : 'searching'}`
    );
    res.status(201).json({ trip, queued_for_dispatch: queuedForDispatch, available_drivers_count: availableDriversCount });
  });

  app.post('/api/trips/:id/decline', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip || trip.status !== 'searching') {
      return res.status(404).json({ error: 'Searching trip not found.' });
    }
    const driverId = req.session?.driverId || '';
    trip.declined_driver_ids = Array.from(new Set([...(trip.declined_driver_ids || []), driverId]));
    const nextDriver = offerTripToNextDriver(trip);
    saveDatabase(db);
    return res.json({ declined: true, reassigned_to: nextDriver?.id || null, offer_expires_at: trip.offer_expires_at });
  });

  function computeBearingDeg(lat1: number, lng1: number, lat2: number, lng2: number): number | null {
    if (Math.abs(lat1 - lat2) < 0.00001 && Math.abs(lng1 - lng2) < 0.00001) return null;
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const toDeg = (rad: number) => (rad * 180) / Math.PI;
    const y = Math.sin(toRad(lng2 - lng1)) * Math.cos(toRad(lat2));
    const x =
      Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
      Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lng2 - lng1));
    return Math.round(((toDeg(Math.atan2(y, x)) + 360) % 360) * 10) / 10;
  }

  function syncTripDriverTelemetry(
    trip: TripRecord,
    driver: StoredDriver,
    prevLat?: number,
    prevLng?: number
  ): void {
    const targetLat = trip.status === 'started' ? trip.dropoff_lat : trip.pickup_lat;
    const targetLng = trip.status === 'started' ? trip.dropoff_lng : trip.pickup_lng;
    const straightKm = haversineKm(driver.lat, driver.lng, targetLat, targetLng);
    const roadKm = round2(straightKm * 1.25);
    const etaMin = roadKm < 0.08 ? 0 : Math.max(1, Math.round((roadKm / 26) * 60));
    const motionHeading =
      typeof prevLat === 'number' && typeof prevLng === 'number'
        ? computeBearingDeg(prevLat, prevLng, driver.lat, driver.lng)
        : computeBearingDeg(driver.lat, driver.lng, targetLat, targetLng);

    trip.driver_lat = driver.lat;
    trip.driver_lng = driver.lng;
    if (motionHeading !== null) trip.driver_heading_deg = motionHeading;
    trip.driver_distance_km = roadKm;
    trip.driver_eta_min = etaMin;
    trip.driver_updated_at = new Date().toISOString();
  }

  function transitionTrip(trip: TripRecord, nextStatus: TripStatus): { ok: true } | { ok: false; error: string } {
    const allowed = VALID_TRANSITIONS[trip.status] || [];
    if (!allowed.includes(nextStatus)) {
      return { ok: false, error: `Invalid transition: "${trip.status}" cannot move to "${nextStatus}".` };
    }
    trip.status = nextStatus;
    trip.updated_at = new Date().toISOString();
    return { ok: true };
  }

  function reassignWaitingOffersFromBusyDriver(busyDriverId: string, acceptedTripId: string) {
    for (const waiting of db.trips) {
      if (
        waiting.id !== acceptedTripId &&
        waiting.status === 'searching' &&
        waiting.offered_driver_id === busyDriverId
      ) {
        offerTripToNextDriver(waiting);
      }
    }
  }

  function autoAllocateNextQueuedTripToDriver(driver: StoredDriver, reason: string): TripRecord | null {
    const activeDriverIds = getActiveTripDriverIdSet(db.trips);
    const nextTrip = selectFifoQueuedTripForDriver(db.trips, driver, activeDriverIds, Date.now());
    if (!nextTrip) return null;

    const nowIso = new Date().toISOString();
    nextTrip.status = 'accepted';
    nextTrip.driver_id = driver.id;
    nextTrip.driver_name = driver.name;
    nextTrip.driver_phone = maskPhone(decryptField(driver.phone_encrypted));
    nextTrip.driver_avatar = driver.avatar_url;
    nextTrip.driver_photo_verified = driver.photo_verified;
    nextTrip.vehicle_type = driver.vehicle_type;
    nextTrip.vehicle_plate = driver.vehicle_plate;
    nextTrip.driver_rating = driver.rating;
    nextTrip.offered_driver_id = null;
    nextTrip.offer_expires_at = null;
    nextTrip.updated_at = nowIso;
    syncTripDriverTelemetry(nextTrip, driver);
    cache.delPrefix('nearby:');

    const prevEntry = db.audit_logs.find((a) => Boolean(a.entry_hash));
    const prevHash = prevEntry?.entry_hash || 'GENESIS';
    const auditEntry: AuditLogRecord = {
      id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      actor_id: 'system_dispatch',
      actor_name: 'Admin Auto-Dispatch',
      actor_role: 'system',
      action: 'ADMIN_AUTO_ALLOCATE_TRIP',
      target_id: nextTrip.id,
      details: `Auto-allocated queued trip ${nextTrip.id} to ${driver.name} (${driver.vehicle_plate}) — trigger: ${reason}`.slice(0, 260),
      ip: '127.0.0.1',
      prev_hash: prevHash,
      created_at: nowIso,
    };
    auditEntry.entry_hash = computeAuditHash(prevHash, auditEntry);
    db.audit_logs.unshift(auditEntry);
    if (db.audit_logs.length > 300) db.audit_logs.length = 300;
    return nextTrip;
  }

  function broadcastAutoAllocatedTrip(trip: TripRecord, driver: StoredDriver, reason: string): void {
    const sanitizedDriver = sanitizeDriver(driver);
    const safeTrip = sanitizeTripForRole(trip, 'driver');
    broadcastEvent(
      'trip:accepted',
      { trip: safeTrip, driver: sanitizedDriver, auto_allocated: true, allocation_reason: reason },
      `Auto-allocated queued trip ${trip.id} to ${driver.name} (${driver.vehicle_plate})`
    );
    broadcastEvent(
      'trip:status_changed',
      { trip: safeTrip, driver: sanitizedDriver, auto_allocated: true, allocation_reason: reason },
      `Trip ${trip.id} auto-allocated -> accepted (${driver.name})`
    );
    broadcastEvent(
      'driver:online_status',
      {
        driver_id: driver.id,
        name: driver.name,
        is_online: driver.is_online,
        is_busy: true,
        availability_status: 'busy',
        lat: driver.lat,
        lng: driver.lng,
        status: driver.status,
      },
      `${driver.name} (${driver.vehicle_plate}) auto-assigned to queued trip ${trip.id}`
    );
  }

  app.post('/api/trips/:id/accept', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const driver = db.drivers.find((d) => d.id === req.session?.driverId);
    if (!driver) return res.status(404).json({ error: 'Driver profile not found.' });
    if (driver.status !== 'approved' || !driver.is_online) {
      return res.status(403).json({ error: 'Driver must be approved and online to accept trips.' });
    }
    if (isDriverBusy(driver.id)) {
      return res.status(409).json({
        error: 'You are currently busy on another active trip. Complete drop-off before accepting a new order.',
      });
    }
    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.driver_id && trip.driver_id !== driver.id) {
      return res.status(409).json({ error: 'Trip already accepted by another driver.' });
    }
    const check = transitionTrip(trip, 'accepted');
    if (!check.ok) return res.status(400).json({ error: check.error });

    // Collusion detection: same device or repeated identical rider-driver route (>= 4 times)
    const riderUser = db.users.find((u) => u.id === trip.rider_id);
    const driverUser = db.users.find((u) => u.id === driver.user_id);
    if (riderUser?.device_id && driverUser?.device_id && riderUser.device_id === driverUser.device_id) {
      trip.fraud_flagged = true;
      trip.fraud_reason = 'Rider & Driver share same device ID (possible collusion)';
      createFraudAlert({ type: 'collusion', severity: 'high', trip_id: trip.id, driver_id: driver.id, user_id: riderUser.id, summary: trip.fraud_reason });
    }

    trip.driver_id = driver.id;
    trip.driver_name = driver.name;
    trip.driver_phone = maskPhone(decryptField(driver.phone_encrypted));
    trip.driver_avatar = driver.avatar_url;
    trip.driver_photo_verified = driver.photo_verified;
    trip.vehicle_type = driver.vehicle_type;
    trip.vehicle_plate = driver.vehicle_plate;
    trip.driver_rating = driver.rating;
    trip.offered_driver_id = null;
    trip.offer_expires_at = null;
    syncTripDriverTelemetry(trip, driver);
    cache.delPrefix('nearby:');

    // Notify another available vehicle for any other searching trips previously offered to this now-busy driver
    reassignWaitingOffersFromBusyDriver(driver.id, trip.id);
    saveDatabase(db);

    const sanitizedDriver = sanitizeDriver(driver);
    broadcastEvent(
      'trip:accepted',
      { trip: sanitizeTripForRole(trip, 'driver'), driver: sanitizedDriver },
      `${driver.name} (${driver.vehicle_plate}) accepted trip ${trip.id}`
    );
    broadcastEvent(
      'trip:status_changed',
      { trip: sanitizeTripForRole(trip, 'driver'), driver: sanitizedDriver },
      `Trip ${trip.id} status -> accepted`
    );
    broadcastEvent(
      'driver:online_status',
      {
        driver_id: driver.id,
        name: driver.name,
        is_online: driver.is_online,
        is_busy: true,
        availability_status: 'busy',
        lat: driver.lat,
        lng: driver.lng,
        status: driver.status,
      },
      `${driver.name} (${driver.vehicle_plate}) is now BUSY on ${trip.id}`
    );
    res.json({ trip: sanitizeTripForRole(trip, 'driver'), driver: sanitizedDriver });
  });

  app.post('/api/trips/:id/arrived', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.driver_id !== req.session?.driverId) {
      return res.status(403).json({ error: 'Only the assigned driver can mark arrival.' });
    }
    const check = transitionTrip(trip, 'arrived');
    if (!check.ok) return res.status(400).json({ error: check.error });

    const driver = db.drivers.find((d) => d.id === trip.driver_id);
    if (driver) {
      driver.lat = trip.pickup_lat;
      driver.lng = trip.pickup_lng;
      driver.last_loc_ts = Date.now();
      syncTripDriverTelemetry(trip, driver);
    }
    cache.delPrefix('nearby:');
    saveDatabase(db);
    broadcastEvent(
      'trip:status_changed',
      { trip: sanitizeTripForRole(trip, 'driver'), driver: driver ? sanitizeDriver(driver) : undefined },
      `Trip ${trip.id} status -> arrived (awaiting 4-digit Rider PIN)`
    );
    res.json({ trip: sanitizeTripForRole(trip, 'driver') });
  });

  // Strict Trip PIN Verification required to transition arrived -> started + begin metered trip calculation from pickup!
  app.post('/api/trips/:id/start', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const parsed = startTripSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || '4-digit Rider PIN required.' });
    }
    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.driver_id !== req.session?.driverId) {
      return res.status(403).json({ error: 'Only the assigned driver can start this trip.' });
    }
    if (trip.start_pin && parsed.data.pin !== trip.start_pin) {
      return res.status(403).json({ error: 'Incorrect 4-digit Rider verification PIN. Ask passenger for their PIN.' });
    }
    const check = transitionTrip(trip, 'started');
    if (!check.ok) return res.status(400).json({ error: check.error });

    const nowIso = new Date().toISOString();
    trip.pin_verified = true;
    trip.started_at = nowIso;
    trip.actual_distance_km = 0;
    trip.actual_duration_min = 0;
    trip.meter_last_lat = trip.pickup_lat;
    trip.meter_last_lng = trip.pickup_lng;
    trip.live_meter_fare = trip.base_fare_applied > 0 ? trip.base_fare_applied : 0;

    const driver = db.drivers.find((d) => d.id === trip.driver_id);
    if (driver) {
      driver.lat = trip.pickup_lat;
      driver.lng = trip.pickup_lng;
      driver.last_loc_ts = Date.now();
      syncTripDriverTelemetry(trip, driver);
    }
    cache.delPrefix('nearby:');
    saveDatabase(db);

    const safeTrip = sanitizeTripForRole(trip, 'driver');
    broadcastEvent('trip:status_changed', { trip: safeTrip, driver: driver ? sanitizeDriver(driver) : undefined }, `Trip ${trip.id} commenced from pickup (meter started)`);
    broadcastEvent('trip:meter_update', { trip: safeTrip }, `Meter initialized at pickup for ${trip.id}`);
    res.json({ trip: safeTrip });
  });

  app.post('/api/trips/:id/complete', requireAuth(['driver']), (req: AuthedRequest, res) => {
    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.driver_id !== req.session?.driverId) {
      return res.status(403).json({ error: 'Only the assigned driver can complete this trip.' });
    }
    const check = transitionTrip(trip, 'completed');
    if (!check.ok) return res.status(400).json({ error: check.error });

    const nowIso = new Date().toISOString();
    const driver = db.drivers.find((d) => d.id === trip.driver_id);

    // Finalize pickup-to-dropoff metered calculation
    const elapsedMin = trip.started_at
      ? Math.max(1, Math.round((Date.parse(nowIso) - Date.parse(trip.started_at)) / 60000))
      : trip.duration_min;
    const finalDistanceKm = round2(Math.max(trip.distance_km, trip.actual_distance_km || 0));
    const finalDurationMin = Math.max(trip.duration_min, elapsedMin);
    const finalizedMeter = calculateMeteredTripFare(trip, finalDistanceKm, finalDurationMin, db);

    trip.completed_at = nowIso;
    trip.actual_distance_km = finalDistanceKm;
    trip.actual_duration_min = finalDurationMin;
    trip.distance_km = finalDistanceKm;
    trip.duration_min = finalDurationMin;
    trip.distance_fare_applied = finalizedMeter.distance_fare;
    trip.duration_fare_applied = finalizedMeter.duration_fare;
    trip.fare = finalizedMeter.fare;
    trip.gst_amount = finalizedMeter.gst_amount;
    trip.driver_earning = finalizedMeter.driver_earning;
    trip.admin_commission = finalizedMeter.admin_commission;
    trip.live_meter_fare = finalizedMeter.fare;
    trip.receipt_number = trip.receipt_number || buildReceiptNumber(trip.id);
    trip.receipt_generated_at = nowIso;

    if (driver) {
      driver.lat = trip.dropoff_lat;
      driver.lng = trip.dropoff_lng;
      driver.last_loc_ts = Date.now();
      driver.total_trips += 1;
      // Do NOT credit driver.wallet_balance or earnings here before payment method is settled;
      // cash vs digital/wallet settlement occurs atomically inside /pay or /webhooks/payment.
    }

    let payment = db.payments.find((p) => p.trip_id === trip.id);
    if (!payment) {
      payment = {
        id: `pay_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        trip_id: trip.id,
        rider_name: trip.rider_name,
        driver_id: trip.driver_id,
        driver_name: trip.driver_name,
        method: 'cash',
        amount: trip.fare,
        gst_amount: trip.gst_amount,
        driver_earning: trip.driver_earning,
        admin_commission: trip.admin_commission,
        status: 'pending',
        created_at: nowIso,
      };
      db.payments.unshift(payment);
    } else if (payment.status === 'pending') {
      payment.amount = trip.fare;
      payment.gst_amount = trip.gst_amount;
      payment.driver_earning = trip.driver_earning;
      payment.admin_commission = trip.admin_commission;
    }
    cache.delPrefix('nearby:');

    // Driver is now available again immediately after drop-off completion — auto-allocate oldest queued trip if any!
    let autoAllocatedTrip: TripRecord | null = null;
    if (driver) {
      autoAllocatedTrip = autoAllocateNextQueuedTripToDriver(driver, 'trip_completed');
    }
    const sanitizedDriver = driver ? sanitizeDriver(driver) : null;
    saveDatabase(db);

    const safeTrip = sanitizeTripForRole(trip, 'driver');
    broadcastEvent(
      'trip:status_changed',
      { trip: safeTrip, payment, driver: sanitizedDriver || undefined },
      `Trip ${trip.id} completed at drop-off — Fare K ${trip.fare.toFixed(2)} | Receipt ${trip.receipt_number}`
    );
    broadcastEvent(
      'trip:receipt_generated',
      {
        trip: safeTrip,
        receipt_number: trip.receipt_number,
        stage: 'completed',
        payment,
        driver: sanitizedDriver || undefined,
      },
      `Auto-receipt ${trip.receipt_number} generated at drop-off for ${trip.id}`
    );
    if (driver && sanitizedDriver) {
      if (autoAllocatedTrip) {
        broadcastAutoAllocatedTrip(autoAllocatedTrip, driver, 'trip_completed');
      } else {
        broadcastEvent(
          'driver:online_status',
          {
            driver_id: driver.id,
            name: driver.name,
            is_online: driver.is_online,
            is_busy: false,
            availability_status: driver.is_online ? 'available' : 'offline',
            lat: driver.lat,
            lng: driver.lng,
            status: driver.status,
          },
          `${driver.name} completed drop-off and is now AVAILABLE for the next order`
        );
      }
    }
    res.json({ trip: safeTrip, payment, driver: sanitizedDriver });
  });

  app.post('/api/trips/:id/pay', requireAuth(['rider', 'driver', 'admin']), async (req: AuthedRequest, res) => {
    const idemKey = getIdempotencyKey(req, `pay:${req.params.id}`);
    const existing = lookupIdempotency(idemKey);
    if (existing) return res.status(existing.status).json(existing.body);

    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (req.session?.role === 'rider' && trip.rider_id !== req.session.sub) {
      return res.status(403).json({ error: 'Not authorized to pay for this trip.' });
    }
    if (req.session?.role === 'driver' && trip.driver_id !== req.session.driverId) {
      return res.status(403).json({ error: 'Only the assigned driver can confirm cash/payment for this trip.' });
    }
    if (
      req.session?.role === 'admin' &&
      !isAdminSubRoleAllowed(req.session.adminSubRole || 'support', ADMIN_ACTION_ROLES.trip_pay_as_admin)
    ) {
      return res.status(403).json({ error: 'Finance or Operations Manager permission required to settle trip payments.' });
    }
    if (trip.status === 'paid' || trip.payment_status === 'paid') {
      return res.status(409).json({ error: 'Duplicate payment prevented: this trip is already paid.' });
    }
    if (trip.status !== 'completed') {
      return res.status(400).json({ error: `Cannot settle trip in '${trip.status}' state. Complete the trip first.` });
    }
    const parsedPay = tripPaySchema.safeParse(req.body && typeof req.body === 'object' ? req.body : {});
    if (!parsedPay.success) {
      return res.status(400).json({ error: parsedPay.error.issues[0]?.message || 'Invalid payment or tip amount.' });
    }
    const method = parsedPay.data.method as PaymentMethod;
    const tipAmount = roundPgk(parsedPay.data.tip_amount || 0);
    if (req.session?.role === 'driver' && tipAmount > 0) {
      return res.status(403).json({ error: 'Only the trip rider can add a driver tip.' });
    }
    const totalCharge = addPgk(trip.fare, tipAmount);
    // Fail closed in production for external digital rails unless backed by a verified webhook settlement bound to THIS trip, user, and amount
    if (process.env.NODE_ENV === 'production' && (method === 'mobile' || method === 'card')) {
      const refId = parsedPay.data.provider_tx_id?.trim();
      const verifiedForTrip = refId
        ? isPostgresConfigured()
          ? await verifyWebhookEventForTrip({
              eventId: refId,
              tripId: trip.id,
              userId: trip.rider_id,
              minAmountPgk: totalCharge,
            })
          : db.verified_webhook_events.includes(refId)
        : false;
      if (!verifiedForTrip) {
        return res.status(402).json({
          error: `Unverified ${method === 'card' ? 'Visa/Stripe' : 'CellMoni/KunduPei'} payment cannot be directly approved in production. Awaiting signed provider webhook settlement bound to this trip.`,
        });
      }
    }

    const payment = db.payments.find((p) => p.trip_id === trip.id);
    const driver = trip.driver_id ? db.drivers.find((d) => d.id === trip.driver_id) || null : null;
    const rider = db.users.find((u) => u.id === trip.rider_id) || null;
    const gstPct = typeof trip.gst_pct_applied === 'number' ? trip.gst_pct_applied : (db.pricing.gst_pct ?? 10);
    let ledger_txn_id: string;

    if (isPostgresConfigured()) {
      const pgRes = await executePgTripPaymentTx({
        tripId: trip.id,
        actorRole: req.session?.role || 'rider',
        actorSub: req.session?.sub || '',
        actorDriverId: req.session?.driverId,
        method,
        tipAmount,
        gstPct,
        idemKey,
        receiptNumber: buildReceiptNumber(trip.id),
      });
      if (pgRes.ok === false) {
        return res.status(pgRes.status).json({ error: pgRes.error });
      }
      trip.status = 'paid';
      trip.payment_method = method;
      trip.payment_status = 'paid';
      trip.tip_amount = tipAmount;
      trip.paid_at = pgRes.paidAt;
      trip.wallet_settled = true;
      trip.receipt_number = pgRes.receiptNumber;
      trip.receipt_generated_at = trip.receipt_generated_at || pgRes.paidAt;
      trip.updated_at = pgRes.paidAt;
      if (rider && typeof pgRes.newRiderBalance === 'number') {
        rider.wallet_balance = pgRes.newRiderBalance;
      }
      if (driver) {
        const earnDelta = addPgk(trip.driver_earning, tipAmount);
        driver.today_earnings = addPgk(driver.today_earnings, earnDelta);
        driver.weekly_earnings = addPgk(driver.weekly_earnings, earnDelta);
        driver.monthly_earnings = addPgk(driver.monthly_earnings, earnDelta);
        if (typeof pgRes.newDriverBalance === 'number') {
          driver.wallet_balance = pgRes.newDriverBalance;
        }
        if (typeof pgRes.newDriverCommissionDue === 'number') {
          driver.commission_due = pgRes.newDriverCommissionDue;
        }
      }
      if (payment) {
        payment.method = method;
        payment.status = 'paid';
        payment.tip_amount = tipAmount;
        payment.amount = totalCharge;
        payment.driver_earning = addPgk(trip.driver_earning, tipAmount);
      }
      if (pgRes.walletTxs.length > 0) {
        db.wallet_transactions.unshift(...pgRes.walletTxs);
      }
      db.ledger_entries.unshift(...pgRes.ledgerEntries);
      if (db.ledger_entries.length > 2000) db.ledger_entries.length = 2000;
      ledger_txn_id = pgRes.ledgerTxnId;
    } else {
      if (method === 'wallet') {
        if (!rider || pgkToToea(rider.wallet_balance) < pgkToToea(totalCharge)) {
          return res.status(400).json({
            error:
              tipAmount > 0
                ? `Insufficient JoyRide Wallet balance for fare + K ${tipAmount.toFixed(2)} tip. Top up or pick another method.`
                : 'Insufficient JoyRide Wallet balance. Top up or pick another method.',
          });
        }
        rider.wallet_balance = subPgk(rider.wallet_balance, totalCharge);
        db.wallet_transactions.unshift({
          id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          user_id: rider.id,
          type: 'trip_payment',
          amount: -totalCharge,
          description:
            tipAmount > 0
              ? `Trip payment + K ${tipAmount.toFixed(2)} tip · ${trip.dropoff_address}`
              : `Trip payment · ${trip.dropoff_address}`,
          method: 'JoyRide Wallet',
          created_at: new Date().toISOString(),
        });
      }
      const check = transitionTrip(trip, 'paid');
      if (!check.ok) return res.status(400).json({ error: check.error });

      const paidIso = new Date().toISOString();
      const settlement = buildTripSettlementAmounts({
        farePgk: trip.fare,
        driverEarningPgk: trip.driver_earning,
        tipPgk: tipAmount,
        gstPct,
      });

      trip.payment_method = method;
      trip.payment_status = 'paid';
      trip.tip_amount = tipAmount;
      trip.paid_at = paidIso;
      trip.receipt_number = trip.receipt_number || buildReceiptNumber(trip.id);
      trip.receipt_generated_at = trip.receipt_generated_at || paidIso;

      if (driver && !trip.wallet_settled) {
        const earnTotal = addPgk(trip.driver_earning, tipAmount);
        driver.today_earnings = addPgk(driver.today_earnings, earnTotal);
        driver.weekly_earnings = addPgk(driver.weekly_earnings, earnTotal);
        driver.monthly_earnings = addPgk(driver.monthly_earnings, earnTotal);
        if (method === 'cash') {
          driver.commission_due = addPgk(driver.commission_due || 0, toeaToPgk(settlement.admin_commission_toea));
        } else {
          driver.wallet_balance = addPgk(driver.wallet_balance, earnTotal);
          db.wallet_transactions.unshift({
            id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
            user_id: driver.user_id,
            type: 'trip_earning',
            amount: earnTotal,
            description:
              tipAmount > 0
                ? `Driver share K ${trip.driver_earning.toFixed(2)} + K ${tipAmount.toFixed(2)} tip · ${trip.id}`
                : `Driver share K ${trip.driver_earning.toFixed(2)} · ${trip.id}`,
            method: method === 'wallet' ? 'JoyRide Wallet' : method.toUpperCase(),
            created_at: paidIso,
          });
        }
        trip.wallet_settled = true;
      }

      if (payment) {
        payment.method = method;
        payment.status = 'paid';
        payment.tip_amount = tipAmount;
        payment.amount = totalCharge;
        payment.driver_earning = addPgk(trip.driver_earning, tipAmount);
      }

      const debitAccount: 'customer_wallet' | 'customer_cash' | 'mobile_money_clearing' | 'stripe_clearing' =
        method === 'wallet'
          ? 'customer_wallet'
          : method === 'mobile'
          ? 'mobile_money_clearing'
          : method === 'card'
          ? 'stripe_clearing'
          : 'customer_cash';

      const ledgerLegs = buildBalancedTripPaymentLegs({
        tripId: trip.id,
        debitAccount,
        debitLabel: `Customer ${method} payment`,
        farePgk: trip.fare,
        driverEarningPgk: trip.driver_earning,
        tipPgk: tipAmount,
        gstPct,
      });

      ledger_txn_id = recordBalancedLedgerTx({
        reference_type: 'trip_payment',
        reference_id: trip.id,
        idempotency_key: idemKey || undefined,
        legs: ledgerLegs,
      });
    }

    const safeResponseTrip = sanitizeTripForRole(trip, req.session?.role === 'rider' ? 'rider' : 'driver');
    const responseBody = { trip: safeResponseTrip, payment, ledger_txn_id };
    recordIdempotency(idemKey, 200, responseBody);
    saveDatabase(db, { skipPgSnapshot: isPostgresConfigured() });
    const safeTrip = sanitizeTripForRole(trip, 'driver');
    const sanitizedDriver = driver ? sanitizeDriver(driver) : undefined;
    broadcastEvent(
      'trip:status_changed',
      {
        trip: safeTrip,
        payment,
        driver: sanitizedDriver,
      },
      tipAmount > 0
        ? `Trip ${trip.id} paid via ${method.toUpperCase()} (K ${trip.fare.toFixed(2)} + K ${tipAmount.toFixed(2)} tip)`
        : `Trip ${trip.id} paid via ${method.toUpperCase()} (K ${trip.fare.toFixed(2)})`
    );
    broadcastEvent(
      'trip:receipt_generated',
      {
        trip: safeTrip,
        receipt_number: trip.receipt_number,
        stage: 'paid',
        payment,
        driver: sanitizedDriver,
      },
      `Paid receipt ${trip.receipt_number} synced for Rider, Driver & Admin (${method.toUpperCase()})`
    );
    res.json(responseBody);
  });

  app.post('/api/trips/:id/cancel', requireAuth(['rider', 'driver', 'admin']), (req: AuthedRequest, res) => {
    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (req.session?.role === 'rider' && trip.rider_id !== req.session.sub) {
      return res.status(403).json({ error: 'You can only cancel your own trips.' });
    }
    if (req.session?.role === 'driver' && trip.driver_id !== req.session.driverId) {
      return res.status(403).json({ error: 'You can only cancel trips assigned to you.' });
    }
    const assignedDriverId = trip.driver_id;
    const check = transitionTrip(trip, 'cancelled');
    if (!check.ok) return res.status(400).json({ error: check.error });

    const actor = db.users.find((u) => u.id === req.session?.sub);
    if (actor) {
      actor.cancel_count += 1;
      if (actor.cancel_count >= 3) {
        createFraudAlert({
          type: 'cancel_abuse',
          severity: 'medium',
          user_id: actor.id,
          trip_id: trip.id,
          summary: `Repeated cancellation pattern detected for ${actor.name} (${actor.cancel_count} cancels)`,
        });
      }
    }
    cache.delPrefix('nearby:');
    const assignedDriver = assignedDriverId ? db.drivers.find((d) => d.id === assignedDriverId) : undefined;
    let autoAllocatedTrip: TripRecord | null = null;
    if (assignedDriver) {
      autoAllocatedTrip = autoAllocateNextQueuedTripToDriver(assignedDriver, 'assigned_trip_cancelled');
    }
    saveDatabase(db);
    broadcastEvent('trip:status_changed', { trip: sanitizeTripForRole(trip, 'driver') }, `Trip ${trip.id} cancelled by ${req.session?.role}`);
    if (assignedDriver) {
      if (autoAllocatedTrip) {
        broadcastAutoAllocatedTrip(autoAllocatedTrip, assignedDriver, 'assigned_trip_cancelled');
      } else {
        const sanitized = sanitizeDriver(assignedDriver);
        broadcastEvent(
          'driver:online_status',
          {
            driver_id: assignedDriver.id,
            name: assignedDriver.name,
            is_online: assignedDriver.is_online,
            is_busy: sanitized.is_busy,
            availability_status: sanitized.availability_status,
            lat: assignedDriver.lat,
            lng: assignedDriver.lng,
            status: assignedDriver.status,
          },
          `${assignedDriver.name} is now ${sanitized.availability_status?.toUpperCase()} after cancellation`
        );
      }
    }
    const cancellation_policy = evaluateCancellationRefundRule({
      tripStatus: 'cancelled',
      paymentStatus: trip.payment_status,
      farePgk: trip.fare,
      refundedPgk: trip.refunded_amount || 0,
    });
    res.json({ trip, cancellation_policy });
  });

  app.get('/api/trips/:id/receipt', requireAuth(['rider', 'driver', 'admin']), (req: AuthedRequest, res) => {
    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    const role = req.session?.role || 'rider';
    if (role === 'rider' && trip.rider_id !== req.session?.sub) {
      return res.status(403).json({ error: 'Not authorized to view this receipt.' });
    }
    if (role === 'driver' && trip.driver_id !== req.session?.driverId) {
      return res.status(403).json({ error: 'Not authorized to view this receipt.' });
    }
    const receipt = buildPassengerTaxReceipt(trip, {
      viewerRole: role,
      defaultGstPct: db.pricing.gst_pct ?? 10,
    });
    res.json({ receipt });
  });

  app.post('/api/trips/:id/rate', requireAuth(['rider']), (req: AuthedRequest, res) => {
    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.rider_id !== req.session?.sub) {
      return res.status(403).json({ error: 'Only the trip rider can submit a rating.' });
    }
    if (!['completed', 'paid'].includes(trip.status)) {
      return res.status(400).json({ error: 'Trip must be completed before rating.' });
    }
    const parsedRate = tripRateSchema.safeParse(req.body || {});
    if (!parsedRate.success) {
      return res.status(400).json({ error: parsedRate.error.issues[0]?.message || 'Valid star rating required.' });
    }
    const stars = parsedRate.data.stars;
    const comment = (parsedRate.data.comment || '').trim();
    const driver = db.drivers.find((d) => d.id === trip.driver_id);

    const rating: RatingRecord = {
      id: `rat_${Date.now()}`,
      trip_id: trip.id,
      from_user_id: trip.rider_id,
      from_user_name: trip.rider_name,
      to_user_id: driver?.user_id || '',
      stars,
      comment,
      created_at: new Date().toISOString(),
    };
    db.ratings.unshift(rating);
    trip.rider_rated = true;

    if (driver) {
      const totalScore = driver.rating * driver.rating_count + stars;
      driver.rating_count += 1;
      driver.rating = round2(totalScore / driver.rating_count);
      // Prompt 4: Auto-flag driver for Admin review if rating < 3.5 over >= 10 trips
      if (driver.rating < 3.5 && driver.total_trips >= 10 && !driver.flagged_for_review) {
        driver.flagged_for_review = true;
        createFraudAlert({
          type: 'low_rating',
          severity: 'high',
          driver_id: driver.id,
          summary: `${driver.name} dropped below 3.5★ (${driver.rating}★ over ${driver.total_trips} trips) — flagged for Admin review`,
        });
      }
    }
    saveDatabase(db);
    broadcastEvent('trip:rated', { trip_id: trip.id, driver_id: driver?.id, stars, driver_rating: driver?.rating }, `${trip.rider_name} rated ${driver?.name || 'driver'} ${stars}/5★`);
    res.status(201).json({ rating, driver: driver ? sanitizeDriver(driver) : null });
  });

  app.get('/api/trips/:id/messages', requireAuth(['rider', 'driver', 'admin']), (req: AuthedRequest, res) => {
    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (req.session?.role === 'rider' && trip.rider_id !== req.session.sub) return res.status(403).json({ error: 'Forbidden' });
    if (req.session?.role === 'driver' && trip.driver_id !== req.session.driverId) return res.status(403).json({ error: 'Forbidden' });
    res.json({ messages: db.messages.filter((m) => m.trip_id === req.params.id) });
  });

  app.post('/api/trips/:id/message', requireAuth(['rider', 'driver']), (req: AuthedRequest, res) => {
    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (req.session?.role === 'rider' && trip.rider_id !== req.session.sub) return res.status(403).json({ error: 'Forbidden' });
    if (req.session?.role === 'driver' && trip.driver_id !== req.session.driverId) return res.status(403).json({ error: 'Forbidden' });
    const parsedMsg = tripMessageSchema.safeParse(req.body);
    if (!parsedMsg.success) {
      return res.status(400).json({ error: parsedMsg.error.issues[0]?.message || 'Message cannot be empty.' });
    }
    const text = parsedMsg.data.text;
    const msg: TripMessage = {
      id: `msg_${Date.now()}`,
      trip_id: trip.id,
      sender_role: req.session?.role === 'driver' ? 'driver' : 'rider',
      sender_name: req.session?.name || 'User',
      text,
      created_at: new Date().toISOString(),
    };
    db.messages.push(msg);
    saveDatabase(db);
    broadcastEvent('trip:message', { message: msg }, `Chat on ${trip.id} from ${msg.sender_name}`);
    res.status(201).json({ message: msg });
  });

  app.get('/api/trips/history', requireAuth(['rider', 'driver', 'admin']), (req: AuthedRequest, res) => {
    const role = req.session?.role || 'rider';
    let trips: TripRecord[] = [];
    if (role === 'admin') trips = db.trips;
    else if (role === 'driver') trips = db.trips.filter((t) => t.driver_id === req.session?.driverId);
    else trips = db.trips.filter((t) => t.rider_id === req.session?.sub);
    res.json({ trips: trips.map((t) => sanitizeTripForRole(t, role)) });
  });

  // =========================================================
  // ADMIN ROUTES (Multi-Admin RBAC, Audit Logs, Fraud, SOS, Surge, Zones, Refunds, CSV)
  // =========================================================
  app.get('/api/admin/stats', requireAuth(['admin']), (_req, res) => {
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const tripsToday = db.trips.filter((t) => t.created_at.startsWith(todayPrefix));
    const completedTrips = db.trips.filter((t) => ['completed', 'paid'].includes(t.status));
    const activeTrips = db.trips.filter((t) => ['searching', 'accepted', 'arrived', 'started'].includes(t.status));
    const activeDrivers = db.drivers.filter((d) => d.status === 'approved' && d.is_online);

    let grossToea = 0;
    let refundsToea = 0;
    let commissionToea = 0;
    let driverPayoutsToea = 0;
    let gstToea = 0;
    for (const t of completedTrips) {
      const fareT = Math.max(0, pgkToToea(t.fare || 0));
      const refT = Math.max(0, Math.min(fareT, pgkToToea(t.refunded_amount || 0)));
      const netT = fareT - refT;
      const rawCommT = Math.max(0, Math.min(fareT, pgkToToea(t.admin_commission || 0)));
      const commT = refT > 0 && fareT > 0 ? Math.round((rawCommT * netT) / fareT) : rawCommT;
      grossToea += fareT;
      refundsToea += refT;
      commissionToea += commT;
      driverPayoutsToea += netT - commT;
      gstToea += Math.max(0, Math.min(netT, pgkToToea(t.gst_amount || 0)));
    }

    const activeDriverIds = getActiveTripDriverIdSet(db.trips);
    const availability = getDriverAvailabilityCounts(db.drivers, activeDriverIds, Date.now());
    const queuedTripsCount = db.trips.filter((t) => t.status === 'searching' && !t.driver_id).length;

    res.json({
      stats: {
        total_trips_today: tripsToday.length,
        active_drivers: availability.online,
        available_drivers: availability.available,
        busy_drivers: availability.busy,
        stale_drivers: availability.stale,
        offline_drivers: availability.offline,
        queued_trips: queuedTripsCount,
        total_drivers: availability.total,
        pending_drivers: db.drivers.filter((d) => d.status === 'pending').length,
        active_trips: activeTrips.length,
        dispatch_mode: 'live',
        total_revenue: toeaToPgk(grossToea),
        refunds_total: toeaToPgk(refundsToea),
        net_revenue: toeaToPgk(grossToea - refundsToea),
        gst_collected: toeaToPgk(gstToea),
        commission_earned: toeaToPgk(commissionToea),
        driver_payouts_total: toeaToPgk(driverPayoutsToea),
        active_sos_count: db.sos_alerts.filter((a) => a.status === 'active').length,
        open_fraud_count: db.fraud_alerts.filter((f) => f.status === 'open').length,
        open_tickets_count: db.complaints.filter((c) => c.status !== 'resolved').length,
        scheduled_trips_count: db.scheduled_trips.filter((s) => s.status !== 'cancelled').length,
        surge_multiplier: computeEffectiveSurge(db),
        cache_hit_rate: cache.getHitRate(),
        last_backup_at: db.last_backup_at || null,
      },
    });
  });

  app.get('/api/admin/trips', requireAuth(['admin']), (req, res) => {
    const statusFilter = String(req.query.status || 'all');
    const trips = statusFilter === 'all' ? db.trips : db.trips.filter((t) => t.status === statusFilter);
    res.json({ trips });
  });

  app.post('/api/admin/trips/:id/refund', requireAuth(['admin'], ['finance']), async (req: AuthedRequest, res) => {
    const idemKey = getIdempotencyKey(req, `refund:${req.params.id}`);
    const existing = lookupIdempotency(idemKey);
    if (existing) return res.status(existing.status).json(existing.body);

    const parsedRefund = refundRequestSchema.safeParse(req.body || {});
    if (!parsedRefund.success) {
      return res.status(400).json({ error: parsedRefund.error.issues[0]?.message || 'Valid refund payload required.' });
    }

    const trip = db.trips.find((t) => t.id === req.params.id);
    if (!trip) return res.status(404).json({ error: 'Trip not found.' });
    if (trip.payment_status !== 'paid' && trip.payment_status !== 'partial_refund') {
      return res.status(409).json({
        error: `Cannot refund trip with payment_status '${trip.payment_status}'. Only captured payments can be refunded.`,
      });
    }
    const fareToea = pgkToToea(trip.fare);
    const alreadyRefundedToea = pgkToToea(trip.refunded_amount || 0);
    const remainingToea = Math.max(0, fareToea - alreadyRefundedToea);
    const amount = roundPgk(parsedRefund.data.amount ?? toeaToPgk(remainingToea));
    const amountToea = pgkToToea(amount);
    const reason = parsedRefund.data.reason;
    if (amountToea <= 0 || alreadyRefundedToea + amountToea > fareToea) {
      return res.status(400).json({ error: 'Refund exceeds remaining refundable trip fare.' });
    }
    // High-value financial protection: refunds >= K 100 require Operations Manager approval
    if (amountToea >= 10000 && req.session?.adminSubRole !== 'super_admin') {
      return res.status(403).json({
        error: 'High-value refunds (K 100.00+) require Operations Manager authorization.',
      });
    }

    const rider = db.users.find((u) => u.id === trip.rider_id);
    const payment = db.payments.find((p) => p.trip_id === trip.id);
    let ledger_txn_id: string;

    if (isPostgresConfigured()) {
      const pgRes = await executePgRefundTx({
        tripId: trip.id,
        requestedAmount: amount,
        reason,
        adminSubRole: req.session?.adminSubRole || 'finance',
        actorId: req.session?.sub || 'unknown',
        actorName: req.session?.name || 'Admin',
        actorRole: req.session?.adminSubRole || req.session?.role || 'admin',
        ip: getClientIp(req),
        idemKey,
      });
      if (pgRes.ok === false) {
        return res.status(pgRes.status).json({ error: pgRes.error });
      }
      if (rider && typeof pgRes.newRiderWalletBalance === 'number') {
        rider.wallet_balance = pgRes.newRiderWalletBalance;
      }
      if (pgRes.walletTx) db.wallet_transactions.unshift(pgRes.walletTx);
      db.ledger_entries.unshift(...pgRes.ledgerEntries);
      if (db.ledger_entries.length > 2000) db.ledger_entries.length = 2000;
      db.audit_logs.unshift(pgRes.auditEntry);
      if (db.audit_logs.length > 300) db.audit_logs.length = 300;
      trip.refunded_amount = pgRes.totalRefunded;
      trip.payment_status = pgRes.paymentStatus;
      if (payment) {
        payment.refunded_amount = pgRes.totalRefunded;
        payment.status = pgRes.paymentStatus;
      }
      ledger_txn_id = pgRes.ledgerTxnId;
    } else {
      if (rider) {
        rider.wallet_balance = addPgk(rider.wallet_balance, amount);
        db.wallet_transactions.unshift({
          id: `wtx_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
          user_id: rider.id,
          type: 'refund',
          amount,
          description: `Refund for ${trip.id}: ${reason}`,
          created_at: new Date().toISOString(),
        });
      }
      ledger_txn_id = recordBalancedLedgerTx({
        reference_type: 'refund',
        reference_id: trip.id,
        idempotency_key: idemKey || undefined,
        legs: [
          { account: 'refund_expense', direction: 'debit', amount_pgk: amount, description: `Refund ${trip.id}: ${reason}` },
          { account: 'customer_wallet', direction: 'credit', amount_pgk: amount, description: `Refund credit to ${trip.rider_id}` },
        ],
      });
      const newRefundedToea = alreadyRefundedToea + amountToea;
      trip.refunded_amount = toeaToPgk(newRefundedToea);
      trip.payment_status = newRefundedToea >= fareToea ? 'refunded' : 'partial_refund';
      if (payment) {
        payment.refunded_amount = trip.refunded_amount;
        payment.status = trip.payment_status === 'refunded' ? 'refunded' : 'partial_refund';
      }
      logAudit(req, 'REFUND_ISSUED', trip.id, `Refunded K ${amount.toFixed(2)} to ${trip.rider_name} (${reason}) [${ledger_txn_id}]`);
    }

    const responseBody = { trip, refunded: amount, ledger_txn_id };
    recordIdempotency(idemKey, 200, responseBody);
    saveDatabase(db, { skipPgSnapshot: isPostgresConfigured() });
    broadcastEvent(
      'trip:status_changed',
      { trip: sanitizeTripForRole(trip, 'driver'), payment },
      `Refund K ${amount.toFixed(2)} issued for trip ${trip.id}`
    );
    broadcastEvent(
      'wallet:updated',
      { user_id: trip.rider_id, balance: rider?.wallet_balance },
      `Rider wallet credited K ${amount.toFixed(2)} refund`
    );
    res.json(responseBody);
  });

  app.get('/api/admin/drivers', requireAuth(['admin']), (_req, res) => {
    res.json({
      drivers: db.drivers.map((d) => ({
        ...sanitizeDriver(d, false),
        revenue_report: computeDriverRevenueReport(db, d.id),
      })),
    });
  });

  // Admin-only Driver Registration (the exclusive way new drivers enter the system)
  app.post('/api/admin/drivers', requireAuth(['admin'], ['support']), (req: AuthedRequest, res) => {
    const parsed = adminRegisterDriverSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid driver registration data.' });
    }
    const input = parsed.data;
    const { normalized, valid } = normalizePngPhone(input.phone);
    if (!valid) {
      return res.status(400).json({
        error: 'Enter a valid PNG mobile number (+675 7xxx Digicel/Telikom or +675 8xxx Vodafone).',
      });
    }
    const usernameNorm = input.username.trim().toLowerCase();
    const phoneHash = hashLookupKey(normalized);
    const emailNorm = (input.email?.trim() || `${usernameNorm}@joyridepng.com`).toLowerCase();

    if (db.users.some((u) => u.username?.toLowerCase() === usernameNorm)) {
      return res.status(409).json({ error: `Username @${usernameNorm} is already taken.` });
    }
    if (db.users.some((u) => u.phone_hash === phoneHash)) {
      return res.status(409).json({ error: 'A user is already registered with that PNG phone number.' });
    }
    if (input.email?.trim() && db.users.some((u) => u.email.toLowerCase() === emailNorm)) {
      return res.status(409).json({ error: 'That email address is already linked to another account.' });
    }

    const userId = `usr_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
    const firstWord = input.name.replace(/[^a-zA-Z]/g, '').toUpperCase().slice(0, 6) || 'DRV';
    const referralCode = `JOY-${firstWord}${crypto.randomInt(10, 99)}`;
    const encryptedPhone = encryptField(normalized);

    const newUser: StoredUser = {
      id: userId,
      name: input.name.trim(),
      username: usernameNorm,
      phone_encrypted: encryptedPhone,
      phone_hash: phoneHash,
      email: emailNorm,
      role: 'driver',
      phone_verified: true,
      is_blocked: false,
      avatar_url: '/src/assets/images/driver_avatar_kila_1797069582765.jpg',
      wallet_balance: 0,
      referral_code: referralCode,
      emergency_contact: '+675 320 0000',
      saved_places: [],
      cancel_count: 0,
      failed_login_attempts: 0,
      locked_until: null,
      token_version: 1,
      password_hash: hashPasswordBcrypt(input.password),
      created_at: new Date().toISOString(),
    };
    db.users.push(newUser);

    const nextYear = new Date(Date.now() + 1000 * 60 * 60 * 24 * 365).toISOString().slice(0, 10);
    const driverProfile: StoredDriver = {
      id: `drv_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
      user_id: userId,
      name: newUser.name,
      username: usernameNorm,
      phone_encrypted: encryptedPhone,
      avatar_url: '/src/assets/images/driver_avatar_kila_1797069582765.jpg',
      operator_type: input.operator_type,
      vehicle_type: input.vehicle_type.trim(),
      vehicle_class: input.vehicle_class,
      vehicle_plate: input.vehicle_plate.trim().toUpperCase(),
      license_number_encrypted: encryptField(input.license_number.trim().toUpperCase()),
      license_expiry: nextYear,
      insurance_expiry: nextYear,
      license_doc_name: 'admin_verified_license.pdf',
      vehicle_doc_name: 'admin_verified_rego.pdf',
      photo_verified: input.status === 'approved',
      status: input.status,
      auto_accept: false,
      max_distance_km: 25,
      is_online: false,
      flagged_for_review: false,
      lat: -9.4438,
      lng: 147.1803,
      last_loc_ts: Date.now(),
      rating: 5.0,
      rating_count: 0,
      total_trips: 0,
      today_earnings: 0,
      weekly_earnings: 0,
      monthly_earnings: 0,
      wallet_balance: 0,
    };
    db.drivers.push(driverProfile);
    cache.delPrefix('nearby:');
    logAudit(
      req,
      'ADMIN_REGISTER_DRIVER',
      driverProfile.id,
      `Registered driver ${driverProfile.name} (@${usernameNorm}, ${driverProfile.vehicle_plate}, status=${driverProfile.status})`
    );
    saveDatabase(db);
    broadcastEvent(
      'driver:registered',
      { driver: sanitizeDriver(driverProfile) },
      `Admin registered driver ${driverProfile.name} (@${usernameNorm})`
    );
    return res.status(201).json({
      user: sanitizeUser(newUser, true),
      driver: {
        ...sanitizeDriver(driverProfile, false),
        revenue_report: computeDriverRevenueReport(db, driverProfile.id),
      },
    });
  });

  // Secure admin-only Driver Documents endpoint (decrypts license, issues 5-min signed URLs & writes hash-chained audit log)
  app.get('/api/admin/drivers/:id/documents', requireAuth(['admin'], [...ADMIN_ACTION_ROLES.driver_documents]), (req: AuthedRequest, res) => {
    const driver = db.drivers.find((d) => d.id === req.params.id);
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });
    const licenseSigned = signDocumentAccessToken(driver.id, req.session?.sub || 'admin', driver.license_doc_name);
    const vehicleSigned = signDocumentAccessToken(driver.id, req.session?.sub || 'admin', driver.vehicle_doc_name);
    logAudit(req, 'VIEW_DRIVER_DOCUMENTS', driver.id, `Issued 5-min signed URLs for encrypted MVIL license & vehicle docs (${driver.name})`);
    saveDatabase(db);
    res.json({
      driver: sanitizeDriver(driver, true),
      signed_documents: {
        license_url: `/api/admin/documents/download/${licenseSigned.token}`,
        vehicle_url: `/api/admin/documents/download/${vehicleSigned.token}`,
        expires_at: licenseSigned.expires_at,
      },
    });
  });

  app.get('/api/admin/documents/download/:signedToken', requireAuth(['admin'], [...ADMIN_ACTION_ROLES.driver_documents]), (req: AuthedRequest, res) => {
    const verified = verifyDocumentAccessToken(String(req.params.signedToken || ''));
    if (!verified || verified.adminId !== req.session?.sub) {
      return res.status(403).json({ error: 'Signed document link is invalid or expired (5-min limit).' });
    }
    if (!isValidUploadFilename(verified.docName)) {
      return res.status(400).json({ error: 'Invalid document filename.' });
    }
    const driver = db.drivers.find((d) => d.id === verified.driverId);
    if (!driver) return res.status(404).json({ error: 'Driver document not found.' });
    if (verified.docName !== driver.license_doc_name && verified.docName !== driver.vehicle_doc_name) {
      return res.status(403).json({ error: 'Signed document token does not match driver record.' });
    }
    logAudit(req, 'DOWNLOAD_DRIVER_DOCUMENT', driver.id, `Accessed signed driver document ${verified.docName}`);
    saveDatabase(db);
    res.json({
      verified: true,
      driver_id: driver.id,
      driver_name: driver.name,
      document_name: verified.docName,
      expires_at: new Date(verified.exp).toISOString(),
    });
  });

  app.patch('/api/admin/drivers/:id/status', requireAuth(['admin'], ['support']), (req: AuthedRequest, res) => {
    const parsedStatus = driverStatusPatchSchema.safeParse(req.body);
    if (!parsedStatus.success) {
      return res.status(400).json({ error: parsedStatus.error.issues[0]?.message || 'Invalid driver status.' });
    }
    const driver = db.drivers.find((d) => d.id === req.params.id);
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });
    const status = parsedStatus.data.status;
    driver.status = status;
    if (status !== 'approved') driver.is_online = false;
    let autoAllocatedTrip: TripRecord | null = null;
    if (status === 'approved' && driver.is_online && !isDriverBusy(driver.id)) {
      autoAllocatedTrip = autoAllocateNextQueuedTripToDriver(driver, 'driver_approved_online');
    }
    cache.delPrefix('nearby:');
    logAudit(req, 'UPDATE_DRIVER_STATUS', driver.id, `Changed ${driver.name} approval status to ${status}`);
    saveDatabase(db);
    const sanitized = sanitizeDriver(driver);
    broadcastEvent(
      'driver:online_status',
      {
        driver_id: driver.id,
        name: driver.name,
        is_online: driver.is_online,
        is_busy: sanitized.is_busy,
        availability_status: sanitized.availability_status,
        lat: driver.lat,
        lng: driver.lng,
        status: driver.status,
      },
      `Admin updated ${driver.name} to ${status.toUpperCase()}`
    );
    if (autoAllocatedTrip) {
      broadcastAutoAllocatedTrip(autoAllocatedTrip, driver, 'driver_approved_online');
    }
    res.json({ driver: sanitized });
  });

  app.get('/api/admin/riders', requireAuth(['admin']), (_req, res) => {
    const riders = db.users
      .filter((u) => u.role === 'rider')
      .map((u) => ({
        ...sanitizeUser(u, false),
        trips_count: db.trips.filter((t) => t.rider_id === u.id).length,
        total_spent: round2(db.trips.filter((t) => t.rider_id === u.id && ['completed', 'paid'].includes(t.status)).reduce((s, t) => s + t.fare, 0)),
      }));
    res.json({ riders });
  });

  app.patch('/api/admin/riders/:id/block', requireAuth(['admin'], ['support']), (req: AuthedRequest, res) => {
    const rider = db.users.find((u) => u.id === req.params.id && u.role === 'rider');
    if (!rider) return res.status(404).json({ error: 'Rider not found.' });
    rider.is_blocked = typeof req.body?.is_blocked === 'boolean' ? req.body.is_blocked : !rider.is_blocked;
    if (rider.is_blocked) {
      rider.token_version += 1;
      disconnectRevokedSockets((s) => s.sub === rider.id);
    }
    logAudit(req, rider.is_blocked ? 'BLOCK_RIDER' : 'UNBLOCK_RIDER', rider.id, `${rider.name} blocked=${rider.is_blocked}`);
    saveDatabase(db);
    res.json({ rider: sanitizeUser(rider, false) });
  });

  app.get('/api/admin/pricing', requireAuth(['admin']), (_req, res) => {
    const cached = cache.get<PricingSettings>('pricing:current');
    const current = cached || { ...db.pricing, active_surge_multiplier: computeEffectiveSurge(db) };
    if (!cached) cache.set('pricing:current', current, 5000);
    res.json({ pricing: current });
  });

  app.put('/api/admin/pricing', requireAuth(['admin'], ['finance']), (req: AuthedRequest, res) => {
    const parsed = pricingUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid pricing values.' });
    }
    db.pricing = {
      ...db.pricing,
      pricing_model: 'distance_per_km',
      base_fare: round2(parsed.data.base_fare),
      per_km: round2(parsed.data.per_km),
      per_min: round2(parsed.data.per_min),
      min_fare: round2(parsed.data.min_fare),
      commission_pct: round2(parsed.data.commission_pct),
      gst_pct: parsed.data.gst_pct !== undefined ? round2(parsed.data.gst_pct) : db.pricing.gst_pct,
      auto_surge_enabled: parsed.data.auto_surge_enabled ?? db.pricing.auto_surge_enabled,
      manual_surge_multiplier: parsed.data.manual_surge_multiplier ?? db.pricing.manual_surge_multiplier,
      zones: parsed.data.zones || db.pricing.zones,
      vehicle_multipliers: parsed.data.vehicle_multipliers
        ? {
            ...db.pricing.vehicle_multipliers,
            ...parsed.data.vehicle_multipliers,
          }
        : db.pricing.vehicle_multipliers,
      updated_at: new Date().toISOString(),
    };
    db.pricing.active_surge_multiplier = computeEffectiveSurge(db);
    cache.delPrefix('pricing:');
    const ownerPct = round2(100 - db.pricing.commission_pct);
    logAudit(
      req,
      'UPDATE_PRICING',
      'pricing',
      `Per-KM K ${db.pricing.per_km.toFixed(2)}/km | Split ${ownerPct}% Owners / ${db.pricing.commission_pct}% Company | Surge ${db.pricing.active_surge_multiplier}x`
    );
    saveDatabase(db);
    broadcastEvent(
      'pricing:updated',
      { pricing: db.pricing },
      `Admin updated pricing: K ${db.pricing.per_km.toFixed(2)}/km (${ownerPct}% Owners / ${db.pricing.commission_pct}% Company)`
    );
    res.json({ pricing: db.pricing });
  });

  app.get('/api/admin/payments', requireAuth(['admin'], [...ADMIN_ACTION_ROLES.finance_read]), (_req, res) => {
    res.json({ payments: db.payments, payouts: db.payouts });
  });

  app.patch('/api/admin/payouts/:id', requireAuth(['admin'], ['finance']), async (req: AuthedRequest, res) => {
    const parsedPatch = payoutPatchSchema.safeParse(req.body);
    if (!parsedPatch.success) {
      return res.status(400).json({ error: parsedPatch.error.issues[0]?.message || 'Invalid status.' });
    }
    const status = parsedPatch.data.status;
    const payout = db.payouts.find((p) => p.id === req.params.id);
    if (!payout) return res.status(404).json({ error: 'Payout not found.' });

    // High-value payout protection (>= K 200 requires Operations Manager co-approval before 'paid')
    if (status === 'paid' && (payout.requires_dual_approval || payout.amount >= 200)) {
      if (req.session?.adminSubRole !== 'super_admin') {
        return res.status(403).json({
          error: 'High-value payouts (K 200.00+) require Operations Manager final authorization.',
        });
      }
    }

    if (isPostgresConfigured()) {
      const pgRes = await executePgPayoutDecisionTx({
        payoutId: payout.id,
        nextStatus: status,
        adminSubRole: req.session?.adminSubRole || 'finance',
        actorId: req.session?.sub || 'unknown',
        actorName: req.session?.name || 'Admin',
        actorRole: req.session?.adminSubRole || req.session?.role || 'admin',
        ip: getClientIp(req),
      });
      if (pgRes.ok === false) {
        return res.status(pgRes.status).json({ error: pgRes.error });
      }
      payout.status = pgRes.payout.status;
      payout.approved_by = pgRes.payout.approved_by;
      payout.second_approved_by = pgRes.payout.second_approved_by;
      payout.updated_at = pgRes.payout.updated_at;
      if (typeof pgRes.restoredDriverBalance === 'number') {
        const driver = db.drivers.find((d) => d.id === payout.driver_id);
        if (driver) driver.wallet_balance = pgRes.restoredDriverBalance;
      }
      if (pgRes.ledgerEntries.length > 0) {
        db.ledger_entries.unshift(...pgRes.ledgerEntries);
        if (db.ledger_entries.length > 2000) db.ledger_entries.length = 2000;
      }
      db.audit_logs.unshift(pgRes.auditEntry);
      if (db.audit_logs.length > 300) db.audit_logs.length = 300;
    } else {
      if (payout.status === 'paid' || payout.status === 'rejected') {
        return res.status(409).json({
          error: `Payout ${payout.id} is already finalized as '${payout.status}' and cannot be modified.`,
        });
      }
      if (status === 'paid' && (payout.requires_dual_approval || pgkToToea(payout.amount) >= 20000)) {
        payout.second_approved_by = req.session?.name || 'Operations Manager';
      }
      if (status === 'approved') {
        payout.approved_by = req.session?.name || 'Finance Admin';
      }
      if (status === 'rejected' && (payout.status === 'pending' || payout.status === 'approved')) {
        const driver = db.drivers.find((d) => d.id === payout.driver_id);
        if (driver) driver.wallet_balance = addPgk(driver.wallet_balance, payout.amount);
        recordBalancedLedgerTx({
          reference_type: 'driver_payout',
          reference_id: `${payout.id}:reversal`,
          idempotency_key: `payout_reversal:${payout.id}`,
          legs: [
            { account: 'payout_settlement', direction: 'debit', amount_pgk: payout.amount, description: `Reversed rejected payout ${payout.id}` },
            { account: 'driver_payable', direction: 'credit', amount_pgk: payout.amount, description: `Restored driver wallet · ${payout.driver_id}` },
          ],
        });
      }
      payout.status = status;
      payout.updated_at = new Date().toISOString();
      logAudit(req, 'UPDATE_PAYOUT', payout.id, `${payout.driver_name} K ${payout.amount.toFixed(2)} -> ${status}`);
    }

    saveDatabase(db, { skipPgSnapshot: isPostgresConfigured() });
    broadcastEvent('payout:updated', { payout }, `Payout ${payout.id} -> ${status.toUpperCase()}`);
    if (status === 'rejected') {
      broadcastEvent('wallet:updated', { driver_id: payout.driver_id }, `Rejected payout ${payout.id} restored to driver wallet`);
    }
    res.json({ payout });
  });

  app.get('/api/admin/reconciliation', requireAuth(['admin'], ['finance']), (_req, res) => {
    res.json({
      reconciliation: computeReconciliation(),
      ledger_entries: db.ledger_entries.slice(0, 60),
    });
  });

  app.get('/api/admin/promos', requireAuth(['admin']), (_req, res) => res.json({ promos: db.promos }));
  app.post('/api/admin/promos', requireAuth(['admin'], ['finance']), (req: AuthedRequest, res) => {
    const parsedPromo = promoCreateSchema.safeParse(req.body);
    if (!parsedPromo.success) {
      return res.status(400).json({ error: parsedPromo.error.issues[0]?.message || 'Valid promo code & value required.' });
    }
    const code = parsedPromo.data.code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20);
    if (!code) return res.status(400).json({ error: 'Alphanumeric promo code required.' });
    const { discount_type, discount_value, max_discount } = parsedPromo.data;
    const promo: PromoCodeRecord = { id: `promo_${Date.now()}`, code, discount_type, discount_value, max_discount, active: true, uses: 0, created_at: new Date().toISOString() };
    db.promos.unshift(promo);
    logAudit(req, 'CREATE_PROMO', promo.code, `Created promo ${promo.code}`);
    saveDatabase(db);
    res.status(201).json({ promo });
  });
  app.delete('/api/admin/promos/:id', requireAuth(['admin'], ['finance']), (req: AuthedRequest, res) => {
    const idx = db.promos.findIndex((p) => p.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Promo not found.' });
    const removed = db.promos.splice(idx, 1)[0];
    logAudit(req, 'DELETE_PROMO', removed.code, `Deleted promo ${removed.code}`);
    saveDatabase(db);
    res.json({ deleted: true });
  });

  app.get('/api/admin/incentives', requireAuth(['admin']), (_req, res) => res.json({ incentives: db.incentives }));
  app.post('/api/admin/incentives', requireAuth(['admin'], ['finance']), (req: AuthedRequest, res) => {
    const parsedInc = incentiveCreateSchema.safeParse(req.body);
    if (!parsedInc.success) {
      return res.status(400).json({ error: parsedInc.error.issues[0]?.message || 'Incentive title required.' });
    }
    const { title, target_trips, bonus_pgk, min_rating } = parsedInc.data;
    const rule: IncentiveRule = { id: `inc_${Date.now()}`, title, target_trips, bonus_pgk: round2(bonus_pgk), min_rating: round2(min_rating), active: true, created_at: new Date().toISOString() };
    db.incentives.unshift(rule);
    logAudit(req, 'CREATE_INCENTIVE', rule.id, `${rule.title} (+K ${rule.bonus_pgk})`);
    saveDatabase(db);
    res.status(201).json({ incentive: rule });
  });

  app.get('/api/admin/leaderboard', requireAuth(['admin']), (req: AuthedRequest, res) => {
    const month = typeof req.query.month === 'string' ? req.query.month : undefined;
    const leaderboard = computeMonthlyLeaderboard(month);
    res.json({ leaderboard });
  });

  app.post('/api/admin/leaderboard/milestones', requireAuth(['admin'], ['finance']), (req: AuthedRequest, res) => {
    const title = String(req.body?.title || '').trim().slice(0, 80);
    const tierRaw = String(req.body?.tier || 'gold') as MilestoneTier;
    const tier: MilestoneTier = ['bronze', 'silver', 'gold', 'platinum'].includes(tierRaw) ? tierRaw : 'gold';
    const target_earnings_pgk = round2(Math.max(50, Number(req.body?.target_earnings_pgk || 1000)));
    const bonus_pgk = round2(Math.max(5, Number(req.body?.bonus_pgk || 50)));
    const min_rating = round2(Math.min(5, Math.max(3, Number(req.body?.min_rating || 4.5))));
    if (!title) return res.status(400).json({ error: 'Milestone title is required.' });

    const milestone: MonthlyBonusMilestone = {
      id: `ms_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      title,
      tier,
      target_earnings_pgk,
      bonus_pgk,
      min_rating,
      active: true,
      created_at: new Date().toISOString(),
    };
    db.monthly_milestones.push(milestone);
    db.monthly_milestones.sort((a, b) => a.target_earnings_pgk - b.target_earnings_pgk);
    logAudit(req, 'CREATE_MONTHLY_MILESTONE', milestone.id, `${milestone.title}: K ${target_earnings_pgk} -> +K ${bonus_pgk}`);
    saveDatabase(db);
    broadcastEvent('leaderboard:updated', { milestone }, `Admin added monthly milestone ${milestone.title}`);
    res.status(201).json({ milestone, leaderboard: computeMonthlyLeaderboard() });
  });

  app.delete('/api/admin/leaderboard/milestones/:id', requireAuth(['admin'], ['finance']), (req: AuthedRequest, res) => {
    const idx = db.monthly_milestones.findIndex((m) => m.id === req.params.id);
    if (idx === -1) return res.status(404).json({ error: 'Milestone not found.' });
    const removed = db.monthly_milestones.splice(idx, 1)[0];
    logAudit(req, 'DELETE_MONTHLY_MILESTONE', removed.id, `Removed monthly milestone ${removed.title}`);
    saveDatabase(db);
    broadcastEvent('leaderboard:updated', { removed_id: removed.id }, `Admin removed milestone ${removed.title}`);
    res.json({ deleted: true, leaderboard: computeMonthlyLeaderboard() });
  });

  app.post('/api/admin/leaderboard/award', requireAuth(['admin'], ['finance']), (req: AuthedRequest, res) => {
    const driverId = String(req.body?.driver_id || '').trim();
    const milestoneId = String(req.body?.milestone_id || '').trim();
    const monthKey =
      typeof req.body?.month_key === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.body.month_key)
        ? req.body.month_key
        : getMonthKeyFromDate(new Date());

    const driver = db.drivers.find((d) => d.id === driverId);
    if (!driver) return res.status(404).json({ error: 'Driver not found.' });
    const milestone = db.monthly_milestones.find((m) => m.id === milestoneId);
    if (!milestone) return res.status(404).json({ error: 'Milestone not found.' });

    const result = awardMilestoneBonus(req, driver, milestone, monthKey, 'admin_award');
    if (result.error) return res.status(result.status || 400).json({ error: result.error });

    res.status(201).json({
      claim: result.claim,
      leaderboard: computeMonthlyLeaderboard(monthKey),
    });
  });

  app.get('/api/admin/complaints', requireAuth(['admin']), (_req, res) => res.json({ complaints: db.complaints }));
  app.patch('/api/admin/complaints/:id', requireAuth(['admin'], ['support']), (req: AuthedRequest, res) => {
    const parsedComplaint = complaintPatchSchema.safeParse(req.body);
    if (!parsedComplaint.success) {
      return res.status(400).json({ error: parsedComplaint.error.issues[0]?.message || 'Invalid complaint update.' });
    }
    const item = db.complaints.find((c) => c.id === req.params.id);
    if (!item) return res.status(404).json({ error: 'Ticket not found.' });
    if (parsedComplaint.data.status) {
      item.status = parsedComplaint.data.status;
    }
    if (parsedComplaint.data.reply_text?.trim()) {
      item.replies.push({
        id: `rep_${Date.now()}`,
        sender_name: req.session?.name || 'JoyRide Support',
        sender_role: 'admin',
        text: parsedComplaint.data.reply_text.trim(),
        created_at: new Date().toISOString(),
      });
    }
    logAudit(req, 'UPDATE_TICKET', item.id, `Ticket ${item.id} updated (${item.status})`);
    saveDatabase(db);
    broadcastEvent('ticket:updated', { ticket: item }, `Admin replied to ticket ${item.id} (${item.status})`);
    res.json({ complaint: item });
  });

  app.get('/api/admin/sms-gateways', requireAuth(['admin']), (_req, res) => {
    res.json({
      gateways: getCarrierGatewayStatuses(),
      logs: getRecentSmsLogs(),
    });
  });

  app.get('/api/admin/notifications', requireAuth(['admin']), (_req, res) => res.json({ notifications: db.notifications }));
  app.post('/api/admin/notifications', requireAuth(['admin'], ['support']), async (req: AuthedRequest, res) => {
    const parsedNotif = notificationCreateSchema.safeParse(req.body);
    if (!parsedNotif.success) {
      return res.status(400).json({ error: parsedNotif.error.issues[0]?.message || 'Notification title and message required.' });
    }
    const { title, body, audience, channel } = parsedNotif.data;

    let smsDispatched = 0;
    if (channel === 'sms') {
      const recipients = db.users.filter(
        (u) =>
          (audience === 'all' && (u.role === 'rider' || u.role === 'driver')) ||
          (audience === 'riders' && u.role === 'rider') ||
          (audience === 'drivers' && u.role === 'driver')
      );
      for (const recipient of recipients.slice(0, 25)) {
        const plainPhone = decryptField(recipient.phone_encrypted);
        const smsRes = await dispatchPngSms({
          to: plainPhone,
          message: `JoyRide PNG: ${title} — ${body}`,
          category: 'broadcast',
        });
        if (smsRes.delivered) smsDispatched += 1;
      }
    }

    const notif: PushNotificationRecord = {
      id: `not_${Date.now()}`,
      audience,
      title,
      body,
      channel,
      sent_by: req.session?.name || 'Admin',
      created_at: new Date().toISOString(),
    };
    db.notifications.unshift(notif);
    logAudit(
      req,
      'SEND_NOTIFICATION',
      notif.id,
      `[${audience}/${channel}] ${title}${smsDispatched > 0 ? ` (${smsDispatched} PNG carrier SMS dispatched)` : ''}`
    );
    saveDatabase(db);
    broadcastEvent('notification:push', { notification: notif }, `Broadcast (${audience}/${channel}): ${title}`);
    res.status(201).json({ notification: notif, sms_dispatched: smsDispatched });
  });

  app.get('/api/admin/security', requireAuth(['admin']), async (req: AuthedRequest, res) => {
    const effectiveSubRole = req.session?.adminSubRole || 'support';
    const isSuperAdmin = effectiveSubRole === 'super_admin';
    const canViewFinance = isAdminSubRoleAllowed(effectiveSubRole, ADMIN_ACTION_ROLES.finance_read);
    const chain = verifyAuditChain(db.audit_logs);
    const production_readiness = await getProductionReadinessAsync();
    res.json({
      sos_alerts: db.sos_alerts,
      fraud_alerts: db.fraud_alerts,
      audit_logs: db.audit_logs.slice(0, 80),
      audit_chain_valid: chain.valid,
      audit_chain_checked: chain.checked,
      error_logs: isSuperAdmin ? db.error_logs.slice(0, 40) : [],
      last_backup_at: db.last_backup_at || null,
      backup_verification: verifyLatestBackup(),
      ...(canViewFinance ? { reconciliation: computeReconciliation() } : {}),
      emergency_shutdown: db.emergency_shutdown,
      ...(isSuperAdmin
        ? { admin_accounts: db.admin_accounts.map(({ password_hash: _p, phone_encrypted: _ph, ...safe }) => safe) }
        : {}),
      cache_hit_rate: cache.getHitRate(),
      production_readiness,
    });
  });

  // Super Admin ONLY: Create & deactivate administrator accounts (Finance/Support blocked!)
  app.get('/api/admin/admins', requireAuth(['admin'], ['super_admin']), (_req, res) => {
    res.json({
      admins: db.admin_accounts.map(({ password_hash: _p, phone_encrypted: _ph, ...safe }) => safe),
    });
  });

  app.post('/api/admin/admins', requireAuth(['admin'], ['super_admin']), (req: AuthedRequest, res) => {
    const parsed = adminCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Valid admin account fields required.' });
    }
    const emailLower = parsed.data.email.toLowerCase();
    if (db.admin_accounts.some((a) => a.email.toLowerCase() === emailLower)) {
      return res.status(409).json({ error: 'An administrator account with this email already exists.' });
    }
    const acc: StoredAdminAccount = {
      id: `adm_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`,
      name: parsed.data.name,
      email: emailLower,
      sub_role: parsed.data.sub_role,
      active: true,
      mfa_enabled: true,
      password_hash: hashPasswordBcrypt(parsed.data.password),
      phone_encrypted: parsed.data.phone ? encryptField(normalizePngPhone(parsed.data.phone).normalized) : undefined,
      failed_login_attempts: 0,
      locked_until: null,
      created_at: new Date().toISOString(),
      created_by: req.session?.name || 'Operations Manager',
    };
    db.admin_accounts.unshift(acc);
    const roleLabel =
      acc.sub_role === 'super_admin' ? 'Operations Manager' : acc.sub_role === 'finance' ? 'Finance Ops' : 'Support Ops';
    logAudit(req, 'CREATE_ADMIN', acc.id, `Created ${roleLabel} admin ${acc.email} (MFA enforced)`);
    saveDatabase(db);
    const { password_hash: _p, phone_encrypted: _ph, ...safe } = acc;
    res.status(201).json({ admin: safe });
  });

  app.patch('/api/admin/admins/:id/deactivate', requireAuth(['admin'], ['super_admin']), (req: AuthedRequest, res) => {
    const acc = db.admin_accounts.find((a) => a.id === req.params.id);
    if (!acc) return res.status(404).json({ error: 'Administrator account not found.' });
    acc.active = Boolean(req.body?.active);
    if (!acc.active) {
      db.admin_token_version += 1;
      disconnectRevokedSockets((s) => s.role === 'admin');
    }
    logAudit(req, acc.active ? 'REACTIVATE_ADMIN' : 'DEACTIVATE_ADMIN', acc.id, `Admin ${acc.email} active=${acc.active}`);
    saveDatabase(db);
    const { password_hash: _p, phone_encrypted: _ph, ...safe } = acc;
    res.json({ admin: safe });
  });

  app.post('/api/admin/emergency-shutdown', requireAuth(['admin'], ['super_admin']), (req: AuthedRequest, res) => {
    db.emergency_shutdown = Boolean(req.body?.enabled);
    logAudit(
      req,
      db.emergency_shutdown ? 'EMERGENCY_SHUTDOWN_ON' : 'EMERGENCY_SHUTDOWN_OFF',
      'platform',
      `Emergency platform dispatch & payout pause set to ${db.emergency_shutdown}`
    );
    saveDatabase(db);
    broadcastEvent(
      'system:emergency_shutdown',
      { emergency_shutdown: db.emergency_shutdown },
      `Operations Manager ${db.emergency_shutdown ? 'ENABLED' : 'LIFTED'} emergency platform pause`
    );
    res.json({ emergency_shutdown: db.emergency_shutdown });
  });

  app.patch('/api/admin/sos/:id', requireAuth(['admin'], ['support']), (req: AuthedRequest, res) => {
    const parsedSos = sosPatchSchema.safeParse(req.body || {});
    if (!parsedSos.success) {
      return res.status(400).json({ error: parsedSos.error.issues[0]?.message || 'Invalid SOS status.' });
    }
    const alert = db.sos_alerts.find((a) => a.id === req.params.id);
    if (!alert) return res.status(404).json({ error: 'SOS alert not found.' });
    alert.status = parsedSos.data.status;
    if (!alert.acknowledged_at) {
      alert.acknowledged_at = new Date().toISOString();
      alert.acknowledged_by = req.session?.name || 'JoyRide Operations';
    }
    logAudit(req, 'UPDATE_SOS', alert.id, `SOS ${alert.id} acknowledged & set to ${alert.status}`);
    saveDatabase(db);
    res.json({ alert });
  });

  app.patch('/api/admin/fraud/:id', requireAuth(['admin'], ['support']), (req: AuthedRequest, res) => {
    const parsedFraud = fraudPatchSchema.safeParse(req.body || {});
    if (!parsedFraud.success) {
      return res.status(400).json({ error: parsedFraud.error.issues[0]?.message || 'Invalid fraud alert status.' });
    }
    const alert = db.fraud_alerts.find((a) => a.id === req.params.id);
    if (!alert) return res.status(404).json({ error: 'Fraud alert not found.' });
    alert.status = parsedFraud.data.status;
    logAudit(req, 'REVIEW_FRAUD', alert.id, `Fraud alert ${alert.id} -> ${alert.status}`);
    saveDatabase(db);
    res.json({ alert });
  });

  app.post('/api/admin/backup', requireAuth(['admin'], [...ADMIN_ACTION_ROLES.backup_operations]), async (req: AuthedRequest, res) => {
    let ts: string | null = null;
    let source: 'postgresql' | 'json_dev' = getStorageMode();
    if (isPostgresConfigured()) {
      try {
        const snapshotJson = await exportPostgresBackupSnapshot();
        const saved = saveEncryptedBackupBlob(snapshotJson, 'joyride-pg');
        ts = saved?.timestamp ?? null;
        source = 'postgresql';
      } catch (err) {
        recordErrorLog('/api/admin/backup', `PostgreSQL backup failed: ${err instanceof Error ? err.message : String(err)}`);
        return res.status(500).json({ error: 'PostgreSQL backup export failed. Check database connectivity.' });
      }
    } else {
      saveDatabase(db);
      ts = runDailyBackup(DATA_FILE);
      source = 'json_dev';
    }
    db.last_backup_at = ts || new Date().toISOString();
    const verification = verifyLatestBackup(source === 'postgresql' ? 'joyride-pg' : 'joyride');
    logAudit(req, 'RUN_BACKUP', 'database', `Encrypted AES-256-GCM ${source} snapshot saved & verified=${verification.ok}`);
    saveDatabase(db);
    res.json({ last_backup_at: db.last_backup_at, source, verification });
  });

  app.post('/api/admin/backup/verify', requireAuth(['admin'], [...ADMIN_ACTION_ROLES.backup_operations]), (req: AuthedRequest, res) => {
    const verification = verifyLatestBackup(isPostgresConfigured() ? 'joyride-pg' : 'joyride');
    logAudit(req, 'VERIFY_BACKUP', 'database', `Backup restore integrity check ok=${verification.ok} (${verification.file || 'none'})`);
    saveDatabase(db);
    res.json({ verification });
  });

  app.get('/api/admin/reports/financial', requireAuth(['admin'], ['finance']), (req, res) => {
    const from = typeof req.query.from === 'string' ? req.query.from.trim() : undefined;
    const to = typeof req.query.to === 'string' ? req.query.to.trim() : undefined;
    res.json({ report: computeFinancialReport(db, { from, to }) });
  });

  app.get('/api/admin/reports/csv', requireAuth(['admin'], ['finance']), (_req, res) => {
    const header = 'trip_id,receipt_number,date,rider,driver,vehicle_class,pickup,dropoff,status,payment_status,distance_km,fare_pgk,net_excl_gst_pgk,gst_pgk,tip_pgk,refunded_pgk,commission_pct,driver_earning_pgk,admin_commission_pgk,payment_method';
    const escapeCsv = sanitizeCsvCell;
    const rows = db.trips.map((t) => {
      const fareT = Math.max(0, pgkToToea(t.fare || 0));
      const gstT = Math.max(0, Math.min(fareT, pgkToToea(t.gst_amount || 0)));
      const tipT = Math.max(0, pgkToToea(t.tip_amount || 0));
      const refT = Math.max(0, Math.min(fareT, pgkToToea(t.refunded_amount || 0)));
      const drvT = Math.max(0, pgkToToea(t.driver_earning || 0));
      const commT = Math.max(0, pgkToToea(t.admin_commission || 0));
      return [
        t.id,
        t.receipt_number || '',
        t.created_at,
        t.rider_name,
        t.driver_name || '',
        t.vehicle_class,
        t.pickup_address,
        t.dropoff_address,
        t.status,
        t.payment_status || '',
        t.distance_km,
        toeaToPgk(fareT).toFixed(2),
        toeaToPgk(fareT - gstT).toFixed(2),
        toeaToPgk(gstT).toFixed(2),
        toeaToPgk(tipT).toFixed(2),
        toeaToPgk(refT).toFixed(2),
        t.commission_pct_applied ?? '',
        toeaToPgk(drvT).toFixed(2),
        toeaToPgk(commT).toFixed(2),
        t.payment_method || '',
      ]
        .map(escapeCsv)
        .join(',');
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="joyride-png-report.csv"');
    res.send([header, ...rows].join('\n'));
  });

  app.get('/api/live/overview', requireAuth(['admin']), (req, res) => {
    const mode = resolveDispatchMode(typeof req.query.mode === 'string' ? req.query.mode : undefined);
    const nowMs = Date.now();
    const activeDriverIds = getActiveTripDriverIdSet(db.trips);
    const availability = getDriverAvailabilityCounts(db.drivers, activeDriverIds, nowMs);
    res.json({
      dispatch_mode: mode,
      is_demo_data: false,
      stale_threshold_sec: Math.round(STALE_LOCATION_THRESHOLD_MS / 1000),
      availability,
      drivers: db.drivers.map((d) => sanitizeDriver(d, false)),
      active_trips: db.trips
        .filter((t) => ['searching', 'accepted', 'arrived', 'started', 'completed'].includes(t.status))
        .map((t) => sanitizeTripForRole(t, 'admin')),
      pricing: { ...db.pricing, active_surge_multiplier: computeEffectiveSurge(db) },
      active_sos: db.sos_alerts.filter((a) => a.status === 'active'),
      server_time: new Date(nowMs).toISOString(),
    });
  });

  // =========================================================
  // BACKGROUND JOBS (Dispatch Offer Timeout, Stale GPS Detection, SOS Escalation, Radius Expansion, Daily Encrypted Backup)
  // =========================================================
  const dispatchBgTimer = startBackgroundTimers
    ? setInterval(() => {
    const now = Date.now();
    let dirty = false;

    // 0. Detect stale / disconnected online drivers & notify Admin without fabricating locations
    for (const drv of db.drivers) {
      if (drv.status !== 'approved' || !drv.is_online) {
        staleNotifiedDrivers.delete(drv.id);
        continue;
      }
      const stale = isDriverLocationStale(drv, now, STALE_LOCATION_THRESHOLD_MS);
      const sockConnected = isDriverSocketConnected(drv.id);
      const ageMs = drv.last_loc_ts ? now - drv.last_loc_ts : Number.POSITIVE_INFINITY;
      if (stale && !staleNotifiedDrivers.has(drv.id)) {
        staleNotifiedDrivers.add(drv.id);
        const sanitized = sanitizeDriver(drv);
        io.to('role:admin').emit('driver:presence', {
          driver_id: drv.id,
          socket_connected: sockConnected,
          is_online: drv.is_online,
          gps_stale: true,
          gps_age_sec: sanitized.gps_age_sec,
          timestamp: new Date(now).toISOString(),
        });
      }
      // If socket is disconnected AND GPS is stale beyond grace window, drop from dispatch eligibility cache
      if (!sockConnected && ageMs >= DISCONNECTED_GRACE_MS) {
        cache.delPrefix('nearby:');
      }
    }

    // 1. Dispatch offer timeout (30s) OR offered driver went offline/stale -> automatically offer to next eligible driver
    for (const trip of db.trips) {
      if (trip.status === 'searching') {
        const offeredDriver = trip.offered_driver_id
          ? db.drivers.find((d) => d.id === trip.offered_driver_id)
          : undefined;
        const offeredExpired = Boolean(
          trip.offered_driver_id && trip.offer_expires_at && now > new Date(trip.offer_expires_at).getTime()
        );
        const offeredIneligible = Boolean(
          trip.offered_driver_id &&
            (!offeredDriver ||
              !offeredDriver.is_online ||
              offeredDriver.status !== 'approved' ||
              isDriverLocationStale(offeredDriver, now))
        );
        if (offeredExpired || offeredIneligible) {
          trip.declined_driver_ids = Array.from(new Set([...(trip.declined_driver_ids || []), trip.offered_driver_id!]));
          offerTripToNextDriver(trip);
          dirty = true;
        }
        const ageMs = now - new Date(trip.updated_at).getTime();
        if (ageMs >= 120_000 && trip.search_radius_km < 15) {
          trip.search_radius_km = Math.min(15, trip.search_radius_km + 5);
          trip.updated_at = new Date().toISOString();
          dirty = true;
          broadcastEvent(
            'trip:requested',
            { trip: sanitizeTripForRole(trip, 'driver'), expanded_radius_km: trip.search_radius_km },
            `Auto-retry: expanded search radius to ${trip.search_radius_km} km for ${trip.id}`
          );
        }
      }
    }

    // 2. SOS Auto-Escalation (escalate unacknowledged SOS alerts after 2 minutes)
    for (const sos of db.sos_alerts) {
      if (sos.status === 'active' && !sos.acknowledged_at && !sos.escalated_at) {
        if (now - new Date(sos.created_at).getTime() >= 120_000) {
          sos.escalated_at = new Date().toISOString();
          dirty = true;
          broadcastEvent(
            'sos:escalated',
            { alert: sos },
            `ESCALATED SOS: Unacknowledged alert ${sos.id} for ${sos.user_name} (>2 min)`
          );
        }
      }
    }

    // 2. Scheduled rides reminder (within 30 minutes)
    for (const sch of db.scheduled_trips) {
      if (sch.status === 'scheduled') {
        const diffMs = new Date(sch.scheduled_for).getTime() - now;
        if (diffMs <= 30 * 60 * 1000 && diffMs > 0) {
          sch.status = 'reminded';
          dirty = true;
          broadcastEvent(
            'notification:push',
            {
              notification: {
                id: `not_${Date.now()}`,
                audience: 'riders',
                title: 'Scheduled JoyRide Reminder',
                body: `Your ${getCabCategoryLabel(sch.vehicle_class)} pickup from ${sch.pickup_address} is coming up soon.`,
                channel: 'push',
                sent_by: 'Scheduler',
                created_at: new Date().toISOString(),
              },
            },
            `Sent reminder for scheduled ride ${sch.id}`
          );
        }
      }
    }

    if (dirty) saveDatabase(db);
  }, 30_000)
    : null;
  if (dispatchBgTimer) {
    dispatchBgTimer.unref();
    activeTimers.push(dispatchBgTimer);
  }

  // Run initial backup + daily interval (7-day retention); uses PostgreSQL snapshot export when PG is active
  if (startBackgroundTimers) {
    const executeScheduledBackup = async () => {
      try {
        if (isPostgresConfigured()) {
          const pgSnapshotJson = await exportPostgresBackupSnapshot();
          const saved = saveEncryptedBackupBlob(pgSnapshotJson, 'joyride-pg');
          if (saved) db.last_backup_at = saved.timestamp;
        } else if (!isStrictProductionMode()) {
          const ts = runDailyBackup(DATA_FILE);
          if (ts) db.last_backup_at = ts;
        }
      } catch (err) {
        safeLogWarn('backup', err instanceof Error ? err.message : 'Scheduled backup warning');
      }
    };
    void executeScheduledBackup();
    const backupTimer = setInterval(() => {
      saveDatabase(db);
      void executeScheduledBackup();
    }, 24 * 60 * 60 * 1000);
    backupTimer.unref();
    activeTimers.push(backupTimer);
  }

  // Generic Error Handler — NEVER leak internal stack traces or raw errors
  app.use((err: Error, req: Request, res: Response, _next: NextFunction) => {
    safeLogError(req.path || 'express', err);
    recordErrorLog(req.path, err.message || 'Internal error');
    res.status(500).json({ error: 'Something went wrong' });
  });

  // =========================================================
  // VITE DEV MIDDLEWARE / PRODUCTION STATIC SERVING
  // =========================================================
  if (mountFrontend) {
    if (process.env.NODE_ENV !== 'production') {
      const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distDir));
      app.get('*', (_req, res) => res.sendFile(path.join(distDir, 'index.html')));
    }
  }

  const close = async () => {
    for (const t of activeTimers) clearInterval(t);
    await flushPostgresStorage().catch(() => {});
    await new Promise<void>((resolve) => io.close(() => resolve()));
    if (httpServer.listening) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  };

  return { app, httpServer, io, getDb: () => db, close };
}

async function startServer() {
  const { httpServer, close } = await createJoyRideServer({
    mountFrontend: true,
    startBackgroundTimers: true,
  });

  const listenWithRetry = async (maxRetries = 3): Promise<void> => {
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (err: NodeJS.ErrnoException) => {
            httpServer.off('listening', onListening);
            reject(err);
          };
          const onListening = () => {
            httpServer.off('error', onError);
            resolve();
          };
          httpServer.once('error', onError);
          httpServer.once('listening', onListening);
          httpServer.listen(PORT, '0.0.0.0');
        });
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'EADDRINUSE' && attempt < maxRetries) {
          const waitMs = (attempt + 1) * 1000;
          safeLogWarn(
            'server:listen',
            `Port ${PORT} is temporarily in use (EADDRINUSE). Retrying in ${waitMs}ms (attempt ${attempt + 1}/${maxRetries})...`
          );
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        if (code === 'EADDRINUSE') {
          safeLogError(
            'server:listen',
            `Port ${PORT} is already in use by another process. Stop the existing server or set a free PORT before restarting.`
          );
          throw err;
        }
        throw err;
      }
    }
  };

  await listenWithRetry(3);

  httpServer.on('error', (err) => {
    safeLogError('server:listen', err);
  });

  safeLogInfo('startup', `JoyRide PNG Enterprise Backend listening on http://0.0.0.0:${PORT}`, {
    port: PORT,
    node_env: process.env.NODE_ENV || 'development',
    strict_prod: isStrictProductionMode(),
    storage_mode: getStorageMode(),
  });

  let shuttingDown = false;
  const handleShutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    safeLogInfo('shutdown', `Received ${signal}; draining HTTP, Socket.io, and DB pool...`);
    const forceTimer = setTimeout(() => {
      safeLogWarn('shutdown', 'Graceful shutdown exceeded 10s; forcing exit.');
      process.exit(1);
    }, 10_000);
    forceTimer.unref();
    void (async () => {
      try {
        await close();
        await closePgPool();
        safeLogInfo('shutdown', 'Clean shutdown complete.');
        process.exit(0);
      } catch (err) {
        safeLogError('shutdown', err);
        process.exit(1);
      }
    })();
  };

  process.on('SIGTERM', () => handleShutdown('SIGTERM'));
  process.on('SIGINT', () => handleShutdown('SIGINT'));
}

const isEntryScript =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntryScript) {
  startServer().catch((err) => {
    safeLogError('startup:fatal', err);
    process.exit(1);
  });
}
