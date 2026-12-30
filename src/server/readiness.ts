import { checkPostgresHealth } from './postgres.ts';
import { getSmsGatewayConfigSummary } from './smsGateway.ts';

export interface ReadinessCheckItem {
  id: string;
  label: string;
  category: 'security' | 'gateways' | 'database';
  ready: boolean;
  detail: string;
}

export interface ProductionReadinessReport {
  ready_count: number;
  total_count: number;
  storage_mode: 'postgresql' | 'json_dev';
  db_connected: boolean;
  checks: ReadinessCheckItem[];
}

function hasStrongEnv(name: string, minLen = 16): boolean {
  const val = (process.env[name] || '').trim();
  return val.length >= minLen;
}

/**
 * Evaluates production configuration readiness using boolean presence checks only.
 * Never returns or logs raw secret values or DB credentials.
 */
export function getProductionReadiness(pgHealth?: {
  configured: boolean;
  connected: boolean;
  latency_ms?: number;
}): ProductionReadinessReport {
  const isProd = process.env.NODE_ENV === 'production';
  const minKeyLen = isProd ? 32 : 24;
  const hasJwtKeys = hasStrongEnv('JOYRIDE_JWT_SECRET', minKeyLen) && hasStrongEnv('JOYRIDE_REFRESH_SECRET', minKeyLen);
  const hasCryptoKeys = hasStrongEnv('JOYRIDE_ENCRYPTION_KEY', minKeyLen) && hasStrongEnv('JOYRIDE_HMAC_SECRET', minKeyLen);
  const hasCorsAllowlist = Boolean((process.env.ALLOWED_ORIGINS || '').trim());
  const smsSummary = getSmsGatewayConfigSummary();
  const hasSmsCarrier = smsSummary.any_configured;
  const hasPaymentWebhooks =
    hasStrongEnv('PAYMENT_WEBHOOK_SECRET', 16) ||
    hasStrongEnv('STRIPE_WEBHOOK_SECRET', 16) ||
    hasStrongEnv('CELLMONI_WEBHOOK_SECRET', 16) ||
    hasStrongEnv('KUNDUPEI_WEBHOOK_SECRET', 16);
  const hasExternalPostgres = Boolean((process.env.DATABASE_URL || '').trim());
  const pgConnected = Boolean(pgHealth?.connected);
  const hasAdminPolicy = Boolean(
    (process.env.JOYRIDE_ADMIN_EMAILS || '').trim() ||
      (process.env.JOYRIDE_ADMIN_EMAIL || '').trim() ||
      hasStrongEnv('JOYRIDE_BOOTSTRAP_TOKEN', 16) ||
      hasStrongEnv('JOYRIDE_ADMIN_PASSCODE', 12)
  );
  const hasFirebaseConfig = Boolean(
    (process.env.FIREBASE_PROJECT_ID || '').trim() || (process.env.GOOGLE_CLOUD_PROJECT || '').trim()
  );
  const hasGeminiKey = Boolean(
    (process.env.GEMINI_API_KEY || '').trim() && (process.env.GEMINI_API_KEY || '').trim() !== 'MY_GEMINI_API_KEY'
  );
  const hasErrorMonitoring = Boolean(
    (process.env.ERROR_ALERT_WEBHOOK_URL || '').trim().startsWith('https://') ||
      (process.env.SENTRY_DSN || '').trim().startsWith('https://')
  );

  const checks: ReadinessCheckItem[] = [
    {
      id: 'jwt_keys',
      label: 'Signing Keys (Access & Refresh)',
      category: 'security',
      ready: hasJwtKeys,
      detail: hasJwtKeys
        ? 'Dedicated production signing secrets configured.'
        : 'Using runtime fallback keys; set JOYRIDE_JWT_SECRET & JOYRIDE_REFRESH_SECRET (32+ chars) before launch.',
    },
    {
      id: 'crypto_keys',
      label: 'Field Encryption & Blind Index Keys',
      category: 'security',
      ready: hasCryptoKeys,
      detail: hasCryptoKeys
        ? 'Separate encryption and index secrets configured.'
        : 'Set JOYRIDE_ENCRYPTION_KEY & JOYRIDE_HMAC_SECRET (32+ chars) in production environment.',
    },
    {
      id: 'cors_origins',
      label: 'Production Domain Allowlist',
      category: 'security',
      ready: hasCorsAllowlist,
      detail: hasCorsAllowlist
        ? 'ALLOWED_ORIGINS allowlist active.'
        : 'Set ALLOWED_ORIGINS to your live Rider, Driver, and Operations Hub domains.',
    },
    {
      id: 'admin_policy',
      label: 'Admin Auth & Bootstrap Policy',
      category: 'security',
      ready: hasAdminPolicy,
      detail: hasAdminPolicy
        ? 'Authoritative admin allowlist, passcode, or bootstrap token configured.'
        : 'Set JOYRIDE_ADMIN_EMAILS and JOYRIDE_BOOTSTRAP_TOKEN before production launch.',
    },
    {
      id: 'firebase_auth',
      label: 'Firebase Auth Project Config',
      category: 'security',
      ready: hasFirebaseConfig,
      detail: hasFirebaseConfig
        ? 'FIREBASE_PROJECT_ID configured for server-side Google token verification.'
        : 'FIREBASE_PROJECT_ID env var unset (relying on firebase-applet-config.json).',
    },
    {
      id: 'png_sms',
      label: 'PNG Carrier SMS Gateways',
      category: 'gateways',
      ready: hasSmsCarrier,
      detail: hasSmsCarrier
        ? 'Live carrier SMS gateway credentials detected (Digicel/Vodafone/Telikom PNG).'
        : isProd
        ? 'No SMS gateway keys configured; OTP/SOS dispatch is failing closed in production.'
        : 'Running in dev preview relay; add Digicel, Vodafone, or Telikom PNG gateway keys for live delivery.',
    },
    {
      id: 'payment_webhooks',
      label: 'Payment & Settlement Webhooks',
      category: 'gateways',
      ready: hasPaymentWebhooks,
      detail: hasPaymentWebhooks
        ? 'Payment webhook HMAC secret configured.'
        : 'Add PAYMENT_WEBHOOK_SECRET / STRIPE_WEBHOOK_SECRET / CELLMONI_WEBHOOK_SECRET / KUNDUPEI_WEBHOOK_SECRET.',
    },
    {
      id: 'gemini_ai',
      label: 'Gemini AI Server Key',
      category: 'gateways',
      ready: hasGeminiKey,
      detail: hasGeminiKey
        ? 'GEMINI_API_KEY configured server-side (never exposed in frontend bundle).'
        : 'GEMINI_API_KEY not configured; AI Assistant endpoints return HTTP 503 safely.',
    },
    {
      id: 'error_monitoring',
      label: 'External Error Monitoring',
      category: 'security',
      ready: hasErrorMonitoring,
      detail: hasErrorMonitoring
        ? 'External HTTPS error monitoring webhook or Sentry DSN configured.'
        : 'Optional: set ERROR_ALERT_WEBHOOK_URL (https://) or SENTRY_DSN for real-time alert forwarding.',
    },
    {
      id: 'cloud_storage',
      label: 'PostgreSQL Persistence (Authoritative)',
      category: 'database',
      ready: hasExternalPostgres && pgConnected,
      detail: hasExternalPostgres
        ? pgConnected
          ? `PostgreSQL connected${pgHealth?.latency_ms !== undefined ? ` (${pgHealth.latency_ms}ms)` : ''} as authoritative operational store.`
          : 'DATABASE_URL configured but PostgreSQL connection check failed.'
        : 'DATABASE_URL not configured (running in json_dev fallback; blocked in strict production).',
    },
  ];

  const ready_count = checks.filter((c) => c.ready).length;
  return {
    ready_count,
    total_count: checks.length,
    storage_mode: hasExternalPostgres ? 'postgresql' : 'json_dev',
    db_connected: hasExternalPostgres ? pgConnected : true,
    checks,
  };
}

export async function getProductionReadinessAsync(): Promise<ProductionReadinessReport> {
  const pgHealth = await checkPostgresHealth();
  return getProductionReadiness(pgHealth);
}
