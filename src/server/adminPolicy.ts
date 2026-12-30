import crypto from 'crypto';
import type { AdminSubRole } from '../shared/types.ts';

/**
 * Single authoritative administrator authorization policy for JoyRide PNG.
 *
 * All administrator email allowlist checks, sub-role resolution, and action
 * permission checks flow exclusively through this module. No client bundle
 * or route handler should duplicate hardcoded administrator email lists.
 *
 * Configuration:
 *   - JOYRIDE_ADMIN_EMAILS: comma-separated list of authorized owner Google emails
 *   - JOYRIDE_ADMIN_EMAIL:  single primary operations email (additive)
 *
 * When neither env var is explicitly set, the fallback owner list keeps existing
 * provisioned owner access working until deployment env vars are configured.
 */
const DEFAULT_OWNER_EMAILS: readonly string[] = [
  'joyridepng@gmail.com',
  'lernchmou@gmail.com',
];

export interface NamedAdminLike {
  id: string;
  email: string;
  username?: string;
  name: string;
  sub_role: AdminSubRole;
  active: boolean;
}

export function normalizeAdminEmail(email: string | undefined | null): string {
  return String(email || '').trim().toLowerCase();
}

/**
 * Returns the canonical normalized set of authorized Google owner emails.
 * Reads JOYRIDE_ADMIN_EMAILS (preferred) and JOYRIDE_ADMIN_EMAIL dynamically
 * so updates in env or unit tests take effect immediately.
 */
export function getAuthorizedAdminEmails(): Set<string> {
  const listRaw = process.env.JOYRIDE_ADMIN_EMAILS?.trim() || '';
  const singleRaw = process.env.JOYRIDE_ADMIN_EMAIL?.trim() || '';
  const result = new Set<string>();

  if (listRaw) {
    for (const entry of listRaw.split(',')) {
      const norm = normalizeAdminEmail(entry);
      if (norm && norm.includes('@')) result.add(norm);
    }
  }
  if (singleRaw) {
    const norm = normalizeAdminEmail(singleRaw);
    if (norm && norm.includes('@')) result.add(norm);
  }
  if (result.size === 0) {
    for (const fallback of DEFAULT_OWNER_EMAILS) {
      result.add(normalizeAdminEmail(fallback));
    }
  }
  return result;
}

export function isAuthorizedOwnerEmail(email: string | undefined | null): boolean {
  const norm = normalizeAdminEmail(email);
  if (!norm) return false;
  return getAuthorizedAdminEmails().has(norm);
}

/**
 * Produces a stable, deterministic subject identifier for a verified owner Google account
 * without hardcoding email-to-id branches across routes.
 */
export function deriveOwnerAdminSubject(email: string): string {
  const norm = normalizeAdminEmail(email);
  const hash = crypto.createHash('sha256').update(`joyride-admin:${norm}`).digest('hex').slice(0, 12);
  return `usr_admin_${hash}`;
}

export const ADMIN_SUB_ROLES: readonly AdminSubRole[] = ['super_admin', 'support', 'finance'];

export function isValidAdminSubRole(value: unknown): value is AdminSubRole {
  return typeof value === 'string' && (ADMIN_SUB_ROLES as readonly string[]).includes(value);
}

/**
 * Resolves the authoritative sub-role for an admin session.
 * - Named admin accounts ALWAYS receive their stored server-side sub_role (never client-chosen).
 * - Verified super_admin owners may optionally step down to a narrower role (least-privilege testing)
 *   but may never escalate above super_admin.
 */
export function resolveEffectiveAdminSubRole(params: {
  baseSubRole: AdminSubRole;
  requestedSubRole?: unknown;
  isNamedAccount: boolean;
}): AdminSubRole {
  if (params.isNamedAccount) {
    return params.baseSubRole;
  }
  if (params.baseSubRole === 'super_admin' && isValidAdminSubRole(params.requestedSubRole)) {
    return params.requestedSubRole;
  }
  return params.baseSubRole;
}

/**
 * Authorizes a verified Google admin sign-in against:
 * 1) the canonical owner allowlist (getAuthorizedAdminEmails), OR
 * 2) an active named administrator record in the database.
 */
export function evaluateGoogleAdminAuthorization(
  verifiedEmail: string,
  namedAdmins: NamedAdminLike[],
  requestedSubRole?: unknown
):
  | {
      authorized: true;
      subject: string;
      email: string;
      sub_role: AdminSubRole;
      name: string;
      source: 'owner_policy' | 'named_account';
    }
  | { authorized: false; reason: string } {
  const norm = normalizeAdminEmail(verifiedEmail);
  if (!norm) {
    return { authorized: false, reason: 'Access denied. Verified administrator account required.' };
  }

  // If the account exists as a named admin, enforce its active state and stored sub_role strictly.
  const named = namedAdmins.find((a) => normalizeAdminEmail(a.email) === norm);
  if (named) {
    if (!named.active) {
      return { authorized: false, reason: 'Access denied. This administrator account has been deactivated.' };
    }
    return {
      authorized: true,
      subject: named.id,
      email: norm,
      sub_role: resolveEffectiveAdminSubRole({
        baseSubRole: named.sub_role,
        requestedSubRole,
        isNamedAccount: true,
      }),
      name: named.name,
      source: 'named_account',
    };
  }

  // Otherwise check the canonical owner policy allowlist.
  if (!isAuthorizedOwnerEmail(norm)) {
    return {
      authorized: false,
      reason: 'Access denied. This Google account is not authorized for the Operations Hub.',
    };
  }

  const effectiveSubRole = resolveEffectiveAdminSubRole({
    baseSubRole: 'super_admin',
    requestedSubRole,
    isNamedAccount: false,
  });

  return {
    authorized: true,
    subject: deriveOwnerAdminSubject(norm),
    email: norm,
    sub_role: effectiveSubRole,
    name:
      effectiveSubRole === 'super_admin'
        ? 'Operations Manager'
        : `JoyRide Admin (${effectiveSubRole})`,
    source: 'owner_policy',
  };
}

/**
 * Authoritative RBAC matrix check for admin sub-roles.
 * - `super_admin` satisfies all checks.
 * - Endpoints requiring `['super_admin']` deny `support` and `finance`.
 * - Endpoints requiring `['finance']` deny `support`.
 * - Endpoints requiring `['support']` deny `finance`.
 */
export function isAdminSubRoleAllowed(
  effectiveSubRole: AdminSubRole,
  allowedAdminSubRoles?: readonly AdminSubRole[]
): boolean {
  if (!allowedAdminSubRoles || allowedAdminSubRoles.length === 0) return true;
  if (effectiveSubRole === 'super_admin') return true;
  if (allowedAdminSubRoles.length === 1 && allowedAdminSubRoles[0] === 'super_admin') {
    return false;
  }
  return allowedAdminSubRoles.includes(effectiveSubRole);
}

/**
 * Canonical action-to-role map so sensitive operations declare their policy in one place.
 */
export const ADMIN_ACTION_ROLES = {
  finance_read: ['finance'] as readonly AdminSubRole[],
  finance_write: ['finance'] as readonly AdminSubRole[],
  trip_pay_as_admin: ['finance'] as readonly AdminSubRole[],
  support_write: ['support'] as readonly AdminSubRole[],
  driver_documents: ['support'] as readonly AdminSubRole[],
  admin_management: ['super_admin'] as readonly AdminSubRole[],
  emergency_shutdown: ['super_admin'] as readonly AdminSubRole[],
  backup_operations: ['super_admin'] as readonly AdminSubRole[],
  security_console_full: ['super_admin'] as readonly AdminSubRole[],
} as const;
