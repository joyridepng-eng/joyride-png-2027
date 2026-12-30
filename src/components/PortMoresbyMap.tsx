import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { LocateFixed, Navigation } from 'lucide-react';
import {
  getDemoTripRoadGeometry,
  isOnPortMoresbyLand,
} from '../lib/demoDrivers';
import {
  PORT_MORESBY_CENTER,
  TRIP_STATUS_LABELS,
  type DriverRecord,
  type SosAlertRecord,
  type TripRecord,
  type ZoneMultiplier,
} from '../shared/types';

type MapStyleMode = 'hybrid' | 'satellite' | 'street';

export interface RiderMapStatusMonitor {
  statusLabel: string;
  statusTone: 'searching' | 'accepted' | 'arrived' | 'started' | 'completed';
  title: string;
  subtitle: string;
  telemetry?: string | null;
  onFocusDriver?: () => void;
}

interface PortMoresbyMapProps {
  drivers?: DriverRecord[];
  showOfflineDrivers?: boolean;
  pickup?: { lat: number; lng: number; label?: string } | null;
  dropoff?: { lat: number; lng: number; label?: string } | null;
  userLocation?: { lat: number; lng: number; accuracy?: number; label?: string } | null;
  activeTrips?: TripRecord[];
  heatmapZones?: ZoneMultiplier[];
  showHeatmap?: boolean;
  sosAlerts?: SosAlertRecord[];
  focusCenter?: { lat: number; lng: number; zoom?: number; seq?: number } | null;
  heightClass?: string;
  onMapClick?: (lat: number, lng: number) => void;
  onLocateMe?: () => void;
  locateBusy?: boolean;
  highlightedDriverId?: string | null;
  activeTripStatus?: TripRecord['status'] | null;
  riderStatusMonitor?: RiderMapStatusMonitor | null;
  showActiveTripsMonitor?: boolean;
  onSelectActiveTrip?: (trip: TripRecord, driverLat?: number, driverLng?: number) => void;
  defaultMapStyle?: MapStyleMode;
  isSearching?: boolean;
  searchLabel?: string;
  pinsDraggable?: boolean;
  onPickupMove?: (lat: number, lng: number) => void;
  onDropoffMove?: (lat: number, lng: number) => void;
}

const OSM_STREET_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';
const ESRI_SATELLITE_URL =
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const ESRI_ROADS_OVERLAY_URL =
  'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}';
const ESRI_LABELS_OVERLAY_URL =
  'https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
const ESRI_ATTRIBUTION =
  'Imagery &copy; <a href="https://www.esri.com/" target="_blank" rel="noopener noreferrer">Esri</a>, Maxar, Earthstar Geographics';

interface TileHealthState {
  errors: number;
  windowStart: number;
  backoffCount: number;
  cooldownUntil: number;
}

const tileHealthMap = new Map<string, TileHealthState>();

function isTileSourceCoolingDown(sourceId: string): boolean {
  const st = tileHealthMap.get(sourceId);
  return Boolean(st && Date.now() < st.cooldownUntil);
}

function recordTileSourceError(sourceId: string): { tripped: boolean; cooldownMs: number } {
  const now = Date.now();
  const prev = tileHealthMap.get(sourceId) || {
    errors: 0,
    windowStart: now,
    backoffCount: 0,
    cooldownUntil: 0,
  };
  if (now - prev.windowStart > 15_000) {
    prev.errors = 0;
    prev.windowStart = now;
  }
  prev.errors += 1;
  if (prev.errors >= 6 && now >= prev.cooldownUntil) {
    prev.backoffCount = Math.min(4, prev.backoffCount + 1);
    const cooldownMs = Math.min(300_000, 15_000 * Math.pow(2, prev.backoffCount - 1));
    prev.cooldownUntil = now + cooldownMs;
    prev.errors = 0;
    tileHealthMap.set(sourceId, prev);
    return { tripped: true, cooldownMs };
  }
  tileHealthMap.set(sourceId, prev);
  return { tripped: false, cooldownMs: 0 };
}

function recordTileSourceSuccess(sourceId: string): void {
  const prev = tileHealthMap.get(sourceId);
  if (prev && (prev.errors > 0 || prev.backoffCount > 0)) {
    tileHealthMap.set(sourceId, { errors: 0, windowStart: Date.now(), backoffCount: 0, cooldownUntil: 0 });
  }
}

let osrmFailureStreak = 0;
let osrmCooldownUntil = 0;

interface NationalRoadCorridor {
  id: string;
  name: string;
  classification: 'national_highway' | 'registered_arterial';
  badge: string;
  coordinates: [number, number][];
}

let cachedNationalRoads: NationalRoadCorridor[] | null = null;

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const STALE_GPS_MS = 30_000;

interface DriverGpsState {
  stale: boolean;
  awaiting: boolean;
  ageSec: number | null;
}

function getDriverGpsState(driver: DriverRecord, nowMs: number): DriverGpsState {
  if (!driver.is_online) {
    return { stale: false, awaiting: false, ageSec: null };
  }
  if (typeof driver.last_loc_ts !== 'number' || !Number.isFinite(driver.last_loc_ts) || driver.last_loc_ts <= 0) {
    return { stale: false, awaiting: true, ageSec: null };
  }
  const ageMs = Math.max(0, nowMs - driver.last_loc_ts);
  return {
    stale: ageMs > STALE_GPS_MS,
    awaiting: false,
    ageSec: Math.round(ageMs / 1000),
  };
}

function createDriverIcon(
  driver: DriverRecord,
  highlighted: boolean,
  assignedTripStatus?: TripRecord['status'] | null,
  gpsState?: DriverGpsState
): L.DivIcon {
  const isBusy = Boolean(driver.is_online && (driver.is_busy || driver.availability_status === 'busy'));
  const isStale = Boolean(driver.is_online && gpsState?.stale);
  const isAwaiting = Boolean(driver.is_online && gpsState?.awaiting);
  const liveStatus = assignedTripStatus || driver.active_trip_status || null;
  const isMovingEnRoute = Boolean(
    driver.is_online && !isStale && (highlighted || liveStatus === 'accepted' || liveStatus === 'started')
  );
  const bg = !driver.is_online
    ? '#64748b'
    : isStale
    ? '#ea580c'
    : liveStatus === 'accepted'
    ? '#0284c7'
    : liveStatus === 'started'
    ? '#059669'
    : isBusy
    ? '#d97706'
    : highlighted
    ? '#047857'
    : '#16a34a';
  const ring = isStale
    ? '0 0 0 3px rgba(234,88,12,0.4), 0 2px 8px rgba(0,0,0,0.45)'
    : highlighted
    ? '0 0 0 4px rgba(14,165,233,0.45), 0 3px 10px rgba(0,0,0,0.45)'
    : isBusy
    ? '0 0 0 3px rgba(245,158,11,0.35), 0 2px 8px rgba(0,0,0,0.45)'
    : '0 2px 8px rgba(0,0,0,0.45)';

  const badgeText = isStale
    ? 'NO SIGNAL'
    : isAwaiting
    ? 'WAIT GPS'
    : liveStatus === 'accepted'
    ? 'EN ROUTE'
    : liveStatus === 'arrived'
    ? 'ARRIVED'
    : liveStatus === 'started'
    ? 'ON TRIP'
    : 'BUSY';
  const badgeColor = isStale
    ? '#c2410c'
    : isAwaiting
    ? '#475569'
    : liveStatus === 'accepted'
    ? '#0369a1'
    : liveStatus === 'started'
    ? '#047857'
    : '#b45309';

  const statusTag = !driver.is_online
    ? ''
    : isStale || isAwaiting || isBusy || liveStatus
    ? `<span style="position:absolute;bottom:-7px;left:50%;transform:translateX(-50%);background:${badgeColor};color:#fff;font-size:8px;font-weight:800;letter-spacing:0.04em;padding:1px 4px;border-radius:4px;border:1px solid #fff;line-height:1.1;white-space:nowrap;">${badgeText}</span>`
    : '<span style="position:absolute;top:-2px;right:-2px;width:9px;height:9px;border-radius:9999px;background:#4ade80;border:1.5px solid #fff;"></span>';

  const pulseRing = isMovingEnRoute
    ? '<span class="animate-ping" style="position:absolute;inset:-4px;border-radius:9999px;background:rgba(56,189,248,0.45);pointer-events:none;"></span>'
    : '';

  const borderStyle = isStale ? '2.5px dashed #fef3c7' : '2.5px solid #ffffff';

  return L.divIcon({
    className: 'joyride-div-icon',
    iconSize: [40, 42],
    iconAnchor: [20, 20],
    html: `
      <div style="position:relative;width:38px;height:38px;display:flex;align-items:center;justify-content:center;">
        ${pulseRing}
        <div style="
          position:relative;
          width:32px;height:32px;border-radius:9999px;background:${bg};
          border:${borderStyle};box-shadow:${ring};
          display:flex;align-items:center;justify-content:center;color:#ffffff;
        ">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
            <path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"/>
            <circle cx="7" cy="17" r="2"/>
            <circle cx="17" cy="17" r="2"/>
          </svg>
        </div>
        ${statusTag}
      </div>
    `,
  });
}

function createPinIcon(kind: 'pickup' | 'dropoff' | 'searching' | 'sos'): L.DivIcon {
  if (kind === 'sos') {
    return L.divIcon({
      className: 'joyride-div-icon',
      iconSize: [34, 34],
      iconAnchor: [17, 17],
      html: `
        <div style="position:relative;width:34px;height:34px;display:flex;align-items:center;justify-content:center;">
          <div class="animate-radar" style="position:absolute;inset:0;border-radius:9999px;border:3px solid #ef4444;"></div>
          <div style="width:24px;height:24px;border-radius:9999px;background:#dc2626;color:#fff;font-size:9px;font-weight:800;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.5);">SOS</div>
        </div>
      `,
    });
  }
  if (kind === 'pickup') {
    return L.divIcon({
      className: 'joyride-div-icon',
      iconSize: [28, 34],
      iconAnchor: [14, 32],
      html: `
        <div style="position:relative;width:28px;height:34px;display:flex;flex-direction:column;align-items:center;">
          <div style="width:24px;height:24px;border-radius:9999px;background:#2563eb;border:3px solid #ffffff;box-shadow:0 3px 10px rgba(37,99,235,0.55);display:flex;align-items:center;justify-content:center;">
            <div style="width:8px;height:8px;border-radius:9999px;background:#ffffff;"></div>
          </div>
          <div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:9px solid #2563eb;margin-top:-2px;filter:drop-shadow(0 2px 2px rgba(0,0,0,0.45));"></div>
        </div>
      `,
    });
  }
  if (kind === 'searching') {
    return L.divIcon({
      className: 'joyride-div-icon',
      iconSize: [52, 52],
      iconAnchor: [26, 26],
      html: `
        <div style="position:relative;width:52px;height:52px;display:flex;align-items:center;justify-content:center;pointer-events:none;">
          <div class="joyride-radar-wave" style="border-color:rgba(251,191,36,0.95);background:radial-gradient(circle, rgba(245,158,11,0.2) 0%, transparent 70%);box-shadow:0 0 12px rgba(245,158,11,0.4);"></div>
          <div class="joyride-radar-wave joyride-radar-wave-delay-1" style="border-color:rgba(251,191,36,0.85);background:transparent;"></div>
          <div style="width:14px;height:14px;border-radius:9999px;background:#f59e0b;border:2.5px solid #ffffff;box-shadow:0 2px 8px rgba(0,0,0,0.55);position:relative;z-index:2;"></div>
        </div>
      `,
    });
  }
  return L.divIcon({
    className: 'joyride-div-icon',
    iconSize: [28, 34],
    iconAnchor: [14, 32],
    html: `
      <div style="position:relative;width:28px;height:34px;display:flex;flex-direction:column;align-items:center;">
        <div style="width:24px;height:24px;border-radius:7px;background:#16a34a;border:3px solid #ffffff;box-shadow:0 3px 10px rgba(22,163,74,0.55);display:flex;align-items:center;justify-content:center;">
          <div style="width:8px;height:8px;border-radius:2px;background:#ffffff;"></div>
        </div>
        <div style="width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;border-top:9px solid #16a34a;margin-top:-2px;filter:drop-shadow(0 2px 2px rgba(0,0,0,0.45));"></div>
      </div>
    `,
  });
}

function createUserLocationIcon(): L.DivIcon {
  return L.divIcon({
    className: 'joyride-div-icon',
    iconSize: [26, 26],
    iconAnchor: [13, 13],
    html: `
      <div style="position:relative;width:26px;height:26px;display:flex;align-items:center;justify-content:center;pointer-events:none;">
        <div class="animate-ping" style="position:absolute;inset:2px;border-radius:9999px;background:rgba(14,165,233,0.32);"></div>
        <div style="position:absolute;inset:3px;border-radius:9999px;background:rgba(14,165,233,0.2);border:1.5px dashed rgba(56,189,248,0.85);"></div>
        <div style="position:relative;width:11px;height:11px;border-radius:9999px;background:#0ea5e9;border:2px solid #ffffff;box-shadow:0 1px 6px rgba(14,165,233,0.75);"></div>
      </div>
    `,
  });
}

function createSearchRadarIcon(): L.DivIcon {
  return L.divIcon({
    className: 'joyride-div-icon',
    iconSize: [220, 220],
    iconAnchor: [110, 110],
    html: `
      <div style="position:relative;width:220px;height:220px;display:flex;align-items:center;justify-content:center;pointer-events:none;">
        <div style="position:absolute;inset:14px;border-radius:9999px;border:1px dashed rgba(110,231,183,0.45);background:radial-gradient(circle, rgba(16,185,129,0.2) 0%, rgba(16,185,129,0.06) 55%, rgba(16,185,129,0) 75%);"></div>
        <div class="joyride-radar-sweep"></div>
        <div class="joyride-radar-wave"></div>
        <div class="joyride-radar-wave joyride-radar-wave-delay-1"></div>
        <div class="joyride-radar-wave joyride-radar-wave-delay-2"></div>
        <div class="joyride-radar-core" style="position:relative;z-index:2;width:24px;height:24px;border-radius:9999px;background:#022c22;border:3px solid #ffffff;display:flex;align-items:center;justify-content:center;">
          <div style="width:8px;height:8px;border-radius:9999px;background:#34d399;"></div>
        </div>
      </div>
    `,
  });
}

function addRoutePolyline(
  group: L.LayerGroup,
  points: L.LatLngExpression[],
  options: { color: string; weight?: number; dashArray?: string }
) {
  const weight = options.weight ?? 4;
  // Dark casing beneath the route line so it stays crisp over bright roofs & satellite terrain
  L.polyline(points, {
    color: '#020617',
    weight: weight + 3,
    opacity: 0.55,
    dashArray: options.dashArray,
  }).addTo(group);

  L.polyline(points, {
    color: options.color,
    weight,
    opacity: 0.95,
    dashArray: options.dashArray,
  }).addTo(group);
}

async function fetchOsrmRoadGeometry(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number
): Promise<[number, number][] | null> {
  let serverFallbackCoords: [number, number][] | null = null;
  try {
    const res = await fetch(
      `/api/routes/driving?from_lat=${fromLat}&from_lng=${fromLng}&to_lat=${toLat}&to_lng=${toLng}`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (res.ok) {
      const data = (await res.json()) as { coordinates?: [number, number][]; source?: string };
      if (Array.isArray(data.coordinates) && data.coordinates.length >= 2) {
        if (data.source === 'osrm') {
          osrmFailureStreak = 0;
          osrmCooldownUntil = 0;
          return data.coordinates;
        }
        serverFallbackCoords = data.coordinates;
      }
    }
  } catch {
    // Fallback to direct OSRM public API if not in cooldown
  }

  if (Date.now() < osrmCooldownUntil) {
    return serverFallbackCoords || [
      [fromLat, fromLng],
      [toLat, toLng],
    ];
  }

  try {
    const directRes = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${fromLng},${fromLat};${toLng},${toLat}?overview=full&geometries=geojson`,
      { signal: AbortSignal.timeout(4000) }
    );
    if (directRes.ok) {
      const direct = (await directRes.json()) as {
        code?: string;
        routes?: Array<{ geometry?: { coordinates?: [number, number][] } }>;
      };
      const rawCoords = direct.routes?.[0]?.geometry?.coordinates;
      if (direct.code === 'Ok' && Array.isArray(rawCoords) && rawCoords.length >= 2) {
        osrmFailureStreak = 0;
        osrmCooldownUntil = 0;
        return rawCoords.map(([lng, lat]) => [lat, lng] as [number, number]);
      }
    }
  } catch {
    // OSRM unavailable
  }

  osrmFailureStreak = Math.min(4, osrmFailureStreak + 1);
  osrmCooldownUntil = Date.now() + Math.min(180_000, 15_000 * Math.pow(2, osrmFailureStreak - 1));
  return serverFallbackCoords || [
    [fromLat, fromLng],
    [toLat, toLng],
  ];
}

export function PortMoresbyMap({
  drivers = [],
  showOfflineDrivers = false,
  pickup = null,
  dropoff = null,
  userLocation = null,
  activeTrips = [],
  heatmapZones = [],
  showHeatmap = false,
  sosAlerts = [],
  focusCenter = null,
  heightClass = 'h-72',
  onMapClick,
  onLocateMe,
  locateBusy = false,
  highlightedDriverId = null,
  activeTripStatus = null,
  riderStatusMonitor = null,
  showActiveTripsMonitor = false,
  onSelectActiveTrip,
  defaultMapStyle = 'street',
  isSearching = false,
  searchLabel,
  pinsDraggable = false,
  onPickupMove,
  onDropoffMove,
}: PortMoresbyMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const roadLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const driverLayerGroupRef = useRef<L.LayerGroup | null>(null);
  const driverMarkersRef = useRef<
    Map<
      string,
      {
        marker: L.Marker;
        fromLat: number;
        fromLng: number;
        toLat: number;
        toLng: number;
        currentLat: number;
        currentLng: number;
        startTs: number;
        lastSig: string;
      }
    >
  >(new Map());
  const driverRafRef = useRef<number | null>(null);
  const routeCacheRef = useRef<Map<string, [number, number][]>>(new Map());
  const driverTrailsRef = useRef<Map<string, [number, number][]>>(new Map());
  const lastFittedKeyRef = useRef<string>('');
  const lastDriverFitKeyRef = useRef<string>('');
  const suppressFitUntilRef = useRef<number>(0);
  const onMapClickRef = useRef(onMapClick);
  onMapClickRef.current = onMapClick;
  const onPickupMoveRef = useRef(onPickupMove);
  onPickupMoveRef.current = onPickupMove;
  const onDropoffMoveRef = useRef(onDropoffMove);
  onDropoffMoveRef.current = onDropoffMove;

  const [mapStyle, setMapStyle] = useState<MapStyleMode>(defaultMapStyle);
  const [showNationalRoads, setShowNationalRoads] = useState(false);
  const [nationalRoads, setNationalRoads] = useState<NationalRoadCorridor[]>(cachedNationalRoads || []);
  const [routeCoords, setRouteCoords] = useState<[number, number][] | null>(null);
  const [driverApproachCoords, setDriverApproachCoords] = useState<[number, number][] | null>(null);
  const [activeTripRoutes, setActiveTripRoutes] = useState<Record<string, [number, number][]>>({});
  const [gpsNowTick, setGpsNowTick] = useState<number>(() => Date.now());

  const hasOnlineDrivers = drivers.some((d) => d.is_online);
  useEffect(() => {
    if (!hasOnlineDrivers) return;
    setGpsNowTick(Date.now());
    const id = window.setInterval(() => setGpsNowTick(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, [hasOnlineDrivers]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = L.map(containerRef.current, {
      center: [-9.478, 147.149],
      zoom: 12.5,
      zoomSnap: 0.5,
      minZoom: 11,
      maxZoom: 19,
      zoomControl: true,
    });

    const roadOverlayPane = map.createPane('joyrideRoadOverlayPane');
    roadOverlayPane.style.zIndex = '215';
    roadOverlayPane.style.pointerEvents = 'none';

    const labelOverlayPane = map.createPane('joyrideLabelOverlayPane');
    labelOverlayPane.style.zIndex = '225';
    labelOverlayPane.style.pointerEvents = 'none';

    const roadPane = map.createPane('joyrideRoadPane');
    roadPane.style.zIndex = '250';

    const baseGroup = L.layerGroup().addTo(map);
    const roadGroup = L.layerGroup().addTo(map);
    const group = L.layerGroup().addTo(map);
    const driverGroup = L.layerGroup().addTo(map);
    mapRef.current = map;
    baseLayerGroupRef.current = baseGroup;
    roadLayerGroupRef.current = roadGroup;
    layerGroupRef.current = group;
    driverLayerGroupRef.current = driverGroup;

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (onMapClickRef.current) {
        onMapClickRef.current(
          Math.round(e.latlng.lat * 100000) / 100000,
          Math.round(e.latlng.lng * 100000) / 100000
        );
      }
    });

    // Smoothly animate existing driver markers between 3s coordinate updates without recreating them
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const animateDrivers = (nowPerf: number) => {
      driverMarkersRef.current.forEach((entry) => {
        const elapsed = nowPerf - entry.startTs;
        const t = prefersReducedMotion ? 1 : Math.min(1, Math.max(0, elapsed / 950));
        const lat = entry.fromLat + (entry.toLat - entry.fromLat) * t;
        const lng = entry.fromLng + (entry.toLng - entry.fromLng) * t;
        entry.currentLat = lat;
        entry.currentLng = lng;
        entry.marker.setLatLng([lat, lng]);
      });
      driverRafRef.current = window.requestAnimationFrame(animateDrivers);
    };
    driverRafRef.current = window.requestAnimationFrame(animateDrivers);

    const resizeObserver = new ResizeObserver(() => {
      map.invalidateSize();
    });
    resizeObserver.observe(containerRef.current);

    return () => {
      if (driverRafRef.current !== null) {
        window.cancelAnimationFrame(driverRafRef.current);
        driverRafRef.current = null;
      }
      driverMarkersRef.current.clear();
      resizeObserver.disconnect();
      map.remove();
      mapRef.current = null;
      baseLayerGroupRef.current = null;
      roadLayerGroupRef.current = null;
      layerGroupRef.current = null;
      driverLayerGroupRef.current = null;
    };
  }, []);

  // Load Port Moresby National Roads & registered arterial corridors once
  useEffect(() => {
    if (cachedNationalRoads) {
      setNationalRoads(cachedNationalRoads);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/roads/port-moresby');
        if (!res.ok) return;
        const data = (await res.json()) as { roads?: NationalRoadCorridor[] };
        if (!cancelled && Array.isArray(data.roads)) {
          cachedNationalRoads = data.roads;
          setNationalRoads(data.roads);
        }
      } catch {
        // Non-blocking fallback: OpenStreetMap street tiles remain active
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Render PNG National Roads & registered streets corridor highlight + NCD city-limits boundary
  useEffect(() => {
    const roadGroup = roadLayerGroupRef.current;
    if (!roadGroup) return;
    roadGroup.clearLayers();

    // Subtle NCD Port Moresby city-limits (25 km) perimeter
    L.circle([PORT_MORESBY_CENTER.lat, PORT_MORESBY_CENTER.lng], {
      radius: 25000,
      pane: 'joyrideRoadPane',
      color: '#059669',
      weight: 1.5,
      opacity: 0.35,
      dashArray: '6 8',
      fill: false,
      interactive: false,
    }).addTo(roadGroup);

    if (!showNationalRoads) return;

    for (const road of nationalRoads) {
      if (!road.coordinates || road.coordinates.length < 2) continue;
      const isNational = road.classification === 'national_highway';
      L.polyline(road.coordinates, {
        pane: 'joyrideRoadPane',
        color: isNational ? '#d97706' : '#0284c7',
        weight: isNational ? 3.5 : 2.2,
        opacity: isNational ? 0.5 : 0.35,
        dashArray: isNational ? undefined : '4 4',
      })
        .bindTooltip(`<strong>${escapeHtml(road.name)}</strong><br/>${escapeHtml(road.badge)} Â· Port Moresby`, {
          sticky: true,
          direction: 'top',
        })
        .addTo(roadGroup);
    }
  }, [nationalRoads, showNationalRoads]);

  // Switch between OpenStreetMap Street map (PNG national roads & registered streets), Satellite Hybrid (Esri Imagery + Keyless Esri Roads & Labels), and Clean Satellite
  useEffect(() => {
    const baseGroup = baseLayerGroupRef.current;
    if (!baseGroup) return;

    const attachResilientTileLayer = (
      sourceId: string,
      url: string,
      options: L.TileLayerOptions,
      fallbackToStyle?: MapStyleMode
    ) => {
      const layer = L.tileLayer(url, options);
      layer.on('tileload', () => {
        recordTileSourceSuccess(sourceId);
      });
      layer.on('tileerror', () => {
        const outcome = recordTileSourceError(sourceId);
        if (outcome.tripped && fallbackToStyle && fallbackToStyle !== mapStyle) {
          setMapStyle(fallbackToStyle);
        }
      });
      layer.addTo(baseGroup);
    };

    const applyLayers = () => {
      baseGroup.clearLayers();
      const customTileUrl = (import.meta.env.VITE_MAP_TILE_URL as string | undefined)?.trim();
      const customLabelsUrl = (import.meta.env.VITE_MAP_LABELS_URL as string | undefined)?.trim();

      if (mapStyle === 'hybrid' || mapStyle === 'satellite') {
        attachResilientTileLayer(
          'esri_satellite',
          ESRI_SATELLITE_URL,
          {
            maxNativeZoom: 18,
            maxZoom: 19,
            keepBuffer: 2,
            updateWhenIdle: true,
            attribution: ESRI_ATTRIBUTION,
          },
          'street'
        );

        if (mapStyle === 'hybrid') {
          if (!isTileSourceCoolingDown('esri_roads')) {
            attachResilientTileLayer('esri_roads', ESRI_ROADS_OVERLAY_URL, {
              pane: 'joyrideRoadOverlayPane',
              maxNativeZoom: 18,
              maxZoom: 19,
              opacity: 0.85,
              keepBuffer: 2,
              updateWhenIdle: true,
            });
          }

          if (!isTileSourceCoolingDown('esri_labels')) {
            attachResilientTileLayer('esri_labels', ESRI_LABELS_OVERLAY_URL, {
              pane: 'joyrideLabelOverlayPane',
              maxNativeZoom: 18,
              maxZoom: 19,
              opacity: 0.95,
              keepBuffer: 2,
              updateWhenIdle: true,
            });
          }

          if (customLabelsUrl && !isTileSourceCoolingDown('custom_labels')) {
            attachResilientTileLayer('custom_labels', customLabelsUrl, {
              pane: 'joyrideLabelOverlayPane',
              maxNativeZoom: 19,
              maxZoom: 19,
              opacity: 0.95,
              keepBuffer: 2,
              updateWhenIdle: true,
            });
          }
        }
      } else {
        // Default OpenStreetMap tiles so the map always loads cleanly
        attachResilientTileLayer('osm_street', customTileUrl || OSM_STREET_URL, {
          maxNativeZoom: 19,
          maxZoom: 19,
          keepBuffer: 2,
          updateWhenIdle: true,
          attribution: OSM_ATTRIBUTION,
        });
      }
    };

    applyLayers();

    if (mapStyle !== 'street') return;
    const themeObserver = new MutationObserver(() => {
      applyLayers();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => themeObserver.disconnect();
  }, [mapStyle]);

  useEffect(() => {
    if (!mapRef.current || !focusCenter) return;
    if (typeof focusCenter.zoom === 'number') {
      mapRef.current.flyTo([focusCenter.lat, focusCenter.lng], focusCenter.zoom, { animate: true, duration: 0.55 });
    } else {
      mapRef.current.panTo([focusCenter.lat, focusCenter.lng], { animate: true, duration: 0.4 });
    }
  }, [focusCenter?.lat, focusCenter?.lng, focusCenter?.zoom, focusCenter?.seq]);

  // Fetch road-following driving polyline for pickup -> dropoff strictly via OSRM
  useEffect(() => {
    if (!pickup || !dropoff) {
      setRouteCoords(null);
      return;
    }
    const key = `${pickup.lat.toFixed(5)},${pickup.lng.toFixed(5)}->${dropoff.lat.toFixed(5)},${dropoff.lng.toFixed(5)}`;
    const cached = routeCacheRef.current.get(key);
    if (cached) {
      setRouteCoords(cached);
      return;
    }
    let cancelled = false;
    setRouteCoords(null);
    void (async () => {
      const roadCoords = await fetchOsrmRoadGeometry(pickup.lat, pickup.lng, dropoff.lat, dropoff.lng);
      if (!cancelled && roadCoords && roadCoords.length >= 2) {
        routeCacheRef.current.set(key, roadCoords);
        setRouteCoords(roadCoords);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng]);

  // Fetch road-following approach route for assigned/highlighted driver -> pickup (or -> dropoff when started)
  const highlightedDriver = highlightedDriverId
    ? drivers.find((d) => d.id === highlightedDriverId) || null
    : null;
  const driverTarget =
    activeTripStatus === 'started' && dropoff
      ? dropoff
      : pickup;
  useEffect(() => {
    if (!highlightedDriver || !driverTarget) {
      setDriverApproachCoords(null);
      return;
    }
    const key = `${highlightedDriver.lat.toFixed(4)},${highlightedDriver.lng.toFixed(4)}->${driverTarget.lat.toFixed(4)},${driverTarget.lng.toFixed(4)}`;
    const cached = routeCacheRef.current.get(key);
    if (cached) {
      setDriverApproachCoords(cached);
      return;
    }
    let cancelled = false;
    void (async () => {
      const roadCoords = await fetchOsrmRoadGeometry(
        highlightedDriver.lat,
        highlightedDriver.lng,
        driverTarget.lat,
        driverTarget.lng
      );
      if (!cancelled && roadCoords && roadCoords.length >= 2) {
        routeCacheRef.current.set(key, roadCoords);
        setDriverApproachCoords(roadCoords);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [highlightedDriver?.id, highlightedDriver?.lat, highlightedDriver?.lng, driverTarget?.lat, driverTarget?.lng]);

  // Preload OSRM / road-snapped polylines for active trips so "ON TRIP" lines never cross water
  const activeTripKey = activeTrips
    .map((t) => `${t.id}:${t.pickup_lat.toFixed(4)},${t.pickup_lng.toFixed(4)}->${t.dropoff_lat.toFixed(4)},${t.dropoff_lng.toFixed(4)}`)
    .join('|');
  useEffect(() => {
    if (activeTrips.length === 0) return;
    let cancelled = false;
    void (async () => {
      const additions: Record<string, [number, number][]> = {};
      for (const tr of activeTrips) {
        const demoRoad = getDemoTripRoadGeometry(tr.id);
        if (demoRoad) {
          additions[tr.id] = demoRoad;
          continue;
        }
        if (activeTripRoutes[tr.id]) continue;
        const cacheKey = `${tr.pickup_lat.toFixed(5)},${tr.pickup_lng.toFixed(5)}->${tr.dropoff_lat.toFixed(5)},${tr.dropoff_lng.toFixed(5)}`;
        const cached = routeCacheRef.current.get(cacheKey);
        if (cached && cached.length >= 2) {
          additions[tr.id] = cached;
          continue;
        }
        const fetched = await fetchOsrmRoadGeometry(
          tr.pickup_lat,
          tr.pickup_lng,
          tr.dropoff_lat,
          tr.dropoff_lng
        );
        if (fetched && fetched.length >= 2) {
          routeCacheRef.current.set(cacheKey, fetched);
          additions[tr.id] = fetched;
        }
      }
      if (!cancelled && Object.keys(additions).length > 0) {
        setActiveTripRoutes((prev) => ({ ...prev, ...additions }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [activeTripKey]);

  // Auto-fit bounds so both pickup, dropoff, and road route are always framed cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map || isSearching || !pickup || !dropoff) return;
    const routeSignature = routeCoords && routeCoords.length >= 2
      ? `${routeCoords.length}:${routeCoords[0][0].toFixed(4)},${routeCoords[0][1].toFixed(4)}:${routeCoords[routeCoords.length - 1][0].toFixed(4)},${routeCoords[routeCoords.length - 1][1].toFixed(4)}`
      : 'pending';
    const fitKey = `${pickup.lat.toFixed(5)},${pickup.lng.toFixed(5)}:${dropoff.lat.toFixed(5)},${dropoff.lng.toFixed(5)}:${routeSignature}`;
    if (lastFittedKeyRef.current === fitKey) return;
    lastFittedKeyRef.current = fitKey;
    if (Date.now() < suppressFitUntilRef.current) return;

    const points: [number, number][] =
      routeCoords && routeCoords.length >= 2
        ? [...routeCoords, [pickup.lat, pickup.lng], [dropoff.lat, dropoff.lng]]
        : [
            [pickup.lat, pickup.lng],
            [dropoff.lat, dropoff.lng],
          ];
    if (highlightedDriver) {
      points.push([highlightedDriver.lat, highlightedDriver.lng]);
    }
    const bounds = L.latLngBounds(points);
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [52, 52], maxZoom: 15, animate: true });
    }
  }, [pickup?.lat, pickup?.lng, dropoff?.lat, dropoff?.lng, routeCoords, isSearching, highlightedDriver?.id]);

  // Ensure both assigned approaching driver and customer pickup stay framed when driver accepts or begins moving
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !highlightedDriver || !pickup || isSearching) return;
    if (activeTripStatus !== 'accepted' && activeTripStatus !== 'arrived') return;
    const key = `${highlightedDriver.id}:${activeTripStatus}`;
    if (lastDriverFitKeyRef.current === key) return;
    lastDriverFitKeyRef.current = key;
    const bounds = L.latLngBounds([
      [highlightedDriver.lat, highlightedDriver.lng],
      [pickup.lat, pickup.lng],
    ]);
    if (bounds.isValid()) {
      map.fitBounds(bounds, { padding: [52, 52], maxZoom: 16, animate: true });
    }
  }, [highlightedDriver?.id, activeTripStatus, pickup?.lat, pickup?.lng, isSearching]);

  // Smoothly focus pickup area when actively scanning for nearby Port Moresby cabs
  useEffect(() => {
    if (!mapRef.current || !isSearching || !pickup) return;
    const currentZoom = mapRef.current.getZoom();
    mapRef.current.flyTo([pickup.lat, pickup.lng], Math.max(currentZoom, 15), {
      animate: true,
      duration: 0.75,
    });
  }, [isSearching, pickup?.lat, pickup?.lng]);

  useEffect(() => {
    const group = layerGroupRef.current;
    if (!group) return;
    group.clearLayers();

    // Big yellow/amber demand heatmap circles intentionally removed per dispatch clarity request.

    // Active Emergency SOS Pins
    for (const sos of sosAlerts.filter((a) => a.status === 'active')) {
      L.marker([sos.lat, sos.lng], { icon: createPinIcon('sos'), zIndexOffset: 900 })
        .bindTooltip(
          `<strong>EMERGENCY SOS</strong> Â· ${escapeHtml(sos.user_name)}<br/>${escapeHtml(sos.note)}`,
          { direction: 'top', offset: [0, -14] }
        )
        .addTo(group);
    }

    // Update movement trails for all online vehicles and clear trails immediately when offline
    const presentOnlineDriverIds = new Set<string>();
    for (const drv of drivers) {
      if (!drv.is_online) {
        driverTrailsRef.current.delete(drv.id);
        continue;
      }
      presentOnlineDriverIds.add(drv.id);
      if (!isOnPortMoresbyLand(drv.lat, drv.lng)) continue;
      const trail = driverTrailsRef.current.get(drv.id) || [];
      const last = trail[trail.length - 1];
      if (!last || Math.abs(last[0] - drv.lat) > 0.00005 || Math.abs(last[1] - drv.lng) > 0.00005) {
        driverTrailsRef.current.set(drv.id, [...trail.slice(-19), [drv.lat, drv.lng]]);
      }
    }
    for (const trailId of Array.from(driverTrailsRef.current.keys())) {
      if (!presentOnlineDriverIds.has(trailId)) {
        driverTrailsRef.current.delete(trailId);
      }
    }

    // Active Trips (always use road-snapped polylines so lines follow streets and never cut across the bay)
    for (const trip of activeTrips) {
      const isTripSearching = trip.status === 'searching';
      const matchesPrimaryTrip =
        pickup &&
        dropoff &&
        Math.abs(trip.pickup_lat - pickup.lat) < 0.0005 &&
        Math.abs(trip.pickup_lng - pickup.lng) < 0.0005 &&
        Math.abs(trip.dropoff_lat - dropoff.lat) < 0.0005 &&
        Math.abs(trip.dropoff_lng - dropoff.lng) < 0.0005;

      const tripRoad = getDemoTripRoadGeometry(trip.id) || activeTripRoutes[trip.id] || null;
      if (!matchesPrimaryTrip && tripRoad && tripRoad.length >= 2) {
        addRoutePolyline(group, tripRoad, {
          color: isTripSearching ? '#fbbf24' : '#22c55e',
          weight: 3.5,
          dashArray: isTripSearching ? '6 6' : undefined,
        });
      }

      const assignedDriver = trip.driver_id
        ? drivers.find((d) => d.id === trip.driver_id) ||
          (typeof trip.driver_lat === 'number' && typeof trip.driver_lng === 'number'
            ? ({
                id: trip.driver_id,
                name: trip.driver_name || 'Assigned Driver',
                vehicle_plate: trip.vehicle_plate || '',
                vehicle_type: trip.vehicle_type || '',
                level: 'Silver',
                is_online: true,
                is_busy: true,
                status: 'approved',
                lat: trip.driver_lat,
                lng: trip.driver_lng,
              } as DriverRecord)
            : null)
        : null;

      // Draw remaining road-snapped route segment from the assigned driver toward the destination
      if (
        assignedDriver &&
        tripRoad &&
        tripRoad.length >= 2 &&
        (trip.status === 'accepted' || trip.status === 'arrived' || trip.status === 'started')
      ) {
        let closestIdx = 0;
        let bestDist = Number.POSITIVE_INFINITY;
        tripRoad.forEach(([ptLat, ptLng], i) => {
          const d = (ptLat - assignedDriver.lat) ** 2 + (ptLng - assignedDriver.lng) ** 2;
          if (d < bestDist) {
            bestDist = d;
            closestIdx = i;
          }
        });
        const remainingRoad = tripRoad.slice(closestIdx);
        if (remainingRoad.length >= 2) {
          addRoutePolyline(group, remainingRoad, {
            color: trip.status === 'started' ? '#10b981' : '#38bdf8',
            weight: 3.5,
            dashArray: trip.status === 'accepted' ? '6 5' : undefined,
          });
        }
      }

      const riderStatusText = TRIP_STATUS_LABELS[trip.status] || trip.status.toUpperCase();
      const etaText =
        trip.status === 'accepted' && typeof trip.driver_eta_min === 'number'
          ? ` Â· Driver ~${trip.driver_eta_min} min away`
          : '';
      L.marker([trip.pickup_lat, trip.pickup_lng], {
        icon: createPinIcon(isTripSearching ? 'searching' : 'pickup'),
        zIndexOffset: 280,
      })
        .bindTooltip(
          `<strong>${escapeHtml(trip.rider_name)}</strong> Â· ${escapeHtml(riderStatusText)}${escapeHtml(etaText)}<br/>${escapeHtml(
            trip.pickup_address
          )}${trip.driver_name ? ` Â· Cab: ${escapeHtml(trip.driver_name)} (${escapeHtml(trip.vehicle_plate || '')})` : ''}`,
          { direction: 'top', offset: [0, -10] }
        )
        .addTo(group);

      L.marker([trip.dropoff_lat, trip.dropoff_lng], { icon: createPinIcon('dropoff') })
        .bindTooltip(`Dropoff (${escapeHtml(trip.rider_name)}): ${escapeHtml(trip.dropoff_address)}`, {
          direction: 'top',
          offset: [0, -16],
        })
        .addTo(group);
    }

    // Live Rider / User Current Location Marker + Accuracy Halo (strictly separate from Pickup pin)
    if (userLocation) {
      if (userLocation.accuracy && userLocation.accuracy > 10) {
        L.circle([userLocation.lat, userLocation.lng], {
          radius: Math.max(25, Math.min(userLocation.accuracy, 400)),
          color: '#0ea5e9',
          weight: 1.5,
          opacity: 0.45,
          fillColor: '#38bdf8',
          fillOpacity: 0.1,
          interactive: false,
        }).addTo(group);
      }

      L.marker([userLocation.lat, userLocation.lng], {
        icon: createUserLocationIcon(),
        zIndexOffset: 340,
      })
        .bindTooltip(escapeHtml(userLocation.label || 'Live GPS Â· You are here'), {
          direction: 'top',
          offset: [0, -10],
        })
        .addTo(group);
    }

    if (pickup) {
      if (isSearching) {
        L.marker([pickup.lat, pickup.lng], {
          icon: createSearchRadarIcon(),
          interactive: false,
          zIndexOffset: 300,
        }).addTo(group);
      }
      const pickupMarker = L.marker([pickup.lat, pickup.lng], {
        icon: createPinIcon('pickup'),
        draggable: Boolean(pinsDraggable),
        zIndexOffset: isSearching ? 460 : 520,
      }).bindTooltip(
        `Pickup: ${escapeHtml(pickup.label || 'Selected Pickup')}${pinsDraggable ? ' (Drag to adjust)' : ''}`,
        { direction: 'top', offset: [0, -28] }
      );
      if (pinsDraggable) {
        pickupMarker.on('dragend', () => {
          const pos = pickupMarker.getLatLng();
          suppressFitUntilRef.current = Date.now() + 2000;
          onPickupMoveRef.current?.(
            Math.round(pos.lat * 100000) / 100000,
            Math.round(pos.lng * 100000) / 100000
          );
        });
      }
      pickupMarker.addTo(group);
    }
    if (dropoff) {
      const dropoffMarker = L.marker([dropoff.lat, dropoff.lng], {
        icon: createPinIcon('dropoff'),
        draggable: Boolean(pinsDraggable),
        zIndexOffset: 510,
      }).bindTooltip(
        `Drop-off: ${escapeHtml(dropoff.label || 'Selected Drop-off')}${pinsDraggable ? ' (Drag to adjust)' : ''}`,
        { direction: 'top', offset: [0, -28] }
      );
      if (pinsDraggable) {
        dropoffMarker.on('dragend', () => {
          const pos = dropoffMarker.getLatLng();
          suppressFitUntilRef.current = Date.now() + 2000;
          onDropoffMoveRef.current?.(
            Math.round(pos.lat * 100000) / 100000,
            Math.round(pos.lng * 100000) / 100000
          );
        });
      }
      dropoffMarker.addTo(group);
    }
    if (pickup && dropoff && routeCoords && routeCoords.length >= 2) {
      addRoutePolyline(
        group,
        routeCoords,
        isSearching
          ? { color: '#34d399', weight: 3.5, dashArray: '8 8' }
          : { color: '#22c55e', weight: 4 }
      );
    }

    const visibleDrivers = showOfflineDrivers
      ? drivers
      : drivers.filter((d) => (d.status === 'approved' && d.is_online) || d.id === highlightedDriverId);

    const activeTripByDriverId = new Map<string, TripRecord>();
    for (const tr of activeTrips) {
      if (tr.driver_id) activeTripByDriverId.set(tr.driver_id, tr);
    }

    const driverGroup = driverLayerGroupRef.current;
    const seenDriverIds = new Set<string>();
    const nowPerf = performance.now();

    for (const drv of visibleDrivers) {
      seenDriverIds.add(drv.id);
      const isHighlighted = highlightedDriverId === drv.id;
      const assignedTrip = activeTripByDriverId.get(drv.id);
      const effectiveTripStatus =
        (isHighlighted ? activeTripStatus : null) || assignedTrip?.status || drv.active_trip_status || null;
      const isBusy = Boolean(drv.is_online && (drv.is_busy || drv.availability_status === 'busy'));

      // Draw live movement breadcrumb trail for online moving vehicles
      const trail = driverTrailsRef.current.get(drv.id);
      if (trail && trail.length >= 2 && (drv.is_online || isHighlighted || assignedTrip)) {
        L.polyline(trail, {
          color: '#38bdf8',
          weight: 2.5,
          opacity: 0.75,
          dashArray: '3 5',
        }).addTo(group);
      }

      const gpsState = getDriverGpsState(drv, gpsNowTick);
      const gpsCopy = !drv.is_online
        ? 'Offline'
        : gpsState.stale
        ? `âš  Phone GPS signal lost (${gpsState.ageSec}s ago)`
        : gpsState.awaiting
        ? 'Awaiting first phone GPS ping'
        : `Phone GPS live (${gpsState.ageSec}s ago)`;
      const statusLabel = !drv.is_online
        ? 'Offline'
        : effectiveTripStatus === 'accepted'
        ? `En Route to Pickup${assignedTrip ? ` (${assignedTrip.rider_name})` : ''}`
        : effectiveTripStatus === 'arrived'
        ? `Arrived at Pickup${assignedTrip ? ` (${assignedTrip.rider_name})` : ''}`
        : effectiveTripStatus === 'started'
        ? `On Active Trip${assignedTrip ? ` (${assignedTrip.rider_name})` : ''}`
        : isBusy
        ? `Busy${drv.active_trip_status ? ` (${drv.active_trip_status})` : ' Â· On Active Trip'}`
        : 'Available Â· Ready for order';
      const tooltipHtml = `<strong>${escapeHtml(drv.name)}</strong> (${escapeHtml(drv.vehicle_plate)}) Â· ${escapeHtml(drv.level)}<br/>${escapeHtml(
        statusLabel
      )} Â· ${escapeHtml(drv.vehicle_type)}<br/><span style="color:${
        gpsState.stale ? '#ea580c' : gpsState.awaiting ? '#94a3b8' : '#16a34a'
      };font-weight:600;">${escapeHtml(gpsCopy)}</span>`;
      const zIndex = isHighlighted ? 550 : gpsState.stale ? 460 : assignedTrip ? 420 : drv.is_online ? (isBusy ? 180 : 240) : 50;
      const iconSig = `${drv.is_online}-${isBusy}-${effectiveTripStatus}-${isHighlighted}-${gpsState.stale}-${gpsState.awaiting}`;

      if (driverGroup) {
        const existing = driverMarkersRef.current.get(drv.id);
        if (existing) {
          // Smoothly move existing persistent marker without recreating it
          if (
            Math.abs(existing.toLat - drv.lat) > 0.000001 ||
            Math.abs(existing.toLng - drv.lng) > 0.000001
          ) {
            existing.fromLat = existing.currentLat;
            existing.fromLng = existing.currentLng;
            existing.toLat = drv.lat;
            existing.toLng = drv.lng;
            existing.startTs = nowPerf;
          }
          if (existing.lastSig !== iconSig) {
            existing.marker.setIcon(createDriverIcon(drv, isHighlighted, effectiveTripStatus, gpsState));
            existing.lastSig = iconSig;
          }
          existing.marker.setZIndexOffset(zIndex);
          existing.marker.setTooltipContent(tooltipHtml);
        } else {
          const marker = L.marker([drv.lat, drv.lng], {
            icon: createDriverIcon(drv, isHighlighted, effectiveTripStatus, gpsState),
            zIndexOffset: zIndex,
          });
          marker.bindTooltip(tooltipHtml, { direction: 'top', offset: [0, -14] });
          marker.addTo(driverGroup);
          driverMarkersRef.current.set(drv.id, {
            marker,
            fromLat: drv.lat,
            fromLng: drv.lng,
            toLat: drv.lat,
            toLng: drv.lng,
            currentLat: drv.lat,
            currentLng: drv.lng,
            startTs: nowPerf,
            lastSig: iconSig,
          });
        }
      }

      if (isHighlighted && driverTarget) {
        const approachPoints: L.LatLngExpression[] =
          driverApproachCoords && driverApproachCoords.length >= 2
            ? driverApproachCoords
            : [
                [drv.lat, drv.lng],
                [driverTarget.lat, driverTarget.lng],
              ];
        addRoutePolyline(group, approachPoints, {
          color: activeTripStatus === 'started' ? '#10b981' : '#38bdf8',
          weight: 3.5,
          dashArray: activeTripStatus === 'started' ? undefined : '6 5',
        });
      }
    }

    // Remove markers only for drivers that actually left the visible list
    for (const [id, entry] of Array.from(driverMarkersRef.current.entries())) {
      if (!seenDriverIds.has(id)) {
        driverGroup?.removeLayer(entry.marker);
        driverMarkersRef.current.delete(id);
      }
    }
  }, [drivers, showOfflineDrivers, pickup, dropoff, userLocation, routeCoords, driverApproachCoords, activeTrips, activeTripRoutes, heatmapZones, showHeatmap, sosAlerts, highlightedDriverId, activeTripStatus, driverTarget, isSearching, pinsDraggable, gpsNowTick]);

  return (
    <div
      className={`relative w-full ${heightClass} rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-900 shadow-xs`}
      style={{ minHeight: '420px' }}
    >
      <div ref={containerRef} className="w-full h-full" style={{ minHeight: '420px' }} />

      {/* Map View Switcher + PNG National Roads Overlay Toggle */}
      <div className="absolute top-3 right-3 z-[400] flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => setShowNationalRoads((v) => !v)}
          title="Toggle Port Moresby National Roads & Registered Arterials overlay"
          className={`px-2.5 py-1.5 text-[11px] font-semibold rounded-xl backdrop-blur-md border shadow-md transition-colors whitespace-nowrap ${
            showNationalRoads
              ? 'bg-amber-600/90 border-amber-400/50 text-white'
              : 'bg-slate-950/85 border-white/15 text-slate-200 hover:text-white'
          }`}
        >
          Nat&apos;l Roads
        </button>
        <div
          role="group"
          aria-label="Map layer mode"
          className="inline-flex items-center gap-0.5 rounded-xl bg-slate-950/85 backdrop-blur-md border border-white/15 p-1 shadow-md"
        >
          {(
            [
              { id: 'street', label: 'Street' },
              { id: 'hybrid', label: 'Satellite' },
              { id: 'satellite', label: 'Clean' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setMapStyle(mode.id)}
              className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg transition-colors whitespace-nowrap ${
                mapStyle === mode.id
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-200 hover:text-white hover:bg-white/10'
              }`}
            >
              {mode.label}
            </button>
          ))}
        </div>
      </div>

      {/* Locate Me Control */}
      {onLocateMe && (
        <button
          type="button"
          onClick={onLocateMe}
          disabled={locateBusy}
          title="Detect and center on my current location"
          className="absolute bottom-7 right-3 z-[400] min-h-[34px] px-2.5 py-1.5 rounded-md bg-slate-950/85 hover:bg-slate-900 text-white backdrop-blur-md border border-white/15 shadow-lg inline-flex items-center gap-1.5 text-[11px] font-semibold disabled:opacity-60"
        >
          <LocateFixed className={`w-3.5 h-3.5 ${userLocation ? 'text-sky-400' : 'text-emerald-400'} ${locateBusy ? 'animate-spin' : ''}`} />
          <span>{locateBusy ? 'Locatingâ€¦' : 'My Location'}</span>
        </button>
      )}

      {/* Map Legend */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-[400] flex flex-wrap items-center gap-2.5 px-2.5 py-1.5 rounded-xl bg-slate-950/80 backdrop-blur-md border border-white/15 text-[11px] font-medium text-white shadow-md">
        {pickup && (
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-blue-600 border border-white/90" />
            Pickup
          </span>
        )}
        {dropoff && (
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-green-600 border border-white/90" />
            Drop-off
          </span>
        )}
        {userLocation && (
          <span className="inline-flex items-center gap-1.5 text-sky-200">
            <span className="w-2.5 h-2.5 rounded-full bg-sky-400 border border-dashed border-white/80" />
            Your GPS
          </span>
        )}
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 border border-white/80" />
          Available
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-amber-500 border border-white/80" />
          Busy
        </span>
        {drivers.some((d) => getDriverGpsState(d, gpsNowTick).stale) && (
          <span className="inline-flex items-center gap-1.5 text-orange-300 font-semibold">
            <span className="w-2.5 h-2.5 rounded-full bg-orange-600 border border-dashed border-amber-100" />
            GPS Stale (&gt;30s)
          </span>
        )}
        {showOfflineDrivers && (
          <span className="inline-flex items-center gap-1.5 text-slate-300">
            <span className="w-2.5 h-2.5 rounded-full bg-slate-500 border border-white/80" />
            Offline
          </span>
        )}
      </div>

      {/* Clean map overlays â€” degraded tile notice intentionally removed */}

      {/* Rider Live Status & Assigned Driver Movement Overlay */}
      {riderStatusMonitor && (
        <div className="absolute top-3 left-14 right-3 sm:right-auto sm:max-w-xs z-[400] rounded-xl bg-slate-950/90 backdrop-blur-md border border-white/15 px-3 py-2.5 text-white shadow-lg space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold tracking-tight">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  riderStatusMonitor.statusTone === 'searching'
                    ? 'bg-amber-400 animate-ping'
                    : riderStatusMonitor.statusTone === 'accepted'
                    ? 'bg-sky-400 animate-pulse'
                    : riderStatusMonitor.statusTone === 'started'
                    ? 'bg-emerald-400 animate-pulse'
                    : 'bg-emerald-400'
                }`}
              />
              <span
                className={
                  riderStatusMonitor.statusTone === 'accepted'
                    ? 'text-sky-300'
                    : riderStatusMonitor.statusTone === 'searching'
                    ? 'text-amber-300'
                    : 'text-emerald-300'
                }
              >
                {riderStatusMonitor.statusLabel}
              </span>
            </span>
            {riderStatusMonitor.onFocusDriver && (
              <button
                type="button"
                onClick={riderStatusMonitor.onFocusDriver}
                className="px-2 py-0.5 rounded-md bg-white/10 hover:bg-white/20 text-[10px] font-semibold inline-flex items-center gap-1 shrink-0"
              >
                <Navigation className="w-2.5 h-2.5 text-sky-300" />
                Track
              </button>
            )}
          </div>
          <p className="text-xs font-semibold truncate">{riderStatusMonitor.title}</p>
          <p className="text-[11px] text-slate-300 truncate">{riderStatusMonitor.subtitle}</p>
          {riderStatusMonitor.telemetry && (
            <p className="text-[11px] font-mono text-sky-300 tabular-nums truncate">
              {riderStatusMonitor.telemetry}
            </p>
          )}
        </div>
      )}

      {/* Admin Live Active Rider Status & Moving Driver Monitor Overlay */}
      {showActiveTripsMonitor && activeTrips.length > 0 && !riderStatusMonitor && (
        <div className="absolute top-3 left-14 z-[400] max-w-[270px] sm:max-w-xs rounded-xl bg-slate-950/90 backdrop-blur-md border border-white/15 p-2.5 text-white shadow-lg space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px] font-bold uppercase tracking-wider text-slate-300 px-1">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse" />
              Rider Status &amp; Driver Motion ({activeTrips.length})
            </span>
          </div>
          <div className="space-y-1 max-h-36 overflow-y-auto pr-0.5">
            {activeTrips.slice(0, 5).map((tr) => {
              const drv = tr.driver_id ? drivers.find((d) => d.id === tr.driver_id) : null;
              const drvGps = drv ? getDriverGpsState(drv, gpsNowTick) : null;
              const dLat = drv?.lat ?? tr.driver_lat;
              const dLng = drv?.lng ?? tr.driver_lng;
              const isSelected = Boolean(tr.driver_id && highlightedDriverId === tr.driver_id);
              return (
                <button
                  key={tr.id}
                  type="button"
                  onClick={() => onSelectActiveTrip?.(tr, typeof dLat === 'number' ? dLat : undefined, typeof dLng === 'number' ? dLng : undefined)}
                  className={`w-full text-left px-2 py-1.5 rounded-lg border text-[11px] transition-colors ${
                    isSelected
                      ? 'bg-sky-600/30 border-sky-400/70'
                      : 'bg-white/5 hover:bg-white/10 border-white/10'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-semibold truncate">{tr.rider_name}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {drvGps?.stale && (
                        <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-orange-600/40 text-orange-200 border border-orange-400/40">
                          GPS {drvGps.ageSec}s
                        </span>
                      )}
                      <span
                        className={`px-1.5 py-0.5 rounded text-[9px] font-bold shrink-0 ${
                          tr.status === 'searching'
                            ? 'bg-amber-500/25 text-amber-300'
                            : tr.status === 'accepted'
                            ? 'bg-sky-500/25 text-sky-300'
                            : 'bg-emerald-500/25 text-emerald-300'
                        }`}
                      >
                        {TRIP_STATUS_LABELS[tr.status]}
                      </span>
                    </div>
                  </div>
                  <p className="text-[10px] text-slate-300 truncate mt-0.5">
                    {tr.driver_name
                      ? `${tr.driver_name} (${tr.vehicle_plate || 'Cab'})`
                      : 'Waiting for nearby cab'}
                    {tr.status === 'accepted' && typeof tr.driver_eta_min === 'number'
                      ? ` Â· ${tr.driver_distance_km ?? 'â€”'} km (~${tr.driver_eta_min}m)`
                      : ''}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Live Cab Search Radar Banner */}
      {isSearching && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 z-[400] max-w-[90%]">
          <div className="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-slate-950/85 backdrop-blur-md border border-emerald-400/35 text-white shadow-lg">
            <span className="relative flex h-2.5 w-2.5 shrink-0">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500" />
            </span>
            <span className="text-xs font-semibold tracking-tight truncate">
              {searchLabel || 'Scanning Port Moresby for nearby cabsâ€¦'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

