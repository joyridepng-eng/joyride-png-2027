import { maskPhone } from './security.ts';
import type { CarrierGatewayStatus, PngSmsCarrier, SmsDeliveryLog } from '../shared/types.ts';

interface CarrierConfig {
  id: PngSmsCarrier;
  label: string;
  prefixes: string[];
  urlEnv: string;
  keyEnv: string;
  senderEnv: string;
}

const PNG_CARRIERS: Record<PngSmsCarrier, CarrierConfig> = {
  digicel_png: {
    id: 'digicel_png',
    label: 'Digicel PNG',
    prefixes: ['70', '71', '72', '73', '74', '79'],
    urlEnv: 'DIGICEL_PNG_SMS_URL',
    keyEnv: 'DIGICEL_PNG_SMS_API_KEY',
    senderEnv: 'DIGICEL_PNG_SMS_SENDER_ID',
  },
  vodafone_png: {
    id: 'vodafone_png',
    label: 'Vodafone PNG',
    prefixes: ['81', '82', '83', '84'],
    urlEnv: 'VODAFONE_PNG_SMS_URL',
    keyEnv: 'VODAFONE_PNG_SMS_API_KEY',
    senderEnv: 'VODAFONE_PNG_SMS_SENDER_ID',
  },
  telikom_png: {
    id: 'telikom_png',
    label: 'Telikom PNG',
    prefixes: ['75', '76', '77', '78'],
    urlEnv: 'TELIKOM_PNG_SMS_URL',
    keyEnv: 'TELIKOM_PNG_SMS_API_KEY',
    senderEnv: 'TELIKOM_PNG_SMS_SENDER_ID',
  },
};

const deliveryLogs: SmsDeliveryLog[] = [];
const sentCounts: Record<PngSmsCarrier, number> = {
  digicel_png: 0,
  vodafone_png: 0,
  telikom_png: 0,
};
const consecutiveFailures: Record<PngSmsCarrier, number> = {
  digicel_png: 0,
  vodafone_png: 0,
  telikom_png: 0,
};

let dailyBucketDate = new Date().toISOString().slice(0, 10);
let dailyTotalSent = 0;

// Sliding window abuse guard (per phone, per IP, per device)
const otpWindowPhone = new Map<string, number[]>();
const otpWindowIp = new Map<string, number[]>();
const otpWindowDevice = new Map<string, number[]>();

function getDailySmsLimit(): number {
  const parsed = Number(process.env.SMS_DAILY_LIMIT || 500);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 500;
}

function syncDailyBucket(): void {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== dailyBucketDate) {
    dailyBucketDate = today;
    dailyTotalSent = 0;
  }
}

function pruneAndCount(map: Map<string, number[]>, key: string, windowMs: number): number[] {
  const now = Date.now();
  const list = (map.get(key) || []).filter((ts) => now - ts < windowMs);
  map.set(key, list);
  return list;
}

export function checkOtpRateLimits(params: {
  phoneHash: string;
  ip: string;
  deviceId?: string;
}): { allowed: true } | { allowed: false; reason: string; retry_after_sec: number } {
  const now = Date.now();
  const window15m = 15 * 60 * 1000;

  const phoneHits = pruneAndCount(otpWindowPhone, params.phoneHash, window15m);
  if (phoneHits.length > 0 && now - phoneHits[phoneHits.length - 1] < 45_000) {
    const wait = Math.ceil((45_000 - (now - phoneHits[phoneHits.length - 1])) / 1000);
    return {
      allowed: false,
      reason: `Please wait ${wait}s before requesting another SMS code for this number.`,
      retry_after_sec: wait,
    };
  }
  if (phoneHits.length >= 3) {
    return {
      allowed: false,
      reason: 'OTP limit reached for this PNG number (max 3 codes per 15 minutes).',
      retry_after_sec: 900,
    };
  }

  const ipHits = pruneAndCount(otpWindowIp, params.ip, window15m);
  if (ipHits.length >= 12) {
    return {
      allowed: false,
      reason: 'Too many OTP requests from this network. Please wait 15 minutes.',
      retry_after_sec: 900,
    };
  }

  if (params.deviceId) {
    const devHits = pruneAndCount(otpWindowDevice, params.deviceId, window15m);
    if (devHits.length >= 6) {
      return {
        allowed: false,
        reason: 'Too many OTP requests from this device. Please wait 15 minutes.',
        retry_after_sec: 900,
      };
    }
    devHits.push(now);
    otpWindowDevice.set(params.deviceId, devHits);
  }

  phoneHits.push(now);
  otpWindowPhone.set(params.phoneHash, phoneHits);
  ipHits.push(now);
  otpWindowIp.set(params.ip, ipHits);
  return { allowed: true };
}

/**
 * Normalizes a Papua New Guinea phone number into canonical +675 XXXX XXXX format.
 * Accepts inputs like "71204411", "071204411", "67581234567", "+675 7612 3456".
 */
export function normalizePngPhone(raw: string): { normalized: string; localDigits: string; valid: boolean } {
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('675')) {
    digits = digits.slice(3);
  }
  if (digits.startsWith('0') && digits.length === 9) {
    digits = digits.slice(1);
  }
  const valid = digits.length >= 7 && digits.length <= 8;
  const formatted =
    digits.length === 8
      ? `+675 ${digits.slice(0, 4)} ${digits.slice(4)}`
      : digits.length === 7
      ? `+675 ${digits.slice(0, 3)} ${digits.slice(3)}`
      : raw.trim();
  return { normalized: formatted, localDigits: digits, valid };
}

/**
 * Automatically detects Digicel PNG, Vodafone PNG, or Telikom PNG from the PNG +675 mobile prefix.
 */
export function detectPngCarrier(phone: string): PngSmsCarrier {
  const { localDigits } = normalizePngPhone(phone);
  const p2 = localDigits.slice(0, 2);
  if (PNG_CARRIERS.vodafone_png.prefixes.includes(p2)) return 'vodafone_png';
  if (PNG_CARRIERS.telikom_png.prefixes.includes(p2)) return 'telikom_png';
  if (PNG_CARRIERS.digicel_png.prefixes.includes(p2)) return 'digicel_png';
  if (localDigits.startsWith('3') || localDigits.startsWith('6')) return 'telikom_png';
  return 'digicel_png';
}

export function getCarrierLabel(carrier: PngSmsCarrier): string {
  return PNG_CARRIERS[carrier].label;
}

export function getSmsGatewayConfigSummary(): {
  digicel_png: boolean;
  vodafone_png: boolean;
  telikom_png: boolean;
  aggregator: boolean;
  any_configured: boolean;
} {
  const digicel_png = Boolean(process.env.DIGICEL_PNG_SMS_URL?.trim() && process.env.DIGICEL_PNG_SMS_API_KEY?.trim());
  const vodafone_png = Boolean(process.env.VODAFONE_PNG_SMS_URL?.trim() && process.env.VODAFONE_PNG_SMS_API_KEY?.trim());
  const telikom_png = Boolean(process.env.TELIKOM_PNG_SMS_URL?.trim() && process.env.TELIKOM_PNG_SMS_API_KEY?.trim());
  const aggregator = Boolean(process.env.SMS_GATEWAY_URL?.trim() && process.env.SMS_API_KEY?.trim());
  return {
    digicel_png,
    vodafone_png,
    telikom_png,
    aggregator,
    any_configured: digicel_png || vodafone_png || telikom_png || aggregator,
  };
}

export function getCarrierGatewayStatuses(): CarrierGatewayStatus[] {
  syncDailyBucket();
  const limit = getDailySmsLimit();
  const hasAggregator = Boolean(process.env.SMS_GATEWAY_URL?.trim() && process.env.SMS_API_KEY?.trim());
  return (Object.values(PNG_CARRIERS) as CarrierConfig[]).map((cfg) => {
    const liveConfigured = Boolean((process.env[cfg.urlEnv]?.trim() && process.env[cfg.keyEnv]?.trim()) || hasAggregator);
    return {
      carrier: cfg.id,
      label: cfg.label,
      prefixes: cfg.prefixes.map((p) => `+675 ${p}xx`),
      mode: liveConfigured ? 'live_gateway' : 'preview_relay',
      sender_id: process.env[cfg.senderEnv]?.trim() || 'JoyRidePNG',
      messages_sent: sentCounts[cfg.id],
      daily_sent: dailyTotalSent,
      daily_limit: limit,
      consecutive_failures: consecutiveFailures[cfg.id],
    };
  });
}

export function getRecentSmsLogs(): SmsDeliveryLog[] {
  return deliveryLogs.slice(0, 40);
}

async function sendViaHttpGatewayWithRetry(
  url: string,
  apiKey: string,
  senderId: string,
  to: string,
  message: string,
  carrier: PngSmsCarrier,
  maxAttempts = 2
): Promise<boolean> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          sender_id: senderId,
          network: carrier,
          to,
          message,
        }),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (res.ok) return true;
    } catch {
      // retry once after short backoff
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, 350));
    }
  }
  return false;
}

export interface DispatchSmsResult {
  carrier: PngSmsCarrier;
  carrier_label: string;
  to_masked: string;
  mode: 'live_gateway' | 'preview_relay';
  delivered: boolean;
  failover_used: boolean;
  all_providers_failed: boolean;
  blocked_by_limit?: boolean;
  log: SmsDeliveryLog;
}

/**
 * Routes SMS messages through Digicel PNG, Vodafone PNG, or Telikom PNG gateways
 * with automatic carrier detection, daily spending cap, bounded retries, and failover.
 * Production mode strictly fails closed if no real carrier/aggregator credentials are configured.
 * Never logs raw OTP codes, tokens, or carrier API keys.
 */
export async function dispatchPngSms(params: {
  to: string;
  message: string;
  category: SmsDeliveryLog['category'];
  preferredCarrier?: PngSmsCarrier | 'auto';
}): Promise<DispatchSmsResult> {
  syncDailyBucket();
  const isProd = process.env.NODE_ENV === 'production';
  const { normalized } = normalizePngPhone(params.to);
  const carrier: PngSmsCarrier =
    params.preferredCarrier && params.preferredCarrier !== 'auto'
      ? params.preferredCarrier
      : detectPngCarrier(normalized);

  const cfg = PNG_CARRIERS[carrier];
  const toMasked = maskPhone(normalized);
  const limit = getDailySmsLimit();

  // Enforce daily SMS spending cap (exempt SOS and Admin MFA from cap)
  if (params.category !== 'sos' && params.category !== 'admin_mfa' && dailyTotalSent >= limit) {
    const blockedLog: SmsDeliveryLog = {
      id: `sms_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      carrier,
      carrier_label: cfg.label,
      to_masked: toMasked,
      category: params.category,
      status: 'blocked_limit',
      failover_used: false,
      created_at: new Date().toISOString(),
    };
    deliveryLogs.unshift(blockedLog);
    if (deliveryLogs.length > 100) deliveryLogs.length = 100;
    return {
      carrier,
      carrier_label: cfg.label,
      to_masked: toMasked,
      mode: 'live_gateway',
      delivered: false,
      failover_used: false,
      all_providers_failed: false,
      blocked_by_limit: true,
      log: blockedLog,
    };
  }

  const primaryUrl = process.env[cfg.urlEnv]?.trim();
  const primaryKey = process.env[cfg.keyEnv]?.trim();
  const aggUrl = process.env.SMS_GATEWAY_URL?.trim();
  const aggKey = process.env.SMS_API_KEY?.trim();
  const senderId = process.env[cfg.senderEnv]?.trim() || 'JoyRidePNG';

  let mode: 'live_gateway' | 'preview_relay' = isProd ? 'live_gateway' : 'preview_relay';
  let delivered = false;
  let failoverUsed = false;
  let allProvidersFailed = false;

  if (primaryUrl && primaryKey) {
    mode = 'live_gateway';
    delivered = await sendViaHttpGatewayWithRetry(primaryUrl, primaryKey, senderId, normalized, params.message, carrier);

    if (!delivered) {
      if (aggUrl && aggKey) {
        delivered = await sendViaHttpGatewayWithRetry(aggUrl, aggKey, senderId, normalized, params.message, carrier);
        failoverUsed = delivered;
      }
      if (!delivered) {
        consecutiveFailures[carrier] += 1;
        if (!isProd) {
          mode = 'preview_relay';
          delivered = true;
          failoverUsed = true;
          allProvidersFailed = false;
        } else {
          mode = 'live_gateway';
          delivered = false;
          allProvidersFailed = true;
        }
      } else {
        consecutiveFailures[carrier] = 0;
      }
    } else {
      consecutiveFailures[carrier] = 0;
    }
  } else if (aggUrl && aggKey) {
    mode = 'live_gateway';
    delivered = await sendViaHttpGatewayWithRetry(aggUrl, aggKey, senderId, normalized, params.message, carrier);
    if (!delivered) {
      consecutiveFailures[carrier] += 1;
      if (!isProd) {
        mode = 'preview_relay';
        delivered = true;
        failoverUsed = true;
        allProvidersFailed = false;
      } else {
        mode = 'live_gateway';
        delivered = false;
        allProvidersFailed = true;
      }
    } else {
      consecutiveFailures[carrier] = 0;
    }
  } else if (isProd) {
    // Production fail-closed: NEVER simulate or bypass OTP delivery when real PNG SMS gateway env vars are missing
    consecutiveFailures[carrier] += 1;
    mode = 'live_gateway';
    delivered = false;
    allProvidersFailed = true;
  } else {
    // Non-production dev preview only
    mode = 'preview_relay';
    delivered = true;
  }

  sentCounts[carrier] += 1;
  dailyTotalSent += 1;
  const log: SmsDeliveryLog = {
    id: `sms_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    carrier,
    carrier_label: cfg.label,
    to_masked: toMasked,
    category: params.category,
    status: mode === 'live_gateway' ? (delivered ? 'sent' : 'failed') : 'simulated',
    failover_used: failoverUsed,
    created_at: new Date().toISOString(),
  };
  deliveryLogs.unshift(log);
  if (deliveryLogs.length > 100) deliveryLogs.length = 100;

  return {
    carrier,
    carrier_label: cfg.label,
    to_masked: toMasked,
    mode,
    delivered,
    failover_used: failoverUsed,
    all_providers_failed: allProvidersFailed,
    log,
  };
}
