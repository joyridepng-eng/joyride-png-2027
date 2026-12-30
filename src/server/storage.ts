import fs from 'fs';
import path from 'path';
import {
  DEFAULT_CAB_CATEGORIES,
  DEFAULT_MONTHLY_MILESTONES,
  VEHICLE_CLASSES,
  normalizeOperatorType,
  normalizeVehicleClass,
  type AdminAccountRecord,
  type AdminSubRole,
  type AuditLogRecord,
  type ComplaintRecord,
  type DriverApprovalStatus,
  type DriverOperatorType,
  type ErrorLogRecord,
  type FraudAlertRecord,
  type IncentiveRule,
  type LedgerEntryRecord,
  type MilestoneClaimRecord,
  type MonthlyBonusMilestone,
  type PaymentRecord,
  type PayoutRecord,
  type PricingSettings,
  type PromoCodeRecord,
  type PushNotificationRecord,
  type RatingRecord,
  type SavedPlaceRecord,
  type ScheduledTripRecord,
  type SocketSyncLog,
  type SosAlertRecord,
  type TripMessage,
  type TripRecord,
  type UserRole,
  type VehicleClass,
  type WalletTransaction,
} from '../shared/types.ts';
import {
  disablePostgresFallback,
  ensurePostgresSchema,
  isPostgresConfigured,
  loadDatabaseSnapshotFromPostgres,
  syncDatabaseToPostgres,
} from './postgres.ts';
import { isStrictProductionMode } from './security.ts';

export interface StoredUser {
  id: string;
  name: string;
  username?: string;
  phone_encrypted: string;
  phone_hash: string;
  email: string;
  role: UserRole;
  admin_sub_role?: AdminSubRole;
  phone_verified: boolean;
  is_blocked: boolean;
  avatar_url?: string;
  wallet_balance: number;
  referral_code: string;
  emergency_contact: string;
  saved_places: SavedPlaceRecord[];
  device_id?: string;
  cancel_count: number;
  failed_login_attempts: number;
  locked_until: number | null;
  token_version: number;
  password_hash: string;
  created_at: string;
}

export interface StoredDriver {
  id: string;
  user_id: string;
  name: string;
  username?: string;
  phone_encrypted: string;
  avatar_url: string;
  operator_type?: DriverOperatorType;
  vehicle_type: string;
  vehicle_class: VehicleClass;
  vehicle_plate: string;
  license_number_encrypted: string;
  license_expiry: string;
  insurance_expiry: string;
  license_doc_name: string;
  vehicle_doc_name: string;
  photo_verified: boolean;
  status: DriverApprovalStatus;
  auto_accept: boolean;
  max_distance_km: number;
  is_online: boolean;
  flagged_for_review: boolean;
  lat: number;
  lng: number;
  last_loc_ts: number;
  rating: number;
  rating_count: number;
  total_trips: number;
  today_earnings: number;
  weekly_earnings: number;
  monthly_earnings: number;
  wallet_balance: number;
  commission_due?: number;
}

export interface OtpChallenge {
  phone_hash: string;
  code_hash: string;
  expires_at: number;
  attempts: number;
  verified: boolean;
}

export interface StoredAdminAccount extends AdminAccountRecord {
  password_hash: string;
  phone_encrypted?: string;
  failed_login_attempts: number;
  locked_until: number | null;
}

export interface JoyRideDatabase {
  schema_version: number;
  users: StoredUser[];
  drivers: StoredDriver[];
  trips: TripRecord[];
  scheduled_trips: ScheduledTripRecord[];
  payments: PaymentRecord[];
  ratings: RatingRecord[];
  pricing: PricingSettings;
  payouts: PayoutRecord[];
  promos: PromoCodeRecord[];
  incentives: IncentiveRule[];
  monthly_milestones: MonthlyBonusMilestone[];
  milestone_claims: MilestoneClaimRecord[];
  sos_alerts: SosAlertRecord[];
  fraud_alerts: FraudAlertRecord[];
  audit_logs: AuditLogRecord[];
  complaints: ComplaintRecord[];
  notifications: PushNotificationRecord[];
  wallet_transactions: WalletTransaction[];
  ledger_entries: LedgerEntryRecord[];
  idempotency_records: Record<string, { status: number; body: unknown; created_at: string }>;
  verified_webhook_events: string[];
  admin_accounts: StoredAdminAccount[];
  admin_token_version: number;
  admin_failed_attempts: number;
  admin_locked_until: number | null;
  emergency_shutdown: boolean;
  active_refresh_jtis: Record<string, { user_id: string; expires_at: number }>;
  used_refresh_jtis: Record<string, { user_id: string; used_at: number }>;
  consumed_otp_hashes: Record<string, number>;
  messages: TripMessage[];
  sync_logs: SocketSyncLog[];
  error_logs: ErrorLogRecord[];
  otp_challenges: OtpChallenge[];
  admin_claim_hash?: string;
  last_backup_at?: string | null;
}

export function getDataFilePath(): string {
  return process.env.NODE_ENV !== 'production' && process.env.JOYRIDE_DATA_FILE?.trim()
    ? path.resolve(process.env.JOYRIDE_DATA_FILE.trim())
    : path.resolve(process.cwd(), '.joyride-data.json');
}

export const DATA_FILE = getDataFilePath();

export function createEmptyDatabase(): JoyRideDatabase {
  const now = new Date().toISOString();

  const pricing: PricingSettings = {
    pricing_model: 'distance_per_km',
    base_fare: 0,
    per_km: 3,
    per_min: 0,
    min_fare: 0,
    commission_pct: 20,
    gst_pct: 10,
    auto_surge_enabled: true,
    manual_surge_multiplier: 1.0,
    active_surge_multiplier: 1.0,
    vehicle_multipliers: {
      economy_cab: { ...DEFAULT_CAB_CATEGORIES.economy_cab },
      standard_taxi: { ...DEFAULT_CAB_CATEGORIES.standard_taxi },
      executive_cab: { ...DEFAULT_CAB_CATEGORIES.executive_cab },
      family_cab: { ...DEFAULT_CAB_CATEGORIES.family_cab },
    },
    zones: [
      { zone: 'Waigani', multiplier: 1.0, lat: -9.4355, lng: 147.185, demand_score: 0 },
      { zone: 'Jacksons Airport', multiplier: 1.15, lat: -9.4434, lng: 147.22, demand_score: 0 },
      { zone: 'Boroko', multiplier: 1.05, lat: -9.4612, lng: 147.1943, demand_score: 0 },
      { zone: 'Gordons', multiplier: 1.0, lat: -9.4452, lng: 147.1972, demand_score: 0 },
      { zone: 'Ela Beach / CBD', multiplier: 1.1, lat: -9.4822, lng: 147.1526, demand_score: 0 },
    ],
    updated_at: now,
  };

  return {
    schema_version: 2,
    users: [],
    drivers: [],
    trips: [],
    scheduled_trips: [],
    payments: [],
    ratings: [],
    pricing,
    payouts: [],
    promos: [],
    incentives: [],
    monthly_milestones: DEFAULT_MONTHLY_MILESTONES.map((m) => ({ ...m })),
    milestone_claims: [],
    sos_alerts: [],
    fraud_alerts: [],
    audit_logs: [],
    complaints: [],
    notifications: [],
    wallet_transactions: [],
    ledger_entries: [],
    idempotency_records: {},
    verified_webhook_events: [],
    admin_accounts: [],
    admin_token_version: 1,
    admin_failed_attempts: 0,
    admin_locked_until: null,
    emergency_shutdown: false,
    active_refresh_jtis: {},
    used_refresh_jtis: {},
    consumed_otp_hashes: {},
    messages: [],
    sync_logs: [],
    error_logs: [],
    otp_challenges: [],
    last_backup_at: now,
  };
}

export function hydrateDatabase(parsed: Partial<JoyRideDatabase>): { db: JoyRideDatabase; migrated: boolean } {
  const empty = createEmptyDatabase();
  let migrated = false;

  const users = (Array.isArray(parsed.users) ? parsed.users : []).map((u) => {
    if (u.role === 'driver' && !u.username) {
      migrated = true;
      const fallback = u.email.split('@')[0]?.replace(/[^a-zA-Z0-9._-]/g, '').toLowerCase();
      return { ...u, username: fallback || undefined };
    }
    return u;
  });
  const usernameByUserId = new Map(users.filter((u) => u.username).map((u) => [u.id, u.username!]));

  const drivers = (Array.isArray(parsed.drivers) ? parsed.drivers : []).map((d) => {
    const nextClass = normalizeVehicleClass(d.vehicle_class);
    const nextOp = normalizeOperatorType(d.operator_type);
    const nextUsername = d.username || usernameByUserId.get(d.user_id);
    if (nextClass !== d.vehicle_class || nextOp !== d.operator_type || nextUsername !== d.username) {
      migrated = true;
    }
    return {
      ...d,
      username: nextUsername,
      vehicle_class: nextClass,
      operator_type: nextOp,
    };
  });

  const trips = (Array.isArray(parsed.trips) ? parsed.trips : []).map((t) => {
    const nextClass = normalizeVehicleClass(t.vehicle_class);
    if (nextClass !== t.vehicle_class) migrated = true;
    return { ...t, vehicle_class: nextClass };
  });

  const scheduled_trips = (Array.isArray(parsed.scheduled_trips) ? parsed.scheduled_trips : []).map((s) => {
    const nextClass = normalizeVehicleClass(s.vehicle_class);
    if (nextClass !== s.vehicle_class) migrated = true;
    return { ...s, vehicle_class: nextClass };
  });

  const rawMultipliers = (parsed.pricing?.vehicle_multipliers || {}) as Record<
    string,
    { multiplier?: number; min_fare?: number; label?: string; models?: string; seats?: number }
  >;
  const hasLegacyKeys = ['bike', 'sedan', 'suv', 'van'].some((k) => k in rawMultipliers);
  const missingCabKeys = VEHICLE_CLASSES.some((k) => !rawMultipliers[k]);
  if (hasLegacyKeys || missingCabKeys) {
    migrated = true;
  }
  const legacyModelStrings = new Set([
    'Toyota Corolla, Fielder, Vitz, Spacio',
    'Toyota Mark II, Premio, Allion, Caldina',
    'Toyota Crown, Mark X, Camry, Harrier',
    'Toyota Wish, Noah, Rav4, Land Cruiser',
  ]);
  const needsDistanceModelMigration = parsed.pricing?.pricing_model !== 'distance_per_km';
  if (needsDistanceModelMigration) {
    migrated = true;
  }

  const mergedMultipliers = VEHICLE_CLASSES.reduce((acc, vc) => {
    const existing = rawMultipliers[vc];
    const defaults = DEFAULT_CAB_CATEGORIES[vc];
    const rawModels = existing?.models;
    const isLegacyModels = Boolean(rawModels && legacyModelStrings.has(rawModels));
    if (isLegacyModels) migrated = true;
    acc[vc] = {
      multiplier: typeof existing?.multiplier === 'number' ? existing.multiplier : defaults.multiplier,
      min_fare: needsDistanceModelMigration
        ? 0
        : typeof existing?.min_fare === 'number'
        ? existing.min_fare
        : defaults.min_fare,
      label: existing?.label || defaults.label,
      models: !rawModels || isLegacyModels ? defaults.models : rawModels,
      seats: typeof existing?.seats === 'number' ? existing.seats : defaults.seats,
    };
    return acc;
  }, {} as PricingSettings['vehicle_multipliers']);

  const pricing: PricingSettings = {
    ...empty.pricing,
    ...(parsed.pricing || {}),
    pricing_model: 'distance_per_km',
    base_fare: needsDistanceModelMigration ? 0 : (parsed.pricing?.base_fare ?? 0),
    per_min: needsDistanceModelMigration ? 0 : (parsed.pricing?.per_min ?? 0),
    min_fare: needsDistanceModelMigration ? 0 : (parsed.pricing?.min_fare ?? 0),
    commission_pct: needsDistanceModelMigration ? 20 : (parsed.pricing?.commission_pct ?? 20),
    vehicle_multipliers: mergedMultipliers,
    zones:
      Array.isArray(parsed.pricing?.zones) && parsed.pricing!.zones.length > 0
        ? parsed.pricing!.zones
        : empty.pricing.zones,
  };

  return {
    migrated,
    db: {
      ...empty,
      ...parsed,
      pricing,
      users,
      drivers,
      trips,
      scheduled_trips,
      monthly_milestones:
        Array.isArray(parsed.monthly_milestones) && parsed.monthly_milestones.length > 0
          ? parsed.monthly_milestones
          : empty.monthly_milestones,
      milestone_claims: Array.isArray(parsed.milestone_claims) ? parsed.milestone_claims : [],
      ledger_entries: Array.isArray(parsed.ledger_entries) ? parsed.ledger_entries : [],
      idempotency_records:
        parsed.idempotency_records && typeof parsed.idempotency_records === 'object' ? parsed.idempotency_records : {},
      verified_webhook_events: Array.isArray(parsed.verified_webhook_events) ? parsed.verified_webhook_events : [],
      admin_accounts: Array.isArray(parsed.admin_accounts) ? parsed.admin_accounts : [],
      admin_token_version: typeof parsed.admin_token_version === 'number' ? parsed.admin_token_version : 1,
      admin_failed_attempts: typeof parsed.admin_failed_attempts === 'number' ? parsed.admin_failed_attempts : 0,
      admin_locked_until: parsed.admin_locked_until ?? null,
      emergency_shutdown: Boolean(parsed.emergency_shutdown),
      active_refresh_jtis:
        parsed.active_refresh_jtis && typeof parsed.active_refresh_jtis === 'object' ? parsed.active_refresh_jtis : {},
      used_refresh_jtis:
        parsed.used_refresh_jtis && typeof parsed.used_refresh_jtis === 'object' ? parsed.used_refresh_jtis : {},
      consumed_otp_hashes:
        parsed.consumed_otp_hashes && typeof parsed.consumed_otp_hashes === 'object' ? parsed.consumed_otp_hashes : {},
    },
  };
}

export class LatestSnapshotQueue<T> {
  private chain: Promise<void> = Promise.resolve();
  private pending: T | null = null;
  private running = false;
  private readonly writer: (snapshot: T) => Promise<void>;
  private readonly onError?: (err: unknown) => void;

  constructor(writer: (snapshot: T) => Promise<void>, onError?: (err: unknown) => void) {
    this.writer = writer;
    this.onError = onError;
  }

  enqueue(snapshot: T): void {
    this.pending = snapshot;
    if (this.running) return;
    this.running = true;
    this.chain = this.chain
      .then(async () => {
        while (this.pending !== null) {
          const next = this.pending;
          this.pending = null;
          await this.writer(next);
        }
      })
      .catch((err) => {
        if (this.onError) {
          this.onError(err);
        }
      })
      .finally(() => {
        this.running = false;
        // Guard against a snapshot arriving between loop exit and finally()
        if (this.pending !== null) {
          this.enqueue(this.pending);
        }
      });
  }

  async flush(): Promise<void> {
    while (this.running || this.pending !== null) {
      await this.chain;
    }
  }
}

const pgSnapshotQueue = new LatestSnapshotQueue<JoyRideDatabase>(
  async (snapshot) => {
    await syncDatabaseToPostgres(snapshot);
  },
  (err) => {
    console.error('[PostgreSQL Storage] Failed to persist state snapshot:', err instanceof Error ? err.message : err);
  }
);

function schedulePostgresSync(database: JoyRideDatabase): void {
  if (!isPostgresConfigured()) return;
  const snapshotCopy = JSON.parse(JSON.stringify(database)) as JoyRideDatabase;
  pgSnapshotQueue.enqueue(snapshotCopy);
}

export async function flushPostgresStorage(): Promise<void> {
  await pgSnapshotQueue.flush();
}

export function getStorageMode(): 'postgresql' | 'json_dev' {
  return isPostgresConfigured() ? 'postgresql' : 'json_dev';
}

export function readLocalJsonSnapshot(): Partial<JoyRideDatabase> | null {
  try {
    const filePath = getDataFilePath();
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<JoyRideDatabase>;
    if (parsed && parsed.schema_version === 2 && Array.isArray(parsed.users) && Array.isArray(parsed.drivers)) {
      return parsed;
    }
  } catch (err) {
    console.error('Failed to read local JSON snapshot:', err);
  }
  return null;
}

function saveLocalJsonFile(database: JoyRideDatabase): void {
  const filePath = getDataFilePath();
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(database, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);
}

export function saveDatabase(database: JoyRideDatabase, options?: { skipPgSnapshot?: boolean }): void {
  if (isPostgresConfigured()) {
    if (!options?.skipPgSnapshot) {
      schedulePostgresSync(database);
    }
    // Only maintain local dev JSON mirror outside production
    if (process.env.NODE_ENV !== 'production') {
      try {
        saveLocalJsonFile(database);
      } catch {
        // non-fatal in PG mode
      }
    }
    return;
  }
  if (isStrictProductionMode()) {
    throw new Error('[FATAL] Attempted local JSON persistence in production without DATABASE_URL.');
  }
  saveLocalJsonFile(database);
}

export function loadDatabase(): JoyRideDatabase {
  const parsed = readLocalJsonSnapshot();
  if (parsed) {
    const { db: hydrated, migrated } = hydrateDatabase(parsed);
    if (migrated && !isPostgresConfigured() && process.env.NODE_ENV !== 'production') {
      saveLocalJsonFile(hydrated);
    }
    return hydrated;
  }
  const fresh = createEmptyDatabase();
  if (!isPostgresConfigured() && process.env.NODE_ENV !== 'production') {
    saveLocalJsonFile(fresh);
  }
  return fresh;
}

/**
 * Primary production-aware async database loader:
 * - When DATABASE_URL is configured: ensures schema, loads snapshot from PostgreSQL,
 *   or imports existing `.joyride-data.json` on first bootstrap.
 * - When DATABASE_URL is unset in non-production preview: falls back cleanly to `.joyride-data.json`.
 */
export async function initDatabaseStorage(): Promise<JoyRideDatabase> {
  const enforceStrictProd = isStrictProductionMode();

  if (isPostgresConfigured()) {
    const maxAttempts = 2;
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await ensurePostgresSchema();
        const pgSnapshot = await loadDatabaseSnapshotFromPostgres<Partial<JoyRideDatabase>>();
        if (pgSnapshot && Array.isArray(pgSnapshot.users) && Array.isArray(pgSnapshot.drivers)) {
          const { db: hydrated, migrated } = hydrateDatabase(pgSnapshot);
          if (migrated) {
            await syncDatabaseToPostgres(hydrated);
          }
          return hydrated;
        }

        // First boot on fresh PostgreSQL: import local `.joyride-data.json` if present
        const localJson = readLocalJsonSnapshot();
        const bootstrapSource = localJson ? hydrateDatabase(localJson).db : createEmptyDatabase();
        await syncDatabaseToPostgres(bootstrapSource);
        return bootstrapSource;
      } catch (err) {
        lastErr = err;
        if (attempt < maxAttempts) {
          const message = err instanceof Error ? err.message : String(err);
          console.warn(`[WARN] Transient PostgreSQL init error (${message}); retrying once in 750ms...`);
          await new Promise((r) => setTimeout(r, 750));
          continue;
        }
      }
    }
    if (enforceStrictProd) {
      throw lastErr;
    }
    const message = lastErr instanceof Error ? lastErr.message : String(lastErr);
    console.warn(`[WARN] PostgreSQL unavailable in dev/preview (${message}); falling back to local JSON storage.`);
    disablePostgresFallback();
  } else if (process.env.DATABASE_URL?.trim() && !enforceStrictProd) {
    console.warn('[WARN] Ignoring invalid/placeholder DATABASE_URL in dev/preview; using local JSON storage.');
    disablePostgresFallback();
  }

  if (enforceStrictProd) {
    throw new Error('[FATAL] DATABASE_URL is missing or invalid. Refusing to use local JSON persistence in production.');
  }
  return loadDatabase();
}
