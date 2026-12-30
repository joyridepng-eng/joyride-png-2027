import { describe, expect, it } from 'vitest';
import {
  isAdminSubRoleAllowed,
  resolveEffectiveAdminSubRole,
} from '../../src/server/adminPolicy.ts';
import {
  buildPassengerTaxReceipt,
  computeComprehensiveReconciliation,
} from '../../src/server/financeReports.ts';
import { computeAuditHash, verifyAuditChain } from '../../src/server/security.ts';
import { createEmptyDatabase } from '../../src/server/storage.ts';
import type { AuditLogRecord, TripRecord } from '../../src/shared/types.ts';

describe('Admin & Governance domain unit tests', () => {
  it('enforces sub-role RBAC across super_admin, finance, and support', () => {
    expect(isAdminSubRoleAllowed('super_admin', ['finance'])).toBe(true);
    expect(isAdminSubRoleAllowed('finance', ['finance'])).toBe(true);
    expect(isAdminSubRoleAllowed('support', ['finance'])).toBe(false);
    expect(isAdminSubRoleAllowed('support', ['support'])).toBe(true);
    expect(isAdminSubRoleAllowed('finance', ['super_admin'])).toBe(false);

    expect(
      resolveEffectiveAdminSubRole({
        baseSubRole: 'support',
        requestedSubRole: 'super_admin',
        isNamedAccount: true,
      })
    ).toBe('support');
  });

  it('reconciles balanced ledgers and detects even a 1-toea drift', () => {
    const db = createEmptyDatabase();
    db.ledger_entries.push(
      {
        id: 'le_1',
        transaction_id: 'tx_1',
        reference_type: 'wallet_topup',
        reference_id: 'wt_1',
        account: 'stripe_clearing',
        direction: 'debit',
        amount_pgk: 50,
        description: 'Top-up debit',
        created_at: new Date().toISOString(),
      },
      {
        id: 'le_2',
        transaction_id: 'tx_1',
        reference_type: 'wallet_topup',
        reference_id: 'wt_1',
        account: 'customer_wallet',
        direction: 'credit',
        amount_pgk: 50,
        description: 'Top-up credit',
        created_at: new Date().toISOString(),
      }
    );

    const balanced = computeComprehensiveReconciliation(db);
    expect(balanced.balanced).toBe(true);
    expect(balanced.discrepancy_pgk).toBe(0);

    // Inject 1-toea drift
    db.ledger_entries.push({
      id: 'le_3',
      transaction_id: 'tx_2',
      reference_type: 'refund',
      reference_id: 'adj_1',
      account: 'platform_commission',
      direction: 'credit',
      amount_pgk: 0.01,
      description: 'Drift',
      created_at: new Date().toISOString(),
    });
    const drifted = computeComprehensiveReconciliation(db);
    expect(drifted.balanced).toBe(false);
    expect(drifted.discrepancy_pgk).toBe(0.01);
  });

  it('generates passenger tax receipts without leaking internal 80/20 split or fabricating a TIN', () => {
    const trip: TripRecord = {
      id: 'tr_rcpt',
      rider_id: 'rid_1',
      rider_name: 'Test Rider',
      rider_phone: '+675 7100 0001',
      driver_id: 'drv_1',
      driver_name: 'Test Driver',
      driver_phone: '+675 7100 0002',
      driver_avatar: null,
      vehicle_type: 'Toyota Corolla',
      vehicle_class: 'standard_taxi',
      vehicle_plate: 'TEST-123',
      driver_rating: 4.9,
      pickup_lat: -9.478,
      pickup_lng: 147.149,
      pickup_address: 'Town',
      dropoff_lat: -9.455,
      dropoff_lng: 147.188,
      dropoff_address: 'Boroko',
      zone_name: 'Town',
      status: 'paid',
      pin_verified: true,
      share_code: 'JR-7777',
      split_count: 1,
      search_radius_km: 5,
      fare: 55,
      gst_amount: 5,
      surge_multiplier: 1,
      zone_multiplier: 1,
      vehicle_multiplier: 1,
      base_fare_applied: 5,
      distance_fare_applied: 50,
      duration_fare_applied: 0,
      discount_applied: 0,
      promo_code: null,
      driver_earning: 44,
      admin_commission: 11,
      commission_pct_applied: 20,
      distance_km: 7,
      duration_min: 14,
      payment_method: 'cash',
      payment_status: 'paid',
      receipt_number: 'JR-RCPT-001',
      rider_rated: false,
      created_at: '2026-12-28T10:00:00.000Z',
      updated_at: '2026-12-28T10:15:00.000Z',
    };
    const receipt = buildPassengerTaxReceipt(trip, { viewerRole: 'rider' });
    expect(receipt.breakdown.gross_fare_incl_gst_pgk).toBe(55);
    expect(receipt.breakdown.gst_included_pgk).toBe(5);
    expect((receipt as Record<string, unknown>).revenue_split).toBeUndefined();
    expect(receipt.issuer_tin).toBeNull();
  });

  it('detects tampering in the SHA-256 hash-chained audit log', () => {
    const entry1: AuditLogRecord = {
      id: 'aud_1',
      actor_id: 'adm_1',
      actor_name: 'Ops Manager',
      actor_role: 'admin',
      action: 'pricing.updated',
      target_id: 'global',
      details: 'Base fare set to 5 PGK',
      ip: '127.0.0.1',
      prev_hash: 'GENESIS',
      created_at: '2026-12-28T10:00:00.000Z',
    };
    entry1.entry_hash = computeAuditHash('GENESIS', entry1);

    const entry2: AuditLogRecord = {
      id: 'aud_2',
      actor_id: 'adm_1',
      actor_name: 'Ops Manager',
      actor_role: 'admin',
      action: 'driver.approved',
      target_id: 'drv_1',
      details: 'Approved driver',
      ip: '127.0.0.1',
      prev_hash: entry1.entry_hash,
      created_at: '2026-12-28T10:01:00.000Z',
    };
    entry2.entry_hash = computeAuditHash(entry1.entry_hash, entry2);

    expect(verifyAuditChain([entry2, entry1]).valid).toBe(true);

    const tampered = { ...entry1, details: 'TAMPERED DETAILS' };
    expect(verifyAuditChain([entry2, tampered]).valid).toBe(false);
  });
});
