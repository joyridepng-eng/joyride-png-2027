import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  startIsolatedTestServer,
  type IsolatedTestContext,
} from '../helpers/testServer.ts';

describe('Rider + Driver full Express API integration tests', () => {
  let ctx: IsolatedTestContext;
  let adminToken = '';
  let riderToken = '';
  let riderId = '';
  let driver1Token = '';
  let driver1Id = '';
  let driver2Token = '';
  let driver2Id = '';

  beforeAll(async () => {
    ctx = await startIsolatedTestServer();

    // Provision isolated super_admin for this test run
    const claimRes = await request(ctx.app)
      .post('/api/auth/admin/claim')
      .send({ password: ctx.adminPassword });
    expect(claimRes.status).toBe(201);
    adminToken = claimRes.body.token;

    // Duplicate admin claim must be rejected
    const dupClaim = await request(ctx.app)
      .post('/api/auth/admin/claim')
      .send({ password: ctx.adminPassword });
    expect(dupClaim.status).toBe(409);

    // Create isolated guest rider
    const riderRes = await request(ctx.app)
      .post('/api/auth/rider/guest')
      .send({ device_id: 'dev_test_rider_01' });
    expect([200, 201]).toContain(riderRes.status);
    riderToken = riderRes.body.token;
    riderId = riderRes.body.user.id;

    // Register Driver 1 (pending first to test approval gate)
    const regD1 = await request(ctx.app)
      .post('/api/admin/drivers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Test Driver One',
        username: 'test_driver_one',
        phone: '+67571110001',
        password: ctx.driverPassword,
        vehicle_plate: 'TST-101',
        vehicle_type: 'Toyota Mark II',
        vehicle_class: 'standard_taxi',
        license_number: 'MVIL-T101',
        status: 'pending',
      });
    expect(regD1.status).toBe(201);
    driver1Id = regD1.body.driver.id;

    // Register Driver 2 (approved for concurrency test)
    const regD2 = await request(ctx.app)
      .post('/api/admin/drivers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Test Driver Two',
        username: 'test_driver_two',
        phone: '+67571110002',
        password: ctx.driverPassword,
        vehicle_plate: 'TST-102',
        vehicle_type: 'Toyota Corolla',
        vehicle_class: 'standard_taxi',
        license_number: 'MVIL-T102',
        status: 'approved',
      });
    expect(regD2.status).toBe(201);
    driver2Id = regD2.body.driver.id;

    // Driver 1 login
    const loginD1 = await request(ctx.app)
      .post('/api/auth/login')
      .send({ identifier: 'test_driver_one', password: ctx.driverPassword });
    expect(loginD1.status).toBe(200);
    driver1Token = loginD1.body.token;

    // Driver 2 login
    const loginD2 = await request(ctx.app)
      .post('/api/auth/login')
      .send({ identifier: 'test_driver_two', password: ctx.driverPassword });
    expect(loginD2.status).toBe(200);
    driver2Token = loginD2.body.token;
  });

  afterAll(async () => {
    await ctx?.close();
  });

  it('blocks pending driver from going online until Admin approves them', async () => {
    const blocked = await request(ctx.app)
      .post('/api/drivers/toggle-online')
      .set('Authorization', `Bearer ${driver1Token}`)
      .send({ is_online: true });
    expect(blocked.status).toBe(403);

    const approve = await request(ctx.app)
      .patch(`/api/admin/drivers/${driver1Id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved' });
    expect(approve.status).toBe(200);

    const online1 = await request(ctx.app)
      .post('/api/drivers/toggle-online')
      .set('Authorization', `Bearer ${driver1Token}`)
      .send({ is_online: true });
    expect(online1.status).toBe(200);
    expect(online1.body.driver.is_online).toBe(true);

    const online2 = await request(ctx.app)
      .post('/api/drivers/toggle-online')
      .set('Authorization', `Bearer ${driver2Token}`)
      .send({ is_online: true });
    expect(online2.status).toBe(200);
  });

  it('validates driver GPS updates and rejects out-of-bounds and low-accuracy signal loss', async () => {
    const me1 = await request(ctx.app)
      .get('/api/drivers/me')
      .set('Authorization', `Bearer ${driver1Token}`);
    expect(me1.status).toBe(200);
    const d1Lat = me1.body.driver.lat;
    const d1Lng = me1.body.driver.lng;

    const me2 = await request(ctx.app)
      .get('/api/drivers/me')
      .set('Authorization', `Bearer ${driver2Token}`);
    expect(me2.status).toBe(200);
    const d2Lat = me2.body.driver.lat;
    const d2Lng = me2.body.driver.lng;

    const good = await request(ctx.app)
      .post('/api/drivers/location')
      .set('Authorization', `Bearer ${driver1Token}`)
      .send({ lat: d1Lat + 0.0005, lng: d1Lng + 0.0005, accuracy_m: 15, heading_deg: 90, speed_kmh: 25 });
    expect(good.status).toBe(200);

    const good2 = await request(ctx.app)
      .post('/api/drivers/location')
      .set('Authorization', `Bearer ${driver2Token}`)
      .send({ lat: d2Lat + 0.0004, lng: d2Lng + 0.0004, accuracy_m: 18 });
    expect(good2.status).toBe(200);

    const outside = await request(ctx.app)
      .post('/api/drivers/location')
      .set('Authorization', `Bearer ${driver1Token}`)
      .send({ lat: -33.8688, lng: 151.2093 });
    expect(outside.status).toBe(400);

    const lowAcc = await request(ctx.app)
      .post('/api/drivers/location')
      .set('Authorization', `Bearer ${driver1Token}`)
      .send({ lat: -9.478, lng: 147.149, accuracy_m: 900 });
    expect(lowAcc.status).toBe(400);

    // Public nearby endpoint coarsens idle pins and hides phone numbers and is_demo=false
    const nearby = await request(ctx.app).get('/api/drivers/nearby?lat=-9.478&lng=147.149');
    expect(nearby.status).toBe(200);
    expect(nearby.body.dispatch_mode).toBe('live');
    for (const d of nearby.body.drivers) {
      expect(d.is_demo).toBe(false);
      expect(d.phone).toBe('');
    }
  });

  it('estimates fare, blocks client fare tampering, creates scheduled booking, and supports cancellation', async () => {
    const est = await request(ctx.app)
      .post('/api/trips/estimate')
      .send({
        pickup_lat: -9.478,
        pickup_lng: 147.149,
        dropoff_lat: -9.455,
        dropoff_lng: 147.188,
        vehicle_class: 'standard_taxi',
      });
    expect(est.status).toBe(200);
    expect(est.body.estimate.fare).toBeGreaterThan(0);

    const tampered = await request(ctx.app)
      .post('/api/trips/request')
      .set('Authorization', `Bearer ${riderToken}`)
      .send({
        pickup_lat: -9.478,
        pickup_lng: 147.149,
        pickup_address: 'Town CBD',
        dropoff_lat: -9.455,
        dropoff_lng: 147.188,
        dropoff_address: 'Boroko',
        passenger_name: 'Mary Test',
        fare: 1,
      });
    expect(tampered.status).toBe(400);

    // Scheduled booking creation + retrieval + cancellation
    const futureIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const sch = await request(ctx.app)
      .post('/api/trips/request')
      .set('Authorization', `Bearer ${riderToken}`)
      .send({
        pickup_lat: -9.478,
        pickup_lng: 147.149,
        pickup_address: 'Town CBD',
        dropoff_lat: -9.455,
        dropoff_lng: 147.188,
        dropoff_address: 'Waigani',
        passenger_name: 'Mary Test',
        scheduled_for: futureIso,
      });
    expect(sch.status).toBe(201);
    const listSch = await request(ctx.app)
      .get('/api/rider/scheduled-trips')
      .set('Authorization', `Bearer ${riderToken}`);
    expect(listSch.status).toBe(200);
    expect(listSch.body.scheduled_trips.length).toBeGreaterThanOrEqual(1);
    const schId = listSch.body.scheduled_trips[0].id;
    const delSch = await request(ctx.app)
      .delete(`/api/rider/scheduled-trips/${schId}`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(delSch.status).toBe(200);
  });

  it('handles full trip lifecycle, duplicate booking guard, concurrent driver accept race, invalid Start PIN, wallet payment, duplicate payment guard, SOS, and payout', async () => {
    // Top up rider wallet
    const topup = await request(ctx.app)
      .post('/api/wallet/topup')
      .set('Authorization', `Bearer ${riderToken}`)
      .set('Idempotency-Key', 'idem_topup_test_01')
      .send({ amount: 200, method: 'BSP KunduPei' });
    expect(topup.status).toBe(201);
    expect(topup.body.balance).toBe(200);

    // Repeat same idempotent top-up -> must NOT double-credit
    const topupDup = await request(ctx.app)
      .post('/api/wallet/topup')
      .set('Authorization', `Bearer ${riderToken}`)
      .set('Idempotency-Key', 'idem_topup_test_01')
      .send({ amount: 200, method: 'BSP KunduPei' });
    expect(topupDup.status).toBe(201);
    expect(topupDup.body.balance).toBe(200);

    // Request an instant trip
    const reqTrip = await request(ctx.app)
      .post('/api/trips/request')
      .set('Authorization', `Bearer ${riderToken}`)
      .send({
        pickup_lat: -9.478,
        pickup_lng: 147.149,
        pickup_address: 'Town CBD',
        dropoff_lat: -9.455,
        dropoff_lng: 147.188,
        dropoff_address: 'Boroko Plaza',
        passenger_name: 'Mary Test',
        vehicle_class: 'standard_taxi',
      });
    expect(reqTrip.status).toBe(201);
    const tripId = reqTrip.body.trip.id;
    const startPin = reqTrip.body.trip.start_pin;
    expect(startPin).toMatch(/^\d{4}$/);

    // Duplicate active booking by same rider must be blocked
    const dupTrip = await request(ctx.app)
      .post('/api/trips/request')
      .set('Authorization', `Bearer ${riderToken}`)
      .send({
        pickup_lat: -9.478,
        pickup_lng: 147.149,
        pickup_address: 'Town CBD',
        dropoff_lat: -9.455,
        dropoff_lng: 147.188,
        dropoff_address: 'Boroko Plaza',
        passenger_name: 'Mary Test',
      });
    expect(dupTrip.status).toBe(409);

    // Concurrent driver assignment race: ONLY ONE driver may win
    const [acc1, acc2] = await Promise.all([
      request(ctx.app)
        .post(`/api/trips/${tripId}/accept`)
        .set('Authorization', `Bearer ${driver1Token}`)
        .send({}),
      request(ctx.app)
        .post(`/api/trips/${tripId}/accept`)
        .set('Authorization', `Bearer ${driver2Token}`)
        .send({}),
    ]);
    const winners = [acc1, acc2].filter((r) => r.status === 200);
    const losers = [acc1, acc2].filter((r) => r.status !== 200);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const winningToken = acc1.status === 200 ? driver1Token : driver2Token;
    const winningDriverId = acc1.status === 200 ? driver1Id : driver2Id;

    // Driver arrives
    const arrived = await request(ctx.app)
      .post(`/api/trips/${tripId}/arrived`)
      .set('Authorization', `Bearer ${winningToken}`)
      .send({});
    expect(arrived.status).toBe(200);

    // Invalid Start PIN must be blocked (403)
    const wrongPin = startPin === '0000' ? '9999' : '0000';
    const badStart = await request(ctx.app)
      .post(`/api/trips/${tripId}/start`)
      .set('Authorization', `Bearer ${winningToken}`)
      .send({ pin: wrongPin });
    expect(badStart.status).toBe(403);

    // Valid Start PIN starts trip
    const goodStart = await request(ctx.app)
      .post(`/api/trips/${tripId}/start`)
      .set('Authorization', `Bearer ${winningToken}`)
      .send({ pin: startPin });
    expect(goodStart.status).toBe(200);
    expect(goodStart.body.trip.pin_verified).toBe(true);

    // Complete trip
    const complete = await request(ctx.app)
      .post(`/api/trips/${tripId}/complete`)
      .set('Authorization', `Bearer ${winningToken}`)
      .send({});
    expect(complete.status).toBe(200);

    // Pay via wallet
    const pay = await request(ctx.app)
      .post(`/api/trips/${tripId}/pay`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ method: 'wallet', tip_amount: 2 });
    expect(pay.status).toBe(200);
    expect(pay.body.trip.payment_status).toBe('paid');

    // Duplicate payment attempt must be blocked
    const dupPay = await request(ctx.app)
      .post(`/api/trips/${tripId}/pay`)
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ method: 'wallet', tip_amount: 0 });
    expect(dupPay.status).toBe(409);

    // Rider tax receipt must NOT leak internal 80/20 split
    const rcpt = await request(ctx.app)
      .get(`/api/trips/${tripId}/receipt`)
      .set('Authorization', `Bearer ${riderToken}`);
    expect(rcpt.status).toBe(200);
    expect(rcpt.body.receipt.driver_earning_pgk).toBeUndefined();
    expect(rcpt.body.receipt.admin_commission_pgk).toBeUndefined();

    // Driver earnings statement
    const stmt = await request(ctx.app)
      .get('/api/drivers/statement')
      .set('Authorization', `Bearer ${winningToken}`);
    expect(stmt.status).toBe(200);
    expect(stmt.body.statement.summary.trips_count).toBe(1);

    // Driver payout request + admin approval (double-decision blocked)
    const payoutReq = await request(ctx.app)
      .post('/api/drivers/payout')
      .set('Authorization', `Bearer ${winningToken}`)
      .send({ amount: 10, method: 'KunduPei Mobile Money', account_ref: '71110001' });
    expect(payoutReq.status).toBe(201);
    const payoutId = payoutReq.body.payout.id;

    const approvePayout = await request(ctx.app)
      .patch(`/api/admin/payouts/${payoutId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'approved' });
    expect(approvePayout.status).toBe(200);

    const payPayout = await request(ctx.app)
      .patch(`/api/admin/payouts/${payoutId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'paid' });
    expect(payPayout.status).toBe(200);

    const doublePayPayout = await request(ctx.app)
      .patch(`/api/admin/payouts/${payoutId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'paid' });
    expect(doublePayPayout.status).toBe(409);

    // Emergency SOS alert
    const sos = await request(ctx.app)
      .post('/api/sos')
      .set('Authorization', `Bearer ${riderToken}`)
      .send({ trip_id: tripId, lat: -9.478, lng: 147.149, note: 'Test SOS alert' });
    expect(sos.status).toBe(201);

    // Verify rider & driver IDs exist in isolated test DB only
    expect(riderId).toBeTruthy();
    expect(winningDriverId).toBeTruthy();
  });
});
