import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, FlaskConical, Radar, Radio, RefreshCw } from 'lucide-react';
import { LiveDispatchRadar } from '../components/LiveDispatchRadar';
import { PortMoresbyMap } from '../components/PortMoresbyMap';
import { apiRequest, createJoyRideSocket } from '../lib/api';
import {
  createDemoActiveTrips,
  createDemoDrivers,
  DEMO_ACTIVE_TRIP_COUNT,
  getPortMoresbyTrafficStatus,
  snapDemoRoutesWithOsrm,
  stepDemoDriversByDelta,
  toDriverRecord,
  type DemoDriver,
} from '../lib/demoDrivers';
import type { AppLang } from '../lib/i18n';
import {
  formatPGK,
  TRIP_STATUS_LABELS,
  type DriverRecord,
  type SocketSyncLog,
  type SosAlertRecord,
  type TripRecord,
  type ZoneMultiplier,
} from '../shared/types';

interface SyncStudioProps {
  adminToken: string;
  lang?: AppLang;
  isOffline?: boolean;
}

export function SyncStudio({ adminToken }: SyncStudioProps) {
  const [drivers, setDrivers] = useState<DriverRecord[]>([]);
  const [activeTrips, setActiveTrips] = useState<TripRecord[]>([]);
  const [activeSos, setActiveSos] = useState<SosAlertRecord[]>([]);
  const [heatmapZones, setHeatmapZones] = useState<ZoneMultiplier[]>([]);
  const [syncLogs, setSyncLogs] = useState<SocketSyncLog[]>([]);
  const [socketConnected, setSocketConnected] = useState(false);
  const [trackedDriverId, setTrackedDriverId] = useState<string | null>(null);
  const [mapFocus, setMapFocus] = useState<{ lat: number; lng: number; zoom?: number; seq?: number } | null>(null);
  const [showMapboxRadar, setShowMapboxRadar] = useState(false);

  const allowDemoMode = !import.meta.env.PROD || import.meta.env.VITE_ALLOW_DEMO_MODE === 'true';
  const [dispatchMode, setDispatchMode] = useState<'live' | 'demo'>('live');
  const [availability, setAvailability] = useState<{
    online: number;
    available: number;
    busy: number;
    stale: number;
    offline: number;
    queued_trips: number;
  } | null>(null);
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

  const handleSelectActiveTrip = useCallback((trip: TripRecord, driverLat?: number, driverLng?: number) => {
    setTrackedDriverId(trip.driver_id || null);
    const lat = typeof driverLat === 'number' ? driverLat : trip.driver_lat ?? trip.pickup_lat;
    const lng = typeof driverLng === 'number' ? driverLng : trip.driver_lng ?? trip.pickup_lng;
    setMapFocus({ lat, lng, zoom: 15, seq: Date.now() });
  }, []);

  const loadLiveOverview = useCallback(async () => {
    if (!adminToken) return;
    try {
      const [ov, logs] = await Promise.all([
        apiRequest<{
          drivers: DriverRecord[];
          active_trips: TripRecord[];
          active_sos?: SosAlertRecord[];
          availability?: {
            online: number;
            available: number;
            busy: number;
            stale: number;
            offline: number;
            queued_trips: number;
          };
          pricing?: { zones?: ZoneMultiplier[] };
        }>('/api/live/overview?mode=live', { token: adminToken }),
        apiRequest<{ logs: SocketSyncLog[] }>('/api/sync/logs', { token: adminToken }),
      ]);
      setDrivers(ov.drivers);
      setActiveTrips(ov.active_trips);
      setActiveSos(ov.active_sos || []);
      setAvailability(ov.availability || null);
      setHeatmapZones(ov.pricing?.zones || []);
      setSyncLogs(logs.logs);
    } catch {
      // ignore transient
    }
  }, [adminToken]);

  useEffect(() => {
    void loadLiveOverview();
  }, [loadLiveOverview]);

  useEffect(() => {
    if (!adminToken) return;
    const socket = createJoyRideSocket('admin', 'live_dispatch', adminToken);

    socket.on('connect', () => {
      setSocketConnected(true);
      void loadLiveOverview();
    });
    socket.on('disconnect', () => setSocketConnected(false));

    socket.on(
      'driver:location_update',
      (payload: {
        driver_id: string;
        lat: number;
        lng: number;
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
        setDrivers((prev) =>
          prev.map((d) =>
            d.id === payload.driver_id
              ? {
                  ...d,
                  lat: payload.lat,
                  lng: payload.lng,
                  is_online: payload.is_online,
                  is_busy: payload.is_busy ?? d.is_busy,
                  availability_status: payload.availability_status ?? d.availability_status,
                  active_trip_status: payload.trip_status ?? d.active_trip_status,
                  gps_stale: false,
                  gps_age_sec: 0,
                  last_loc_ts: Date.now(),
                }
              : d
          )
        );
        setActiveTrips((prev) =>
          prev.map((tr) => {
            const matchesTrip =
              (payload.trip_id && tr.id === payload.trip_id) ||
              (!payload.trip_id && tr.driver_id === payload.driver_id);
            if (!matchesTrip) return tr;
            return {
              ...tr,
              driver_lat: payload.lat,
              driver_lng: payload.lng,
              driver_heading_deg: payload.heading_deg ?? tr.driver_heading_deg,
              driver_distance_km: payload.driver_distance_km ?? tr.driver_distance_km,
              driver_eta_min: payload.driver_eta_min ?? tr.driver_eta_min,
              driver_updated_at: payload.driver_updated_at ?? new Date().toISOString(),
            };
          })
        );
      }
    );

    socket.on('driver:online_status', () => void loadLiveOverview());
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
    socket.on('trip:requested', () => void loadLiveOverview());
    socket.on('trip:accepted', () => void loadLiveOverview());
    socket.on('trip:meter_update', (payload: { trip?: TripRecord }) => {
      if (!payload.trip) return;
      setActiveTrips((prev) => prev.map((tr) => (tr.id === payload.trip!.id ? { ...tr, ...payload.trip! } : tr)));
    });
    socket.on('trip:status_changed', () => void loadLiveOverview());
    socket.on('sos:alert', () => void loadLiveOverview());
    socket.on('fraud:alert', () => void loadLiveOverview());

    socket.on('sync:log', (entry: SocketSyncLog) => {
      setSyncLogs((prev) =>
        prev.some((l) => l.id === entry.id) ? prev : [entry, ...prev].slice(0, 40)
      );
    });

    return () => {
      socket.disconnect();
    };
  }, [adminToken, loadLiveOverview]);

  const isDemoMode = allowDemoMode && dispatchMode === 'demo';
  const realOnlineDrivers = useMemo(
    () => drivers.filter((d) => d.status === 'approved' && d.is_online),
    [drivers]
  );
  const realAvailableCount = availability?.available ?? realOnlineDrivers.filter((d) => !d.is_busy && !d.gps_stale).length;
  const realBusyCount = availability?.busy ?? realOnlineDrivers.filter((d) => d.is_busy).length;
  const realStaleCount = availability?.stale ?? realOnlineDrivers.filter((d) => Boolean(d.gps_stale)).length;
  const queuedTripCount = availability?.queued_trips ?? activeTrips.filter((t) => t.status === 'searching').length;

  const displayDrivers = useMemo(
    () => (isDemoMode ? demoDrivers.map(toDriverRecord) : drivers),
    [isDemoMode, demoDrivers, drivers]
  );
  const displayActiveTrips = useMemo(
    () => (isDemoMode ? createDemoActiveTrips(demoDrivers) : activeTrips),
    [isDemoMode, activeTrips, demoDrivers]
  );
  const onlineCount = isDemoMode ? demoDrivers.length : (availability?.online ?? realOnlineDrivers.length);
  const activeTripCount = isDemoMode ? DEMO_ACTIVE_TRIP_COUNT : activeTrips.length;

  return (
    <div className="space-y-5">
      {isDemoMode && (
        <div className="px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-300 dark:border-amber-800 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
          <span className="inline-flex items-center gap-2 font-semibold">
            <FlaskConical className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
            DEMO MODE — SIMULATED DATA (Simulated vehicles and trips are NOT real JoyRide PNG operations)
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

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
            Port Moresby {isDemoMode ? 'Demo Dispatch Simulation' : 'Live Dispatch'}
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
            {isDemoMode
              ? `Simulated road-snapped traffic · ${trafficStatus?.summary ?? ''}`
              : `Live operational telemetry · ${realAvailableCount} avail · ${realBusyCount} on trip · ${realStaleCount} stale GPS · ${queuedTripCount} queued`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400 tabular-nums">
          {allowDemoMode && (
            <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800/80 p-0.5">
              <button
                type="button"
                onClick={() => setDispatchMode('live')}
                className={`min-h-[32px] px-3 rounded-lg font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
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
                className={`min-h-[32px] px-3 rounded-lg font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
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
          {!isDemoMode && (
            <span className="inline-flex items-center gap-1.5 font-medium">
              <Radio className={`w-3.5 h-3.5 ${socketConnected ? 'text-green-600 dark:text-green-400' : 'text-red-500'}`} />
              {socketConnected ? 'Connected' : 'Reconnecting'}
            </span>
          )}
          <span aria-hidden="true">·</span>
          <span>{isDemoMode ? 'Demo online:' : 'Online:'} {onlineCount}</span>
          <span aria-hidden="true">·</span>
          <span>
            {isDemoMode ? 'Demo trips:' : 'Active trips:'} {activeTripCount}
          </span>
          <button
            type="button"
            onClick={() => setShowMapboxRadar(true)}
            className="min-h-[34px] px-3 rounded-lg bg-slate-900 dark:bg-emerald-600 text-white hover:bg-slate-800 dark:hover:bg-emerald-500 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Radar className="w-3.5 h-3.5" />
            <span>Mapbox Radar</span>
          </button>
          <button
            type="button"
            onClick={() => void loadLiveOverview()}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200"
            title="Refresh live state"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {showMapboxRadar && (
        <LiveDispatchRadar
          adminToken={adminToken}
          initialMode={dispatchMode}
          backLabel="Live Dispatch"
          onBack={() => setShowMapboxRadar(false)}
        />
      )}

      {activeSos.length > 0 && (
        <div className="p-3 rounded-xl bg-red-600 text-white text-xs font-semibold flex items-center justify-between gap-3">
          <span className="inline-flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            ACTIVE EMERGENCY SOS: {activeSos[0].user_name} ({activeSos[0].lat.toFixed(4)}, {activeSos[0].lng.toFixed(4)}) — {activeSos[0].note}
          </span>
          <span>Open Security &amp; Audit tab to resolve</span>
        </div>
      )}

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        <div className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-4">
          <PortMoresbyMap
            drivers={displayDrivers}
            showOfflineDrivers={false}
            activeTrips={displayActiveTrips}
            heatmapZones={[]}
            showHeatmap={false}
            sosAlerts={activeSos}
            highlightedDriverId={trackedDriverId}
            focusCenter={mapFocus}
            showActiveTripsMonitor
            onSelectActiveTrip={handleSelectActiveTrip}
            heightClass="h-[100vh]"
          />

          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-800 dark:text-slate-200">
                Active Riders &amp; Driver Motion
              </span>
              <div className="flex items-center gap-2">
                {trackedDriverId && (
                  <button
                    type="button"
                    onClick={() => setTrackedDriverId(null)}
                    className="text-[11px] font-semibold text-sky-600 dark:text-sky-400 hover:underline"
                  >
                    Clear Focus
                  </button>
                )}
                <span className="text-slate-500 tabular-nums">{displayActiveTrips.length} active</span>
              </div>
            </div>
            {displayActiveTrips.length === 0 ? (
              <p className="text-xs text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
                No active trips right now. Live ride requests will appear here automatically.
              </p>
            ) : (
              <div className="space-y-2 max-h-56 overflow-y-auto">
                {displayActiveTrips.map((tr) => {
                  const drv = tr.driver_id ? displayDrivers.find((d) => d.id === tr.driver_id) : null;
                  const dLat = drv?.lat ?? tr.driver_lat;
                  const dLng = drv?.lng ?? tr.driver_lng;
                  const isFocused = Boolean(tr.driver_id && trackedDriverId === tr.driver_id);
                  return (
                    <button
                      key={tr.id}
                      type="button"
                      onClick={() =>
                        handleSelectActiveTrip(
                          tr,
                          typeof dLat === 'number' ? dLat : undefined,
                          typeof dLng === 'number' ? dLng : undefined
                        )
                      }
                      className={`w-full text-left border rounded-xl p-3 text-xs space-y-1 transition-colors ${
                        isFocused
                          ? 'border-sky-400 dark:border-sky-700 bg-sky-50/70 dark:bg-sky-950/40'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                          <span
                            className={`w-2 h-2 rounded-full ${
                              tr.status === 'searching'
                                ? 'bg-amber-500 animate-ping'
                                : tr.status === 'accepted'
                                ? 'bg-sky-500 animate-pulse'
                                : 'bg-emerald-500'
                            }`}
                          />
                          {TRIP_STATUS_LABELS[tr.status]}
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                          {formatPGK(tr.fare)}
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-400 truncate">
                        Rider: <strong className="text-slate-900 dark:text-slate-200">{tr.rider_name}</strong> →{' '}
                        {tr.driver_name ? `${tr.driver_name} (${tr.vehicle_plate || 'Cab'})` : 'Searching for driver'}
                      </p>
                      <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {tr.status === 'accepted' && typeof tr.driver_distance_km === 'number'
                          ? `Moving to pickup: ${tr.driver_distance_km} km · ~${tr.driver_eta_min ?? 1} min away · `
                          : tr.status === 'started' && typeof tr.driver_distance_km === 'number'
                          ? `Moving to dropoff: ${tr.driver_distance_km} km · ~${tr.driver_eta_min ?? 1} min left · `
                          : ''}
                        Driver net: {formatPGK(tr.driver_earning)} · Comm: {formatPGK(tr.admin_commission)}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">Live Operations Feed</h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">Real-time dispatch &amp; driver events</p>
            </div>
            <span className="text-[11px] text-slate-500 tabular-nums">{syncLogs.length} events</span>
          </div>

          <div className="p-3.5 flex-1 flex flex-col min-h-[380px]">
            <div className="flex-1 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-xl bg-slate-50 dark:bg-slate-950/60 divide-y divide-slate-200/70 dark:divide-slate-800">
              {syncLogs.length === 0 ? (
                <p className="text-xs text-slate-500 p-3">
                  Waiting for live platform events...
                </p>
              ) : (
                syncLogs.map((log) => (
                  <div key={log.id} className="px-3 py-2 text-[11px] space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                        {log.event}
                      </span>
                      <span className="font-mono text-slate-400 tabular-nums">
                        {new Date(log.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </div>
                    <p className="text-slate-700 dark:text-slate-300 leading-snug">{log.summary}</p>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
