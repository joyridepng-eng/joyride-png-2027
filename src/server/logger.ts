/**
 * Sensitive-data redaction & safe server logging helpers.
 * Prevents credentials, tokens, OTPs, PINs, license numbers, raw phone numbers,
 * and payment webhook signatures from leaking into application or error logs.
 */

const SENSITIVE_KEY_PATTERN =
  /password|passcode|secret|token|authorization|cookie|api[_-]?key|signature|otp|code_hash|start_pin|pin_code|license_number|private[_-]?key|firebase_id_token|refresh_token|access_token/i;

const BEARER_JWT_PATTERN = /Bearer\s+[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/gi;
const RAW_JWT_PATTERN = /\beyJ[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{10,}\b/g;
const OTP_CODE_PATTERN = /\b(OTP[:\s]*)\d{6}\b/gi;
const PIN_CODE_PATTERN = /\b(PIN[:\s]*)\d{4}\b/gi;
const PNG_PHONE_PATTERN = /\+675[\s-]?\d{4}[\s-]?\d{4}/g;
const EMAIL_SECRET_QS_PATTERN = /([?&](?:token|key|secret|sig|signature|code)=)[^&\s]+/gi;
const POSTGRES_URL_CREDS_PATTERN = /(postgres(?:ql)?:\/\/[^:\s/]+:)[^@\s/]+(@)/gi;

export function redactSensitiveString(input: string): string {
  if (!input) return '';
  return input
    .replace(BEARER_JWT_PATTERN, 'Bearer [REDACTED_JWT]')
    .replace(RAW_JWT_PATTERN, '[REDACTED_JWT]')
    .replace(POSTGRES_URL_CREDS_PATTERN, '$1[REDACTED]$2')
    .replace(EMAIL_SECRET_QS_PATTERN, '$1[REDACTED]')
    .replace(OTP_CODE_PATTERN, '$1[REDACTED]')
    .replace(PIN_CODE_PATTERN, '$1[REDACTED]')
    .replace(PNG_PHONE_PATTERN, '+675 **** ****');
}

export function redactSensitiveObject(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[MAX_DEPTH]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveString(value.message),
    };
  }
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => redactSensitiveObject(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSensitiveObject(v, depth + 1);
      }
    }
    return out;
  }
  return '[UNSERIALIZABLE]';
}

function shouldUseJsonLogs(): boolean {
  const fmt = (process.env.LOG_FORMAT || '').trim().toLowerCase();
  if (fmt === 'json') return true;
  if (fmt === 'text' || fmt === 'pretty') return false;
  return process.env.NODE_ENV === 'production';
}

function forwardErrorMonitoringWebhook(scope: string, message: string): void {
  const webhookUrl = (process.env.ERROR_ALERT_WEBHOOK_URL || '').trim();
  if (!webhookUrl) return;
  try {
    const parsed = new URL(webhookUrl);
    if (parsed.protocol !== 'https:') return;
    const host = parsed.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '169.254.169.254') return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    timer.unref?.();
    void fetch(parsed.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        service: 'joyride-png-backend',
        environment: process.env.APP_ENV || process.env.NODE_ENV || 'development',
        level: 'error',
        scope,
        message: message.slice(0, 400),
        timestamp: new Date().toISOString(),
      }),
      signal: controller.signal,
    })
      .catch(() => {
        // Non-blocking: monitoring webhook failures must never disrupt request handling
      })
      .finally(() => clearTimeout(timer));
  } catch {
    // Ignore malformed webhook URL
  }
}

export function safeLogInfo(scope: string, message: string, meta?: Record<string, unknown>): void {
  const safeMsg = redactSensitiveString(message);
  if (shouldUseJsonLogs()) {
    console.log(
      JSON.stringify({
        level: 'info',
        service: 'joyride-png-backend',
        scope,
        message: safeMsg,
        ...(meta ? { meta: redactSensitiveObject(meta) } : {}),
        timestamp: new Date().toISOString(),
      })
    );
    return;
  }
  console.log(`[JoyRide Info][${scope}] ${safeMsg}`);
}

export function safeLogError(scope: string, err: unknown): void {
  const message =
    err instanceof Error
      ? redactSensitiveString(err.message)
      : redactSensitiveString(typeof err === 'string' ? err : JSON.stringify(redactSensitiveObject(err)));
  if (shouldUseJsonLogs()) {
    console.error(
      JSON.stringify({
        level: 'error',
        service: 'joyride-png-backend',
        scope,
        message,
        timestamp: new Date().toISOString(),
      })
    );
  } else {
    console.error(`[JoyRide Error][${scope}] ${message}`);
  }
  forwardErrorMonitoringWebhook(scope, message);
}

export function safeLogWarn(scope: string, message: string): void {
  const safeMsg = redactSensitiveString(message);
  if (shouldUseJsonLogs()) {
    console.warn(
      JSON.stringify({
        level: 'warn',
        service: 'joyride-png-backend',
        scope,
        message: safeMsg,
        timestamp: new Date().toISOString(),
      })
    );
    return;
  }
  console.warn(`[JoyRide Warn][${scope}] ${safeMsg}`);
}

