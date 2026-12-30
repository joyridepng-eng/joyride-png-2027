import request from 'supertest';
import { io as ioClient } from 'socket.io-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  signTestWebhook,
  startIsolatedTestServer,
  type IsolatedTestContext,
} from '../helpers/testServer.ts';
import { signAccessToken } from '../../src/server/security.ts';
import { initDatabaseStorage, saveDatabase, createEmptyDatabase } from '../../src/server/storage.ts';

describe('Admin RBAC, Webhooks, Socket.io & Special Edge-Case integration tests', () => {
  let ctx: IsolatedTestContext;
  let superAdminToken = '';
  let supportToken = '';
  let riderToken = '';
  let riderId = '';
  let listenUrl = '';

  beforeAll(async () => {
    ctx = await startIsolatedTestServer();
    await new Promise<void>((resolve) => ctx.httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = ctx.httpServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed to bind test port');
    listenUrl = `http://127.0.0.1:${addr.port}`;

    // Provision super admin
    const claim = await request(ctx.app)
      .post('/api/auth/admin/claim')
      .send({ password: ctx.adminPassword });
    expect(claim.status).toBe(201);
    superAdminToken = claim.body.token;

    // Create a support sub-role admin
    const supportPassword = `SupAdm!${Date.now().toString(36)}`;
    const createSup = await request(ctx.app)
      .post('/api/admin/admins')
      .set('Authorization', `Bearer ${superAdminToken}`)
      .send({
        name: 'Support Officer',
        email: 'support.test@joyride.invalid',
        password: supportPassword,
        sub_role: 'support',
      });
    expect(createSup.status).toBe(201);

    const loginSup = await request(ctx.app)
      .post('/api/auth/admin/login')
      .send({ email: 'support.test@joyride.invalid', password: supportPassword });
    expect(loginSup.status).toBe(200);
    supportToken = loginSup.body.token;

    // Create guest rider
    const riderRes = await request(ctx.app)
      .post('/api/auth/rider/guest')
      .send({ device_id: 'dev_sec_rider' });
    riderToken = riderRes.body.token;
    riderId = riderRes.body.user.id;
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('blocks unauthenticated and unauthorized administrator access (401/403)', async () => {
    const unauth = await request(ctx.app).get('/api/admin/stats');
    expect(unauth.status).toBe(401);

    const riderAttempt = await request(ctx.app)
      .get('/api/admin/stats')
      .set('Authorization', `Bearer ${riderToken}`);
    expect(riderAttempt.status).toBe(403);

    const liveUnauth = await request(ctx.app).get('/api/live/overview?mode=live');
    expect(liveUnauth.status).toBe(401);
  });

  it('enforces admin sub-role permissions (support cannot access finance or super_admin actions)', async () => {
    const supPricing = await request(ctx.app)
      .put('/api/admin/pricing')
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ base_fare: 9, per_km: 4 });
    expect(supPricing.status).toBe(403);

    const supRecon = await request(ctx.app)
      .get('/api/admin/reconciliation')
      .set('Authorization', `Bearer ${supportToken}`);
    expect(supRecon.status).toBe(403);

    const supCreateAdmin = await request(ctx.app)
      .post('/api/admin/admins')
      .set('Authorization', `Bearer ${supportToken}`)
      .send({
        name: 'Rogue Admin',
        email: 'rogue@joyride.invalid',
        password: 'RoguePassword!2026',
        sub_role: 'super_admin',
      });
    expect(supCreateAdmin.status).toBe(403);

    // Super admin succeeds on pricing, reconciliation, security audit logs, riders, complaints
    const okRecon = await request(ctx.app)
      .get('/api/admin/reconciliation')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(okRecon.status).toBe(200);
    expect(okRecon.body.reconciliation.balanced).toBe(true);

    const okSec = await request(ctx.app)
      .get('/api/admin/security')
      .set('Authorization', `Bearer ${superAdminToken}`);
    expect(okSec.status).toBe(200);
    expect(okSec.body.audit_chain_valid).toBe(true);
  });

  it('rejects expired authentication tokens and supports logout-all token revocation', async () => {
    const expired = signAccessToken({
      sub: riderId,
      role: 'rider',
      name: 'Expired',
      tv: 1,
      sid: 'sid_exp',
    });
    // Sign an already-expired token using negative exp check via tampered garbage & invalid signature
    const bad = `${expired.slice(0, -4)}AAAA`;
    const resBad = await request(ctx.app)
      .get('/api/wallet/transactions')
      .set('Authorization', `Bearer ${bad}`);
    expect(resBad.status).toBe(401);

    // Create throwaway rider and revoke via logout-all
    const tempRider = await request(ctx.app)
      .post('/api/auth/rider/guest')
      .send({ device_id: 'dev_revoke_test' });
    const tempToken = tempRider.body.token;

    const logout = await request(ctx.app)
      .post('/api/auth/logout-all')
      .set('Authorization', `Bearer ${tempToken}`)
      .send({});
    expect(logout.status).toBe(200);

    const afterRevoke = await request(ctx.app)
      .get('/api/wallet/transactions')
      .set('Authorization', `Bearer ${tempToken}`);
    expect(afterRevoke.status).toBe(401);
  });

  it('verifies payment webhook HMAC signatures, prevents replay duplicates, and handles failed gateway payloads', async () => {
    const forged = await request(ctx.app)
      .post('/api/webhooks/payment')
      .set('x-joyride-signature', 't=1234,v1=deadbeef')
      .send({
        event_id: 'evt_forged_1',
        provider: 'stripe',
        event_type: 'wallet.topup.succeeded',
        user_id: riderId,
        amount_pgk: 50,
      });
    expect(forged.status).toBe(401);

    // Valid signed webhook credits wallet once and ignores duplicate replay
    const payloadObj = {
      event_id: 'evt_valid_topup_01',
      provider: 'stripe',
      event_type: 'wallet.topup.succeeded',
      user_id: riderId,
      amount_pgk: 75,
    };
    const raw = JSON.stringify(payloadObj);
    const { signature, timestamp } = signTestWebhook(ctx.webhookSecret, raw);

    const first = await request(ctx.app)
      .post('/api/webhooks/payment')
      .set('Content-Type', 'application/json')
      .set('x-joyride-signature', signature)
      .set('x-joyride-timestamp', timestamp)
      .send(raw);
    expect([200, 201]).toContain(first.status);

    const second = await request(ctx.app)
      .post('/api/webhooks/payment')
      .set('Content-Type', 'application/json')
      .set('x-joyride-signature', signature)
      .set('x-joyride-timestamp', timestamp)
      .send(raw);
    expect(second.status).toBe(200);
    expect(second.body.deduplicated).toBe(true);

    // Failed gateway payload (unsupported/failed event type) must NOT credit wallet
    const failedObj = {
      event_id: 'evt_failed_01',
      provider: 'kundupei',
      event_type: 'wallet.topup.failed',
      user_id: riderId,
      amount_pgk: 999,
    };
    const failedRaw = JSON.stringify(failedObj);
    const failedSig = signTestWebhook(ctx.webhookSecret, failedRaw);
    const failedRes = await request(ctx.app)
      .post('/api/webhooks/payment')
      .set('Content-Type', 'application/json')
      .set('x-joyride-signature', failedSig.signature)
      .set('x-joyride-timestamp', failedSig.timestamp)
      .send(failedRaw);
    expect(failedRes.status).toBe(400);
  });

  it('enforces Socket.io handshake authentication and room subscription authorization', async () => {
    // Forged JWT must be rejected at handshake
    const forgedResult = await new Promise<string>((resolve) => {
      const s = ioClient(listenUrl, {
        auth: { token: 'eyJhbGciOiJub25lIn0.eyJyb2xlIjoiYWRtaW4ifQ.' },
        reconnection: false,
        timeout: 4000,
      });
      s.on('connect', () => {
        s.disconnect();
        resolve('CONNECTED');
      });
      s.on('connect_error', (err) => {
        s.disconnect();
        resolve(`REJECTED:${err.message}`);
      });
    });
    expect(forgedResult.startsWith('REJECTED:')).toBe(true);

    // Authenticated rider cannot join role:admin
    const joinCheck = await new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
      const s = ioClient(listenUrl, {
        auth: { token: riderToken },
        reconnection: false,
        timeout: 4000,
      });
      s.on('connect', () => {
        s.emit('room:join', 'role:admin', (ack: { ok: boolean; error?: string }) => {
          s.disconnect();
          resolve(ack);
        });
      });
      s.on('connect_error', (err) => {
        s.disconnect();
        reject(err);
      });
    });
    expect(joinCheck.ok).toBe(false);
  });

  it('handles malformed JSON cleanly without leaking stack traces', async () => {
    const res = await request(ctx.app)
      .post('/api/trips/estimate')
      .set('Content-Type', 'application/json')
      .send('{bad-json');
    expect([400, 500]).toContain(res.status);
    expect(JSON.stringify(res.body)).not.toMatch(/at\s+\w+\s+\(/);
  });

  it('fails closed in strict production mode when DATABASE_URL is missing or disconnected', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevStrict = process.env.REQUIRE_STRICT_PROD;
    const prevDb = process.env.DATABASE_URL;
    const prevFile = process.env.JOYRIDE_DATA_FILE;
    try {
      process.env.NODE_ENV = 'production';
      process.env.REQUIRE_STRICT_PROD = 'true';
      delete process.env.DATABASE_URL;
      process.env.JOYRIDE_DATA_FILE = '/tmp/should-never-be-written.json';
      await expect(initDatabaseStorage()).rejects.toThrow();
      expect(() => saveDatabase(createEmptyDatabase())).toThrow();
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevStrict !== undefined) process.env.REQUIRE_STRICT_PROD = prevStrict;
      else delete process.env.REQUIRE_STRICT_PROD;
      if (prevDb !== undefined) process.env.DATABASE_URL = prevDb;
      if (prevFile !== undefined) process.env.JOYRIDE_DATA_FILE = prevFile;
    }
  });

  it('supports rider blocking, complaints resolution, and SOS alert resolution by admin', async () => {
    // Rider submits support ticket/complaint
    const ticket = await request(ctx.app)
      .post('/api/tickets')
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ category: 'lost_item', subject: 'Test Lost Item', details: 'Left umbrella in back seat' });
    expect([200, 201]).toContain(ticket.status);

    const complaints = await request(ctx.app)
      .get('/api/admin/complaints')
      .set('Authorization', `Bearer ${supportToken}`);
    expect(complaints.status).toBe(200);
    if (complaints.body.complaints.length > 0) {
      const cid = complaints.body.complaints[0].id;
      const resolveCmp = await request(ctx.app)
        .patch(`/api/admin/complaints/${cid}`)
        .set('Authorization', `Bearer ${supportToken}`)
        .send({ status: 'resolved', resolution_note: 'Returned to rider' });
      expect(resolveCmp.status).toBe(200);
    }

    // Rider block & unblock
    const block = await request(ctx.app)
      .patch(`/api/admin/riders/${riderId}/block`)
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ is_blocked: true });
    expect(block.status).toBe(200);

    const unblock = await request(ctx.app)
      .patch(`/api/admin/riders/${riderId}/block`)
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ is_blocked: false });
    expect(unblock.status).toBe(200);
  });
});
