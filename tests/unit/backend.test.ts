import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import { authorizeSocketRoomJoin } from '../../src/server/dispatchEngine.ts';
import { redactSensitiveString } from '../../src/server/logger.ts';
import { isPostgresConfigured } from '../../src/server/postgres.ts';
import { LatestSnapshotQueue } from '../../src/server/storage.ts';
import {
  decryptBackupPayload,
  encryptBackupPayload,
  isOriginAllowedByPolicy,
  isValidUploadFilename,
  sanitizeCsvCell,
  signAccessToken,
  signDocumentAccessToken,
  signRefreshToken,
  strongPasswordSchema,
  verifyAccessToken,
  verifyDocumentAccessToken,
  verifyRefreshToken,
  verifyWebhookSignature,
} from '../../src/server/security.ts';

describe('Backend security & infrastructure unit tests', () => {
  it('enforces strong password policy', () => {
    expect(strongPasswordSchema.safeParse('123456').success).toBe(false);
    expect(strongPasswordSchema.safeParse('password12345').success).toBe(false);
    expect(strongPasswordSchema.safeParse('JoyRide!Png2026').success).toBe(true);
  });

  it('signs and verifies JWT access/refresh tokens and blocks alg=none / type confusion', () => {
    const access = signAccessToken({
      sub: 'usr_1',
      role: 'rider',
      name: 'Test Rider',
      tv: 1,
      sid: 'sid_1',
    });
    const refresh = signRefreshToken({
      sub: 'usr_1',
      tv: 1,
      jti: 'jti_1',
      sid: 'sid_1',
      typ: 'refresh',
    });
    expect(verifyAccessToken(access)?.sub).toBe('usr_1');
    expect(verifyRefreshToken(refresh)?.jti).toBe('jti_1');
    expect(verifyRefreshToken(access)).toBeNull();
    expect(verifyAccessToken('eyJhbGciOiJub25lIn0.eyJyb2xlIjoiYWRtaW4ifQ.')).toBeNull();
  });

  it('validates HMAC payment webhooks and rejects forged signatures or stale replays', () => {
    const secret = `whsec_${crypto.randomBytes(12).toString('hex')}`;
    process.env.STRIPE_WEBHOOK_SECRET = secret;
    const rawBody = JSON.stringify({ provider: 'stripe', event_id: 'evt_1', status: 'succeeded' });
    const nowSec = Math.floor(Date.now() / 1000);
    const validSig = crypto
      .createHmac('sha256', secret)
      .update(`${nowSec}.${rawBody}`)
      .digest('hex');

    expect(verifyWebhookSignature(rawBody, `t=${nowSec},v1=${validSig}`, 'stripe', String(nowSec))).toBe(true);
    expect(verifyWebhookSignature(rawBody, `t=${nowSec},v1=deadbeef`, 'stripe', String(nowSec))).toBe(false);

    // Replay older than 5 minutes
    const oldSec = nowSec - 600;
    const oldSig = crypto
      .createHmac('sha256', secret)
      .update(`${oldSec}.${rawBody}`)
      .digest('hex');
    expect(verifyWebhookSignature(rawBody, `t=${oldSec},v1=${oldSig}`, 'stripe', String(oldSec))).toBe(false);
  });

  it('protects signed document URLs, upload filenames, CSV exports, logs, and CORS origins', () => {
    const signed = signDocumentAccessToken('drv_1', 'adm_1', 'license.pdf');
    expect(verifyDocumentAccessToken(signed.token)?.docName).toBe('license.pdf');
    expect(verifyDocumentAccessToken(`${signed.token}tamper`)).toBeNull();

    expect(isValidUploadFilename('driver_license.pdf')).toBe(true);
    expect(isValidUploadFilename('../../etc/passwd')).toBe(false);

    expect(sanitizeCsvCell('=CMD|"/C calc"!A0').startsWith('"\'=')).toBe(true);
    expect(redactSensitiveString('Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c3JfMSJ9.abcdef123456').includes('eyJhbGci')).toBe(false);

    expect(
      isOriginAllowedByPolicy({
        origin: 'https://evil.run.app',
        allowedOrigins: new Set(['https://joyride.example.com']),
        strictProduction: true,
      })
    ).toBe(false);
  });

  it('authorizes Socket.io rooms strictly by identity and ownership', () => {
    const lookup = (id: string) =>
      id === 'tr_own' ? { rider_id: 'rid_1', driver_id: 'drv_1' } : undefined;
    expect(authorizeSocketRoomJoin(null, 'role:admin', lookup).ok).toBe(false);
    expect(authorizeSocketRoomJoin({ sub: 'rid_1', role: 'rider' }, 'role:admin', lookup).ok).toBe(false);
    expect(authorizeSocketRoomJoin({ sub: 'rid_1', role: 'rider' }, 'driver:drv_1', lookup).ok).toBe(false);
    expect(authorizeSocketRoomJoin({ sub: 'rid_1', role: 'rider' }, 'trip:tr_own', lookup).ok).toBe(true);
    expect(authorizeSocketRoomJoin({ sub: 'u_d', role: 'driver', driverId: 'drv_1' }, 'driver:drv_1', lookup).ok).toBe(true);
    expect(authorizeSocketRoomJoin({ sub: 'u_d', role: 'driver', driverId: 'drv_2' }, 'driver:drv_1', lookup).ok).toBe(false);
    expect(authorizeSocketRoomJoin({ sub: 'adm', role: 'admin' }, 'role:admin', lookup).ok).toBe(true);
  });

  it('coalesces concurrent snapshot writes and encrypts/verifies AES-256-GCM backups', async () => {
    const saved: number[] = [];
    const queue = new LatestSnapshotQueue<number>(async (val) => {
      await new Promise((r) => setTimeout(r, 10));
      saved.push(val);
    });
    queue.enqueue(1);
    queue.enqueue(2);
    queue.enqueue(3);
    await queue.flush();
    expect(saved[saved.length - 1]).toBe(3);

    const payload = JSON.stringify({ test: true, count: 42 });
    const encrypted = encryptBackupPayload(payload);
    const decrypted = decryptBackupPayload(encrypted);
    expect(decrypted.valid).toBe(true);
    expect(decrypted.payload).toBe(payload);
    expect(decryptBackupPayload(`${encrypted.slice(0, -2)}AA`).valid).toBe(false);
  });

  it('detects unconfigured PostgreSQL cleanly in test mode', () => {
    const prev = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    expect(isPostgresConfigured()).toBe(false);
    if (prev !== undefined) process.env.DATABASE_URL = prev;
  });
});
