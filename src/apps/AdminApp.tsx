import { useCallback, useEffect, useRef, useState } from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  AlertTriangle,
  Award,
  Bell,
  Car,
  Check,
  CheckCircle2,
  Copy,
  Database,
  DollarSign,
  Download,
  FileText,
  Flame,
  LifeBuoy,
  Lock,
  LogOut,
  MapPin,
  Printer,
  Radio,
  Receipt,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  Trophy,
  Users,
  X,
} from 'lucide-react';
import { AdminDriversTab, type RegisterDriverPayload } from '../components/admin/AdminDriversTab';
import { AdminOverviewTab } from '../components/admin/AdminOverviewTab';
import { MonthlyLeaderboardPanel } from '../components/MonthlyLeaderboardPanel';
import { ReceiptModal } from '../components/ReceiptModal';
import { ThemePicker } from '../components/ThemePicker';
import { apiRequest, createJoyRideSocket, downloadAuthorizedCsv } from '../lib/api';
import { signInWithGoogle } from '../lib/firebase';
import type { AppLang } from '../lib/i18n';
import type { ThemeId, ThemePreference } from '../lib/theme';
import { SyncStudio } from './SyncStudio';
import {
  DEFAULT_CAB_CATEGORIES,
  VEHICLE_CLASSES,
  formatPGK,
  getCabCategoryLabel,
  getOperatorTypeLabel,
  TRIP_STATUS_LABELS,
  type AdminAccountRecord,
  type AdminStats,
  type AdminSubRole,
  type AuditLogRecord,
  type CarrierGatewayStatus,
  type ComplaintRecord,
  type DriverRecord,
  type ErrorLogRecord,
  type FraudAlertRecord,
  type IncentiveRule,
  type MilestoneTier,
  type MonthlyLeaderboardResponse,
  type PaymentRecord,
  type PayoutRecord,
  type PricingSettings,
  type PromoCodeRecord,
  type PushNotificationRecord,
  type ReconciliationSummary,
  type SmsDeliveryLog,
  type SosAlertRecord,
  type TripRecord,
  type UserRecord,
} from '../shared/types';

interface AdminAppProps {
  firebaseUser?: FirebaseUser | null;
  lang?: AppLang;
  isOffline?: boolean;
  themePreference?: ThemePreference;
  activeTheme?: ThemeId;
  onThemePreferenceChange?: (pref: ThemePreference) => void;
}

interface AdminRiderRow extends UserRecord {
  trips_count: number;
  total_spent: number;
}

type AdminTab =
  | 'overview'
  | 'drivers'
  | 'trips'
  | 'riders'
  | 'dispatch'
  | 'pricing'
  | 'finance'
  | 'leaderboard'
  | 'support'
  | 'security';

export function AdminApp({
  firebaseUser = null,
  lang = 'en',
  isOffline = false,
  themePreference = 'auto',
  activeTheme = 'executive-cobalt',
  onThemePreferenceChange,
}: AdminAppProps) {
  const [copiedUrl, setCopiedUrl] = useState<'rider' | 'driver' | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [adminSubRole, setAdminSubRole] = useState<AdminSubRole>('super_admin');
  const [selectedRole, setSelectedRole] = useState<AdminSubRole>('super_admin');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);
  const [devSessionFailed, setDevSessionFailed] = useState(false);
  const autoUnlockAttemptedForUidRef = useRef<string | null>(null);
  const devSessionAttemptedRef = useRef(false);

  const [tab, setTab] = useState<AdminTab>('overview');
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [drivers, setDrivers] = useState<DriverRecord[]>([]);
  const [trips, setTrips] = useState<TripRecord[]>([]);
  const [tripStatusFilter, setTripStatusFilter] = useState('all');
  const [riders, setRiders] = useState<AdminRiderRow[]>([]);
  const [pricing, setPricing] = useState<PricingSettings | null>(null);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [payouts, setPayouts] = useState<PayoutRecord[]>([]);
  const [promos, setPromos] = useState<PromoCodeRecord[]>([]);
  const [incentives, setIncentives] = useState<IncentiveRule[]>([]);
  const [leaderboard, setLeaderboard] = useState<MonthlyLeaderboardResponse | null>(null);
  const [leaderboardMonth, setLeaderboardMonth] = useState<string>('');
  const [complaints, setComplaints] = useState<ComplaintRecord[]>([]);
  const [notifications, setNotifications] = useState<PushNotificationRecord[]>([]);
  const [smsGateways, setSmsGateways] = useState<CarrierGatewayStatus[]>([]);
  const [smsLogs, setSmsLogs] = useState<SmsDeliveryLog[]>([]);
  const [sosAlerts, setSosAlerts] = useState<SosAlertRecord[]>([]);
  const [fraudAlerts, setFraudAlerts] = useState<FraudAlertRecord[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [auditChainValid, setAuditChainValid] = useState<boolean>(true);
  const [auditChainChecked, setAuditChainChecked] = useState<number>(0);
  const [errorLogs, setErrorLogs] = useState<ErrorLogRecord[]>([]);
  const [reconciliation, setReconciliation] = useState<ReconciliationSummary | null>(null);
  const [emergencyShutdown, setEmergencyShutdown] = useState(false);
  const [adminAccounts, setAdminAccounts] = useState<AdminAccountRecord[]>([]);
  const [backupVerification, setBackupVerification] = useState<{
    ok: boolean;
    file?: string;
    encrypted: boolean;
    backup_count: number;
  } | null>(null);
  const [readiness, setReadiness] = useState<{
    ready_count: number;
    total_count: number;
    checks: Array<{
      id: string;
      label: string;
      category: 'security' | 'gateways' | 'database';
      ready: boolean;
      detail: string;
    }>;
  } | null>(null);
  const [newAdminForm, setNewAdminForm] = useState({
    name: '',
    email: '',
    sub_role: 'support' as AdminSubRole,
    password: '',
  });

  const [showHeatmap, setShowHeatmap] = useState(false);
  const [docModalDriver, setDocModalDriver] = useState<DriverRecord | null>(null);
  const [docSignedExpiry, setDocSignedExpiry] = useState<string | null>(null);
  const [refundTrip, setRefundTrip] = useState<TripRecord | null>(null);
  const [receiptTrip, setReceiptTrip] = useState<TripRecord | null>(null);
  const [latestAutoReceipt, setLatestAutoReceipt] = useState<TripRecord | null>(null);
  const [refundAmount, setRefundAmount] = useState('');
  const [refundReason, setRefundReason] = useState('Dispute resolution refund');

  const [newPromo, setNewPromo] = useState({ code: '', discount_type: 'percent', discount_value: '10', max_discount: '10' });
  const [newIncentive, setNewIncentive] = useState({ title: '', target_trips: '8', bonus_pgk: '35', min_rating: '4.6' });
  const [newNotif, setNewNotif] = useState({ audience: 'all', channel: 'push', title: '', body: '' });
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadAllAdminData = useCallback(async () => {
    if (!token) return;
    try {
      const monthQuery = leaderboardMonth ? `?month=${encodeURIComponent(leaderboardMonth)}` : '';
      const [st, drv, trp, rid, prc, pay, prm, inc, cmp, ntf, sec, sms, lb] = await Promise.all([
        apiRequest<{ stats: AdminStats }>('/api/admin/stats', { token }),
        apiRequest<{ drivers: DriverRecord[] }>('/api/admin/drivers', { token }),
        apiRequest<{ trips: TripRecord[] }>(`/api/admin/trips?status=${tripStatusFilter}`, { token }),
        apiRequest<{ riders: AdminRiderRow[] }>('/api/admin/riders', { token }),
        apiRequest<{ pricing: PricingSettings }>('/api/admin/pricing', { token }),
        apiRequest<{ payments: PaymentRecord[]; payouts: PayoutRecord[] }>('/api/admin/payments', { token }).catch(() => ({
          payments: [] as PaymentRecord[],
          payouts: [] as PayoutRecord[],
        })),
        apiRequest<{ promos: PromoCodeRecord[] }>('/api/admin/promos', { token }),
        apiRequest<{ incentives: IncentiveRule[] }>('/api/admin/incentives', { token }),
        apiRequest<{ complaints: ComplaintRecord[] }>('/api/admin/complaints', { token }),
        apiRequest<{ notifications: PushNotificationRecord[] }>('/api/admin/notifications', { token }),
        apiRequest<{
          sos_alerts: SosAlertRecord[];
          fraud_alerts: FraudAlertRecord[];
          audit_logs: AuditLogRecord[];
          audit_chain_valid?: boolean;
          audit_chain_checked?: number;
          error_logs: ErrorLogRecord[];
          reconciliation?: ReconciliationSummary;
          emergency_shutdown?: boolean;
          admin_accounts?: AdminAccountRecord[];
          backup_verification?: { ok: boolean; file?: string; encrypted: boolean; backup_count: number };
          production_readiness?: {
            ready_count: number;
            total_count: number;
            checks: Array<{
              id: string;
              label: string;
              category: 'security' | 'gateways' | 'database';
              ready: boolean;
              detail: string;
            }>;
          };
        }>('/api/admin/security', { token }),
        apiRequest<{ gateways: CarrierGatewayStatus[]; logs: SmsDeliveryLog[] }>('/api/admin/sms-gateways', { token }),
        apiRequest<{ leaderboard: MonthlyLeaderboardResponse }>(`/api/admin/leaderboard${monthQuery}`, { token }),
      ]);
      setStats(st.stats);
      setDrivers(drv.drivers);
      setTrips(trp.trips);
      setRiders(rid.riders);
      setPricing(prc.pricing);
      setPayments(pay.payments);
      setPayouts(pay.payouts);
      setPromos(prm.promos);
      setIncentives(inc.incentives);
      setComplaints(cmp.complaints);
      setNotifications(ntf.notifications);
      setSosAlerts(sec.sos_alerts);
      setFraudAlerts(sec.fraud_alerts);
      setAuditLogs(sec.audit_logs);
      setAuditChainValid(sec.audit_chain_valid ?? true);
      setAuditChainChecked(sec.audit_chain_checked ?? 0);
      setErrorLogs(sec.error_logs);
      setReconciliation(sec.reconciliation || null);
      setEmergencyShutdown(Boolean(sec.emergency_shutdown));
      setAdminAccounts(sec.admin_accounts || []);
      setBackupVerification(sec.backup_verification || null);
      setReadiness(sec.production_readiness || null);
      setSmsGateways(sms.gateways || []);
      setSmsLogs(sms.logs || []);
      setLeaderboard(lb.leaderboard);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to refresh admin data');
    }
  }, [token, tripStatusFilter, leaderboardMonth]);

  useEffect(() => {
    if (token) {
      void loadAllAdminData();
    }
  }, [token, loadAllAdminData]);

  // Real-time Admin Socket.io sync
  useEffect(() => {
    if (!token) return;
    const socket = createJoyRideSocket('admin', 'admin_console', token);
    const refresh = () => void loadAllAdminData();
    socket.on('connect', refresh);
    socket.on(
      'driver:location_update',
      (payload: {
        driver_id: string;
        lat: number;
        lng: number;
        last_loc_ts?: number | null;
        is_online: boolean;
        is_busy?: boolean;
        availability_status?: DriverRecord['availability_status'];
        trip_id?: string | null;
        trip_status?: TripRecord['status'] | null;
        heading_deg?: number | null;
        driver_distance_km?: number | null;
        driver_eta_min?: number | null;
        driver_updated_at?: string | null;
      }) => {
        let found = false;
        setDrivers((prev) =>
          prev.map((d) => {
            if (d.id !== payload.driver_id) return d;
            found = true;
            return {
              ...d,
              lat: payload.lat,
              lng: payload.lng,
              last_loc_ts: typeof payload.last_loc_ts === 'number' ? payload.last_loc_ts : Date.now(),
              is_online: payload.is_online,
              is_busy: payload.is_busy ?? d.is_busy,
              availability_status: payload.availability_status ?? d.availability_status,
              active_trip_status: payload.trip_status ?? d.active_trip_status,
              gps_stale: false,
              gps_age_sec: 0,
            };
          })
        );
        if (!found) refresh();
        setTrips((prev) =>
          prev.map((t) => {
            const matchesTrip =
              (payload.trip_id && t.id === payload.trip_id) ||
              (!payload.trip_id &&
                t.driver_id === payload.driver_id &&
                ['accepted', 'arrived', 'started'].includes(t.status));
            if (!matchesTrip) return t;
            return {
              ...t,
              driver_lat: payload.lat,
              driver_lng: payload.lng,
              driver_heading_deg: payload.heading_deg ?? t.driver_heading_deg,
              driver_distance_km: payload.driver_distance_km ?? t.driver_distance_km,
              driver_eta_min: payload.driver_eta_min ?? t.driver_eta_min,
              driver_updated_at: payload.driver_updated_at ?? new Date().toISOString(),
            };
          })
        );
      }
    );
    socket.on(
      'driver:online_status',
      (payload: {
        driver_id?: string;
        is_online?: boolean;
        is_busy?: boolean;
        availability_status?: DriverRecord['availability_status'];
        lat?: number;
        lng?: number;
        last_loc_ts?: number | null;
        status?: DriverRecord['status'];
      }) => {
        if (payload?.driver_id) {
          setDrivers((prev) =>
            prev.map((d) =>
              d.id === payload.driver_id
                ? {
                    ...d,
                    is_online: payload.is_online ?? d.is_online,
                    is_busy: payload.is_busy ?? d.is_busy,
                    availability_status: payload.availability_status ?? d.availability_status,
                    lat: typeof payload.lat === 'number' ? payload.lat : d.lat,
                    lng: typeof payload.lng === 'number' ? payload.lng : d.lng,
                    last_loc_ts:
                      typeof payload.last_loc_ts === 'number'
                        ? payload.last_loc_ts
                        : payload.last_loc_ts === null
                        ? null
                        : d.last_loc_ts,
                    status: payload.status ?? d.status,
                  }
                : d
            )
          );
        }
        refresh();
      }
    );
    socket.on(
      'driver:presence',
      (payload: {
        driver_id: string;
        socket_connected?: boolean;
        gps_stale?: boolean;
        gps_age_sec?: number | null;
      }) => {
        setDrivers((prev) =>
          prev.map((d) =>
            d.id === payload.driver_id
              ? {
                  ...d,
                  socket_connected: payload.socket_connected ?? d.socket_connected,
                  gps_stale: payload.gps_stale ?? d.gps_stale,
                  gps_age_sec: payload.gps_age_sec !== undefined ? payload.gps_age_sec : d.gps_age_sec,
                }
              : d
          )
        );
      }
    );
    socket.on('driver:registered', refresh);
    socket.on('trip:requested', refresh);
    socket.on('trip:accepted', refresh);
    socket.on('trip:meter_update', (payload: { trip?: TripRecord }) => {
      if (!payload.trip) return;
      setTrips((prev) => prev.map((t) => (t.id === payload.trip!.id ? { ...t, ...payload.trip! } : t)));
    });
    socket.on(
      'trip:receipt_generated',
      (payload: { trip?: TripRecord; receipt_number?: string; stage?: string }) => {
        if (payload.trip) {
          setLatestAutoReceipt(payload.trip);
          setNotice(
            `Auto-Receipt ${payload.receipt_number || payload.trip.receipt_number || payload.trip.id} generated at drop-off (${payload.stage === 'paid' ? 'Paid' : 'Completed'}).`
          );
        }
        refresh();
      }
    );
    socket.on('trip:status_changed', refresh);
    socket.on('trip:rated', refresh);
    socket.on('payout:requested', refresh);
    socket.on('payout:updated', refresh);
    socket.on('pricing:updated', (payload: { pricing?: PricingSettings }) => {
      if (payload?.pricing) {
        setPricing(payload.pricing);
      }
      refresh();
    });
    socket.on('sos:alert', refresh);
    socket.on('fraud:alert', refresh);
    socket.on('ticket:created', refresh);
    socket.on('ticket:updated', refresh);
    socket.on('leaderboard:updated', refresh);
    return () => {
      socket.disconnect();
    };
  }, [token, loadAllAdminData]);

  // Direct Main Admin screen in development mode only (server hard-blocks in production).
  useEffect(() => {
    if (token || !import.meta.env.DEV || devSessionFailed) return;
    if (devSessionAttemptedRef.current) return;
    devSessionAttemptedRef.current = true;

    let cancelled = false;
    let settled = false;
    setAuthBusy(true);
    void (async () => {
      try {
        const res = await apiRequest<{ token: string; admin_sub_role: AdminSubRole }>(
          '/api/auth/admin/dev-session',
          { method: 'POST' }
        );
        settled = true;
        if (!cancelled) {
          setToken(res.token);
          setAdminSubRole(res.admin_sub_role || 'super_admin');
        }
      } catch {
        settled = true;
        if (!cancelled) {
          setDevSessionFailed(true);
        }
      } finally {
        if (!cancelled) {
          setAuthBusy(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (!settled) {
        devSessionAttemptedRef.current = false;
      }
    };
  }, [token, devSessionFailed]);

  // Auto-open the Operations Hub directly when a Google account is already signed in (production fallback).
  // Authorization is enforced solely by the server's single admin policy + Firebase RS256 verification.
  useEffect(() => {
    if (token || !firebaseUser || (import.meta.env.DEV && !devSessionFailed)) return;
    if (autoUnlockAttemptedForUidRef.current === firebaseUser.uid) return;
    autoUnlockAttemptedForUidRef.current = firebaseUser.uid;

    let cancelled = false;
    let settled = false;
    setAuthBusy(true);
    setAuthError(null);
    void (async () => {
      try {
        const idToken = await firebaseUser.getIdToken(true);
        const res = await apiRequest<{ token: string; admin_sub_role: AdminSubRole }>(
          '/api/auth/admin/login',
          {
            method: 'POST',
            body: { firebase_id_token: idToken, admin_sub_role: selectedRole },
          }
        );
        settled = true;
        if (!cancelled) {
          setToken(res.token);
          setAdminSubRole(res.admin_sub_role || selectedRole);
        }
      } catch (err) {
        settled = true;
        if (!cancelled) {
          setAuthError(err instanceof Error ? err.message : 'Unable to verify authorized session.');
        }
      } finally {
        if (!cancelled) {
          setAuthBusy(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (!settled && autoUnlockAttemptedForUidRef.current === firebaseUser.uid) {
        autoUnlockAttemptedForUidRef.current = null;
      }
    };
  }, [firebaseUser, token, selectedRole, devSessionFailed]);

  const handleGoogleAdminUnlock = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      const activeGoogleUser =
        firebaseUser || (await signInWithGoogle({ prompt: 'select_account' }));
      const idToken = await activeGoogleUser.getIdToken(true);
      const res = await apiRequest<{ token: string; admin_sub_role: AdminSubRole }>('/api/auth/admin/login', {
        method: 'POST',
        body: { firebase_id_token: idToken, admin_sub_role: selectedRole },
      });
      setToken(res.token);
      setAdminSubRole(res.admin_sub_role || selectedRole);
    } catch (err) {
      const code =
        err && typeof err === 'object' && 'code' in err ? String((err as { code?: string }).code || '') : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setAuthError('Google sign-in popup was closed before completing. Please try again.');
      } else if (code === 'auth/popup-blocked') {
        setAuthError('Browser blocked the Google sign-in popup. Please allow popups for this site and retry.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Google Admin verification failed');
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleViewEncryptedDocs = async (driverId: string) => {
    if (!token) return;
    setErrorMsg(null);
    try {
      const res = await apiRequest<{
        driver: DriverRecord;
        signed_documents?: { license_url: string; vehicle_url: string; expires_at: string };
      }>(`/api/admin/drivers/${driverId}/documents`, { token });
      setDocModalDriver(res.driver);
      setDocSignedExpiry(res.signed_documents?.expires_at || null);
      void loadAllAdminData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to view driver documents');
    }
  };

  const handleDriverStatus = async (driverId: string, status: DriverRecord['status']) => {
    if (!token) return;
    setErrorMsg(null);
    try {
      await apiRequest(`/api/admin/drivers/${driverId}/status`, { method: 'PATCH', token, body: { status } });
      setNotice(`Driver status updated to ${status.toUpperCase()} (recorded in Audit Log).`);
      void loadAllAdminData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Permission denied or error');
    }
  };

  const handleRegisterDriver = async (payload: RegisterDriverPayload) => {
    if (!token) throw new Error('Admin session expired. Reload to continue.');
    setErrorMsg(null);
    const res = await apiRequest<{ driver: DriverRecord }>('/api/admin/drivers', {
      method: 'POST',
      token,
      body: payload,
    });
    setNotice(
      `Registered driver ${res.driver.name} (@${res.driver.username}, ${res.driver.vehicle_plate}) — ready to sign into the Driver Portal.`
    );
    void loadAllAdminData();
  };

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !pricing) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await apiRequest<{ pricing: PricingSettings }>('/api/admin/pricing', {
        method: 'PUT',
        token,
        body: {
          base_fare: pricing.base_fare,
          per_km: pricing.per_km,
          per_min: pricing.per_min,
          min_fare: pricing.min_fare,
          commission_pct: pricing.commission_pct,
          gst_pct: pricing.gst_pct,
          auto_surge_enabled: pricing.auto_surge_enabled,
          manual_surge_multiplier: pricing.manual_surge_multiplier,
          zones: pricing.zones,
          vehicle_multipliers: pricing.vehicle_multipliers,
        },
      });
      setPricing(res.pricing);
      setNotice(`Pricing, Surge (${res.pricing.active_surge_multiplier}x), and Port Moresby Zone rates synced live!`);
      void loadAllAdminData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Pricing update denied');
    } finally {
      setBusy(false);
    }
  };

  const handleIssueRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !refundTrip) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await apiRequest(`/api/admin/trips/${refundTrip.id}/refund`, {
        method: 'POST',
        token,
        body: { amount: Number(refundAmount), reason: refundReason },
      });
      setNotice(`Issued ${formatPGK(Number(refundAmount))} refund to ${refundTrip.rider_name}'s wallet.`);
      setRefundTrip(null);
      void loadAllAdminData();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Refund failed');
    } finally {
      setBusy(false);
    }
  };

  const handleExportCsv = async () => {
    if (!token) return;
    setErrorMsg(null);
    try {
      await downloadAuthorizedCsv('/api/admin/reports/csv', token, `joyride-png-report-${new Date().toISOString().slice(0, 10)}.csv`);
      setNotice('Exported trips, PGK earnings, GST & commissions CSV report.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'CSV export denied');
    }
  };

  // =========================================================
  // ADMIN AUTH GATE (Multi-Admin RBAC Selector)
  // =========================================================
  if (!token) {
    if (import.meta.env.DEV && !devSessionFailed) {
      return (
        <div className="my-12 max-w-md mx-auto joyride-shell-card border border-slate-200/90 dark:border-slate-800 rounded-2xl p-8 text-center space-y-3 bg-white dark:bg-slate-900">
          <p className="font-display text-lg font-bold text-slate-900 dark:text-white">
            Port Moresby Operations Hub
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {authBusy ? 'Loading admin workspace...' : 'Development workspace is locked.'}
          </p>
          {!authBusy && (
            <button
              type="button"
              onClick={() => {
                devSessionAttemptedRef.current = false;
                setDevSessionFailed(false);
                setAuthBusy(true);
                void apiRequest<{ token: string; admin_sub_role: AdminSubRole }>(
                  '/api/auth/admin/dev-session',
                  { method: 'POST' }
                )
                  .then((res) => {
                    setToken(res.token);
                    setAdminSubRole(res.admin_sub_role || 'super_admin');
                  })
                  .catch(() => setDevSessionFailed(true))
                  .finally(() => setAuthBusy(false));
              }}
              className="min-h-[42px] px-4 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
            >
              Open Operations Hub
            </button>
          )}
        </div>
      );
    }
    return (
      <div className="my-2 sm:my-6 max-w-4xl mx-auto joyride-shell-card border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        {/* Left Compact Operational Intro */}
        <div className="lg:col-span-5 joyride-hero-panel text-white p-7 sm:p-9 flex flex-col justify-between gap-8">
          <div className="space-y-4">
            <div className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-300">
              <Lock className="w-4 h-4 shrink-0" />
              <span>joyridepng.com Operations</span>
            </div>
            <div className="space-y-2.5">
              <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight leading-tight text-balance">
                Port Moresby Operations Hub
              </h1>
              <p className="text-sm text-slate-300 leading-relaxed">
                Central workspace for fleet vetting, live NCD dispatch, PGK pricing, and safety oversight.
              </p>
            </div>

            <div className="pt-2 space-y-2.5 text-xs text-slate-200">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>MVIL driver vetting &amp; encrypted docs</span>
              </div>
              <div className="flex items-center gap-2.5">
                <DollarSign className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>PGK fare corridors, payouts &amp; GST ledger</span>
              </div>
              <div className="flex items-center gap-2.5">
                <MapPin className="w-4 h-4 text-emerald-400 shrink-0" />
                <span>Live fleet map, SOS alerts &amp; audit logs</span>
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-400 pt-4 border-t border-white/10">
            Role-based access · joyridepng.com · Port Moresby, PNG
          </p>
        </div>

        {/* Right Sign-In Form */}
        <div className="lg:col-span-7 p-7 sm:p-10 flex flex-col justify-center space-y-6 bg-white dark:bg-slate-900">
          <div className="space-y-1.5">
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Operations Manager sign in
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              Restricted Google access. Sign in with an administrator account authorized by the JoyRide PNG server policy.
            </p>
          </div>

          {authError && (
            <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 leading-relaxed">
              {authError}
            </div>
          )}

          {/* Segmented Role Selector */}
          <div className="space-y-2">
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
              Role permission level
            </label>
            <div
              role="group"
              aria-label="Admin role permission level"
              className="grid grid-cols-1 sm:grid-cols-3 gap-1 p-1 bg-slate-100 dark:bg-slate-800/90 rounded-xl"
            >
              {[
                { id: 'super_admin' as const, label: 'Operations Manager' },
                { id: 'support' as const, label: 'Support Ops' },
                { id: 'finance' as const, label: 'Finance' },
              ].map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedRole(r.id)}
                  aria-pressed={selectedRole === r.id}
                  className={`min-h-[44px] py-2 px-3 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                    selectedRole === r.id
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-white/60 dark:hover:bg-slate-700/60'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-3">
            <button
              type="button"
              disabled={authBusy}
              onClick={handleGoogleAdminUnlock}
              className="w-full min-h-[48px] py-3 px-4 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors active:scale-[0.99] disabled:opacity-50"
            >
              {selectedRole === 'super_admin'
                ? 'Unlock as Operations Manager with Google'
                : `Unlock as ${
                    selectedRole === 'finance' ? 'Finance Ops' : 'Support Ops'
                  } with Google`}
            </button>
            {firebaseUser && (
              <p className="text-xs text-slate-500 dark:text-slate-400 text-center">
                Signed in with Google. Access and sub-role permissions are verified server-side.
              </p>
            )}
          </div>
        </div>
      </div>
    );
  }

  const activeTrips = trips.filter((tr) => ['searching', 'accepted', 'arrived', 'started'].includes(tr.status));
  const openTicketsCount = complaints.filter((c) => c.status !== 'resolved').length;
  const openAlertsCount =
    sosAlerts.filter((a) => a.status === 'active').length + fraudAlerts.filter((f) => f.status === 'open').length;

  type AdminNavItem = {
    id: typeof tab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    count: number | null;
  };

  const navGroups: { heading: string; items: AdminNavItem[] }[] = [
    {
      heading: 'Operations',
      items: [
        { id: 'overview', label: 'Overview & Map', icon: MapPin, count: null },
        { id: 'dispatch', label: 'Live Dispatch', icon: Radio, count: activeTrips.length || null },
        { id: 'trips', label: 'Trips & Refunds', icon: FileText, count: trips.length },
      ],
    },
    {
      heading: 'People & Support',
      items: [
        { id: 'drivers', label: 'Drivers', icon: Car, count: drivers.length },
        { id: 'riders', label: 'Riders', icon: Users, count: riders.length },
        { id: 'support', label: 'Tickets & Push', icon: LifeBuoy, count: openTicketsCount },
      ],
    },
    {
      heading: 'Finance & Safety',
      items: [
        { id: 'pricing', label: 'Pricing & Zones', icon: Sliders, count: null },
        { id: 'finance', label: 'Payouts & Promos', icon: DollarSign, count: payouts.filter((p) => p.status === 'pending').length || null },
        { id: 'leaderboard', label: 'Leaderboard', icon: Trophy, count: null },
        { id: 'security', label: 'SOS, Fraud & Audit', icon: ShieldAlert, count: openAlertsCount },
      ],
    },
  ];

  const allNavItems = navGroups.flatMap((g) => g.items);
  const currentNavItem = allNavItems.find((item) => item.id === tab) || allNavItems[0];
  const roleDisplayName =
    adminSubRole === 'super_admin' ? 'Operations Manager' : adminSubRole === 'finance' ? 'Finance Ops' : 'Support Ops';

  // =========================================================
  // AUTHENTICATED ADMIN CONSOLE (International SaaS Sidebar Architecture)
  // =========================================================
  return (
    <div className="grid grid-cols-1 lg:grid-cols-[240px_minmax(0,1fr)] gap-4 items-start">
      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:flex flex-col bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xs p-3.5 sticky top-20 space-y-3.5">
        <div className="px-2 pt-0.5 pb-2.5 border-b border-slate-100 dark:border-slate-800">
          <p className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">JoyRide PNG Ops</p>
          <p className="text-sm font-bold text-slate-900 dark:text-white mt-0.5">{roleDisplayName}</p>
          <p className={`text-[11px] font-medium mt-0.5 ${emergencyShutdown ? 'text-red-600 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'}`}>
            {emergencyShutdown ? 'Status: Emergency Pause' : 'Status: Operational · NCD'}
          </p>
        </div>

        <nav aria-label="Operations Hub sections" className="space-y-3">
          {navGroups.map((group) => (
            <div key={group.heading} className="space-y-0.5">
              <p className="px-2.5 pb-0.5 text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                {group.heading}
              </p>
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`w-full min-h-[34px] px-2.5 py-1.5 text-xs rounded-lg flex items-center justify-between gap-2 transition-colors ${
                    tab === item.id
                      ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 font-semibold'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/70 font-medium'
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5 min-w-0 truncate">
                    <item.icon className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {item.count !== null && (
                    <span className="font-mono text-[11px] tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
                      {item.count}
                    </span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </nav>

        {onThemePreferenceChange && (
          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 px-1">
            <ThemePicker
              portal="admin"
              preference={themePreference}
              activeTheme={activeTheme}
              onChange={onThemePreferenceChange}
              variant="compact"
            />
          </div>
        )}

        <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-1">
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(`${window.location.origin}/rider`).catch(() => {});
              setCopiedUrl('rider');
              setTimeout(() => setCopiedUrl(null), 2000);
            }}
            className="w-full min-h-[34px] px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg flex items-center gap-2 transition-colors"
          >
            {copiedUrl === 'rider' ? <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" /> : <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
            <span>{copiedUrl === 'rider' ? 'Copied Rider URL' : 'Copy Rider URL'}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(`${window.location.origin}/driver`).catch(() => {});
              setCopiedUrl('driver');
              setTimeout(() => setCopiedUrl(null), 2000);
            }}
            className="w-full min-h-[34px] px-2.5 py-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-lg flex items-center gap-2 transition-colors"
          >
            {copiedUrl === 'driver' ? <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" /> : <Copy className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
            <span>{copiedUrl === 'driver' ? 'Copied Driver URL' : 'Copy Driver URL'}</span>
          </button>
          <button
            type="button"
            onClick={() => setToken(null)}
            className="w-full min-h-[36px] px-2.5 py-1.5 text-xs font-semibold text-red-700 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 rounded-lg flex items-center gap-2 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span>Lock Hub</span>
          </button>
        </div>
      </aside>

      {/* Main Workspace Column */}
      <div className="min-w-0 space-y-4">
        {/* Top Workspace Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-2.5 border-b border-slate-200/80 dark:border-slate-800">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
              Port Moresby Operations Hub / <span className="text-emerald-600 dark:text-emerald-400">{currentNavItem.label}</span>
            </p>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-0.5">
              <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
                {currentNavItem.label}
              </h1>
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                {roleDisplayName}
              </span>
              <span
                className={`text-xs font-semibold tabular-nums ${
                  emergencyShutdown
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-emerald-700 dark:text-emerald-400'
                }`}
              >
                {emergencyShutdown ? 'Emergency Pause' : 'Operational'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pr-1.5 sm:pr-2">
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(`${window.location.origin}/rider`).catch(() => {});
                setCopiedUrl('rider');
                setTimeout(() => setCopiedUrl(null), 2000);
              }}
              className="lg:hidden min-h-[38px] px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              {copiedUrl === 'rider' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-slate-500" />}
              {copiedUrl === 'rider' ? 'Copied' : 'Rider URL'}
            </button>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(`${window.location.origin}/driver`).catch(() => {});
                setCopiedUrl('driver');
                setTimeout(() => setCopiedUrl(null), 2000);
              }}
              className="lg:hidden min-h-[38px] px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-md inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              {copiedUrl === 'driver' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-slate-500" />}
              {copiedUrl === 'driver' ? 'Copied' : 'Driver URL'}
            </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="min-h-[44px] sm:min-h-[38px] px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5 text-emerald-600" />
                Export CSV
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="min-h-[44px] sm:min-h-[38px] px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                PDF
              </button>
              <button
                type="button"
                onClick={() => void loadAllAdminData()}
                className="min-h-[44px] sm:min-h-[38px] min-w-[44px] sm:min-w-[38px] px-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 inline-flex items-center justify-center"
                title="Refresh data"
              >
                <RefreshCw className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setToken(null)}
                className="lg:hidden min-h-[44px] px-3 py-1.5 text-xs font-semibold text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <LogOut className="w-3.5 h-3.5" />
                Lock
              </button>
            </div>
          </div>

        {/* Notices & Auto-Generated Drop-off Receipt Alert */}
        {(errorMsg || notice || latestAutoReceipt) && (
          <div className="space-y-2">
            {errorMsg && (
              <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex justify-between items-center gap-2">
                <span>{errorMsg}</span>
                <button type="button" onClick={() => setErrorMsg(null)} className="p-1"><X className="w-4 h-4" /></button>
              </div>
            )}
            {notice && (
              <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-300 flex justify-between items-center gap-2">
                <span>{notice}</span>
                <div className="flex items-center gap-2 shrink-0">
                  {latestAutoReceipt && (
                    <button
                      type="button"
                      onClick={() => setReceiptTrip(latestAutoReceipt)}
                      className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 font-semibold text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1"
                    >
                      <Receipt className="w-3.5 h-3.5" />
                      Open Receipt
                    </button>
                  )}
                  <button type="button" onClick={() => setNotice(null)} className="p-1"><X className="w-4 h-4" /></button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Mobile / Tablet Horizontal Navigation */}
        <div className="lg:hidden flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1 border-b border-slate-200 dark:border-slate-800">
          {allNavItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setTab(item.id)}
              className={`min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap inline-flex items-center gap-1.5 transition-colors ${
                tab === item.id
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <item.icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
              {item.count !== null && (
                <span className="font-mono text-[11px] opacity-80 tabular-nums">{item.count}</span>
              )}
            </button>
          ))}
        </div>

        {/* ADMIN-ONLY LIVE DRIVER & RIDER SYNC MONITOR */}
        {tab === 'dispatch' && <SyncStudio adminToken={token} lang={lang} isOffline={isOffline} />}

        {/* TAB 1: OVERVIEW */}
        {tab === 'overview' && stats && (
          <AdminOverviewTab
            stats={stats}
            drivers={drivers}
            activeTrips={activeTrips}
            allTrips={trips}
            pricing={pricing}
            sosAlerts={sosAlerts}
            showHeatmap={showHeatmap}
            onToggleHeatmap={() => setShowHeatmap((v) => !v)}
            onOpenDispatch={() => setTab('dispatch')}
          />
        )}

        {/* TAB 2: DRIVERS */}
        {tab === 'drivers' && (
          <AdminDriversTab
            drivers={drivers}
            onViewEncryptedDocs={handleViewEncryptedDocs}
            onUpdateDriverStatus={handleDriverStatus}
            onRegisterDriver={handleRegisterDriver}
          />
        )}

      {/* TAB 3: TRIPS & REFUNDS */}
      {tab === 'trips' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <select
              value={tripStatusFilter}
              onChange={(e) => setTripStatusFilter(e.target.value)}
              className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            >
              <option value="all">All Trip Statuses</option>
              <option value="searching">Searching</option>
              <option value="accepted">Accepted</option>
              <option value="arrived">Arrived</option>
              <option value="started">Started</option>
              <option value="completed">Completed</option>
              <option value="paid">Paid</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>

          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-3 px-4">Trip &amp; PIN</th>
                  <th className="py-3 px-4">Route</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Fare &amp; 80/20 Split</th>
                  <th className="py-3 px-4 text-right">Dispute / Refund</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {trips.map((tr) => {
                  const companyPct = Math.round(
                    typeof tr.commission_pct_applied === 'number' ? tr.commission_pct_applied : 20
                  );
                  const ownerPct = 100 - companyPct;
                  return (
                  <tr key={tr.id}>
                    <td className="py-3 px-4">
                      <p className="font-mono font-bold text-slate-900 dark:text-white">{tr.id}</p>
                      <p className="text-[11px] text-slate-500">
                        {tr.rider_name} · {tr.driver_name || 'Searching'} · PIN {tr.start_pin || '—'}
                      </p>
                    </td>
                    <td className="py-3 px-4 max-w-xs truncate">
                      {tr.pickup_address.split(',')[0]} → {tr.dropoff_address.split(',')[0]}
                      <p className="text-[11px] text-slate-500">
                        {getCabCategoryLabel(tr.vehicle_class)} · {tr.distance_km} km · {tr.zone_name}
                      </p>
                    </td>
                    <td className="py-3 px-4">
                      <span className="font-bold text-slate-900 dark:text-white">{TRIP_STATUS_LABELS[tr.status]}</span>
                      {tr.status === 'searching' && !tr.driver_id && (
                        <p className="text-[11px] text-amber-700 dark:text-amber-400 font-semibold">
                          Queued · Auto-assign next driver
                        </p>
                      )}
                      {tr.refunded_amount ? (
                        <p className="text-[11px] text-amber-600 font-semibold">
                          Refunded {formatPGK(tr.refunded_amount)}
                        </p>
                      ) : null}
                    </td>
                    <td className="py-3 px-4 font-mono tabular-nums space-y-0.5">
                      <p className="font-bold text-slate-900 dark:text-white">{formatPGK(tr.fare)}</p>
                      <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                        Owners ({ownerPct}%): {formatPGK(tr.driver_earning)}
                      </p>
                      <p className="text-[11px] text-slate-600 dark:text-slate-300">
                        Company ({companyPct}%): {formatPGK(tr.admin_commission)}
                      </p>
                      <p className="text-[10px] text-slate-500">
                        GST {formatPGK(tr.gst_amount)}
                        {(tr.tip_amount || 0) > 0 ? ` · Tip +${formatPGK(tr.tip_amount || 0)}` : ''}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                      {['completed', 'paid'].includes(tr.status) && (
                        <>
                          <button
                            type="button"
                            onClick={() => setReceiptTrip(tr)}
                            className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1"
                          >
                            <Receipt className="w-3 h-3" />
                            Receipt
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRefundTrip(tr);
                              setRefundAmount(String(tr.fare));
                            }}
                            className="px-2.5 py-1 text-[11px] font-semibold rounded-lg border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 inline-flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" />
                            Refund
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 4: RIDERS */}
      {tab === 'riders' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
              <tr>
                <th className="py-3 px-4">Rider</th>
                <th className="py-3 px-4">Masked Phone</th>
                <th className="py-3 px-4">Wallet Balance</th>
                <th className="py-3 px-4">Trips / Spent</th>
                <th className="py-3 px-4 text-right">Access</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
              {riders.map((r) => (
                <tr key={r.id}>
                  <td className="py-3 px-4 font-bold text-slate-900 dark:text-white">{r.name}</td>
                  <td className="py-3 px-4 font-mono">{r.masked_phone || r.phone}</td>
                  <td className="py-3 px-4 font-mono tabular-nums">{formatPGK(r.wallet_balance || 0)}</td>
                  <td className="py-3 px-4 font-mono tabular-nums">
                    {r.trips_count} trips · {formatPGK(r.total_spent)}
                  </td>
                  <td className="py-3 px-4 text-right">
                    <button
                      type="button"
                      onClick={async () => {
                        await apiRequest(`/api/admin/riders/${r.id}/block`, {
                          method: 'PATCH',
                          token,
                          body: { is_blocked: !r.is_blocked },
                        });
                        void loadAllAdminData();
                      }}
                      className={`px-3 py-1 text-[11px] font-semibold rounded-lg ${
                        r.is_blocked ? 'bg-emerald-600 text-white' : 'bg-red-600 text-white'
                      }`}
                    >
                      {r.is_blocked ? 'Unblock' : 'Block Account'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* TAB 5: PRICING, SURGE & DYNAMIC ZONES */}
      {tab === 'pricing' && pricing && (
        <form onSubmit={handleSavePricing} className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 space-y-5">
          {(() => {
            const companyPct = Math.round(Math.max(0, Math.min(60, pricing.commission_pct)));
            const ownerPct = 100 - companyPct;
            const sampleKm = 10;
            const sampleFare = Math.max(pricing.min_fare || 0, sampleKm * pricing.per_km + (pricing.base_fare || 0));
            const sampleCompany = Math.round(((sampleFare * companyPct) / 100) * 100) / 100;
            const sampleOwner = Math.round((sampleFare - sampleCompany) * 100) / 100;
            return (
              <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex flex-wrap items-center justify-between gap-4 text-xs">
                <div className="space-y-0.5">
                  <p className="font-bold text-emerald-900 dark:text-emerald-200">
                    Distance-Based Pricing &amp; Revenue Split Flow
                  </p>
                  <p className="text-emerald-800/80 dark:text-emerald-300/80">
                    Fares calculate per kilometre across Rider estimates, live meter, receipts, Driver wallet &amp; Admin reports.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                  <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 text-slate-900 dark:text-white">
                    {sampleKm} km = {formatPGK(sampleFare)}
                  </span>
                  <span className="px-2.5 py-1 rounded-md bg-emerald-600 text-white font-semibold">
                    Owners {ownerPct}%: {formatPGK(sampleOwner)}
                  </span>
                  <span className="px-2.5 py-1 rounded-md bg-slate-900 dark:bg-slate-800 text-white font-semibold">
                    Company {companyPct}%: {formatPGK(sampleCompany)}
                  </span>
                </div>
              </div>
            );
          })()}

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Rate Per KM (PGK)', key: 'per_km' as const },
              { label: 'JoyRide Company (%)', key: 'commission_pct' as const },
              { label: 'Base Fare (Optional)', key: 'base_fare' as const },
              { label: 'Per Min (Optional)', key: 'per_min' as const },
              { label: 'Min Fare (Optional)', key: 'min_fare' as const },
              { label: 'PNG GST (%)', key: 'gst_pct' as const },
            ].map((field) => (
              <div key={field.key}>
                <label className="block text-[11px] font-semibold text-slate-500 dark:text-slate-400 mb-1">
                  {field.label}
                </label>
                <input
                  type="number"
                  min={0}
                  step="0.1"
                  value={pricing[field.key]}
                  onChange={(e) => setPricing({ ...pricing, [field.key]: Number(e.target.value) })}
                  className="w-full px-3 py-2 text-xs font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
            ))}
          </div>

          {/* Surge Pricing Control */}
          <div className="p-4 rounded-xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 flex flex-wrap items-center justify-between gap-4 text-xs">
            <label className="inline-flex items-center gap-2 font-semibold text-slate-900 dark:text-white cursor-pointer">
              <input
                type="checkbox"
                checked={pricing.auto_surge_enabled}
                onChange={(e) => setPricing({ ...pricing, auto_surge_enabled: e.target.checked })}
                className="accent-emerald-600"
              />
              Auto-Surge when Port Moresby demand exceeds online drivers
            </label>
            <div className="flex items-center gap-2">
              <span className="text-slate-600 dark:text-slate-400">Manual Surge Multiplier:</span>
              <input
                type="range"
                min={1}
                max={2.5}
                step={0.1}
                value={pricing.manual_surge_multiplier}
                onChange={(e) => setPricing({ ...pricing, manual_surge_multiplier: Number(e.target.value) })}
                className="w-28 accent-amber-600"
              />
              <span className="font-mono font-bold text-amber-700 dark:text-amber-400">
                {pricing.manual_surge_multiplier.toFixed(1)}x
              </span>
            </div>
          </div>

          {/* Port Moresby Taxi & Cab Category Rates */}
          <div className="space-y-2.5">
            <div>
              <p className="text-xs font-bold text-slate-900 dark:text-white">
                Port Moresby Taxi &amp; Cab Categories
              </p>
              <p className="text-[11px] text-slate-500">
                JoyRide PNG operates strictly with licensed taxis and private cabs. Tune each category&apos;s rate multiplier and minimum PGK fare below.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {VEHICLE_CLASSES.map((vc) => {
                const cfg = pricing.vehicle_multipliers?.[vc] || DEFAULT_CAB_CATEGORIES[vc];
                return (
                  <div
                    key={vc}
                    className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/40 space-y-2"
                  >
                    <div>
                      <p className="text-xs font-bold text-slate-900 dark:text-white">{cfg.label}</p>
                      <p className="text-[11px] text-slate-500 leading-snug mt-0.5">
                        {cfg.models || DEFAULT_CAB_CATEGORIES[vc].models}
                      </p>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <label className="text-[11px] text-slate-500 space-y-1">
                        <span>Multiplier (x)</span>
                        <input
                          type="number"
                          min={0.5}
                          max={3.5}
                          step={0.05}
                          value={cfg.multiplier}
                          onChange={(e) =>
                            setPricing({
                              ...pricing,
                              vehicle_multipliers: {
                                ...pricing.vehicle_multipliers,
                                [vc]: { ...cfg, multiplier: Number(e.target.value) },
                              },
                            })
                          }
                          className="w-full px-2 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                        />
                      </label>
                      <label className="text-[11px] text-slate-500 space-y-1">
                        <span>Min Fare (K)</span>
                        <input
                          type="number"
                          min={0}
                          max={200}
                          step={1}
                          value={cfg.min_fare}
                          onChange={(e) =>
                            setPricing({
                              ...pricing,
                              vehicle_multipliers: {
                                ...pricing.vehicle_multipliers,
                                [vc]: { ...cfg, min_fare: Number(e.target.value) },
                              },
                            })
                          }
                          className="w-full px-2 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Dynamic Zone Multipliers */}
          <div className="space-y-2.5">
            <p className="text-xs font-bold text-slate-900 dark:text-white">
              Dynamic Zone Multipliers (Port Moresby Suburbs)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              {pricing.zones.map((z, idx) => (
                <div key={z.zone} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                  <p className="text-xs font-bold text-slate-900 dark:text-white">{z.zone}</p>
                  <p className="text-[11px] text-slate-500">Demand {z.demand_score}/100</p>
                  <input
                    type="number"
                    min={0.8}
                    max={2.5}
                    step={0.05}
                    value={z.multiplier}
                    onChange={(e) => {
                      const nextZones = [...pricing.zones];
                      nextZones[idx] = { ...z, multiplier: Number(e.target.value) };
                      setPricing({ ...pricing, zones: nextZones });
                    }}
                    className="w-full px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>
              ))}
            </div>
          </div>

          <button
            type="submit"
            disabled={busy}
            className="px-5 py-2.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
          >
            Save &amp; Broadcast Live Pricing to All Rider Apps
          </button>
        </form>
      )}

      {/* TAB 6: PAYOUTS, DOUBLE-ENTRY LEDGER, INCENTIVES & PROMOS */}
      {tab === 'finance' && (
        <div className="space-y-5">
          {reconciliation && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 grid grid-cols-2 md:grid-cols-5 gap-3 text-xs">
              <div>
                <p className="text-slate-500">Ledger Integrity</p>
                <p className={`font-bold mt-0.5 ${reconciliation.balanced ? 'text-emerald-600' : 'text-red-600'}`}>
                  {reconciliation.balanced ? 'BALANCED (0.00)' : `DISCREPANCY ${formatPGK(reconciliation.discrepancy_pgk)}`}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Total Debits</p>
                <p className="font-mono font-bold mt-0.5">{formatPGK(reconciliation.total_debits_pgk)}</p>
              </div>
              <div>
                <p className="text-slate-500">Total Credits</p>
                <p className="font-mono font-bold mt-0.5">{formatPGK(reconciliation.total_credits_pgk)}</p>
              </div>
              <div>
                <p className="text-slate-500">Immutable Entries</p>
                <p className="font-mono font-bold mt-0.5">
                  {reconciliation.ledger_entry_count} ({reconciliation.transaction_count} txns)
                </p>
              </div>
              <div>
                <p className="text-slate-500">Signed Webhooks</p>
                <p className="font-mono font-bold mt-0.5">{reconciliation.verified_webhook_settlements} verified</p>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
            {/* Payouts */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Driver Payout Requests</h3>
              {payouts.map((p) => (
                <div key={p.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 text-xs space-y-2">
                  <div className="flex justify-between">
                    <span className="font-bold">{p.driver_name}</span>
                    <span className="font-mono font-bold text-emerald-600 tabular-nums">{formatPGK(p.amount)}</span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    {p.method} · {p.account_ref} · <strong className="uppercase">{p.status}</strong>
                    {(p.requires_dual_approval || p.amount >= 200) && (
                      <span className="ml-1.5 text-amber-600 font-semibold">· Operations Manager Dual-Approval</span>
                    )}
                  </p>
                  {p.status === 'pending' && (
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          setErrorMsg(null);
                          try {
                            await apiRequest(`/api/admin/payouts/${p.id}`, { method: 'PATCH', token, body: { status: 'paid' } });
                            void loadAllAdminData();
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : 'Payout authorization failed');
                          }
                        }}
                        className="flex-1 py-1.5 bg-emerald-600 text-white font-semibold rounded-lg"
                      >
                        Mark Paid
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/api/admin/payouts/${p.id}`, { method: 'PATCH', token, body: { status: 'rejected' } });
                          void loadAllAdminData();
                        }}
                        className="px-3 py-1.5 bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 font-semibold rounded-lg"
                      >
                        Reject
                      </button>
                    </div>
                  )}
                </div>
              ))}
              <p className="text-[11px] text-slate-500 pt-2">
                Total payment records: {payments.length} · Note: verify PNG IRC GST rules with a local tax advisor.
              </p>
            </div>

          {/* Driver Incentives Manager */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Award className="w-4 h-4 text-emerald-600" />
              Driver Incentive Manager
            </h3>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await apiRequest('/api/admin/incentives', {
                  method: 'POST',
                  token,
                  body: {
                    title: newIncentive.title,
                    target_trips: Number(newIncentive.target_trips),
                    bonus_pgk: Number(newIncentive.bonus_pgk),
                    min_rating: Number(newIncentive.min_rating),
                  },
                });
                setNewIncentive({ title: '', target_trips: '8', bonus_pgk: '35', min_rating: '4.6' });
                setNotice('New Driver Incentive rule published!');
                void loadAllAdminData();
              }}
              className="space-y-2 text-xs"
            >
              <input
                type="text"
                required
                value={newIncentive.title}
                onChange={(e) => setNewIncentive({ ...newIncentive, title: e.target.value })}
                placeholder="Quest title (e.g. Weekend Airport Bonus)"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <div className="grid grid-cols-3 gap-1.5">
                <input
                  type="number"
                  value={newIncentive.target_trips}
                  onChange={(e) => setNewIncentive({ ...newIncentive, target_trips: e.target.value })}
                  placeholder="Trips"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  type="number"
                  value={newIncentive.bonus_pgk}
                  onChange={(e) => setNewIncentive({ ...newIncentive, bonus_pgk: e.target.value })}
                  placeholder="Bonus K"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  type="number"
                  step="0.1"
                  value={newIncentive.min_rating}
                  onChange={(e) => setNewIncentive({ ...newIncentive, min_rating: e.target.value })}
                  placeholder="Min ★"
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <button type="submit" className="w-full py-2 font-semibold bg-emerald-600 text-white rounded-xl">
                Create Bonus Rule
              </button>
            </form>
            <div className="space-y-2">
              {incentives.map((inc) => (
                <div key={inc.id} className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs">
                  <p className="font-bold text-slate-900 dark:text-white">{inc.title}</p>
                  <p className="text-[11px] text-emerald-600 font-mono">
                    +{formatPGK(inc.bonus_pgk)} for {inc.target_trips} trips (≥ {inc.min_rating}★)
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* Promos */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Promo Codes</h3>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await apiRequest('/api/admin/promos', {
                  method: 'POST',
                  token,
                  body: {
                    code: newPromo.code,
                    discount_type: newPromo.discount_type,
                    discount_value: Number(newPromo.discount_value),
                    max_discount: Number(newPromo.max_discount),
                  },
                });
                setNewPromo({ code: '', discount_type: 'percent', discount_value: '10', max_discount: '10' });
                void loadAllAdminData();
              }}
              className="space-y-2 text-xs"
            >
              <input
                type="text"
                required
                value={newPromo.code}
                onChange={(e) => setNewPromo({ ...newPromo, code: e.target.value.toUpperCase() })}
                placeholder="CODE (e.g. POM20)"
                className="w-full px-3 py-2 font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  value={newPromo.discount_type}
                  onChange={(e) => setNewPromo({ ...newPromo, discount_type: e.target.value })}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="percent">% Off</option>
                  <option value="flat">Flat PGK</option>
                </select>
                <input
                  type="number"
                  value={newPromo.discount_value}
                  onChange={(e) => setNewPromo({ ...newPromo, discount_value: e.target.value })}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <button type="submit" className="w-full py-2 font-semibold bg-slate-900 dark:bg-emerald-600 text-white rounded-xl">
                Add Promo Code
              </button>
            </form>
            <div className="space-y-1.5">
              {promos.map((pr) => (
                <div
                  key={pr.id}
                  className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs flex items-center justify-between"
                >
                  <div>
                    <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">{pr.code}</span>
                    <span className="text-[11px] text-slate-500 ml-2">
                      {pr.discount_type === 'percent' ? `${pr.discount_value}%` : formatPGK(pr.discount_value)} · {pr.uses} uses
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      await apiRequest(`/api/admin/promos/${pr.id}`, { method: 'DELETE', token });
                      void loadAllAdminData();
                    }}
                    className="text-red-500 hover:text-red-700"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
          </div>
        </div>
      )}

      {/* TAB 6B: MONTHLY TAXI PARTNER LEADERBOARD & BONUS MILESTONES */}
      {tab === 'leaderboard' && (
        <MonthlyLeaderboardPanel
          mode="admin"
          leaderboard={leaderboard}
          selectedMonth={leaderboardMonth}
          onMonthChange={setLeaderboardMonth}
          busy={busy}
          onCreateMilestone={async (payload: {
            title: string;
            tier: MilestoneTier;
            target_earnings_pgk: number;
            bonus_pgk: number;
            min_rating: number;
          }) => {
            if (!token) return;
            setBusy(true);
            setErrorMsg(null);
            try {
              const res = await apiRequest<{ leaderboard: MonthlyLeaderboardResponse }>(
                '/api/admin/leaderboard/milestones',
                { method: 'POST', token, body: payload }
              );
              setLeaderboard(res.leaderboard);
              setNotice(`Published monthly bonus milestone "${payload.title}" (+${formatPGK(payload.bonus_pgk)}).`);
              void loadAllAdminData();
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Unable to create milestone');
            } finally {
              setBusy(false);
            }
          }}
          onDeleteMilestone={async (milestoneId: string) => {
            if (!token) return;
            setBusy(true);
            setErrorMsg(null);
            try {
              const res = await apiRequest<{ leaderboard: MonthlyLeaderboardResponse }>(
                `/api/admin/leaderboard/milestones/${milestoneId}`,
                { method: 'DELETE', token }
              );
              setLeaderboard(res.leaderboard);
              setNotice('Removed monthly bonus milestone.');
              void loadAllAdminData();
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Unable to delete milestone');
            } finally {
              setBusy(false);
            }
          }}
          onAdminAwardMilestone={async (driverId: string, milestoneId: string) => {
            if (!token) return;
            setBusy(true);
            setErrorMsg(null);
            try {
              const res = await apiRequest<{
                claim: { driver_name: string; milestone_title: string; bonus_pgk: number };
                leaderboard: MonthlyLeaderboardResponse;
              }>('/api/admin/leaderboard/award', {
                method: 'POST',
                token,
                body: {
                  driver_id: driverId,
                  milestone_id: milestoneId,
                  month_key: leaderboardMonth || leaderboard?.month_key,
                },
              });
              setLeaderboard(res.leaderboard);
              setNotice(
                `Awarded +${formatPGK(res.claim.bonus_pgk)} (${res.claim.milestone_title}) to ${res.claim.driver_name}'s wallet.`
              );
              void loadAllAdminData();
            } catch (err) {
              setErrorMsg(err instanceof Error ? err.message : 'Unable to award milestone bonus');
            } finally {
              setBusy(false);
            }
          }}
        />
      )}

      {/* TAB 7: SUPPORT TICKETS & PUSH NOTIFICATIONS */}
      {tab === 'support' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white">Support &amp; Lost Item Tickets</h3>
            {complaints.map((c) => (
              <div key={c.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-bold text-slate-900 dark:text-white">
                      [{c.category.toUpperCase()}] {c.subject}
                    </span>
                    {c.source === 'ai_escalation' && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-800 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                        AI ESCALATED
                      </span>
                    )}
                  </div>
                  <span className="uppercase font-bold text-emerald-600">{c.status}</span>
                </div>
                <p className="text-slate-600 dark:text-slate-400">
                  {c.reporter_name} ({c.reporter_role}): {c.details}
                </p>
                {c.escalation_reason && (
                  <p className="text-[11px] text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1.5 rounded-lg border border-amber-200 dark:border-amber-800">
                    <strong>Escalation reason:</strong> {c.escalation_reason}
                  </p>
                )}
                {c.assistant_transcript && c.assistant_transcript.length > 0 && (
                  <details className="rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/50 p-2">
                    <summary className="cursor-pointer font-semibold text-slate-700 dark:text-slate-300 text-[11px]">
                      View AI Assistant transcript ({c.assistant_transcript.length} messages)
                    </summary>
                    <div className="mt-2 space-y-1.5 max-h-48 overflow-y-auto pr-1">
                      {c.assistant_transcript.map((item, idx) => (
                        <div key={idx} className="text-[11px] leading-snug">
                          <span className={`font-bold ${item.role === 'assistant' ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-900 dark:text-white'}`}>
                            {item.role === 'assistant' ? 'AI Assistant' : c.reporter_name}:{' '}
                          </span>
                          <span className="text-slate-700 dark:text-slate-300">{item.text}</span>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
                {c.replies.map((r) => (
                  <div key={r.id} className="p-2 rounded-lg bg-slate-50 dark:bg-slate-800 text-[11px]">
                    <strong>{r.sender_name}:</strong> {r.text}
                  </div>
                ))}
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={replyDrafts[c.id] || ''}
                    onChange={(e) => setReplyDrafts({ ...replyDrafts, [c.id]: e.target.value })}
                    placeholder="Reply to passenger/driver in-app..."
                    className="flex-1 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <button
                    type="button"
                    onClick={async () => {
                      await apiRequest(`/api/admin/complaints/${c.id}`, {
                        method: 'PATCH',
                        token,
                        body: { status: 'resolved', reply_text: replyDrafts[c.id] || 'Resolved by JoyRide Support.' },
                      });
                      setReplyDrafts({ ...replyDrafts, [c.id]: '' });
                      void loadAllAdminData();
                    }}
                    className="px-3 py-1.5 bg-emerald-600 text-white font-semibold rounded-lg inline-flex items-center gap-1"
                  >
                    <Send className="w-3 h-3" />
                    Reply &amp; Resolve
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* Push Notifications Manager */}
          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
              <Bell className="w-4 h-4 text-emerald-600" />
              Push &amp; SMS Broadcast Manager
            </h3>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await apiRequest('/api/admin/notifications', {
                  method: 'POST',
                  token,
                  body: newNotif,
                });
                setNewNotif({ audience: 'all', channel: 'push', title: '', body: '' });
                setNotice('Broadcast notification delivered via Socket.io / Push!');
                void loadAllAdminData();
              }}
              className="space-y-2 text-xs"
            >
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={newNotif.audience}
                  onChange={(e) => setNewNotif({ ...newNotif, audience: e.target.value })}
                  className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="all">All Users</option>
                  <option value="riders">Riders Only</option>
                  <option value="drivers">Drivers Only</option>
                </select>
                <select
                  value={newNotif.channel}
                  onChange={(e) => setNewNotif({ ...newNotif, channel: e.target.value })}
                  className="px-2.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="push">Expo Push</option>
                  <option value="sms">SMS Alert</option>
                  <option value="in_app">In-App Banner</option>
                </select>
              </div>
              <input
                type="text"
                required
                value={newNotif.title}
                onChange={(e) => setNewNotif({ ...newNotif, title: e.target.value })}
                placeholder="Notification title"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <textarea
                required
                rows={2}
                value={newNotif.body}
                onChange={(e) => setNewNotif({ ...newNotif, body: e.target.value })}
                placeholder="Broadcast message to Port Moresby users..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <button type="submit" className="w-full py-2 font-semibold bg-emerald-600 text-white rounded-xl">
                Send Live Broadcast
              </button>
            </form>
            <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
              {notifications.slice(0, 5).map((n) => (
                <div key={n.id} className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs">
                  <p className="font-bold">{n.title}</p>
                  <p className="text-slate-600 dark:text-slate-400">{n.body}</p>
                  <p className="text-[10px] text-slate-400 mt-0.5 uppercase">
                    {n.audience} · {n.channel} · {new Date(n.created_at).toLocaleTimeString()}
                  </p>
                </div>
              ))}
            </div>
          </div>

          {/* PNG Carrier SMS Gateways Panel */}
          <div className="lg:col-span-12 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  PNG Carrier SMS Networks (Digicel PNG · Vodafone PNG · Telikom PNG)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Automatic +675 prefix routing for OTP verification, Emergency SOS SMS, and Admin SMS alerts.
                </p>
              </div>
              <span className="text-xs font-mono text-emerald-600 font-semibold">Sender ID: JoyRidePNG</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {smsGateways.map((gw) => (
                <div
                  key={gw.carrier}
                  className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-900 dark:text-white">{gw.label}</span>
                    <span
                      className={`text-[11px] font-semibold ${
                        gw.mode === 'live_gateway' ? 'text-emerald-600' : 'text-amber-600'
                      }`}
                    >
                      {gw.mode === 'live_gateway' ? 'Live Gateway' : 'Preview Relay'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 font-mono">{gw.prefixes.join(', ')}</p>
                  <p className="text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                    Dispatched: <strong>{gw.messages_sent}</strong> SMS
                  </p>
                </div>
              ))}
            </div>

            {smsLogs.length > 0 && (
              <div className="space-y-1.5 pt-2 border-t border-slate-100 dark:border-slate-800">
                <p className="text-xs font-bold text-slate-700 dark:text-slate-300">Recent PNG Carrier SMS Logs</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {smsLogs.slice(0, 6).map((log) => (
                    <div
                      key={log.id}
                      className="p-2.5 rounded-xl border border-slate-200 dark:border-slate-800 text-[11px] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-slate-900 dark:text-white truncate">{log.carrier_label}</p>
                        <p className="font-mono text-slate-500">
                          {log.to_masked} · {log.category.toUpperCase()}
                        </p>
                      </div>
                      <span className="uppercase font-bold text-emerald-600 shrink-0">{log.status}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 8: SECURITY, SOS, FRAUD, AUDIT LOGS & BACKUPS */}
      {tab === 'security' && (
        <div className="space-y-5">
          {/* Production Launch Readiness Summary (read-only environment verification) */}
          {readiness && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-emerald-600" />
                    Production Launch Readiness
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Read-only check of server environment keys, PNG carrier gateways, and database sync
                  </p>
                </div>
                <span className="font-mono text-xs font-semibold text-slate-700 dark:text-slate-200 tabular-nums">
                  {readiness.ready_count} / {readiness.total_count} configured
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 text-xs">
                {readiness.checks.map((chk) => (
                  <div
                    key={chk.id}
                    className={`p-3 rounded-xl border space-y-1 ${
                      chk.ready
                        ? 'border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/40 dark:bg-emerald-950/20'
                        : 'border-amber-200 dark:border-amber-900/60 bg-amber-50/40 dark:bg-amber-950/20'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">{chk.label}</span>
                      <span
                        className={`text-[11px] font-semibold ${
                          chk.ready ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'
                        }`}
                      >
                        {chk.ready ? 'Ready' : 'Action needed'}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">{chk.detail}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* SOS & Fraud Row */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-red-600 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4" />
                Emergency SOS Alerts ({sosAlerts.length})
              </h3>
              {sosAlerts.length === 0 ? (
                <p className="text-xs text-slate-500">No emergency SOS alerts triggered.</p>
              ) : (
                sosAlerts.map((sos) => (
                  <div key={sos.id} className="p-3 rounded-xl border border-red-200 dark:border-red-900 bg-red-50/40 dark:bg-red-950/20 text-xs space-y-1.5">
                    <div className="flex justify-between font-bold">
                      <span>{sos.user_name} ({sos.user_role})</span>
                      <span className="uppercase text-red-600">{sos.status}</span>
                    </div>
                    <p>{sos.note}</p>
                    <p className="font-mono text-[11px] text-slate-500">
                      GPS: {sos.lat.toFixed(4)}, {sos.lng.toFixed(4)} · Emergency Contact: {sos.emergency_contact}
                    </p>
                    {sos.status !== 'resolved' && (
                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          onClick={async () => {
                            await apiRequest(`/api/admin/sos/${sos.id}`, { method: 'PATCH', token, body: { status: 'dispatched' } });
                            void loadAllAdminData();
                          }}
                          className="px-2.5 py-1 bg-amber-600 text-white rounded-lg font-semibold"
                        >
                          Dispatch Patrol
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiRequest(`/api/admin/sos/${sos.id}`, { method: 'PATCH', token, body: { status: 'resolved' } });
                            void loadAllAdminData();
                          }}
                          className="px-2.5 py-1 bg-emerald-600 text-white rounded-lg font-semibold"
                        >
                          Mark Resolved
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-amber-600" />
                Fraud Protection Dashboard ({fraudAlerts.length})
              </h3>
              {fraudAlerts.length === 0 ? (
                <p className="text-xs text-slate-500">No fraud anomalies detected.</p>
              ) : (
                fraudAlerts.map((f) => (
                  <div key={f.id} className="p-3 rounded-xl border border-amber-200 dark:border-amber-900 text-xs space-y-1.5">
                    <div className="flex justify-between font-bold">
                      <span className="uppercase text-amber-700 dark:text-amber-400">{f.type.replace('_', ' ')}</span>
                      <span className="uppercase text-[11px]">{f.status}</span>
                    </div>
                    <p>{f.summary}</p>
                    {f.status === 'open' && (
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            await apiRequest(`/api/admin/fraud/${f.id}`, { method: 'PATCH', token, body: { status: 'reviewed' } });
                            void loadAllAdminData();
                          }}
                          className="px-2.5 py-1 bg-slate-900 dark:bg-emerald-600 text-white rounded-lg font-semibold"
                        >
                          Mark Reviewed
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiRequest(`/api/admin/fraud/${f.id}`, { method: 'PATCH', token, body: { status: 'dismissed' } });
                            void loadAllAdminData();
                          }}
                          className="px-2.5 py-1 border border-slate-200 dark:border-slate-700 rounded-lg font-semibold"
                        >
                          Dismiss
                        </button>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Encrypted Backups, Restore Check & Emergency Shutdown */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Database className="w-5 h-5 text-emerald-600 shrink-0" />
                <div>
                  <p className="font-bold text-slate-900 dark:text-white">
                    AES-256-GCM Encrypted Backups (7-Day Retention)
                  </p>
                  <p className="text-slate-500">
                    Last backup: {stats?.last_backup_at ? new Date(stats.last_backup_at).toLocaleString() : 'Active'} ·
                    Restore Check: <strong className={backupVerification?.ok ? 'text-emerald-600' : 'text-amber-600'}>
                      {backupVerification?.ok ? `VERIFIED (${backupVerification.backup_count} enc)` : 'Pending'}
                    </strong>
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const res = await apiRequest<{ verification: { ok: boolean; file?: string } }>('/api/admin/backup/verify', { method: 'POST', token });
                    setNotice(res.verification.ok ? `Encrypted backup ${res.verification.file} decrypted & verified!` : 'No encrypted backup found yet.');
                    void loadAllAdminData();
                  }}
                  className="px-3 py-2 font-semibold border border-slate-200 dark:border-slate-700 rounded-xl"
                >
                  Verify Backup
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await apiRequest('/api/admin/backup', { method: 'POST', token });
                    setNotice('Encrypted AES-256-GCM backup snapshot created & verified.');
                    void loadAllAdminData();
                  }}
                  className="px-3 py-2 font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
                >
                  Run Backup
                </button>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-bold text-slate-900 dark:text-white">
                  Emergency Platform Control &amp; Session Revocation
                </p>
                <p className="text-slate-500">
                  Status: <strong className={emergencyShutdown ? 'text-red-600' : 'text-emerald-600'}>
                    {emergencyShutdown ? 'PAUSED (Emergency Shutdown Active)' : 'OPERATIONAL'}
                  </strong>
                </p>
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await apiRequest('/api/auth/logout-all', { method: 'POST', token });
                    setToken(null);
                  }}
                  className="px-3 py-2 font-semibold border border-slate-200 dark:border-slate-700 rounded-xl"
                >
                  Revoke All Admin Sessions
                </button>
                {adminSubRole === 'super_admin' && (
                  <button
                    type="button"
                    onClick={async () => {
                      const next = !emergencyShutdown;
                      await apiRequest('/api/admin/emergency-shutdown', { method: 'POST', token, body: { enabled: next } });
                      setEmergencyShutdown(next);
                      setNotice(next ? 'Emergency platform pause ENABLED.' : 'Emergency platform pause LIFTED.');
                      void loadAllAdminData();
                    }}
                    className={`px-3 py-2 font-semibold text-white rounded-xl ${
                      emergencyShutdown ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-red-600 hover:bg-red-700'
                    }`}
                  >
                    {emergencyShutdown ? 'Resume Platform' : 'Emergency Pause'}
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Operations Manager Only: Administrator Account Governance */}
          {adminSubRole === 'super_admin' && (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Users className="w-4 h-4 text-emerald-600" />
                  Administrator Governance (Operations Manager Only · MFA Enforced)
                </h3>
                <span className="text-slate-500">{adminAccounts.length} managed admin account(s)</span>
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setErrorMsg(null);
                  try {
                    await apiRequest('/api/admin/admins', { method: 'POST', token, body: newAdminForm });
                    setNewAdminForm({ name: '', email: '', sub_role: 'support', password: '' });
                    setNotice('Created MFA-protected administrator account.');
                    void loadAllAdminData();
                  } catch (err) {
                    setErrorMsg(err instanceof Error ? err.message : 'Unable to create admin');
                  }
                }}
                className="grid grid-cols-1 md:grid-cols-5 gap-2"
              >
                <input
                  type="text"
                  required
                  placeholder="Full Name"
                  value={newAdminForm.name}
                  onChange={(e) => setNewAdminForm({ ...newAdminForm, name: e.target.value })}
                  className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <input
                  type="email"
                  required
                  placeholder="admin@joyridepng.com"
                  value={newAdminForm.email}
                  onChange={(e) => setNewAdminForm({ ...newAdminForm, email: e.target.value })}
                  className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <select
                  value={newAdminForm.sub_role}
                  onChange={(e) => setNewAdminForm({ ...newAdminForm, sub_role: e.target.value as AdminSubRole })}
                  className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="support">Support Ops</option>
                  <option value="finance">Finance Ops</option>
                  <option value="super_admin">Operations Manager</option>
                </select>
                <input
                  type="password"
                  required
                  minLength={12}
                  placeholder="Min 12-char password"
                  value={newAdminForm.password}
                  onChange={(e) => setNewAdminForm({ ...newAdminForm, password: e.target.value })}
                  className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
                <button
                  type="submit"
                  className="py-2 font-semibold text-white bg-slate-900 dark:bg-emerald-600 rounded-md"
                >
                  Add Ops Account
                </button>
              </form>
              {adminAccounts.length > 0 && (
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border-t border-slate-200 dark:border-slate-800 pt-2">
                  {adminAccounts.map((acc) => (
                    <div key={acc.id} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-bold">{acc.name.replace(/Super Admin/gi, 'Operations Manager')}</span> ({acc.email}) ·{' '}
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {acc.sub_role === 'super_admin'
                            ? 'Operations Manager'
                            : acc.sub_role === 'finance'
                            ? 'Finance Ops'
                            : 'Support Ops'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          await apiRequest(`/api/admin/admins/${acc.id}/deactivate`, {
                            method: 'PATCH',
                            token,
                            body: { active: !acc.active },
                          });
                          void loadAllAdminData();
                        }}
                        className={`px-2.5 py-1 rounded-md font-semibold ${
                          acc.active ? 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-300' : 'bg-emerald-600 text-white'
                        }`}
                      >
                        {acc.active ? 'Deactivate' : 'Reactivate'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Tamper-Evident Hash-Chained Audit Log Table */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Tamper-Evident Hash-Chained Audit Log (Who · What · When · IP)
                </h3>
              </div>
              <span
                className={`text-[11px] font-mono font-bold px-2 py-0.5 rounded-md ${
                  auditChainValid
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300'
                    : 'bg-red-50 text-red-700'
                }`}
              >
                {auditChainValid ? `SHA-256 Chain Valid (${auditChainChecked})` : 'CHAIN INTEGRITY ALERT'}
              </span>
            </div>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                <tr>
                  <th className="py-2.5 px-4">Time</th>
                  <th className="py-2.5 px-4">Actor &amp; Role</th>
                  <th className="py-2.5 px-4">Action</th>
                  <th className="py-2.5 px-4">Details</th>
                  <th className="py-2.5 px-4">IP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {auditLogs.slice(0, 20).map((log) => (
                  <tr key={log.id}>
                    <td className="py-2 px-4 font-mono text-[11px] whitespace-nowrap">
                      {new Date(log.created_at).toLocaleTimeString()}
                    </td>
                    <td className="py-2 px-4 font-semibold">
                      {log.actor_name.replace(/Super Admin/gi, 'Operations Manager')}
                    </td>
                    <td className="py-2 px-4 font-mono text-emerald-700 dark:text-emerald-400">{log.action}</td>
                    <td className="py-2 px-4 text-slate-600 dark:text-slate-300">
                      {log.details.replace(/Super Admin/gi, 'Operations Manager')}
                    </td>
                    <td className="py-2 px-4 font-mono text-[11px] text-slate-500">{log.ip}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SECURE DRIVER DOCUMENTS MODAL (Decrypts License + Audit Logged) */}
      {docModalDriver && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                Encrypted Driver Documents
              </h3>
              <button type="button" onClick={() => setDocModalDriver(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 border-t border-b border-slate-200 dark:border-slate-800 py-3">
              <div className="flex justify-between">
                <span className="text-slate-500">Driver Name</span>
                <span className="font-bold">{docModalDriver.name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Decrypted MVIL License</span>
                <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                  {docModalDriver.license_number}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">License File</span>
                <span className="font-mono">{docModalDriver.license_doc_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Vehicle Rego File</span>
                <span className="font-mono">{docModalDriver.vehicle_doc_name}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">License / Insurance Expiry</span>
                <span className="font-mono">
                  {docModalDriver.license_expiry} / {docModalDriver.insurance_expiry}
                </span>
              </div>
            </div>
            <p className="text-[11px] text-slate-500">
              Admin access to these AES-256-GCM encrypted documents is recorded in the SHA-256 hash-chained Audit Log.
              {docSignedExpiry && ` Time-limited signed access expires at ${new Date(docSignedExpiry).toLocaleTimeString()}.`}
            </p>
          </div>
        </div>
      )}

      {/* REFUND MODAL */}
      {refundTrip && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleIssueRefund}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-sm w-full p-5 space-y-3 text-xs"
          >
            <div className="flex justify-between items-center">
              <h3 className="text-base font-bold">Issue Refund · {refundTrip.id}</h3>
              <button type="button" onClick={() => setRefundTrip(null)}><X className="w-4 h-4" /></button>
            </div>
            <p className="text-slate-500">
              Original fare: {formatPGK(refundTrip.fare)} (credited back to {refundTrip.rider_name}&apos;s JoyRide Wallet).
            </p>
            <input
              type="number"
              step="0.5"
              min="1"
              max={refundTrip.fare}
              required
              value={refundAmount}
              onChange={(e) => setRefundAmount(e.target.value)}
              className="w-full px-3 py-2 font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              placeholder="Refund amount PGK"
            />
            <input
              type="text"
              required
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              placeholder="Reason for audit trail"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[44px] py-2.5 font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
            >
              Confirm Refund ({formatPGK(Number(refundAmount || 0))})
            </button>
          </form>
        </div>
      )}
      {receiptTrip && (
        <ReceiptModal
          trip={receiptTrip}
          portal="admin"
          onClose={() => setReceiptTrip(null)}
        />
      )}
      </div>
    </div>
  );
}
