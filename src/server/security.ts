import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import type { AdminSubRole, AuditLogRecord, UserRole } from '../shared/types.ts';

const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const IS_PREVIEW_RUNTIME = /^ais-(dev|pre)-/i.test(process.env.K_SERVICE || '');

/**
 * Strict fail-fast production checks run when REQUIRE_STRICT_PROD=true,
 * or on external production deployments (NODE_ENV=production outside ais-dev/ais-pre previews)
 * unless REQUIRE_STRICT_PROD=false is explicitly set.
 */
export function isStrictProductionMode(): boolean {
  if (process.env.REQUIRE_STRICT_PROD === 'true') return true;
  if (process.env.REQUIRE_STRICT_PROD === 'false') return false;
  return IS_PRODUCTION && !IS_PREVIEW_RUNTIME;
}

const ENFORCE_STRICT_PROD = isStrictProductionMode();

function isValidDatabaseUrl(rawUrl: string): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') return false;
    return Boolean(parsed.hostname && parsed.hostname.toLowerCase() !== 'base');
  } catch {
    return false;
  }
}

function resolveFirebaseProjectId(): string {
  const fromEnv = process.env.FIREBASE_PROJECT_ID?.trim() || process.env.GOOGLE_CLOUD_PROJECT?.trim();
  if (fromEnv) return fromEnv;
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
      if (parsed.projectId?.trim()) return parsed.projectId.trim();
    }
  } catch {
    // ignore malformed config file
  }
  return '';
}

function resolveSecret(envName: string, minLen = ENFORCE_STRICT_PROD ? 32 : 16): string {
  const val = process.env[envName]?.trim() || '';
  if (val.length >= minLen) return val;
  if (ENFORCE_STRICT_PROD) {
    throw new Error(
      `[FATAL] Missing or too-short required production secret ${envName} (must be at least ${minLen} characters). Refusing to start.`
    );
  }
  if (IS_PRODUCTION) {
    console.warn(`[WARN] Preview sandbox missing ${envName}; using ephemeral runtime key.`);
  }
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Validates critical startup environment requirements in production mode.
 * Fails fast on missing DB URL, JWT secrets, encryption/HMAC keys, or Firebase configuration.
 */
export function validateProductionEnvironment(): {
  firebase_configured: boolean;
  firebase_project_id: string | null;
  database_configured: boolean;
  payment_webhooks_configured: boolean;
  sms_gateway_configured: boolean;
} {
  const firebaseProjectId = resolveFirebaseProjectId();
  const hasFirebaseAdminCreds = Boolean(
    process.env.FIREBASE_CLIENT_EMAIL?.trim() && process.env.FIREBASE_PRIVATE_KEY?.trim()
  );
  const firebaseConfigured = Boolean(firebaseProjectId);
  const databaseConfigured = isValidDatabaseUrl(process.env.DATABASE_URL?.trim() || '');
  const paymentWebhooksConfigured = Boolean(
    (process.env.PAYMENT_WEBHOOK_SECRET || '').trim().length >= 16 ||
      (process.env.STRIPE_WEBHOOK_SECRET || '').trim().length >= 16 ||
      (process.env.CELLMONI_WEBHOOK_SECRET || '').trim().length >= 16 ||
      (process.env.KUNDUPEI_WEBHOOK_SECRET || '').trim().length >= 16
  );
  const smsGatewayConfigured = Boolean(
    (process.env.DIGICEL_PNG_SMS_URL && process.env.DIGICEL_PNG_SMS_API_KEY) ||
      (process.env.VODAFONE_PNG_SMS_URL && process.env.VODAFONE_PNG_SMS_API_KEY) ||
      (process.env.TELIKOM_PNG_SMS_URL && process.env.TELIKOM_PNG_SMS_API_KEY) ||
      (process.env.SMS_GATEWAY_URL && process.env.SMS_API_KEY)
  );

  if (IS_PRODUCTION) {
    const errors: string[] = [];
    if (!databaseConfigured) {
      errors.push('DATABASE_URL is required in production.');
    }
    const secretRequirements = [
      'JOYRIDE_JWT_SECRET',
      'JOYRIDE_REFRESH_SECRET',
      'JOYRIDE_ENCRYPTION_KEY',
      'JOYRIDE_HMAC_SECRET',
    ];
    for (const key of secretRequirements) {
      if ((process.env[key]?.trim() || '').length < 32) {
        errors.push(`${key} must be configured with at least 32 characters in production.`);
      }
    }
    if (!firebaseConfigured && !hasFirebaseAdminCreds) {
      errors.push('Firebase configuration missing (set FIREBASE_PROJECT_ID or supply firebase-applet-config.json).');
    }
    if (errors.length > 0) {
      if (ENFORCE_STRICT_PROD) {
        throw new Error(`[FATAL PRODUCTION ENV VALIDATION]\n- ${errors.join('\n- ')}`);
      }
      console.warn(`[WARN] Preview sandbox running without full production env:\n- ${errors.join('\n- ')}`);
    }
    if (!smsGatewayConfigured) {
      console.warn('[WARN] No live PNG carrier SMS gateway configured; OTP/SOS SMS routes will fail closed in production.');
    }
    if (!paymentWebhooksConfigured) {
      console.warn('[WARN] No payment webhook secret configured; external payment webhooks will fail closed in production.');
    }
  }

  return {
    firebase_configured: firebaseConfigured,
    firebase_project_id: firebaseProjectId || null,
    database_configured: databaseConfigured,
    payment_webhooks_configured: paymentWebhooksConfigured,
    sms_gateway_configured: smsGatewayConfigured,
  };
}

const ACCESS_SECRET = resolveSecret('JOYRIDE_JWT_SECRET', ENFORCE_STRICT_PROD ? 32 : 16);
const REFRESH_SECRET = resolveSecret('JOYRIDE_REFRESH_SECRET', ENFORCE_STRICT_PROD ? 32 : 16);
const ENC_KEY_RAW = resolveSecret('JOYRIDE_ENCRYPTION_KEY', ENFORCE_STRICT_PROD ? 32 : 16);
const HMAC_KEY_RAW = resolveSecret('JOYRIDE_HMAC_SECRET', ENFORCE_STRICT_PROD ? 32 : 16);

// Cryptographically separated keys via HKDF-style domain separation (AES encryption key != HMAC blind-index key)
const AES_KEY = crypto
  .createHmac('sha256', ENC_KEY_RAW)
  .update('joyride-png:aes-256-gcm:field-encryption:v2')
  .digest(); // 32 bytes

const HMAC_INDEX_KEY = crypto
  .createHmac('sha256', HMAC_KEY_RAW)
  .update('joyride-png:hmac-sha256:blind-index:v2')
  .digest(); // 32 bytes

const DOC_SIGN_KEY = crypto
  .createHmac('sha256', HMAC_KEY_RAW)
  .update('joyride-png:hmac-sha256:signed-doc-url:v2')
  .digest();

const BCRYPT_ROUNDS = 12;

export interface AccessTokenPayload {
  sub: string;
  role: UserRole;
  adminSubRole?: AdminSubRole;
  name: string;
  driverId?: string;
  tv: number; // token_version for immediate revocation
  sid: string; // session id
  mfa?: boolean;
}

export interface RefreshTokenPayload {
  sub: string;
  tv: number;
  sid: string;
  jti: string; // unique token id for refresh rotation & reuse detection
  typ: 'refresh';
}

// =========================================================
// AES-256-GCM FIELD-LEVEL & BACKUP ENCRYPTION
// =========================================================
export function encryptField(plain: string): string {
  if (!plain) return '';
  if (plain.startsWith('enc:v1:')) return plain;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', AES_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64url')}:${tag.toString('base64url')}:${encrypted.toString('base64url')}`;
}

export function decryptField(stored: string): string {
  if (!stored) return '';
  if (!stored.startsWith('enc:v1:')) return stored;
  try {
    const parts = stored.split(':');
    if (parts.length !== 5) return '';
    const iv = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    const data = Buffer.from(parts[4], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', AES_KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
  } catch {
    return '[encrypted]';
  }
}

export function encryptBackupPayload(plainJson: string): string {
  const checksum = crypto.createHash('sha256').update(plainJson, 'utf8').digest('hex');
  const envelope = JSON.stringify({ v: 2, checksum, payload: plainJson });
  return encryptField(envelope);
}

export function verifyAndDecryptBackup(encryptedBlob: string): { valid: boolean; checksum?: string; bytes?: number } {
  const res = decryptBackupPayload(encryptedBlob);
  if (!res.valid) return { valid: false };
  return { valid: true, checksum: res.checksum, bytes: res.bytes };
}

export function decryptBackupPayload(encryptedBlob: string): {
  valid: boolean;
  payload?: string;
  checksum?: string;
  bytes?: number;
} {
  try {
    const plainEnvelope = decryptField(encryptedBlob);
    if (!plainEnvelope || plainEnvelope === '[encrypted]') return { valid: false };
    const parsed = JSON.parse(plainEnvelope) as { v?: number; checksum?: string; payload?: string };
    if (!parsed.payload || !parsed.checksum) return { valid: false };
    const actual = crypto.createHash('sha256').update(parsed.payload, 'utf8').digest('hex');
    if (actual !== parsed.checksum) return { valid: false };
    JSON.parse(parsed.payload); // Verify intact JSON structure
    return { valid: true, payload: parsed.payload, checksum: actual, bytes: Buffer.byteLength(parsed.payload, 'utf8') };
  } catch {
    return { valid: false };
  }
}

// Separate HMAC key for blind indexes (phone lookups, OTP hashing)
export function hashLookupKey(value: string): string {
  return crypto.createHmac('sha256', HMAC_INDEX_KEY).update(value.trim().toLowerCase()).digest('hex');
}

export function maskPhone(phone: string): string {
  const clean = phone.trim();
  if (clean.length <= 6) return '***';
  return `${clean.slice(0, 6)} *** ${clean.slice(-2)}`;
}

// =========================================================
// BCRYPT PASSWORD HASHING (work factor 12 + compromised list)
// =========================================================
const COMPROMISED_PASSWORDS = new Set([
  'password1234',
  'password12345',
  '123456789012',
  'qwerty123456',
  'admin1234567',
  'joyride12345',
  'joyride2026!',
  'welcome12345',
  'papuanewguinea1',
  'portmoresby1',
  'letmein12345',
  'iloveyou1234',
]);

export function isCompromisedPassword(password: string): boolean {
  const lower = password.trim().toLowerCase();
  if (COMPROMISED_PASSWORDS.has(lower)) return true;
  if (/^(.)\1{5,}$/.test(lower)) return true;
  return false;
}

export function hashPasswordBcrypt(password: string): string {
  return bcrypt.hashSync(password, BCRYPT_ROUNDS);
}

export function verifyPasswordBcrypt(password: string, hash: string): boolean {
  if (!hash) return false;
  return bcrypt.compareSync(password, hash);
}

// =========================================================
// JWT ACCESS (15 MIN) & ROTATING REFRESH (7 DAYS) TOKENS
// =========================================================
export function signAccessToken(payload: AccessTokenPayload): string {
  return jwt.sign(payload, ACCESS_SECRET, { expiresIn: '15m', algorithm: 'HS256' });
}

export function signRefreshToken(payload: RefreshTokenPayload): string {
  return jwt.sign(payload, REFRESH_SECRET, { expiresIn: '7d', algorithm: 'HS256' });
}

export function verifyAccessToken(token: string): AccessTokenPayload | null {
  try {
    return jwt.verify(token, ACCESS_SECRET, { algorithms: ['HS256'] }) as AccessTokenPayload;
  } catch {
    return null;
  }
}

export function verifyRefreshToken(token: string): RefreshTokenPayload | null {
  try {
    const decoded = jwt.verify(token, REFRESH_SECRET, { algorithms: ['HS256'] }) as RefreshTokenPayload;
    if (decoded.typ !== 'refresh' || !decoded.jti) return null;
    return decoded;
  } catch {
    return null;
  }
}

// =========================================================
// SIGNED TIME-LIMITED DRIVER DOCUMENT ACCESS URLS (5 MIN TTL)
// =========================================================
export function signDocumentAccessToken(driverId: string, adminId: string, docName: string): {
  token: string;
  expires_at: string;
} {
  const exp = Date.now() + 5 * 60 * 1000;
  const payload = Buffer.from(JSON.stringify({ driverId, adminId, docName, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', DOC_SIGN_KEY).update(payload).digest('base64url');
  return {
    token: `${payload}.${sig}`,
    expires_at: new Date(exp).toISOString(),
  };
}

export function verifyDocumentAccessToken(
  token: string
): { driverId: string; adminId: string; docName: string; exp: number } | null {
  try {
    const [payload, sig] = token.split('.');
    if (!payload || !sig) return null;
    const expected = crypto.createHmac('sha256', DOC_SIGN_KEY).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      driverId: string;
      adminId: string;
      docName: string;
      exp: number;
    };
    if (!decoded.exp || Date.now() > decoded.exp) return null;
    return decoded;
  } catch {
    return null;
  }
}

// =========================================================
// PAYMENT WEBHOOK HMAC-SHA256 SIGNATURE VERIFICATION
// Supports Stripe (`t=...,v1=...`), Digicel CellMoni, BSP KunduPei, & PAYMENT_WEBHOOK_SECRET
// =========================================================
export function verifyWebhookSignature(
  rawBody: string,
  signatureHeader: string,
  provider?: 'stripe' | 'cellmoni' | 'kundupei',
  timestampHeader?: string
): boolean {
  const candidateSecrets: string[] = [];
  if (provider === 'stripe') {
    if (process.env.STRIPE_WEBHOOK_SECRET?.trim()) candidateSecrets.push(process.env.STRIPE_WEBHOOK_SECRET.trim());
  } else if (provider === 'cellmoni') {
    if (process.env.CELLMONI_WEBHOOK_SECRET?.trim()) candidateSecrets.push(process.env.CELLMONI_WEBHOOK_SECRET.trim());
  } else if (provider === 'kundupei') {
    if (process.env.KUNDUPEI_WEBHOOK_SECRET?.trim()) candidateSecrets.push(process.env.KUNDUPEI_WEBHOOK_SECRET.trim());
  }
  if (candidateSecrets.length === 0 && process.env.PAYMENT_WEBHOOK_SECRET?.trim()) {
    candidateSecrets.push(process.env.PAYMENT_WEBHOOK_SECRET.trim());
  }
  if (candidateSecrets.length === 0) {
    return false;
  }

  const headerTrimmed = signatureHeader.trim();
  if (!headerTrimmed) return false;

  // Support Stripe-style `t=timestamp,v1=hex` signatures with 5-minute replay tolerance
  if (headerTrimmed.includes('v1=') && headerTrimmed.includes('t=')) {
    const parts = Object.fromEntries(
      headerTrimmed.split(',').map((kv) => {
        const [k, v] = kv.split('=');
        return [k?.trim(), v?.trim()];
      })
    ) as { t?: string; v1?: string };
    const tsSec = Number(parts.t);
    const v1 = parts.v1 || '';
    if (!Number.isFinite(tsSec) || !v1) return false;
    if (Math.abs(Math.floor(Date.now() / 1000) - tsSec) > 300) return false;
    const signedPayload = `${parts.t}.${rawBody}`;
    for (const secret of candidateSecrets) {
      const expected = crypto.createHmac('sha256', secret).update(signedPayload, 'utf8').digest('hex');
      const a = Buffer.from(v1, 'utf8');
      const b = Buffer.from(expected, 'utf8');
      if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
    }
    return false;
  }

  // Enforce 5-minute replay tolerance when provider sends a timestamp header
  const cleanTs = String(timestampHeader || '').trim();
  if (cleanTs) {
    const tsNum = Number(cleanTs);
    if (!Number.isFinite(tsNum)) return false;
    const tsSec = tsNum > 1e12 ? Math.floor(tsNum / 1000) : Math.floor(tsNum);
    if (Math.abs(Math.floor(Date.now() / 1000) - tsSec) > 300) return false;
  }

  const provided = headerTrimmed.replace(/^sha256=/i, '');
  if (!provided) return false;
  const payloadToSign = cleanTs ? `${cleanTs}.${rawBody}` : rawBody;
  for (const secret of candidateSecrets) {
    const expected = crypto.createHmac('sha256', secret).update(payloadToSign, 'utf8').digest('hex');
    const a = Buffer.from(provided, 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  return false;
}

// Neutralize CSV formula injection (Excel/Sheets interpret leading = + - @ tab CR as formulas)
export function sanitizeCsvCell(val: string | number | null | undefined): string {
  const raw = String(val ?? '');
  const trimmed = raw.replace(/\r?\n/g, ' ');
  const safe = /^[=+\-@\t\r]/.test(trimmed) ? `'${trimmed}` : trimmed;
  return `"${safe.replace(/"/g, '""')}"`;
}

// Strict filename validation for driver document metadata & downloads (blocks path traversal)
export function isValidUploadFilename(name: string | undefined | null): boolean {
  if (!name) return false;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 160) return false;
  if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    return false;
  }
  return /^[a-zA-Z0-9._\- ]+\.[a-zA-Z0-9]{2,8}$/.test(trimmed);
}

// Strict CORS origin evaluator (blocks arbitrary third-party *.run.app domains in production)
export function isOriginAllowedByPolicy(params: {
  origin: string | undefined;
  allowedOrigins: Set<string>;
  hostHeader?: string;
  strictProduction: boolean;
}): boolean {
  const { origin, allowedOrigins, hostHeader, strictProduction } = params;
  if (!origin) return true;
  if (allowedOrigins.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (hostHeader && parsed.host === hostHeader) return true;
    if (!strictProduction && /^ais-(dev|pre)-[a-z0-9-]+\.run\.app$/i.test(parsed.hostname)) {
      return parsed.protocol === 'https:';
    }
    if (!strictProduction && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

// =========================================================
// TAMPER-EVIDENT HASH-CHAINED AUDIT LOGS
// =========================================================
export function computeAuditHash(
  prevHash: string,
  entry: Pick<AuditLogRecord, 'id' | 'actor_id' | 'actor_role' | 'action' | 'target_id' | 'details' | 'ip' | 'created_at'>
): string {
  const canonical = [
    prevHash,
    entry.id,
    entry.actor_id,
    entry.actor_role,
    entry.action,
    entry.target_id,
    entry.details,
    entry.ip,
    entry.created_at,
  ].join('|');
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function verifyAuditChain(logsNewestFirst: AuditLogRecord[]): {
  valid: boolean;
  checked: number;
  broken_id?: string;
} {
  // Logs are stored newest-first; validate oldest -> newest
  const chronological = [...logsNewestFirst].reverse();
  let expectedPrev = 'GENESIS';
  let checked = 0;
  for (const log of chronological) {
    if (!log.entry_hash) {
      continue;
    }
    const prev = log.prev_hash || 'GENESIS';
    if (checked > 0 && prev !== expectedPrev) {
      return { valid: false, checked, broken_id: log.id };
    }
    const recomputed = computeAuditHash(prev, log);
    if (recomputed !== log.entry_hash) {
      return { valid: false, checked, broken_id: log.id };
    }
    expectedPrev = log.entry_hash;
    checked += 1;
  }
  return { valid: true, checked };
}

// =========================================================
// STRICT ZOD INPUT VALIDATION SCHEMAS
// =========================================================
const MALICIOUS_PATTERN =
  /(<\s*script|javascript:|onerror\s*=|onload\s*=|\bunion\s+select\b|\bdrop\s+table\b|\bdelete\s+from\b|;\s*--)/i;

export function containsMaliciousInput(value: unknown): boolean {
  if (typeof value === 'string') {
    return MALICIOUS_PATTERN.test(value);
  }
  if (Array.isArray(value)) {
    return value.some(containsMaliciousInput);
  }
  if (value && typeof value === 'object') {
    return Object.values(value).some(containsMaliciousInput);
  }
  return false;
}

export const strongPasswordSchema = z
  .string()
  .min(12, 'Password must be at least 12 characters.')
  .max(128, 'Password too long.')
  .regex(/[A-Za-z]/, 'Password must include at least one letter.')
  .regex(/\d/, 'Password must include at least one number.')
  .refine((val) => !isCompromisedPassword(val), 'This password is too common or compromised. Choose a stronger password.');

export const otpSendSchema = z.object({
  phone: z.string().trim().min(6).max(32),
  carrier: z.enum(['auto', 'digicel_png', 'vodafone_png', 'telikom_png']).optional(),
  device_id: z.string().trim().max(80).optional(),
});

export const otpVerifySchema = z.object({
  phone: z.string().trim().min(6).max(32),
  code: z.string().trim().regex(/^\d{6}$/, 'OTP must be a 6-digit code.'),
});

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters.')
  .max(32, 'Username must be 32 characters or less.')
  .regex(/^[a-zA-Z0-9._-]+$/, 'Username can only contain letters, numbers, dots, hyphens, or underscores.');

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(80).optional().or(z.literal('')),
  username: usernameSchema,
  phone: z.string().trim().min(6, 'Valid PNG phone number is required.').max(32),
  email: z.string().trim().email().max(120).optional().or(z.literal('')),
  password: strongPasswordSchema,
  role: z.enum(['rider', 'driver']).default('driver'),
  operator_type: z.enum(['licensed_taxi', 'private_cab', 'executive_cab']).optional(),
  otp_code: z.string().trim().regex(/^\d{6}$/).optional(),
  referral_code: z.string().trim().max(32).optional(),
  device_id: z.string().trim().max(80).optional(),
  vehicle_type: z.string().trim().max(80).optional(),
  vehicle_class: z.enum(['economy_cab', 'standard_taxi', 'executive_cab', 'family_cab']).optional(),
  vehicle_plate: z.string().trim().max(16).optional(),
  license_number: z.string().trim().max(32).optional(),
  license_doc_name: z.string().trim().max(120).optional(),
  vehicle_doc_name: z.string().trim().max(120).optional(),
});

export const riderGoogleAuthSchema = z.object({
  firebase_id_token: z.string().trim().min(32).max(8192),
  device_id: z.string().trim().max(80).optional(),
  referral_code: z.string().trim().max(32).optional(),
});

export const loginSchema = z
  .object({
    identifier: z.string().trim().min(3).max(120).optional(),
    username: z.string().trim().min(3).max(120).optional(),
    phone: z.string().trim().min(3).max(120).optional(),
    password: z.string().min(1).max(128),
    device_id: z.string().trim().max(80).optional(),
  })
  .refine((data) => Boolean(data.identifier || data.username || data.phone), {
    message: 'Username or PNG phone number is required.',
  });

export const adminCreateSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  sub_role: z.enum(['super_admin', 'support', 'finance']),
  password: strongPasswordSchema,
  phone: z.string().trim().min(6).max(32).optional(),
});

export const adminRegisterDriverSchema = z.object({
  name: z.string().trim().min(2, 'Driver full name is required.').max(80),
  username: usernameSchema,
  phone: z.string().trim().min(6, 'Valid PNG phone number is required.').max(32),
  email: z.string().trim().email('Enter a valid email address.').max(120).optional().or(z.literal('')),
  password: strongPasswordSchema,
  operator_type: z.enum(['licensed_taxi', 'private_cab', 'executive_cab']).default('licensed_taxi'),
  vehicle_type: z.string().trim().min(2, 'Vehicle model is required.').max(80).default('Toyota Mark II'),
  vehicle_class: z.enum(['economy_cab', 'standard_taxi', 'executive_cab', 'family_cab']).default('standard_taxi'),
  vehicle_plate: z.string().trim().min(2, 'Vehicle plate number is required.').max(16),
  license_number: z.string().trim().min(2, 'MVIL license number is required.').max(32),
  status: z.enum(['approved', 'pending', 'suspended']).default('approved'),
});

export const estimateSchema = z.object({
  pickup_lat: z.number().min(-12).max(-6),
  pickup_lng: z.number().min(144).max(150),
  dropoff_lat: z.number().min(-12).max(-6),
  dropoff_lng: z.number().min(144).max(150),
  vehicle_class: z
    .enum(['economy_cab', 'standard_taxi', 'executive_cab', 'family_cab'])
    .default('standard_taxi'),
  promo_code: z.string().trim().max(32).optional(),
  service_mode: z.enum(['instant', 'scheduled', 'charter']).default('instant'),
  charter_hours: z.number().int().min(1).max(12).optional(),
});

// Strict schema: rejects any client-supplied fare/earning/commission fields!
export const tripRequestSchema = z
  .object({
    pickup_lat: z.number().min(-12).max(-6),
    pickup_lng: z.number().min(144).max(150),
    pickup_address: z.string().trim().min(2).max(160),
    dropoff_lat: z.number().min(-12).max(-6),
    dropoff_lng: z.number().min(144).max(150),
    dropoff_address: z.string().trim().min(2).max(160),
    vehicle_class: z
      .enum(['economy_cab', 'standard_taxi', 'executive_cab', 'family_cab'])
      .default('standard_taxi'),
    promo_code: z.string().trim().max(32).optional(),
    split_count: z.number().int().min(1).max(6).default(1),
    scheduled_for: z.string().datetime().optional(),
    service_mode: z.enum(['instant', 'scheduled', 'charter']).default('instant'),
    charter_hours: z.number().int().min(1).max(12).optional(),
    charter_stops: z.string().trim().max(200).optional(),
    device_id: z.string().trim().max(80).optional(),
    passenger_name: z.string().trim().min(2, 'Please enter your name before requesting a ride.').max(80).optional(),
  })
  .strict();

export const startTripSchema = z.object({
  pin: z.string().trim().regex(/^\d{4}$/, 'A valid 4-digit rider verification PIN is required to start the trip.'),
});

export const tripPaySchema = z
  .object({
    method: z.enum(['cash', 'mobile', 'card', 'wallet']).default('cash'),
    tip_amount: z
      .number()
      .finite()
      .min(0, 'Tip amount cannot be negative.')
      .max(500, 'Maximum PGK tip per trip is K 500.00.')
      .default(0),
    provider_tx_id: z.string().trim().min(4).max(120).optional(),
  })
  .strict();

export const driverPayoutRequestSchema = z.object({
  amount: z.number().finite().min(10, 'Minimum payout request is K 10.00.').max(20000),
  method: z.enum(['BSP Bank Transfer', 'KunduPei Mobile Money', 'CellMoni Wallet']).default('KunduPei Mobile Money'),
  account_ref: z.string().trim().min(3).max(64).optional(),
  idempotency_key: z.string().trim().min(4).max(80).optional(),
});

export const locationSchema = z.object({
  lat: z.number().finite().min(-9.75, 'Latitude outside Port Moresby zone').max(-9.15, 'Latitude outside Port Moresby zone'),
  lng: z.number().finite().min(146.9, 'Longitude outside Port Moresby zone').max(147.45, 'Longitude outside Port Moresby zone'),
  accuracy_m: z.number().finite().min(0).max(10000).optional(),
  heading_deg: z.number().finite().min(-360).max(720).optional(),
  speed_kmh: z.number().finite().min(0).max(250).optional(),
  client_ts: z.number().finite().optional(),
});

export const sosSchema = z.object({
  trip_id: z.string().trim().max(80).nullable().optional(),
  lat: z.number().finite().min(-12).max(-6),
  lng: z.number().finite().min(144).max(150),
  note: z.string().trim().max(240).optional(),
});

export const walletTopupSchema = z.object({
  amount: z.number().min(5).max(2000),
  method: z.enum(['Digicel CellMoni', 'BSP KunduPei', 'Visa / Mastercard', 'Visa / Stripe Card']),
  idempotency_key: z.string().trim().min(6).max(80).optional(),
});

export const paymentWebhookSchema = z.object({
  event_id: z.string().trim().min(4).max(100),
  provider: z.enum(['stripe', 'cellmoni', 'kundupei']),
  event_type: z.enum(['wallet.topup.succeeded', 'trip.payment.succeeded']),
  user_id: z.string().trim().min(3).max(80),
  trip_id: z.string().trim().max(80).optional(),
  amount_pgk: z.number().positive().max(10000),
});

export const savedPlaceSchema = z.object({
  label: z.string().trim().min(1).max(30).default('Favourite'),
  name: z.string().trim().min(1).max(80),
  suburb: z.string().trim().min(1).max(60).default('Port Moresby'),
  lat: z.number().finite().min(-12).max(-6),
  lng: z.number().finite().min(144).max(150),
});

export const ticketCreateSchema = z.object({
  trip_id: z.string().trim().max(64).nullable().optional(),
  category: z.enum(['support', 'lost_item', 'dispute', 'safety']).default('support'),
  subject: z.string().trim().min(2).max(120),
  details: z.string().trim().min(2).max(500),
});

export const tripRateSchema = z.object({
  stars: z.number().int().min(1).max(5).default(5),
  comment: z.string().trim().max(300).optional(),
});

export const tripMessageSchema = z.object({
  text: z.string().trim().min(1, 'Message cannot be empty.').max(280),
});

export const driverStatusPatchSchema = z.object({
  status: z.enum(['pending', 'approved', 'rejected', 'suspended']),
});

export const payoutPatchSchema = z.object({
  status: z.enum(['approved', 'paid', 'rejected']),
});

export const promoCreateSchema = z.object({
  code: z.string().trim().min(2).max(20),
  discount_type: z.enum(['percent', 'flat']).default('percent'),
  discount_value: z.number().positive().max(1000),
  max_discount: z.number().positive().max(1000).default(10),
});

export const incentiveCreateSchema = z.object({
  title: z.string().trim().min(2).max(100),
  target_trips: z.number().int().min(1).max(500).default(5),
  bonus_pgk: z.number().positive().max(5000).default(20),
  min_rating: z.number().min(3).max(5).default(4.5),
});

export const complaintPatchSchema = z.object({
  status: z.enum(['open', 'investigating', 'resolved']).optional(),
  reply_text: z.string().trim().max(400).optional(),
});

export const notificationCreateSchema = z.object({
  title: z.string().trim().min(2).max(80),
  body: z.string().trim().min(2).max(280),
  audience: z.enum(['all', 'riders', 'drivers']).default('all'),
  channel: z.enum(['push', 'sms', 'in_app']).default('push'),
});

export const sosPatchSchema = z.object({
  status: z.enum(['dispatched', 'resolved']).default('dispatched'),
});

export const fraudPatchSchema = z.object({
  status: z.enum(['reviewed', 'dismissed']).default('reviewed'),
});

export const refundRequestSchema = z.object({
  amount: z.number().positive().max(10000).optional(),
  reason: z.string().trim().min(2).max(200).default('Admin dispute resolution'),
});

export const pricingUpdateSchema = z.object({
  pricing_model: z.enum(['distance_per_km']).optional(),
  base_fare: z.number().min(0).max(200),
  per_km: z.number().min(0).max(100),
  per_min: z.number().min(0).max(50),
  min_fare: z.number().min(0).max(200),
  commission_pct: z.number().min(0).max(60),
  gst_pct: z.number().min(0).max(25).optional(),
  auto_surge_enabled: z.boolean().optional(),
  manual_surge_multiplier: z.number().min(1).max(3).optional(),
  zones: z
    .array(
      z.object({
        zone: z.string().min(1).max(60),
        multiplier: z.number().min(0.8).max(3),
        lat: z.number(),
        lng: z.number(),
        demand_score: z.number().min(0).max(100),
      })
    )
    .optional(),
  vehicle_multipliers: z
    .record(
      z.enum(['economy_cab', 'standard_taxi', 'executive_cab', 'family_cab']),
      z.object({
        multiplier: z.number().min(0.5).max(4),
        min_fare: z.number().min(0).max(300),
        label: z.string().trim().min(2).max(60),
        models: z.string().trim().max(120).optional(),
        seats: z.number().int().min(1).max(12),
      })
    )
    .optional(),
});

// =========================================================
// FIREBASE RS256 ID TOKEN CRYPTOGRAPHIC VERIFIER (ZERO IAM)
// =========================================================
let cachedGoogleCerts: Record<string, string> | null = null;
let cachedCertsExpiresAt = 0;

export async function verifyFirebaseIdToken(
  idToken: string
): Promise<{
  email: string;
  email_verified: boolean;
  sub: string;
  name?: string;
  picture?: string;
  sign_in_provider?: string;
} | null> {
  try {
    const projectId = resolveFirebaseProjectId();
    if (!projectId) return null;

    const parts = idToken.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, sigB64] = parts;
    const header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8')) as {
      alg?: string;
      kid?: string;
    };
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      aud?: string;
      iss?: string;
      exp?: number;
      sub?: string;
      email?: string;
      email_verified?: boolean;
      name?: string;
      picture?: string;
      firebase?: { sign_in_provider?: string };
    };
    if (header.alg !== 'RS256' || !header.kid) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      payload.aud !== projectId ||
      payload.iss !== `https://securetoken.google.com/${projectId}` ||
      !payload.sub ||
      !payload.exp ||
      payload.exp <= nowSec
    ) {
      return null;
    }

    if (!cachedGoogleCerts || Date.now() >= cachedCertsExpiresAt || !cachedGoogleCerts[header.kid]) {
      const resp = await fetch(
        'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
      );
      if (!resp.ok) return null;
      cachedGoogleCerts = (await resp.json()) as Record<string, string>;
      cachedCertsExpiresAt = Date.now() + 1000 * 60 * 30;
    }

    const cert = cachedGoogleCerts[header.kid];
    if (!cert) return null;

    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    if (!verifier.verify(cert, Buffer.from(sigB64, 'base64url'))) return null;

    return {
      email: String(payload.email || '').toLowerCase(),
      email_verified: Boolean(payload.email_verified),
      sub: payload.sub,
      name: payload.name ? String(payload.name).trim().slice(0, 80) : undefined,
      picture: payload.picture ? String(payload.picture).trim().slice(0, 400) : undefined,
      sign_in_provider: payload.firebase?.sign_in_provider,
    };
  } catch {
    return null;
  }
}

export const assistantChatSchema = z.object({
  portal: z.enum(['rider', 'driver']),
  message: z.string().trim().min(1, 'Please type a question.').max(1200),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        text: z.string().trim().min(1).max(2000),
      })
    )
    .max(12)
    .optional(),
  trip_id: z.string().trim().max(64).optional().nullable(),
  guest_name: z.string().trim().max(80).optional(),
});

export const assistantEscalateSchema = z.object({
  portal: z.enum(['rider', 'driver']),
  category: z.enum(['support', 'lost_item', 'dispute', 'safety']).default('support'),
  subject: z.string().trim().min(3, 'Please provide a brief subject.').max(100),
  details: z.string().trim().min(5, 'Please include details for Administration.').max(2000),
  escalation_reason: z.string().trim().max(240).optional(),
  trip_id: z.string().trim().max(64).optional().nullable(),
  contact_name: z.string().trim().max(80).optional(),
  contact_info: z.string().trim().max(120).optional(),
  transcript: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        text: z.string().trim().min(1).max(2000),
        created_at: z.string().trim().max(64).optional(),
      })
    )
    .max(16)
    .optional(),
});

