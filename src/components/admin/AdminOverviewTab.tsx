import { ArrowUpRight, CalendarClock, Car, Check, Copy, FlaskConical, Navigation, Radio, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { PortMoresbyMap } from '../PortMoresbyMap';
import {
  createDemoActiveTrips,
  createDemoDrivers,
  DEMO_ACTIVE_TRIP_COUNT,
  getPortMoresbyTrafficStatus,
  snapDemoRoutesWithOsrm,
  stepDemoDriversByDelta,
  toDriverRecord,
  type DemoDriver,
} from '../../lib/demoDrivers';
import {
  formatPGK,
  type AdminStats,
  type DriverRecord,
  type PricingSettings,
  type SosAlertRecord,
  type TripRecord,
} from '../../shared/types';

interface AdminOverviewTabProps {
  stats: AdminStats;
  drivers: DriverRecord[];
  activeTrips: TripRecord[];
  allTrips?: TripRecord[];
  pricing: PricingSettings | null;
  sosAlerts: SosAlertRecord[];
  showHeatmap: boolean;
  onToggleHeatmap: () => void;
  onOpenDispatch?: () => void;
}

export function AdminOverviewTab({
  stats,
  drivers,
  activeTrips,
  allTrips = [],
  pricing,
  sosAlerts,
  showHeatmap,
  onToggleHeatmap,
  onOpenDispatch,
}: AdminOverviewTabProps) {
  const [copiedPortal, setCopiedPortal] = useState<'rider' | 'driver' | 'admin' | null>(null);
  const [trackedDriverId, setTrackedDriverId] = useState<string | null>(null);
  const [mapFocus, setMapFocus] = useState<{ lat: number; lng: number; zoom?: number; seq?: number } | null>(null);

  const allowDemoMode = !import.meta.env.PROD || import.meta.env.VITE_ALLOW_DEMO_MODE === 'true';
  const [dispatchMode, setDispatchMode] = useState<'live' | 'demo'>('live');
  const [demoDrivers, setDemoDrivers] = useState<DemoDriver[]>([]);

  useEffect(() => {
    if (!allowDemoMode || dispatchMode !== 'demo') {
      setDemoDrivers([]);
      return;
    }
    setDemoDrivers((prev) => (prev.length > 0 ? prev : createDemoDrivers()));
    void snapDemoRoutesWithOsrm();
    const timer = window.setInterval(() => {
      setDemoDrivers((prev) => stepDemoDriversByDelta(prev, 1.0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [dispatchMode]);

  const trafficStatus = useMemo(
    () => (dispatchMode === 'demo' ? getPortMoresbyTrafficStatus(demoDrivers[0]?.last_loc_ts) : null),
    [dispatchMode, demoDrivers]
  );

  const realOnlineDrivers = useMemo(
    () => drivers.filter((d) => d.status === 'approved' && d.is_online),
    [drivers]
  );
  const realStaleCount = useMemo(
    () => stats.stale_drivers ?? realOnlineDrivers.filter((d) => Boolean(d.gps_stale)).length,
    [stats.stale_drivers, realOnlineDrivers]
  );
  const realAvailableCount = useMemo(
    () =>
      stats.available_drivers ??
      realOnlineDrivers.filter((d) => !d.is_busy && !d.gps_stale).length,
    [stats.available_drivers, realOnlineDrivers]
  );
  const realBusyCount = useMemo(
    () => stats.busy_drivers ?? realOnlineDrivers.filter((d) => d.is_busy).length,
    [stats.busy_drivers, realOnlineDrivers]
  );

  const isDemoMode = allowDemoMode && dispatchMode === 'demo';
  const displayDrivers = useMemo(
    () => (isDemoMode ? demoDrivers.map(toDriverRecord) : realOnlineDrivers),
    [isDemoMode, demoDrivers, realOnlineDrivers]
  );
  const displayActiveTrips = useMemo(
    () => (isDemoMode ? createDemoActiveTrips(demoDrivers) : activeTrips),
    [isDemoMode, activeTrips, demoDrivers]
  );
  const displayOnlineCount = isDemoMode ? demoDrivers.length : (stats.active_drivers ?? realOnlineDrivers.length);
  const displayActiveTripCount = isDemoMode ? DEMO_ACTIVE_TRIP_COUNT : stats.active_trips;
  const displayTotalDrivers = isDemoMode ? demoDrivers.length : stats.total_drivers;
  const displayAvailableCount = isDemoMode
    ? displayDrivers.filter((d) => d.is_online && !d.is_busy).length
    : realAvailableCount;
  const displayBusyCount = isDemoMode
    ? displayDrivers.filter((d) => d.is_online && d.is_busy).length
    : realBusyCount;
  const displayStaleCount = isDemoMode ? 0 : realStaleCount;

  const charterCount = allTrips.filter((tr) => tr.service_mode === 'charter').length;
  const instantCount = allTrips.filter((tr) => !tr.service_mode || tr.service_mode === 'instant').length;
  const commissionPct = pricing?.commission_pct ?? 20;
  const driverSharePct = 100 - commissionPct;

  const handleSelectActiveTrip = (trip: TripRecord, driverLat?: number, driverLng?: number) => {
    setTrackedDriverId(trip.driver_id || null);
    const targetLat = typeof driverLat === 'number' ? driverLat : trip.pickup_lat;
    const targetLng = typeof driverLng === 'number' ? driverLng : trip.pickup_lng;
    setMapFocus({ lat: targetLat, lng: targetLng, zoom: 15, seq: Date.now() });
  };

  const copyPortalUrl = (portal: 'rider' | 'driver' | 'admin') => {
    const url = `${window.location.origin}/${portal}`;
    navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedPortal(portal);
    setTimeout(() => setCopiedPortal(null), 1800);
  };

  return (
    <div className="space-y-4">
      {/* Compact 4-Column Operational KPI Strip (2x2 on mobile) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          {
            label: isDemoMode ? 'Demo active trips' : 'Active trips',
            value: String(displayActiveTripCount),
            sub: isDemoMode
              ? 'Simulated demo trips'
              : `${stats.total_trips_today} today · ${stats.queued_trips ?? 0} queued`,
            subTone: isDemoMode
              ? 'text-amber-600 dark:text-amber-400 font-medium'
              : displayActiveTripCount > 0
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-slate-500 dark:text-slate-400',
          },
          {
            label: isDemoMode ? 'Demo online drivers' : 'Online drivers',
            value: String(displayOnlineCount),
            sub: isDemoMode
              ? `${displayAvailableCount} available · ${displayBusyCount} busy (simulated)`
              : `${displayAvailableCount} avail · ${displayBusyCount} busy · ${displayStaleCount} stale · ${displayTotalDrivers} total`,
            subTone: isDemoMode
              ? 'text-amber-600 dark:text-amber-400 font-medium'
              : displayOnlineCount > 0
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-slate-500 dark:text-slate-400',
          },
          {
            label: 'Gross PGK revenue',
            value: formatPGK(stats.total_revenue),
            sub: `Comm. ${formatPGK(stats.commission_earned)} (${commissionPct}%)`,
            subTone: 'text-slate-500 dark:text-slate-400',
          },
          {
            label: 'Surge & Safety',
            value: `${stats.surge_multiplier}x · ${stats.cache_hit_rate}%`,
            sub: `SOS ${stats.active_sos_count} · Fraud ${stats.open_fraud_count}`,
            subTone:
              stats.active_sos_count > 0 || stats.open_fraud_count > 0
                ? 'text-red-600 dark:text-red-400 font-medium'
                : 'text-slate-500 dark:text-slate-400',
          },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-1 min-w-0"
          >
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 truncate">{kpi.label}</p>
            <p className="font-mono text-lg sm:text-xl font-bold text-slate-900 dark:text-white tabular-nums truncate">
              {kpi.value}
            </p>
            <p className={`text-[11px] tabular-nums truncate ${kpi.subTone}`}>{kpi.sub}</p>
          </div>
        ))}
      </div>

      {/* Hero Live Map Viewport */}
      <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3">
        {isDemoMode && (
          <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
            <span className="inline-flex items-center gap-2 font-semibold">
              <FlaskConical className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
              DEMO MODE — SIMULATED DATA (Not real Port Moresby drivers or trips)
            </span>
            <button
              type="button"
              onClick={() => setDispatchMode('live')}
              className="text-xs font-bold underline underline-offset-2 hover:text-amber-700 dark:hover:text-amber-100"
            >
              Return to Live Mode
            </button>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white tracking-tight">
              Port Moresby Fleet, Active Trips &amp; SOS Dispatch Map
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              {isDemoMode
                ? `Simulated road-snapped corridors · ${trafficStatus?.summary ?? ''}`
                : displayOnlineCount === 0
                ? 'Live Mode · 0 operational drivers currently online'
                : `Live Mode · ${displayAvailableCount} available · ${displayBusyCount} on trip · ${displayStaleCount} stale GPS`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {allowDemoMode && (
              <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setDispatchMode('live')}
                  className={`min-h-[34px] px-3 rounded-lg font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    !isDemoMode
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5" />
                  Live Mode
                </button>
                <button
                  type="button"
                  onClick={() => setDispatchMode('demo')}
                  className={`min-h-[34px] px-3 rounded-lg font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    isDemoMode
                      ? 'bg-amber-500 text-slate-950 shadow-xs'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <FlaskConical className="w-3.5 h-3.5" />
                  Demo Mode
                </button>
              </div>
            )}
            {trackedDriverId && (
              <button
                type="button"
                onClick={() => setTrackedDriverId(null)}
                className="min-h-[38px] px-3 py-1.5 text-xs font-semibold rounded-xl border border-sky-200 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/50 transition-colors whitespace-nowrap"
              >
                Show All Fleet
              </button>
            )}
            {onOpenDispatch && (
              <button
                type="button"
                onClick={onOpenDispatch}
                className="min-h-[38px] px-3.5 py-1.5 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Navigation className="w-3.5 h-3.5" />
                Open Live Dispatch
              </button>
            )}
          </div>
        </div>
        <PortMoresbyMap
          drivers={displayDrivers}
          activeTrips={displayActiveTrips}
          heatmapZones={[]}
          showHeatmap={false}
          sosAlerts={sosAlerts}
          highlightedDriverId={trackedDriverId}
          focusCenter={mapFocus}
          showActiveTripsMonitor
          onSelectActiveTrip={handleSelectActiveTrip}
          heightClass="h-[100vh]"
        />
      </div>

      {/* Condensed Dispatch Workflows & Prominent Portal Access */}
      <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-2.5 border-b border-slate-100 dark:border-slate-800">
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">
              Dispatch Workflows &amp; Portal Access
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              {driverSharePct}% driver / {commissionPct}% ops split · Direct Rider &amp; Driver Partner portals
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs shrink-0">
            <div className="inline-flex items-center">
              <a
                href="/rider"
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[38px] px-3.5 py-1.5 font-semibold rounded-l-xl bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <span>Rider App</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
              <button
                type="button"
                onClick={() => copyPortalUrl('rider')}
                className="min-h-[38px] px-2.5 py-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white bg-slate-50 dark:bg-slate-800 rounded-r-xl border border-l-0 border-slate-200 dark:border-slate-700 inline-flex items-center justify-center transition-colors"
                title="Copy Rider App URL"
              >
                {copiedPortal === 'rider' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>

            <div className="inline-flex items-center">
              <a
                href="/driver"
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[38px] px-3.5 py-1.5 font-semibold rounded-l-xl bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-white text-white dark:text-slate-900 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <span>Driver Partner</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
              <button
                type="button"
                onClick={() => copyPortalUrl('driver')}
                className="min-h-[38px] px-2.5 py-1.5 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white bg-slate-50 dark:bg-slate-800 rounded-r-xl border border-l-0 border-slate-200 dark:border-slate-700 inline-flex items-center justify-center transition-colors"
                title="Copy Driver Partner URL"
              >
                {copiedPortal === 'driver' ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              </button>
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                <Navigation className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                Instant Cab Dispatch
              </span>
              <span className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                {instantCount} trips
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
              OSRM road routing, 4-digit Start PIN &amp; PGK driver tips across all 4 cab tiers.
            </p>
          </div>

          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                <CalendarClock className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                Scheduled Pickups
              </span>
              <span className="font-mono text-[11px] font-semibold text-slate-600 dark:text-slate-300 tabular-nums shrink-0">
                {stats.scheduled_trips_count ?? 0} queued
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
              Timed reservations with rider reminders &amp; automatic fallback when 0 cabs are online.
            </p>
          </div>

          <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                <Car className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                Dedicated / Charter Cab
              </span>
              <span className="font-mono text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                {charterCount} active
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
              2h, 4h &amp; 8h multi-stop Port Moresby hire with upfront PGK pricing &amp; 10% GST.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            Guest Rider booking · Admin-registered Drivers · Operations Hub RBAC
          </span>
          <span className="font-mono tabular-nums">
            SOS: {stats.active_sos_count} · Fraud: {stats.open_fraud_count}
          </span>
        </div>
      </div>
    </div>
  );
}
