import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Award,
  BarChart3,
  Car,
  CheckCircle2,
  Flame,
  KeyRound,
  LocateFixed,
  LogOut,
  MapPinOff,
  MessageSquare,
  Navigation,
  Phone,
  Power,
  Receipt,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Star,
  Trophy,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import { JoyRideAssistant } from '../components/JoyRideAssistant';
import { MonthlyLeaderboardPanel } from '../components/MonthlyLeaderboardPanel';
import { PortMoresbyMap } from '../components/PortMoresbyMap';
import { ReceiptModal } from '../components/ReceiptModal';
import { ThemePicker } from '../components/ThemePicker';
import { apiRequest, createJoyRideSocket, getDeviceId, playIncomingRideChime } from '../lib/api';
import { t, type AppLang } from '../lib/i18n';
import type { ThemeId, ThemePreference } from '../lib/theme';
import {
  formatPGK,
  getCabCategoryLabel,
  TRIP_STATUS_LABELS,
  type DriverRecord,
  type DriverRevenueReport,
  type IncentiveRule,
  type MonthlyLeaderboardResponse,
  type PayoutRecord,
  type RatingRecord,
  type TripMessage,
  type TripRecord,
  type VehicleClass,
  type WalletTransaction,
  type ZoneMultiplier,
} from '../shared/types';

interface DriverAppProps {
  compact?: boolean;
  lang?: AppLang;
  themePreference?: ThemePreference;
  activeTheme?: ThemeId;
  onThemePreferenceChange?: (pref: ThemePreference) => void;
}

interface EarningsPoint {
  label: string;
  amount: number;
}

export function DriverApp({
  compact = false,
  lang = 'en',
  themePreference = 'auto',
  activeTheme = 'harbour-teal',
  onThemePreferenceChange,
}: DriverAppProps) {
  const [token, setToken] = useState<string | null>(null);
  const [driver, setDriver] = useState<DriverRecord | null>(null);
  const [authForm, setAuthForm] = useState({
    identifier: '',
    password: '',
  });
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [tab, setTab] = useState<'drive' | 'wallet' | 'leaderboard' | 'trips' | 'profile'>('drive');
  const [pendingTrips, setPendingTrips] = useState<TripRecord[]>([]);
  const [activeTrip, setActiveTrip] = useState<TripRecord | null>(null);
  const [awaitingPaymentTrip, setAwaitingPaymentTrip] = useState<TripRecord | null>(null);
  const [receiptTrip, setReceiptTrip] = useState<TripRecord | null>(null);
  const [history, setHistory] = useState<TripRecord[]>([]);
  const [ratings, setRatings] = useState<RatingRecord[]>([]);
  const [payouts, setPayouts] = useState<PayoutRecord[]>([]);
  const [transactions, setTransactions] = useState<WalletTransaction[]>([]);
  const [incentives, setIncentives] = useState<IncentiveRule[]>([]);
  const [leaderboard, setLeaderboard] = useState<MonthlyLeaderboardResponse | null>(null);
  const [leaderboardMonth, setLeaderboardMonth] = useState<string>('');
  const [docAlerts, setDocAlerts] = useState<string[]>([]);
  const [earningsChart, setEarningsChart] = useState<{
    daily: EarningsPoint[];
    weekly: EarningsPoint[];
    monthly: EarningsPoint[];
  }>({ daily: [], weekly: [], monthly: [] });
  const [revenueReport, setRevenueReport] = useState<DriverRevenueReport | null>(null);
  const [chartPeriod, setChartPeriod] = useState<'daily' | 'weekly' | 'monthly'>('daily');

  const [showHeatmap, setShowHeatmap] = useState(true);
  const [heatmapZones, setHeatmapZones] = useState<ZoneMultiplier[]>([]);
  const [pinInput, setPinInput] = useState('');
  const [countdown, setCountdown] = useState<number>(30);

  const [messages, setMessages] = useState<TripMessage[]>([]);
  const [chatText, setChatText] = useState('');
  const [showChat, setShowChat] = useState(false);

  const [payoutAmount, setPayoutAmount] = useState('50');
  const [payoutMethod, setPayoutMethod] = useState<PayoutRecord['method']>('KunduPei Mobile Money');
  const [payoutRef, setPayoutRef] = useState('');

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [driverSharePct, setDriverSharePct] = useState<number>(80);
  const [perKmRate, setPerKmRate] = useState<number>(3);

  type GpsPermissionStatus = 'checking' | 'prompt' | 'granted' | 'denied' | 'unsupported';
  const [gpsPermission, setGpsPermission] = useState<GpsPermissionStatus>('checking');
  const [showGpsModal, setShowGpsModal] = useState(false);
  const [gpsRequestBusy, setGpsRequestBusy] = useState(false);
  const [gpsErrorDetail, setGpsErrorDetail] = useState<string | null>(null);
  const [lastGpsSyncAt, setLastGpsSyncAt] = useState<number | null>(null);
  const [gpsAccuracyM, setGpsAccuracyM] = useState<number | null>(null);
  const [isTabHidden, setIsTabHidden] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [gpsNowTick, setGpsNowTick] = useState<number>(() => Date.now());
  const wakeLockSupported =
    typeof navigator !== 'undefined' && 'wakeLock' in navigator;

  const gpsWatchIdRef = useRef<number | null>(null);
  const wakeLockSentinelRef = useRef<{ release: () => Promise<void>; addEventListener?: (type: string, cb: () => void) => void } | null>(null);
  const gpsModalPromptedRef = useRef<boolean>(false);
  const isOnlineRef = useRef<boolean>(false);
  isOnlineRef.current = Boolean(driver?.is_online);
  const activeTripStatusForGpsRef = useRef<TripRecord['status'] | undefined>(undefined);
  activeTripStatusForGpsRef.current = activeTrip?.status;

  useEffect(() => {
    let active = true;
    apiRequest<{ driver_share_pct: number; per_km?: number }>('/api/pricing/public')
      .then((res) => {
        if (!active) return;
        if (typeof res.driver_share_pct === 'number' && Number.isFinite(res.driver_share_pct)) {
          setDriverSharePct(Math.round(res.driver_share_pct));
        }
        if (typeof res.per_km === 'number' && Number.isFinite(res.per_km)) {
          setPerKmRate(res.per_km);
        }
      })
      .catch(() => {
        // Keep default 80% / K 3/km fallback when offline
      });
    return () => {
      active = false;
    };
  }, []);

  const activeTripRef = useRef<TripRecord | null>(null);
  activeTripRef.current = activeTrip;
  const shownReceiptKeysRef = useRef<Set<string>>(new Set());

  const openAutoReceiptIfNew = useCallback((tr: TripRecord | null | undefined) => {
    if (!tr || !['completed', 'paid'].includes(tr.status)) return;
    const key = `${tr.id}:${tr.status}`;
    if (shownReceiptKeysRef.current.has(key)) return;
    shownReceiptKeysRef.current.add(key);
    setReceiptTrip(tr);
  }, []);

  const fetchDriverState = useCallback(async () => {
    if (!token) return;
    try {
      const monthQuery = leaderboardMonth ? `?month=${encodeURIComponent(leaderboardMonth)}` : '';
      const [meRes, histRes, hmRes, lbRes] = await Promise.all([
        apiRequest<{
          driver: DriverRecord;
          ratings: RatingRecord[];
          payouts: PayoutRecord[];
          transactions: WalletTransaction[];
          incentives: IncentiveRule[];
          doc_alerts: string[];
          pending_trips: TripRecord[];
          active_trip: TripRecord | null;
          awaiting_payment_trip?: TripRecord | null;
          revenue_report?: DriverRevenueReport;
          earnings_chart: { daily: EarningsPoint[]; weekly: EarningsPoint[]; monthly: EarningsPoint[] };
        }>('/api/drivers/me', { token }),
        apiRequest<{ trips: TripRecord[] }>('/api/trips/history', { token }),
        apiRequest<{ zones: ZoneMultiplier[] }>('/api/heatmap'),
        apiRequest<{ leaderboard: MonthlyLeaderboardResponse }>(`/api/driver/leaderboard${monthQuery}`, { token }),
      ]);
      setDriver(meRes.driver);
      setRatings(meRes.ratings);
      setPayouts(meRes.payouts);
      setTransactions(meRes.transactions || []);
      setIncentives(meRes.incentives || []);
      setDocAlerts(meRes.doc_alerts || []);
      setPendingTrips(meRes.pending_trips);
      setActiveTrip(meRes.active_trip);
      setAwaitingPaymentTrip(meRes.awaiting_payment_trip || null);
      setRevenueReport(meRes.revenue_report || null);
      setEarningsChart(meRes.earnings_chart || { daily: [], weekly: [], monthly: [] });
      setHistory(histRes.trips);
      setHeatmapZones(hmRes.zones || []);
      setLeaderboard(lbRes.leaderboard);

      if (meRes.active_trip) {
        const msgRes = await apiRequest<{ messages: TripMessage[] }>(
          `/api/trips/${meRes.active_trip.id}/messages`,
          { token }
        );
        setMessages(msgRes.messages);
      }
    } catch {
      // ignore transient poll error
    }
  }, [token, leaderboardMonth]);

  useEffect(() => {
    if (token) {
      void fetchDriverState();
    }
  }, [token, fetchDriverState]);

  // 30-second countdown for incoming ride requests
  useEffect(() => {
    if (pendingTrips.length === 0) {
      setCountdown(30);
      return;
    }
    const timer = setInterval(() => {
      setCountdown((prev) => (prev <= 1 ? 30 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [pendingTrips.length]);

  // Real-time Socket.io listener
  useEffect(() => {
    if (!token || !driver) return;
    const socket = createJoyRideSocket('driver', driver.user_id, token);

    socket.on('connect', () => {
      void fetchDriverState();
    });

    socket.on('trip:offer', (payload: { trip?: TripRecord; driver_id?: string }) => {
      if (!payload.trip) return;
      if (payload.driver_id && payload.driver_id !== driver.id) return;
      playIncomingRideChime();
      setCountdown(30);
      setStatusMessage(`Direct dispatch offer: ${payload.trip.pickup_address} â†’ ${payload.trip.dropoff_address}`);
      void fetchDriverState();
    });

    socket.on('trip:requested', (payload: { trip?: TripRecord }) => {
      if (!payload.trip) return;
      playIncomingRideChime();
      setCountdown(30);
      void fetchDriverState();
    });

    socket.on('trip:meter_update', (payload: { trip?: TripRecord }) => {
      if (payload.trip && activeTripRef.current?.id === payload.trip.id) {
        setActiveTrip(payload.trip);
      }
    });

    socket.on('trip:receipt_generated', (payload: { trip?: TripRecord; stage?: 'completed' | 'paid'; receipt_number?: string }) => {
      if (payload.trip && payload.trip.driver_id === driver.id) {
        openAutoReceiptIfNew(payload.trip);
        if (payload.stage === 'paid') {
          setAwaitingPaymentTrip(null);
          setStatusMessage(
            `Payment received (${payload.trip.payment_method?.toUpperCase() || 'PAID'}) â€” Receipt ${payload.receipt_number || payload.trip.receipt_number || ''} finalized.`
          );
        } else {
          setAwaitingPaymentTrip(payload.trip);
        }
        void fetchDriverState();
      }
    });

    socket.on('trip:accepted', () => void fetchDriverState());
    socket.on('trip:status_changed', () => void fetchDriverState());
    socket.on('trip:rated', () => void fetchDriverState());
    socket.on('payout:updated', () => void fetchDriverState());
    socket.on('wallet:updated', () => void fetchDriverState());
    socket.on('leaderboard:updated', () => void fetchDriverState());
    socket.on('pricing:updated', (payload: { pricing?: { commission_pct?: number; per_km?: number } }) => {
      const p = payload?.pricing;
      if (p && typeof p.commission_pct === 'number' && Number.isFinite(p.commission_pct)) {
        setDriverSharePct(Math.round(Math.max(0, 100 - p.commission_pct)));
      }
      if (p && typeof p.per_km === 'number' && Number.isFinite(p.per_km)) {
        setPerKmRate(p.per_km);
      }
      void fetchDriverState();
    });
    socket.on('trip:message', (payload: { message?: TripMessage }) => {
      if (payload.message && activeTripRef.current?.id === payload.message.trip_id) {
        setMessages((prev) =>
          prev.some((m) => m.id === payload.message!.id) ? prev : [...prev, payload.message!]
        );
      }
    });
    socket.on('notification:push', (payload: { notification?: { title?: string; body?: string } }) => {
      const notif = payload.notification;
      if (notif?.title || notif?.body) {
        setStatusMessage(
          notif.title && notif.body ? `${notif.title} â€” ${notif.body}` : notif.title || notif.body || ''
        );
      }
    });

    return () => {
      socket.disconnect();
    };
  }, [token, driver?.id, driver?.user_id, fetchDriverState, openAutoReceiptIfNew]);

  const handleClaimMilestone = async (milestoneId: string) => {
    if (!token) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await apiRequest<{
        claim: { milestone_title: string; bonus_pgk: number };
        driver: DriverRecord;
        leaderboard: MonthlyLeaderboardResponse;
      }>(`/api/driver/leaderboard/milestones/${milestoneId}/claim`, {
        method: 'POST',
        token,
      });
      setDriver(res.driver);
      setLeaderboard(res.leaderboard);
      setStatusMessage(
        `Milestone bonus unlocked! +${formatPGK(res.claim.bonus_pgk)} (${res.claim.milestone_title}) credited to your Driver Wallet.`
      );
      void fetchDriverState();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to claim milestone bonus');
    } finally {
      setBusy(false);
    }
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      const res = await apiRequest<{ token: string; driver: DriverRecord | null }>('/api/auth/login', {
        method: 'POST',
        body: {
          identifier: authForm.identifier.trim(),
          phone: authForm.identifier.trim(),
          password: authForm.password,
          device_id: getDeviceId(),
        },
      });
      if (!res.driver) {
        setAuthError('This account is not a registered Driver Partner account.');
        return;
      }
      setToken(res.token);
      setDriver(res.driver);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Driver sign-in failed');
    } finally {
      setAuthBusy(false);
    }
  };

  const releaseWakeLock = useCallback(() => {
    const sentinel = wakeLockSentinelRef.current;
    wakeLockSentinelRef.current = null;
    setWakeLockActive(false);
    if (sentinel) {
      void sentinel.release().catch(() => {});
    }
  }, []);

  const acquireWakeLock = useCallback(async () => {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    if (wakeLockSentinelRef.current) return;
    try {
      const navWithWakeLock = navigator as Navigator & {
        wakeLock?: {
          request: (type: 'screen') => Promise<{
            release: () => Promise<void>;
            addEventListener?: (type: string, cb: () => void) => void;
          }>;
        };
      };
      const sentinel = await navWithWakeLock.wakeLock?.request('screen');
      if (!sentinel) return;
      wakeLockSentinelRef.current = sentinel;
      setWakeLockActive(true);
      sentinel.addEventListener?.('release', () => {
        if (wakeLockSentinelRef.current === sentinel) {
          wakeLockSentinelRef.current = null;
          setWakeLockActive(false);
        }
      });
    } catch {
      setWakeLockActive(false);
    }
  }, []);

  const stopGpsTracking = useCallback(() => {
    if (
      gpsWatchIdRef.current !== null &&
      typeof navigator !== 'undefined' &&
      navigator.geolocation
    ) {
      navigator.geolocation.clearWatch(gpsWatchIdRef.current);
      gpsWatchIdRef.current = null;
    }
    setLastGpsSyncAt(null);
    setGpsAccuracyM(null);
    releaseWakeLock();
  }, [releaseWakeLock]);

  // Monitor browser geolocation permission state & prompt driver on first launch after sign-in
  useEffect(() => {
    if (!token || !driver) {
      gpsModalPromptedRef.current = false;
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGpsPermission('unsupported');
      return;
    }
    let active = true;
    let permObj: PermissionStatus | null = null;
    const handlePermState = (state: PermissionState) => {
      if (!active) return;
      if (state === 'granted') {
        setGpsPermission('granted');
        setGpsErrorDetail(null);
        setShowGpsModal(false);
      } else if (state === 'denied') {
        setGpsPermission('denied');
        if (!gpsModalPromptedRef.current) {
          gpsModalPromptedRef.current = true;
          setShowGpsModal(true);
        }
      } else {
        setGpsPermission('prompt');
        if (!gpsModalPromptedRef.current) {
          gpsModalPromptedRef.current = true;
          setShowGpsModal(true);
        }
      }
    };

    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' as PermissionName })
        .then((res) => {
          if (!active) return;
          permObj = res;
          handlePermState(res.state);
          res.onchange = () => handlePermState(res.state);
        })
        .catch(() => {
          if (!active) return;
          setGpsPermission('prompt');
          if (!gpsModalPromptedRef.current) {
            gpsModalPromptedRef.current = true;
            setShowGpsModal(true);
          }
        });
    } else {
      setGpsPermission('prompt');
      if (!gpsModalPromptedRef.current) {
        gpsModalPromptedRef.current = true;
        setShowGpsModal(true);
      }
    }

    return () => {
      active = false;
      if (permObj) permObj.onchange = null;
    };
  }, [token, driver?.id]);

  const syncGpsCoords = useCallback(
    async (
      lat: number,
      lng: number,
      quiet = false,
      accuracyM?: number | null,
      headingDeg?: number | null,
      speedMs?: number | null
    ) => {
      if (!token) return;
      try {
        const body: Record<string, number> = { lat, lng, client_ts: Date.now() };
        if (typeof accuracyM === 'number' && Number.isFinite(accuracyM) && accuracyM >= 0) {
          body.accuracy_m = Math.round(accuracyM);
        }
        if (typeof headingDeg === 'number' && Number.isFinite(headingDeg) && headingDeg >= 0 && headingDeg <= 360) {
          body.heading_deg = Math.round(headingDeg);
        }
        if (typeof speedMs === 'number' && Number.isFinite(speedMs) && speedMs >= 0) {
          body.speed_kmh = Math.min(250, Math.round(speedMs * 3.6));
        }
        const res = await apiRequest<{
          driver: DriverRecord;
          auto_allocated_trip?: TripRecord | null;
        }>('/api/drivers/location', {
          method: 'POST',
          token,
          body,
        });
        setDriver(res.driver);
        setLastGpsSyncAt(Date.now());
        if (typeof accuracyM === 'number' && Number.isFinite(accuracyM)) {
          setGpsAccuracyM(Math.round(accuracyM));
        }
        setGpsErrorDetail(null);
        if (res.auto_allocated_trip) {
          playIncomingRideChime();
          setActiveTrip(res.auto_allocated_trip);
          setStatusMessage(
            `Queued trip auto-allocated! Pickup: ${res.auto_allocated_trip.pickup_address} â†’ ${res.auto_allocated_trip.dropoff_address}.`
          );
          void fetchDriverState();
        } else if (!quiet) {
          setStatusMessage(
            `Live phone GPS synced (${res.driver.lat.toFixed(4)}, ${res.driver.lng.toFixed(4)}).`
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'GPS update rejected';
        setGpsErrorDetail(msg);
        if (!quiet) {
          setErrorMessage(msg);
        }
      }
    },
    [token, fetchDriverState]
  );

  const requestPhoneGpsPermission = useCallback(
    (autoCloseOnSuccess = true) => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        setGpsPermission('unsupported');
        setGpsErrorDetail('This browser or device does not support built-in phone GPS.');
        return;
      }
      setGpsRequestBusy(true);
      setGpsErrorDetail(null);
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setGpsRequestBusy(false);
          setGpsPermission('granted');
          setGpsAccuracyM(
            typeof pos.coords.accuracy === 'number' && Number.isFinite(pos.coords.accuracy)
              ? Math.round(pos.coords.accuracy)
              : null
          );
          if (autoCloseOnSuccess) setShowGpsModal(false);
          // Strict gate: only stream coordinates to backend when driver is actually Available for Business
          if (isOnlineRef.current) {
            setLastGpsSyncAt(Date.now());
            void syncGpsCoords(pos.coords.latitude, pos.coords.longitude, false, pos.coords.accuracy);
          } else {
            setStatusMessage(
              'Phone GPS enabled! Tap Go Available whenever you are ready to appear live on the Operations Hub map.'
            );
          }
        },
        (geoErr) => {
          setGpsRequestBusy(false);
          if (geoErr.code === 1) {
            setGpsPermission('denied');
            setGpsErrorDetail(
              'Location permission is blocked. Enable Location access for this site in your browser or phone settings, then tap Retry GPS Permission.'
            );
          } else {
            setGpsErrorDetail(
              geoErr.message ||
                'Could not get a phone GPS fix yet. Check that Device Location / GPS is switched on and retry.'
            );
          }
        },
        { enableHighAccuracy: true, timeout: 12000, maximumAge: 0 }
      );
    },
    [syncGpsCoords]
  );

  const handleToggleOnline = async () => {
    if (!token || !driver) return;
    const turningOnline = !driver.is_online;
    if (turningOnline && gpsPermission !== 'granted') {
      setShowGpsModal(true);
      setErrorMessage(
        gpsPermission === 'denied'
          ? 'Enable Phone GPS permission in your browser/phone settings before going Available for Business.'
          : 'Allow Phone GPS access first so Operations Hub can track your vehicle live.'
      );
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await apiRequest<{
        driver: DriverRecord;
        auto_allocated_trip?: TripRecord | null;
      }>('/api/drivers/toggle-online', {
        method: 'POST',
        token,
        body: { is_online: turningOnline },
      });
      setDriver(res.driver);
      if (!res.driver.is_online) {
        stopGpsTracking();
        setStatusMessage(
          'You are now Offline â€” phone GPS streaming has stopped and your vehicle is hidden from the Operations Hub map.'
        );
      } else {
        void acquireWakeLock();
        if (res.auto_allocated_trip) {
          playIncomingRideChime();
          setActiveTrip(res.auto_allocated_trip);
          setStatusMessage(
            `Available for Business! Queued trip auto-allocated: ${res.auto_allocated_trip.pickup_address} â†’ ${res.auto_allocated_trip.dropoff_address}.`
          );
        } else {
          setStatusMessage(
            'You are now Available for Business â€” phone GPS is streaming live to the Operations Hub map.'
          );
        }
        if (typeof navigator !== 'undefined' && navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              void syncGpsCoords(pos.coords.latitude, pos.coords.longitude, true, pos.coords.accuracy);
            },
            (geoErr) => {
              if (geoErr.code === 1) {
                setGpsPermission('denied');
                setGpsErrorDetail(
                  'Location access was revoked. Re-enable Location in browser/phone settings to resume live tracking.'
                );
              } else {
                setGpsErrorDetail('Waiting for a strong phone GPS signalâ€¦');
              }
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
          );
        }
      }
      void fetchDriverState();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to toggle status');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdatePreferences = async (patch: {
    auto_accept?: boolean;
    max_distance_km?: number;
    photo_verified?: boolean;
  }) => {
    if (!token) return;
    try {
      const res = await apiRequest<{ driver: DriverRecord }>('/api/drivers/preferences', {
        method: 'PATCH',
        token,
        body: patch,
      });
      setDriver(res.driver);
      setStatusMessage('Driver preferences updated.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not update preferences');
    }
  };

  // Strict online-only phone GPS streaming (watchPosition starts ONLY when approved & Available for Business with permission granted)
  const activeTripStatusForGps = activeTrip?.status;
  useEffect(() => {
    const canStream =
      Boolean(token) &&
      driver?.status === 'approved' &&
      Boolean(driver?.is_online) &&
      gpsPermission === 'granted' &&
      typeof navigator !== 'undefined' &&
      Boolean(navigator.geolocation);

    if (!canStream) {
      if (
        gpsWatchIdRef.current !== null &&
        typeof navigator !== 'undefined' &&
        navigator.geolocation
      ) {
        navigator.geolocation.clearWatch(gpsWatchIdRef.current);
        gpsWatchIdRef.current = null;
      }
      if (!driver?.is_online) {
        setLastGpsSyncAt(null);
        setGpsAccuracyM(null);
      }
      return;
    }

    let lastSent = 0;
    const minIntervalMs =
      activeTripStatusForGps && ['accepted', 'arrived', 'started'].includes(activeTripStatusForGps)
        ? 2500
        : 6000;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const nowTs = Date.now();
        if (nowTs - lastSent < minIntervalMs) return;
        lastSent = nowTs;
        void syncGpsCoords(
          pos.coords.latitude,
          pos.coords.longitude,
          true,
          pos.coords.accuracy,
          pos.coords.heading,
          pos.coords.speed
        );
      },
      (geoErr) => {
        if (geoErr.code === 1) {
          setGpsPermission('denied');
          setGpsErrorDetail(
            'Location permission was blocked while online. Re-enable Location in browser/phone settings and tap Retry GPS Permission.'
          );
        } else {
          setGpsErrorDetail(
            'Phone GPS update paused â€” ensure Location/GPS is enabled and keep this screen open.'
          );
        }
      },
      { enableHighAccuracy: true, maximumAge: 4000, timeout: 12000 }
    );
    gpsWatchIdRef.current = watchId;
    return () => {
      navigator.geolocation.clearWatch(watchId);
      if (gpsWatchIdRef.current === watchId) {
        gpsWatchIdRef.current = null;
      }
    };
  }, [token, driver?.status, driver?.is_online, gpsPermission, activeTripStatusForGps, syncGpsCoords]);

  // Keep screen awake while online or on an active trip, and re-acquire + re-sync GPS on visibilitychange
  useEffect(() => {
    const shouldHoldWakeLock =
      Boolean(token) &&
      driver?.status === 'approved' &&
      (Boolean(driver?.is_online) || Boolean(activeTripStatusForGps));

    if (!shouldHoldWakeLock) {
      releaseWakeLock();
      return;
    }
    void acquireWakeLock();
    const tickId = window.setInterval(() => setGpsNowTick(Date.now()), 5000);

    const handleVisibility = () => {
      const hidden = document.visibilityState === 'hidden';
      setIsTabHidden(hidden);
      if (!hidden && shouldHoldWakeLock) {
        void acquireWakeLock();
        if (isOnlineRef.current && gpsPermission === 'granted' && navigator.geolocation) {
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              void syncGpsCoords(
                pos.coords.latitude,
                pos.coords.longitude,
                true,
                pos.coords.accuracy,
                pos.coords.heading,
                pos.coords.speed
              );
            },
            () => {
              setGpsErrorDetail('GPS re-sync after returning to foreground is pending â€” retrying automatically.');
            },
            { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
          );
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.clearInterval(tickId);
      document.removeEventListener('visibilitychange', handleVisibility);
      releaseWakeLock();
    };
  }, [token, driver?.status, driver?.is_online, activeTripStatusForGps, gpsPermission, acquireWakeLock, releaseWakeLock, syncGpsCoords]);

  const handleSyncLiveGps = () => {
    if (!token || !driver) return;
    setErrorMessage(null);
    if (gpsPermission !== 'granted') {
      requestPhoneGpsPermission(true);
      return;
    }
    if (!driver.is_online) {
      setErrorMessage('Toggle Available for Business first â€” live GPS streaming stays off while you are offline.');
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setErrorMessage('Phone geolocation is unavailable on this device.');
      return;
    }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          await syncGpsCoords(pos.coords.latitude, pos.coords.longitude, false, pos.coords.accuracy);
        } finally {
          setBusy(false);
        }
      },
      (geoErr) => {
        setBusy(false);
        if (geoErr.code === 1) {
          setGpsPermission('denied');
          setGpsErrorDetail(
            'Location permission is blocked. Enable Location access in your browser/phone settings, then tap Retry GPS Permission.'
          );
        }
        setErrorMessage(geoErr.message || 'Unable to read phone GPS. Allow location access in your browser.');
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  };

  const handleTripAction = async (
    tripId: string,
    action: 'accept' | 'decline' | 'arrived' | 'start' | 'complete' | 'pay',
    extraBody?: Record<string, unknown>
  ) => {
    if (!token) return;
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const res = await apiRequest<{ trip?: TripRecord; driver?: DriverRecord | null }>(
        `/api/trips/${tripId}/${action}`,
        {
          method: 'POST',
          token,
          body: extraBody || {},
        }
      );
      if (action === 'start') {
        setPinInput('');
        setStatusMessage('4-Digit Rider PIN verified! Trip commenced â€” calculation active from pickup.');
      } else if (action === 'complete' && res.trip) {
        setActiveTrip(null);
        setAwaitingPaymentTrip(res.trip);
        if (res.driver) setDriver(res.driver);
        openAutoReceiptIfNew(res.trip);
        setStatusMessage(
          `Drop-off complete! Receipt ${res.trip.receipt_number || ''} generated and you are now Available for the next order.`
        );
      } else if (action === 'decline') {
        setStatusMessage('Order declined and reassigned to another available driver.');
      } else if (action === 'pay' && res.trip) {
        setAwaitingPaymentTrip(null);
        openAutoReceiptIfNew(res.trip);
        setStatusMessage(`Payment settled (${formatPGK(res.trip.fare + (res.trip.tip_amount || 0))}).`);
      } else {
        setStatusMessage(`Trip updated (${action}).`);
      }
      void fetchDriverState();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : `Failed to ${action} trip`);
    } finally {
      setBusy(false);
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !activeTrip || !chatText.trim()) return;
    try {
      const res = await apiRequest<{ message: TripMessage }>(`/api/trips/${activeTrip.id}/message`, {
        method: 'POST',
        token,
        body: { text: chatText.trim() },
      });
      setMessages((prev) => (prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]));
      setChatText('');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not send message');
    }
  };

  const handleSos = async () => {
    if (!token || !driver) return;
    setBusy(true);
    try {
      await apiRequest('/api/sos', {
        method: 'POST',
        token,
        body: {
          trip_id: activeTrip?.id,
          lat: driver.lat,
          lng: driver.lng,
          note: `Driver SOS triggered by ${driver.name} (${driver.vehicle_plate})`,
        },
      });
      setStatusMessage('Driver Emergency SOS sent to JoyRide PNG Admin Dispatch!');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'SOS failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await apiRequest('/api/drivers/payout', {
        method: 'POST',
        token,
        idempotencyKey: `payout_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        body: {
          amount: Number(payoutAmount),
          method: payoutMethod,
          account_ref: payoutRef.trim() || undefined,
        },
      });
      setStatusMessage(`Payout request of ${formatPGK(Number(payoutAmount))} submitted via ${payoutMethod}.`);
      setPayoutRef('');
      void fetchDriverState();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Payout request failed');
    } finally {
      setBusy(false);
    }
  };

  const handleLogoutAll = async () => {
    if (!token) return;
    stopGpsTracking();
    try {
      await apiRequest('/api/auth/logout-all', { method: 'POST', token });
    } catch {
      // ignore
    }
    setToken(null);
    setDriver(null);
    setActiveTrip(null);
    setShowGpsModal(false);
  };

  // =========================================================
  // AUTH SCREEN
  // =========================================================
  if (!token || !driver) {
    return (
      <div className="my-2 sm:my-4 joyride-shell-card border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        {/* Editorial Visual Column */}
        <div className="lg:col-span-7 relative min-h-[260px] sm:min-h-[340px] lg:min-h-[580px] bg-slate-900 overflow-hidden flex flex-col justify-end">
          <img
            src="/src/assets/images/driver_hero_pom_1797294605039.jpg"
            alt="JoyRide PNG licensed taxi cab waiting in Port Moresby business district"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-slate-950/15" />
          <div className="relative z-10 p-6 sm:p-9 text-white space-y-3">
            <p className="text-xs font-semibold text-emerald-300">
              JoyRide PNG Â· {t(lang, 'driverApp')}
            </p>
            <h1 className="font-display text-2xl sm:text-3xl lg:text-4xl font-bold tracking-tight leading-[1.12] text-balance max-w-lg">
              Drive on your schedule. Keep {driverSharePct}% of every fare.
            </h1>
            <p className="text-sm text-slate-200 leading-relaxed max-w-md">
              Distance-based fares charged at {formatPGK(perKmRate)}/km â€” taxi owners earn {driverSharePct}% and {100 - driverSharePct}% goes to JoyRide PNG.
            </p>
            <p className="text-xs text-slate-300 pt-1">
              PGK daily payouts Â· MVIL verified fleet Â· Digicel, Vodafone &amp; Telikom PNG
            </p>
          </div>
        </div>

        {/* Registered Driver Sign-In Column */}
        <div className="lg:col-span-5 p-6 sm:p-10 flex flex-col justify-center space-y-5 bg-white dark:bg-slate-900">
          <div className="space-y-1.5">
            <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Driver sign in
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Sign in with the username or PNG mobile number registered by JoyRide PNG Admin.
            </p>
          </div>

          {authError && (
            <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 leading-relaxed">
              {authError}
            </div>
          )}

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Username or PNG phone number
              </label>
              <input
                type="text"
                required
                autoComplete="username"
                value={authForm.identifier}
                onChange={(e) => setAuthForm({ ...authForm, identifier: e.target.value })}
                placeholder="e.g. johntau_cab or +675 7xxx xxxx"
                className="w-full min-h-[44px] px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Password
              </label>
              <input
                type="password"
                required
                minLength={6}
                autoComplete="current-password"
                value={authForm.password}
                onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                placeholder="Enter your driver password"
                className="w-full min-h-[44px] px-3.5 py-2.5 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400"
              />
            </div>

            <button
              type="submit"
              disabled={authBusy}
              className="w-full min-h-[48px] py-3 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors active:scale-[0.99] disabled:opacity-50"
            >
              {authBusy ? 'Signing in...' : 'Sign in to Driver Portal'}
            </button>
          </form>

          <p className="text-xs text-slate-500 dark:text-slate-400 border-t border-slate-100 dark:border-slate-800 pt-4 leading-relaxed">
            Access is restricted to drivers registered by JoyRide PNG Admin. Contact Operations if you need a driver account created or your password reset.
          </p>
        </div>
        <JoyRideAssistant portal="driver" />
      </div>
    );
  }

  const chartData = earningsChart[chartPeriod] || [];
  const maxChartVal = Math.max(10, ...chartData.map((d) => d.amount));

  // =========================================================
  // AUTHENTICATED DRIVER APP
  // =========================================================
  return (
    <div className="joyride-shell-card border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col">
      {/* Workspace Header */}
      <div className="px-4 sm:px-6 py-4 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <img
            src={driver.avatar_url}
            alt={driver.name}
            referrerPolicy="no-referrer"
            className="w-10 h-10 rounded-xl object-cover border border-slate-200 dark:border-slate-700 shrink-0"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{driver.name}</p>
              <span className="text-xs font-semibold text-amber-600 dark:text-amber-400 inline-flex items-center gap-1 shrink-0">
                <Award className="w-3.5 h-3.5" />
                {driver.level}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate tabular-nums">
              {driver.username ? `@${driver.username} Â· ` : ''}
              {driver.vehicle_plate} Â· â˜… {driver.rating.toFixed(2)} Â· {driver.total_trips} trips
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {driver.is_online && (
            <span
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border ${
                driver.is_busy || activeTrip
                  ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                  : 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  driver.is_busy || activeTrip ? 'bg-amber-500 animate-pulse' : 'bg-emerald-500'
                }`}
              />
              {driver.is_busy || activeTrip ? 'Busy Â· On Trip' : 'Available for Business'}
            </span>
          )}
          <button
            type="button"
            onClick={handleToggleOnline}
            disabled={busy || driver.status !== 'approved'}
            title={
              !driver.is_online && gpsPermission !== 'granted'
                ? 'Enable Phone GPS permission first to go Available for Business'
                : undefined
            }
            className={`min-h-[44px] px-3.5 text-xs font-semibold rounded-xl inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-50 ${
              driver.is_online
                ? driver.is_busy || activeTrip
                  ? 'bg-amber-600 text-white hover:bg-amber-700'
                  : 'bg-emerald-600 text-white hover:bg-emerald-700'
                : gpsPermission !== 'granted'
                ? 'bg-amber-50 dark:bg-amber-950/50 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700 hover:bg-amber-100 dark:hover:bg-amber-900/50'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            {!driver.is_online && gpsPermission !== 'granted' ? (
              <MapPinOff className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            ) : (
              <Power className="w-4 h-4" />
            )}
            {driver.is_online
              ? driver.is_busy || activeTrip
                ? 'Busy'
                : 'Available for Business'
              : gpsPermission !== 'granted'
              ? 'Enable GPS to Go Online'
              : 'Go Available'}
          </button>
          <button
            type="button"
            onClick={handleSos}
            title={t(lang, 'sosEmergency')}
            className="min-h-[44px] px-3.5 rounded-xl bg-red-600 text-white hover:bg-red-700 inline-flex items-center gap-1.5 text-xs font-semibold"
          >
            <AlertTriangle className="w-4 h-4" />
            <span className="hidden sm:inline">SOS</span>
          </button>
        </div>
      </div>

      {/* Sub-Navigation */}
      <div className="flex items-center border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-2 sm:px-5 overflow-x-auto no-scrollbar">
        {[
          { id: 'drive' as const, label: 'Drive', icon: Navigation },
          { id: 'wallet' as const, label: 'Earnings', icon: BarChart3 },
          { id: 'leaderboard' as const, label: 'Leaderboard', icon: Trophy },
          { id: 'trips' as const, label: 'Trips', icon: Star },
          { id: 'profile' as const, label: 'Docs', icon: ShieldCheck },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`min-h-[48px] px-4 sm:px-5 text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-2 border-b-2 transition-colors whitespace-nowrap flex-1 sm:flex-none ${
              tab === item.id
                ? 'border-emerald-600 text-emerald-700 dark:text-emerald-400 font-semibold'
                : 'border-transparent text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <item.icon className="w-4 h-4 shrink-0" />
            <span>{item.label}</span>
          </button>
        ))}
      </div>

      {/* Admin Approval Status Gate */}
      {driver.status !== 'approved' && (
        <div className="mx-5 sm:mx-6 mt-4 p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-1">
          <p className="font-semibold flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0" />
            {driver.status === 'pending'
              ? 'Application pending admin verification'
              : `Driver account status: ${driver.status}`}
          </p>
          <p className="leading-relaxed">
            {driver.status === 'pending'
              ? 'Your registration and MVIL license are under review by JoyRide PNG Administration. You will be able to go online and accept rides once approved.'
              : 'Your driver partner access is currently restricted. Contact JoyRide PNG Administration for assistance.'}
          </p>
        </div>
      )}

      {/* Document Expiry Alert Banner */}
      {docAlerts.length > 0 && (
        <div className="mx-5 sm:mx-6 mt-3 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>{docAlerts[0]}</div>
        </div>
      )}

      {/* Low Rating Flag Alert */}
      {driver.flagged_for_review && (
        <div className="mx-5 sm:mx-6 mt-3 p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
          Quality notice: Rating fell below 3.5â˜… â€” account queued for JoyRide Admin quality review.
        </div>
      )}

      {/* Persistent Phone GPS Permission Recovery Banner (non-blocking) */}
      {(gpsPermission === 'denied' || gpsPermission === 'unsupported' || (gpsPermission === 'prompt' && !showGpsModal)) && (
        <div
          className={`mx-5 sm:mx-6 mt-3 p-4 rounded-2xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            gpsPermission === 'denied' || gpsPermission === 'unsupported'
              ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-900 dark:text-red-200'
              : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-900 dark:text-amber-200'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <MapPinOff className="w-4 h-4 shrink-0 mt-0.5 text-red-600 dark:text-red-400" />
            <div className="space-y-1">
              <p className="font-bold">
                {gpsPermission === 'unsupported'
                  ? 'Phone GPS unavailable on this browser'
                  : gpsPermission === 'denied'
                  ? 'Phone GPS permission blocked â€” going online is disabled'
                  : 'Phone GPS access required to go Available for Business'}
              </p>
              <p className="leading-relaxed opacity-90">
                {gpsPermission === 'unsupported'
                  ? 'Open the JoyRide PNG Driver Partner portal on a smartphone with Chrome or Safari to share live phone GPS.'
                  : gpsPermission === 'denied'
                  ? 'To re-enable Location: tap the lock / site-settings icon in your address bar (or phone Settings â†’ Privacy â†’ Location â†’ Browser â†’ Allow), then tap Retry GPS Permission.'
                  : 'JoyRide PNG uses your phoneâ€™s built-in GPS only â€” no vehicle hardware tracker needed. Location is only shared while you are Available for Business.'}
              </p>
            </div>
          </div>
          {gpsPermission !== 'unsupported' && (
            <button
              type="button"
              disabled={gpsRequestBusy}
              onClick={() => requestPhoneGpsPermission(true)}
              className="min-h-[40px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${gpsRequestBusy ? 'animate-spin' : ''}`} />
              {gpsRequestBusy ? 'Checking GPSâ€¦' : 'Retry GPS Permission'}
            </button>
          )}
        </div>
      )}

      {/* Background / Paused GPS / Wake Lock Reliability Warning while Online */}
      {driver.is_online && gpsPermission === 'granted' && (() => {
        const effectiveLastTs = lastGpsSyncAt ?? driver.last_loc_ts ?? null;
        const ageSec = effectiveLastTs ? Math.max(0, Math.round((gpsNowTick - effectiveLastTs) / 1000)) : null;
        const isPaused = isTabHidden || (ageSec !== null && ageSec > 30);
        const showWakeWarn = wakeLockSupported && !wakeLockActive && !isPaused;
        if (!isPaused && !showWakeWarn && !gpsErrorDetail) return null;
        return (
          <div className="mx-5 sm:mx-6 mt-3 p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 text-xs text-amber-950 dark:text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <div className="flex items-start gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <p className="leading-relaxed">
                {isPaused
                  ? ageSec !== null && ageSec > 30
                    ? `GPS signal paused (${ageSec}s since last ping) â€” keep this screen open and check your phone signal so Operations Hub sees your live vehicle movement.`
                    : 'Tab was backgrounded â€” browsers may pause phone GPS updates when the screen locks or switches apps.'
                  : gpsErrorDetail
                  ? gpsErrorDetail
                  : 'Screen Wake Lock is inactive â€” tap Keep Screen Awake so your phone keeps streaming live GPS while on duty.'}
              </p>
            </div>
            {showWakeWarn ? (
              <button
                type="button"
                onClick={() => void acquireWakeLock()}
                className="min-h-[36px] px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold whitespace-nowrap shrink-0"
              >
                Keep Screen Awake
              </button>
            ) : (
              <button
                type="button"
                onClick={handleSyncLiveGps}
                className="min-h-[36px] px-3 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold whitespace-nowrap shrink-0"
              >
                Sync GPS Now
              </button>
            )}
          </div>
        );
      })()}

      {/* Feedback */}
      {(errorMessage || statusMessage) && (
        <div className="px-5 sm:px-6 pt-4 space-y-2">
          {errorMessage && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
              <span>{errorMessage}</span>
              <button type="button" onClick={() => setErrorMessage(null)} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
          {statusMessage && (
            <div className="p-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-800 dark:text-emerald-300 flex items-center justify-between gap-2">
              <span>{statusMessage}</span>
              <button type="button" onClick={() => setStatusMessage(null)} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* TAB 1: DRIVE */}
      {tab === 'drive' && (
        <div className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Left Map & GPS Column */}
          <div className="lg:col-span-7 space-y-3">
            {/* Heatmap + Preferences Strip */}
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <button
                type="button"
                onClick={() => setShowHeatmap((v) => !v)}
                className={`min-h-[38px] px-3 py-1.5 rounded-xl font-semibold inline-flex items-center gap-1.5 border transition-colors ${
                  showHeatmap
                    ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                }`}
              >
                <Flame className="w-3.5 h-3.5" />
                {t(lang, 'heatmap')}
              </button>

              <label className="inline-flex items-center gap-2 font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={driver.auto_accept}
                  onChange={(e) => handleUpdatePreferences({ auto_accept: e.target.checked })}
                  className="accent-emerald-600 rounded"
                />
                {t(lang, 'autoAccept')}
              </label>

              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                <Sliders className="w-3.5 h-3.5" />
                Max {driver.max_distance_km} km
                <input
                  type="range"
                  min={5}
                  max={50}
                  step={5}
                  value={driver.max_distance_km}
                  onChange={(e) => handleUpdatePreferences({ max_distance_km: Number(e.target.value) })}
                  className="w-20 accent-emerald-600"
                />
              </label>
            </div>

            <PortMoresbyMap
              drivers={[driver]}
              showOfflineDrivers
              heatmapZones={heatmapZones}
              showHeatmap={showHeatmap}
              pickup={
                activeTrip
                  ? { lat: activeTrip.pickup_lat, lng: activeTrip.pickup_lng, label: activeTrip.pickup_address }
                  : null
              }
              dropoff={
                activeTrip
                  ? { lat: activeTrip.dropoff_lat, lng: activeTrip.dropoff_lng, label: activeTrip.dropoff_address }
                  : null
              }
              highlightedDriverId={driver.id}
              heightClass={compact ? 'h-48' : 'h-64 sm:h-80 lg:h-[460px]'}
            />

            {/* Phone-Only Live GPS Status & Manual Sync */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2">
              <div className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-xs flex items-center justify-between gap-2 min-w-0">
                <span className="inline-flex items-center gap-2 min-w-0">
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                      !driver.is_online
                        ? 'bg-slate-400'
                        : gpsPermission !== 'granted'
                        ? 'bg-red-500'
                        : (lastGpsSyncAt ?? driver.last_loc_ts) &&
                          gpsNowTick - (lastGpsSyncAt ?? driver.last_loc_ts ?? 0) > 30_000
                        ? 'bg-orange-500 animate-pulse'
                        : 'bg-emerald-500 animate-pulse'
                    }`}
                  />
                  <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {!driver.is_online
                      ? 'Phone GPS off (Offline)'
                      : gpsPermission !== 'granted'
                      ? 'Phone GPS blocked'
                      : (() => {
                          const ts = lastGpsSyncAt ?? driver.last_loc_ts ?? null;
                          if (!ts) return 'Phone GPS active â€” awaiting first fixâ€¦';
                          const sec = Math.max(0, Math.round((gpsNowTick - ts) / 1000));
                          if (sec > 30) return `GPS signal paused (${sec}s ago)`;
                          return `Phone GPS live Â· ${sec}s ago${gpsAccuracyM ? ` Â· Â±${gpsAccuracyM}m` : ''}`;
                        })()}
                  </span>
                </span>
                {driver.is_online && wakeLockActive && (
                  <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-400 shrink-0">
                    Screen Awake
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={busy || gpsRequestBusy}
                onClick={handleSyncLiveGps}
                className="min-h-[44px] py-2.5 px-4 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200/80 dark:hover:bg-slate-700 rounded-xl inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Navigation className="w-4 h-4 text-emerald-600" />
                {gpsPermission !== 'granted' ? 'Enable phone GPS' : 'Sync phone GPS'}
              </button>
            </div>
          </div>

          {/* Right Dispatch & Trip Column */}
          <div className="lg:col-span-5 space-y-4">
            {/* Compact Earnings Summary Strip */}
            <div className="grid grid-cols-2 gap-3">
              <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
                <p className="text-xs text-slate-500 dark:text-slate-400">Today&apos;s earnings</p>
                <p className="font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400 tabular-nums mt-0.5">
                  {formatPGK(driver.today_earnings)}
                </p>
              </div>
              <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50">
                <p className="text-xs text-slate-500 dark:text-slate-400">Wallet balance</p>
                <p className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
                  {formatPGK(driver.wallet_balance)}
                </p>
              </div>
            </div>

            {/* ACTIVE TRIP WORKFLOW */}
            {activeTrip ? (
              <div className="p-4 sm:p-5 rounded-2xl border border-emerald-500/70 bg-emerald-50/40 dark:bg-emerald-950/20 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                      {TRIP_STATUS_LABELS[activeTrip.status]}
                      {activeTrip.service_mode === 'charter'
                        ? ` Â· Charter (${activeTrip.charter_hours || 2}h)`
                        : ''}
                    </span>
                    <p className="text-sm font-bold text-slate-900 dark:text-white mt-1.5">
                      {activeTrip.rider_name} Â· {activeTrip.rider_phone}
                    </p>
                    <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                      {activeTrip.pickup_address} â†’ {activeTrip.dropoff_address}
                    </p>
                    {activeTrip.charter_stops && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        Stops: {activeTrip.charter_stops}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-mono text-lg font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                      +{formatPGK(activeTrip.driver_earning)}
                    </p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                      Owners {100 - Math.round(activeTrip.commission_pct_applied ?? 20)}%: {formatPGK(activeTrip.driver_earning)}
                    </p>
                    <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                      Company {Math.round(activeTrip.commission_pct_applied ?? 20)}%: {formatPGK(activeTrip.admin_commission)} Â· Fare {formatPGK(activeTrip.fare)}
                    </p>
                  </div>
                </div>

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setStatusMessage(`Masked voice relay calling passenger ${activeTrip.rider_phone}.`)
                    }
                    className="flex-1 min-h-[44px] py-2 text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl inline-flex items-center justify-center gap-1.5"
                  >
                    <Phone className="w-3.5 h-3.5 text-emerald-600" />
                    Masked call
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowChat((v) => !v)}
                    className="flex-1 min-h-[44px] py-2 text-xs font-semibold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl inline-flex items-center justify-center gap-1.5"
                  >
                    <MessageSquare className="w-3.5 h-3.5 text-emerald-600" />
                    Chat ({messages.length})
                  </button>
                </div>

                {showChat && (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 p-3 space-y-2">
                    <div className="max-h-32 overflow-y-auto space-y-1.5 text-xs">
                      {messages.map((m) => (
                        <div
                          key={m.id}
                          className={`p-2 rounded-xl max-w-[85%] ${
                            m.sender_role === 'driver'
                              ? 'ml-auto bg-emerald-600 text-white'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          <p>{m.text}</p>
                        </div>
                      ))}
                    </div>
                    <form onSubmit={handleSendChat} className="flex gap-2">
                      <input
                        type="text"
                        value={chatText}
                        onChange={(e) => setChatText(e.target.value)}
                        placeholder="Message passenger..."
                        className="flex-1 min-h-[42px] px-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                      <button type="submit" className="min-h-[42px] px-3.5 bg-emerald-600 text-white rounded-xl">
                        <Send className="w-4 h-4" />
                      </button>
                    </form>
                  </div>
                )}

                {/* Status Action Buttons */}
                {activeTrip.status === 'accepted' && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleTripAction(activeTrip.id, 'arrived')}
                    className="w-full min-h-[48px] py-3 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
                  >
                    Mark arrived at pickup
                  </button>
                )}

                {/* 4-Digit Rider PIN Verification before starting trip */}
                {activeTrip.status === 'arrived' && (
                  <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 space-y-2.5">
                    <label className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                      <KeyRound className="w-3.5 h-3.5 text-amber-600" />
                      {t(lang, 'enterPinPrompt')}
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        maxLength={4}
                        value={pinInput}
                        onChange={(e) => setPinInput((e.target.value ?? '').replace(/\D/g, ''))}
                        placeholder="PIN"
                        className="w-28 min-h-[44px] px-3 py-2 text-center font-mono text-base font-bold tracking-widest rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                      />
                      <button
                        type="button"
                        disabled={busy || pinInput.length !== 4}
                        onClick={() => handleTripAction(activeTrip.id, 'start', { pin: pinInput })}
                        className="flex-1 min-h-[44px] py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl disabled:opacity-50"
                      >
                        Verify PIN &amp; start trip
                      </button>
                    </div>
                  </div>
                )}

                {activeTrip.status === 'started' && (
                  <div className="space-y-3">
                    <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 space-y-1.5">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          Live Trip Meter (Calculating from Pickup)
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                          {formatPGK(activeTrip.live_meter_fare ?? 0)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        Driven {(activeTrip.actual_distance_km ?? 0).toFixed(2)} km Â·{' '}
                        {activeTrip.actual_duration_min ?? 0} min elapsed Â· Route quote {formatPGK(activeTrip.fare)}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleTripAction(activeTrip.id, 'complete')}
                      className="w-full min-h-[48px] py-3 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
                    >
                      Complete trip at drop-off &amp; credit {formatPGK(activeTrip.driver_earning)}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {awaitingPaymentTrip && (
                  <div className="p-4 rounded-2xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/60 dark:bg-emerald-950/25 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-emerald-800 dark:text-emerald-300">
                        Drop-off Complete Â· You are Available
                      </span>
                      <button
                        type="button"
                        onClick={() => setReceiptTrip(awaitingPaymentTrip)}
                        className="text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                      >
                        <Receipt className="w-3.5 h-3.5" />
                        View Receipt
                      </button>
                    </div>
                    <div className="text-xs text-slate-600 dark:text-slate-300 space-y-0.5 tabular-nums">
                      <p>
                        {awaitingPaymentTrip.rider_name} Â· {awaitingPaymentTrip.dropoff_address.split(',')[0]} Â·{' '}
                        <span className="font-mono font-bold">{formatPGK(awaitingPaymentTrip.fare)}</span>
                      </p>
                      <p className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                        Owners {100 - Math.round(awaitingPaymentTrip.commission_pct_applied ?? 20)}%:{' '}
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                          {formatPGK(awaitingPaymentTrip.driver_earning)}
                        </span>{' '}
                        Â· Company {Math.round(awaitingPaymentTrip.commission_pct_applied ?? 20)}%:{' '}
                        <span className="font-semibold">{formatPGK(awaitingPaymentTrip.admin_commission)}</span>
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleTripAction(awaitingPaymentTrip.id, 'pay', { method: 'cash' })}
                      className="w-full min-h-[42px] py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
                    >
                      Confirm cash collected ({formatPGK(awaitingPaymentTrip.fare)})
                    </button>
                  </div>
                )}

                {pendingTrips.length > 0 ? (
                  /* INCOMING REQUEST QUEUE */
                  <div className="space-y-3">
                    {pendingTrips.map((tr) => {
                      const isDirectOffer = tr.offered_driver_id === driver.id;
                      return (
                        <div
                          key={tr.id}
                          className="p-4 rounded-lg border border-amber-400 bg-amber-50/70 dark:bg-amber-950/30 space-y-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-amber-900 dark:text-amber-300 tabular-nums">
                              {isDirectOffer ? 'Direct Dispatch Offer Â· ' : 'Incoming '}
                              {getCabCategoryLabel(tr.vehicle_class)}
                              {tr.service_mode === 'charter' ? ` (${tr.charter_hours || 2}h Charter)` : ''} Â· {countdown}s
                            </span>
                            <span className="font-mono text-base font-bold text-emerald-700 dark:text-emerald-400 tabular-nums">
                              +{formatPGK(tr.driver_earning)}
                            </span>
                          </div>
                          <p className="text-sm font-semibold text-slate-900 dark:text-white">
                            {tr.pickup_address} â†’ {tr.dropoff_address}
                          </p>
                          {tr.charter_stops && (
                            <p className="text-[11px] text-slate-600 dark:text-slate-300">
                              Charter stops: {tr.charter_stops}
                            </p>
                          )}
                          <p className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                            Rider: {tr.rider_name} Â· {tr.distance_km} km Â· ~{tr.duration_min} min Â· Total {formatPGK(tr.fare)}
                          </p>
                          <p className="text-[11px] font-mono text-slate-700 dark:text-slate-300 tabular-nums">
                            Owners {100 - Math.round(tr.commission_pct_applied ?? 20)}%:{' '}
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              {formatPGK(tr.driver_earning)}
                            </span>{' '}
                            Â· Company {Math.round(tr.commission_pct_applied ?? 20)}%:{' '}
                            <span className="font-semibold">{formatPGK(tr.admin_commission)}</span>
                          </p>
                          <div className="h-1.5 w-full bg-amber-200 dark:bg-amber-900 rounded-sm overflow-hidden">
                            <div
                              className="h-full bg-amber-600 transition-all duration-1000"
                              style={{ width: `${(countdown / 30) * 100}%` }}
                            />
                          </div>
                          <div className="grid grid-cols-3 gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleTripAction(tr.id, 'decline')}
                              className="col-span-1 min-h-[44px] py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-md"
                            >
                              Decline
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleTripAction(tr.id, 'accept')}
                              className="col-span-2 min-h-[44px] py-2.5 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md"
                            >
                              Accept ride ({formatPGK(tr.driver_earning)} net)
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="p-6 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center space-y-2">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white">
                      {driver.is_online
                        ? 'Available for Business â€” Live on Admin Map'
                        : 'You are currently offline'}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                      {driver.is_online
                        ? `Your vehicle movement is streaming live within ${driver.max_distance_km} km of your Port Moresby GPS.`
                        : 'Tap Go Available in the top bar when you are ready to appear on the Admin map and receive ride requests.'}
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: EARNINGS CHART, INCENTIVES & WALLET */}
      {tab === 'wallet' && (
        <div className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="p-5 rounded-2xl bg-slate-900 text-white">
                <p className="text-xs text-slate-400">Driver wallet (net fares &amp; bonuses)</p>
                <p className="font-mono text-2xl sm:text-3xl font-bold tabular-nums mt-1">
                  {formatPGK(driver.wallet_balance)}
                </p>
              </div>
              <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800">
                <p className="text-xs text-slate-500 dark:text-slate-400">Today&apos;s earnings</p>
                <p className="font-mono text-2xl sm:text-3xl font-bold text-emerald-600 tabular-nums mt-1">
                  {formatPGK(driver.today_earnings)}
                </p>
              </div>
            </div>

            {/* Daily / Weekly / Monthly Earnings Chart */}
            <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">PGK earnings breakdown</p>
                <div className="flex gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
                  {(['daily', 'weekly', 'monthly'] as const).map((period) => (
                    <button
                      key={period}
                      type="button"
                      onClick={() => setChartPeriod(period)}
                      className={`px-3 py-1 text-xs font-semibold rounded-lg capitalize ${
                        chartPeriod === period
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-500'
                      }`}
                    >
                      {period}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-end justify-between gap-2 h-36 pt-2">
                {chartData.map((pt) => {
                  const pct = Math.max(8, Math.round((pt.amount / maxChartVal) * 100));
                  return (
                    <div key={pt.label} className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end">
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        K{Math.round(pt.amount)}
                      </span>
                      <div
                        className="w-full max-w-[32px] bg-emerald-600 dark:bg-emerald-500 rounded-t-lg transition-all"
                        style={{ height: `${pct}%` }}
                      />
                      <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">{pt.label}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Week Total Revenue Generation & Daily Records (80% Owners / 20% Company) */}
            {revenueReport && (() => {
              const cw = revenueReport.current_week;
              const ownerPct = revenueReport.owner_pct;
              const companyPct = revenueReport.company_pct;
              return (
                <div className="space-y-4">
                  <div className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-slate-900 dark:text-white">
                          Week total revenue generation
                        </p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                          {cw.week_start} to {cw.week_end} Â· {cw.trips_count} ride{cw.trips_count === 1 ? '' : 's'} Â· {ownerPct}% owners / {companyPct}% company
                        </p>
                      </div>
                      <span className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatPGK(cw.gross_fare)}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs tabular-nums">
                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                        <p className="text-[11px] text-slate-500">Gross Fare</p>
                        <p className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">{formatPGK(cw.gross_fare)}</p>
                      </div>
                      <div className="p-3 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900">
                        <p className="text-[11px] text-emerald-700 dark:text-emerald-400">Owners ({ownerPct}%)</p>
                        <p className="font-mono font-bold text-emerald-700 dark:text-emerald-400 mt-0.5">{formatPGK(cw.owner_share)}</p>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                        <p className="text-[11px] text-slate-500">Company ({companyPct}%)</p>
                        <p className="font-mono font-bold text-slate-700 dark:text-slate-200 mt-0.5">{formatPGK(cw.company_share)}</p>
                      </div>
                      <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/80 dark:border-slate-800">
                        <p className="text-[11px] text-slate-500">Tips (100%)</p>
                        <p className="font-mono font-bold text-slate-900 dark:text-white mt-0.5">{formatPGK(cw.tips)}</p>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
                    <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white">Daily records (per day)</p>
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">Port Moresby (UTC+10)</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left tabular-nums">
                        <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                          <tr>
                            <th className="py-2.5 px-3 font-semibold">Day</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Rides</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Gross</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Owners ({ownerPct}%)</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Company ({companyPct}%)</th>
                            <th className="py-2.5 px-3 font-semibold text-right">Tips</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                          {revenueReport.daily_records.map((day) => (
                            <tr key={day.date} className={day.day_label === 'Today' ? 'bg-emerald-50/40 dark:bg-emerald-950/20' : ''}>
                              <td className="py-2.5 px-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                                {day.full_label}
                                {day.day_label === 'Today' && (
                                  <span className="ml-1.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-400 uppercase">Today</span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono text-slate-600 dark:text-slate-300">{day.trips_count}</td>
                              <td className="py-2.5 px-3 text-right font-mono text-slate-900 dark:text-white">{formatPGK(day.gross_fare)}</td>
                              <td className="py-2.5 px-3 text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400">{formatPGK(day.owner_share)}</td>
                              <td className="py-2.5 px-3 text-right font-mono text-slate-600 dark:text-slate-300">{formatPGK(day.company_share)}</td>
                              <td className="py-2.5 px-3 text-right font-mono text-slate-500">{formatPGK(day.tips)}</td>
                            </tr>
                          ))}
                        </tbody>
                        <tfoot className="bg-slate-50 dark:bg-slate-950/60 border-t-2 border-slate-200 dark:border-slate-700 font-bold">
                          <tr>
                            <td className="py-2.5 px-3 text-slate-900 dark:text-white">Week Total</td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-900 dark:text-white">{cw.trips_count}</td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-900 dark:text-white">{formatPGK(cw.gross_fare)}</td>
                            <td className="py-2.5 px-3 text-right font-mono text-emerald-700 dark:text-emerald-400">{formatPGK(cw.owner_share)}</td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-200">{formatPGK(cw.company_share)}</td>
                            <td className="py-2.5 px-3 text-right font-mono text-slate-700 dark:text-slate-200">{formatPGK(cw.tips)}</td>
                          </tr>
                        </tfoot>
                      </table>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
                    <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                      <p className="text-sm font-semibold text-slate-900 dark:text-white">Weekly revenue history (last 4 weeks)</p>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left tabular-nums">
                        <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
                          <tr>
                            <th className="py-2 px-3 font-semibold">Week</th>
                            <th className="py-2 px-3 font-semibold text-right">Rides</th>
                            <th className="py-2 px-3 font-semibold text-right">Gross</th>
                            <th className="py-2 px-3 font-semibold text-right">Owners ({ownerPct}%)</th>
                            <th className="py-2 px-3 font-semibold text-right">Company ({companyPct}%)</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                          {revenueReport.weekly_records.map((wk) => (
                            <tr key={wk.week_start} className={wk.label === 'This Week' ? 'bg-emerald-50/40 dark:bg-emerald-950/20 font-medium' : ''}>
                              <td className="py-2 px-3 text-slate-900 dark:text-white whitespace-nowrap">
                                {wk.label}
                                <span className="block text-[10px] text-slate-500 font-normal">
                                  {wk.week_start} â€“ {wk.week_end}
                                </span>
                              </td>
                              <td className="py-2 px-3 text-right font-mono">{wk.trips_count}</td>
                              <td className="py-2 px-3 text-right font-mono">{formatPGK(wk.gross_fare)}</td>
                              <td className="py-2 px-3 text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400">{formatPGK(wk.owner_share)}</td>
                              <td className="py-2 px-3 text-right font-mono text-slate-600 dark:text-slate-300">{formatPGK(wk.company_share)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Active Incentives / Quests */}
            {incentives.length > 0 && (
              <div className="space-y-2.5">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">Active Port Moresby bonuses</p>
                {incentives.map((inc) => {
                  const progress = Math.min(inc.target_trips, driver.total_trips % (inc.target_trips + 1));
                  return (
                    <div
                      key={inc.id}
                      className="p-4 rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 text-xs space-y-2"
                    >
                      <div className="flex justify-between font-semibold">
                        <span className="text-slate-900 dark:text-white">{inc.title}</span>
                        <span className="font-mono text-emerald-700 dark:text-emerald-400 tabular-nums">
                          +{formatPGK(inc.bonus_pgk)}
                        </span>
                      </div>
                      <div className="h-1.5 bg-slate-200 dark:bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-emerald-600"
                          style={{ width: `${Math.round((progress / inc.target_trips) * 100)}%` }}
                        />
                      </div>
                      <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        {progress}/{inc.target_trips} trips Â· Min rating {inc.min_rating}â˜…
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="lg:col-span-5 space-y-4">
            {/* Payout Form */}
            <form onSubmit={handleRequestPayout} className="p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Request wallet payout</p>
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="number"
                  min={10}
                  step="5"
                  value={payoutAmount}
                  onChange={(e) => setPayoutAmount(e.target.value)}
                  className="min-h-[44px] px-3.5 py-2 text-sm font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  placeholder="PGK"
                />
                <select
                  value={payoutMethod}
                  onChange={(e) => setPayoutMethod(e.target.value as PayoutRecord['method'])}
                  className="min-h-[44px] px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="KunduPei Mobile Money">KunduPei Mobile Money</option>
                  <option value="BSP Bank Transfer">BSP Bank Transfer</option>
                  <option value="CellMoni Wallet">CellMoni Wallet</option>
                </select>
              </div>
              <input
                type="text"
                value={payoutRef}
                onChange={(e) => setPayoutRef(e.target.value)}
                placeholder="Account / Mobile Money number (optional)"
                className="w-full min-h-[44px] px-3.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <button
                type="submit"
                disabled={busy}
                className="w-full min-h-[44px] py-2.5 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl inline-flex items-center justify-center gap-2"
              >
                <Wallet className="w-4 h-4" />
                Request {formatPGK(Number(payoutAmount || 0))} payout
              </button>
            </form>

            {/* Payout & Transaction History */}
            {payouts.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">Payout requests</p>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                  {payouts.slice(0, 5).map((p) => (
                    <div
                      key={p.id}
                      className="p-3.5 text-xs flex items-center justify-between bg-white dark:bg-slate-900"
                    >
                      <div>
                        <p className="font-semibold text-slate-900 dark:text-white">{p.method}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{new Date(p.created_at).toLocaleDateString()}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono font-bold tabular-nums">{formatPGK(p.amount)}</p>
                        <p className="text-xs capitalize font-semibold text-emerald-600">{p.status}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {transactions.length > 0 && (
              <div className="space-y-2">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">Wallet activity</p>
                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                  {transactions.slice(0, 5).map((tx) => (
                    <div
                      key={tx.id}
                      className="p-3.5 text-xs flex justify-between gap-3 bg-white dark:bg-slate-900"
                    >
                      <span className="truncate text-slate-700 dark:text-slate-300">{tx.description}</span>
                      <span
                        className={`font-mono font-bold tabular-nums shrink-0 ${
                          tx.amount >= 0 ? 'text-emerald-600' : 'text-slate-500'
                        }`}
                      >
                        {tx.amount >= 0 ? '+' : ''}
                        {formatPGK(tx.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2B: MONTHLY TAXI PARTNER LEADERBOARD & BONUS MILESTONES */}
      {tab === 'leaderboard' && (
        <div className="p-5 sm:p-6">
          <MonthlyLeaderboardPanel
            mode="driver"
            leaderboard={leaderboard}
            selectedMonth={leaderboardMonth}
            onMonthChange={setLeaderboardMonth}
            busy={busy}
            onClaimMilestone={handleClaimMilestone}
          />
        </div>
      )}

      {/* TAB 3: TRIPS & RATINGS */}
      {tab === 'trips' && (
        <div className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start text-xs">
          <div className="lg:col-span-7 space-y-3">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">Completed rides ({history.length})</p>
            {history.length === 0 ? (
              <div className="p-8 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-slate-500">
                No completed rides yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden max-h-[540px] overflow-y-auto">
                {history.slice(0, 25).map((tr) => {
                  const companyPct = Math.round(
                    typeof tr.commission_pct_applied === 'number' ? tr.commission_pct_applied : 20
                  );
                  const ownerPct = 100 - companyPct;
                  const tip = tr.tip_amount || 0;
                  return (
                    <div key={tr.id} className="p-4 flex items-start justify-between gap-3 bg-white dark:bg-slate-900">
                      <div className="min-w-0 space-y-0.5">
                        <p className="font-semibold text-slate-900 dark:text-white truncate">
                          {tr.pickup_address.split(',')[0]} â†’ {tr.dropoff_address.split(',')[0]}
                        </p>
                        <p className="text-xs text-slate-500">
                          {tr.rider_name} Â· {tr.distance_km} km Â· {TRIP_STATUS_LABELS[tr.status]} Â· Fare{' '}
                          <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                            {formatPGK(tr.fare)}
                          </span>
                        </p>
                        {['completed', 'paid'].includes(tr.status) && (
                          <p className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
                            Owners {ownerPct}%:{' '}
                            <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                              {formatPGK(tr.driver_earning)}
                            </span>{' '}
                            Â· Company {companyPct}%:{' '}
                            <span className="font-semibold text-slate-700 dark:text-slate-200">
                              {formatPGK(tr.admin_commission)}
                            </span>
                            {tip > 0 ? ` Â· Tip +${formatPGK(tip)}` : ''}
                          </p>
                        )}
                      </div>
                      <div className="flex flex-col items-end gap-1.5 shrink-0">
                        <span className="font-mono font-bold text-emerald-600 tabular-nums">
                          +{formatPGK(tr.driver_earning + tip)}
                        </span>
                        {['completed', 'paid'].includes(tr.status) && (
                          <button
                            type="button"
                            onClick={() => setReceiptTrip(tr)}
                            className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 hover:underline inline-flex items-center gap-1"
                          >
                            <Receipt className="w-3.5 h-3.5" />
                            Receipt
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          <div className="lg:col-span-5 space-y-3">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">Passenger reviews</p>
            {ratings.length === 0 ? (
              <div className="p-8 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-slate-500">
                No passenger reviews yet.
              </div>
            ) : (
              ratings.slice(0, 6).map((r) => (
                <div key={r.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                  <div className="flex justify-between font-semibold">
                    <span className="text-slate-900 dark:text-white">{r.from_user_name}</span>
                    <span className="text-amber-500">{'â˜…'.repeat(r.stars)}</span>
                  </div>
                  {r.comment && <p className="text-slate-600 dark:text-slate-400 leading-relaxed">{r.comment}</p>}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 4: PROFILE, PHOTO VERIFICATION & DOCS */}
      {tab === 'profile' && (
        <div className="p-5 sm:p-6 space-y-4 max-w-2xl text-xs">
          <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            {driver.username && (
              <div className="px-4 py-3.5 flex justify-between gap-4">
                <span className="text-slate-500 dark:text-slate-400">Driver username</span>
                <span className="font-mono font-semibold text-slate-900 dark:text-white">@{driver.username}</span>
              </div>
            )}
            <div className="px-4 py-3.5 flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Driver tier</span>
              <span className="font-semibold text-amber-600">{driver.level} Partner</span>
            </div>
            <div className="px-4 py-3.5 flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Vehicle</span>
              <span className="font-semibold text-slate-900 dark:text-white">
                {driver.vehicle_type} ({driver.vehicle_plate})
              </span>
            </div>
            <div className="px-4 py-3.5 flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">MVIL license expiry</span>
              <span className="font-mono text-slate-900 dark:text-white">{driver.license_expiry || 'Valid'}</span>
            </div>
            <div className="px-4 py-3.5 flex justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Insurance / rego expiry</span>
              <span className="font-mono text-slate-900 dark:text-white">{driver.insurance_expiry || 'Valid'}</span>
            </div>
            <div className="px-4 py-3.5 flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400">Driver photo verification</span>
              <button
                type="button"
                onClick={() => handleUpdatePreferences({ photo_verified: !driver.photo_verified })}
                className={`min-h-[36px] px-3 py-1.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 ${
                  driver.photo_verified
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                }`}
              >
                {driver.photo_verified ? <CheckCircle2 className="w-3.5 h-3.5" /> : <UserCheck className="w-3.5 h-3.5" />}
                {driver.photo_verified ? 'Photo verified' : 'Verify selfie'}
              </button>
            </div>
          </div>

          {onThemePreferenceChange && (
            <ThemePicker
              portal="driver"
              preference={themePreference}
              activeTheme={activeTheme}
              onChange={onThemePreferenceChange}
              variant="panel"
            />
          )}

          <button
            type="button"
            onClick={handleLogoutAll}
            className="min-h-[44px] px-5 py-2.5 text-xs font-semibold text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl inline-flex items-center justify-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            {t(lang, 'logoutAll')}
          </button>
        </div>
      )}
      {receiptTrip && (
        <ReceiptModal
          trip={receiptTrip}
          portal="driver"
          onClose={() => setReceiptTrip(null)}
        />
      )}

      {/* First-Launch Phone GPS Permission Modal */}
      {showGpsModal && gpsPermission !== 'granted' && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="driver-gps-modal-title"
          className="fixed inset-0 z-[1000] bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl p-6 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 flex items-center justify-center shrink-0">
                  <LocateFixed className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                </div>
                <div>
                  <h2
                    id="driver-gps-modal-title"
                    className="text-base font-bold text-slate-900 dark:text-white leading-tight"
                  >
                    Allow Phone GPS Location
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Phone-only tracking Â· No hardware GPS required
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close GPS dialog"
                onClick={() => setShowGpsModal(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              <p>
                JoyRide PNG requires your phone&apos;s built-in GPS location to receive nearby and queued trip dispatches and display your vehicle movement live on the Operations Hub map.
              </p>
              <ul className="space-y-1.5 text-xs text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
                <li>â€¢ Location streaming stays <strong className="text-slate-900 dark:text-white">OFF</strong> while you are offline or signed out.</li>
                <li>â€¢ Live tracking starts <strong className="text-slate-900 dark:text-white">only</strong> when you toggle <em>Available for Business</em>.</li>
                <li>â€¢ Keep this screen open while online â€” Screen Wake Lock activates automatically when supported.</li>
              </ul>
            </div>

            {(gpsPermission === 'denied' || gpsErrorDetail) && (
              <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 leading-relaxed">
                {gpsErrorDetail ||
                  'Location access is currently blocked in your browser or phone settings. Tap the lock/site-settings icon â†’ Location â†’ Allow, then tap Retry GPS Permission.'}
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setShowGpsModal(false)}
                className="min-h-[44px] px-4 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                Not now
              </button>
              <button
                type="button"
                disabled={gpsRequestBusy || gpsPermission === 'unsupported'}
                onClick={() => requestPhoneGpsPermission(true)}
                className="min-h-[44px] px-5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <LocateFixed className="w-4 h-4" />
                {gpsRequestBusy
                  ? 'Requesting GPSâ€¦'
                  : gpsPermission === 'denied'
                  ? 'Retry GPS Permission'
                  : 'Allow Phone GPS'}
              </button>
            </div>
          </div>
        </div>
      )}
      <JoyRideAssistant
        portal="driver"
        token={token}
        userId={driver.user_id}
        userName={driver.name}
        activeTripId={activeTrip?.id || null}
      />
    </div>
  );
}
