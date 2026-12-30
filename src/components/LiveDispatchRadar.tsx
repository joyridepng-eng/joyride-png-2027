import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import mapboxgl from 'mapbox-gl';
import 'mapbox-gl/dist/mapbox-gl.css';
import {
  AlertTriangle,
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  FlaskConical,
  Lock,
  Navigation,
  Phone,
  Radio,
  Route,
  Search,
  X,
} from 'lucide-react';
import { apiRequest, createJoyRideSocket } from '../lib/api';
import {
  createDemoDrivers,
  DEMO_ACTIVE_TRIP_COUNT,
  getPortMoresbyTrafficStatus,
  isOnPortMoresbyLand,
  POM_DEMO_CENTER,
  POM_DEMO_ZOOM,
  POM_ROAD_POLYLINES,
  snapDemoRoutesWithOsrm,
  stepDemoDriversByDelta,
  type DemoDriver,
} from '../lib/demoDrivers';
import type { DriverRecord, TripRecord } from '../shared/types';

interface LiveDispatchRadarProps {
  /** Optional back handler (e.g. return to Admin Console) */
  onBack?: () => void;
  /** Optional custom label for the back button */
  backLabel?: string;
  /** Authenticated Admin JWT required for Live Mode operational feed */
  adminToken?: string | null;
  /** Initial mode — strictly defaults to 'live' */
  initialMode?: 'live' | 'demo';
}

type RadarUnitStatus = 'online' | 'on_trip' | 'stale' | 'offline';

interface RadarUnit {
  id: string;
  name: string;
  plate: string;
  phone: string;
  vehicleModel: string;
  suburb: string;
  status: RadarUnitStatus;
  lat: number;
  lng: number;
  heading: number;
  speed: number;
  dwellRemainingSec: number;
  lastUpdated: string;
  lastLocTs: number;
  trail: [number, number][]; // [lng, lat]
  isDemo: boolean;
  socketConnected?: boolean;
  gpsAgeSec?: number | null;
}

interface LiveAvailability {
  online: number;
  available: number;
  busy: number;
  stale: number;
  offline: number;
  queued_trips: number;
}

/**
 * Port Moresby center: [-9.478, 147.149]. Mapbox GL JS requires [lng, lat] order.
 */
const POM_CENTER_LNG_LAT: [number, number] = [POM_DEMO_CENTER.lng, POM_DEMO_CENTER.lat];
const TELEMETRY_SYNC_MS = 1000;
const OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const LIVE_INTERP_MS = 1800;

const MAPBOX_TOKEN = (import.meta.env.VITE_MAPBOX_ACCESS_TOKEN as string | undefined)?.trim() || '';

function resolveMapStyle(): string | mapboxgl.StyleSpecification {
  if (MAPBOX_TOKEN) {
    return 'mapbox://styles/mapbox/dark-v11';
  }
  return {
    version: 8,
    name: 'JoyRide PNG OpenStreetMap',
    sources: {
      osm: {
        type: 'raster',
        tiles: [OSM_TILE_URL],
        tileSize: 256,
        attribution: '&copy; OpenStreetMap contributors',
      },
    },
    layers: [
      {
        id: 'radar-bg',
        type: 'background',
        paint: {
          'background-color': '#0b1118',
        },
      },
      {
        id: 'osm-tiles',
        type: 'raster',
        source: 'osm',
        minzoom: 0,
        maxzoom: 19,
        paint: {
          'raster-brightness-max': 0.85,
          'raster-contrast': 0.12,
          'raster-saturation': -0.25,
        },
      },
    ],
  };
}

function getMarkerColors(status: RadarUnitStatus): {
  label: string;
  color: string;
  badgeBg: string;
  badgeText: string;
} {
  if (status === 'on_trip') {
    return {
      label: 'On Trip',
      color: '#eab308',
      badgeBg: 'rgba(234, 179, 8, 0.18)',
      badgeText: '#facc15',
    };
  }
  if (status === 'stale') {
    return {
      label: 'Stale GPS',
      color: '#94a3b8',
      badgeBg: 'rgba(148, 163, 184, 0.18)',
      badgeText: '#cbd5e1',
    };
  }
  if (status === 'offline') {
    return {
      label: 'Offline',
      color: '#64748b',
      badgeBg: 'rgba(100, 116, 139, 0.18)',
      badgeText: '#94a3b8',
    };
  }
  return {
    label: 'Online',
    color: '#22c55e',
    badgeBg: 'rgba(34, 197, 94, 0.18)',
    badgeText: '#4ade80',
  };
}

function demoDriverToUnit(drv: DemoDriver): RadarUnit {
  return {
    id: drv.id,
    name: drv.name,
    plate: drv.plate,
    phone: drv.phone,
    vehicleModel: drv.vehicleModel,
    suburb: `${drv.suburb} · ${drv.trafficZone}`,
    status: drv.onTrip ? 'on_trip' : 'online',
    lat: drv.lat,
    lng: drv.lng,
    heading: drv.heading,
    speed: drv.speed,
    dwellRemainingSec: drv.dwellRemainingSec,
    lastUpdated: drv.lastUpdated,
    lastLocTs: drv.last_loc_ts,
    trail: drv.trail,
    isDemo: true,
  };
}

function liveDriverToUnit(
  drv: DriverRecord,
  existingTrail: [number, number][] = [],
  existingHeading = 0,
  existingSpeed = 0
): RadarUnit {
  const status: RadarUnitStatus = !drv.is_online
    ? 'offline'
    : drv.is_busy
    ? 'on_trip'
    : drv.gps_stale
    ? 'stale'
    : 'online';
  const lastLocTs = typeof drv.last_loc_ts === 'number' ? drv.last_loc_ts : 0;
  const lastUpdated = lastLocTs > 0 ? new Date(lastLocTs).toISOString() : new Date(0).toISOString();
  return {
    id: drv.id,
    name: drv.name,
    plate: drv.vehicle_plate || 'N/A',
    phone: drv.phone || drv.masked_phone || '—',
    vehicleModel: drv.vehicle_type || 'Standard Taxi',
    suburb: drv.gps_stale
      ? 'Signal stale'
      : drv.socket_connected
      ? 'Connected'
      : drv.is_online
      ? 'HTTP sync'
      : 'Offline',
    status,
    lat: typeof drv.lat === 'number' ? drv.lat : POM_DEMO_CENTER.lat,
    lng: typeof drv.lng === 'number' ? drv.lng : POM_DEMO_CENTER.lng,
    heading: existingHeading,
    speed: existingSpeed,
    dwellRemainingSec: 0,
    lastUpdated,
    lastLocTs,
    trail: existingTrail,
    isDemo: false,
    socketConnected: Boolean(drv.socket_connected),
    gpsAgeSec: drv.gps_age_sec ?? null,
  };
}

function shortestAngleDelta(fromDeg: number, toDeg: number): number {
  let diff = ((toDeg - fromDeg + 540) % 360) - 180;
  if (diff < -180) diff += 360;
  return diff;
}

function formatRelativeTime(isoString: string, lastLocTs: number, nowTs: number): string {
  if (!lastLocTs || lastLocTs <= 0) return 'No GPS';
  const diffSec = Math.max(0, Math.round((nowTs - new Date(isoString).getTime()) / 1000));
  if (diffSec < 2) return 'Just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ago`;
}

function formatClockTime(isoString: string, lastLocTs: number): string {
  if (!lastLocTs || lastLocTs <= 0) return '—';
  return new Date(isoString).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function buildTrailsGeoJson(units: RadarUnit[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: units
      .map((u) => ({
        unit: u,
        safeTrail: u.trail.filter(([lng, lat]) => isOnPortMoresbyLand(lat, lng)),
      }))
      .filter(({ safeTrail }) => safeTrail.length >= 2)
      .map(({ unit: u, safeTrail }) => ({
        type: 'Feature',
        properties: {
          id: u.id,
          color: getMarkerColors(u.status).color,
        },
        geometry: {
          type: 'LineString',
          coordinates: safeTrail,
        },
      })),
  };
}

function buildTrailPointsGeoJson(units: RadarUnit[]): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = [];
  for (const u of units) {
    const safeTrail = u.trail.filter(([lng, lat]) => isOnPortMoresbyLand(lat, lng));
    if (safeTrail.length < 2) continue;
    const history = safeTrail.slice(0, -1);
    const color = getMarkerColors(u.status).color;
    history.forEach((coord, i) => {
      features.push({
        type: 'Feature',
        properties: {
          id: u.id,
          color,
          opacity: Number((0.3 + (i / Math.max(1, history.length)) * 0.55).toFixed(2)),
        },
        geometry: {
          type: 'Point',
          coordinates: coord,
        },
      });
    });
  }
  return { type: 'FeatureCollection', features };
}

function buildDemoActiveTripRoutesGeoJson(): GeoJSON.FeatureCollection {
  const routes: Array<{ id: string; label: string; coords: [number, number][] }> = [
    {
      id: 'demo-trip-01',
      label: 'Mary K / Peter M - DEMO',
      coords: POM_ROAD_POLYLINES.trip_waigani_town,
    },
    {
      id: 'demo-trip-02',
      label: 'Joseph L / Steven Y - DEMO',
      coords: POM_ROAD_POLYLINES.trip_gordons_boroko,
    },
  ];
  return {
    type: 'FeatureCollection',
    features: routes.map((r) => ({
      type: 'Feature',
      properties: { id: r.id, label: r.label },
      geometry: {
        type: 'LineString',
        coordinates: r.coords
          .filter(([lat, lng]) => isOnPortMoresbyLand(lat, lng))
          .map(([lat, lng]) => [lng, lat]),
      },
    })),
  };
}

function buildEmptyGeoJson(): GeoJSON.FeatureCollection {
  return { type: 'FeatureCollection', features: [] };
}

function createDriverMarkerElement(
  unit: RadarUnit,
  isSelected: boolean,
  onSelect: (driverId: string) => void
): {
  root: HTMLButtonElement;
  rotator: HTMLDivElement;
  plateLabel: HTMLSpanElement;
  halo: HTMLSpanElement;
  bodyPath: SVGPathElement;
} {
  const meta = getMarkerColors(unit.status);

  const root = document.createElement('button');
  root.type = 'button';
  root.className = 'joyride-radar-marker';
  root.setAttribute('aria-label', `${unit.name} (${unit.plate})`);
  root.style.width = '40px';
  root.style.height = '40px';
  root.style.display = 'flex';
  root.style.alignItems = 'center';
  root.style.justifyContent = 'center';
  root.style.background = 'transparent';
  root.style.border = 'none';
  root.style.padding = '0';
  root.style.cursor = 'pointer';
  root.style.position = 'relative';

  const halo = document.createElement('span');
  halo.style.position = 'absolute';
  halo.style.inset = isSelected ? '0px' : '4px';
  halo.style.borderRadius = '9999px';
  halo.style.border = isSelected ? `2px solid ${meta.color}` : '1px solid transparent';
  halo.style.background = isSelected ? meta.badgeBg : 'transparent';
  halo.style.boxShadow = isSelected ? `0 0 18px ${meta.color}66` : 'none';
  halo.style.pointerEvents = 'none';
  root.appendChild(halo);

  const rotator = document.createElement('div');
  rotator.style.width = '30px';
  rotator.style.height = '30px';
  rotator.style.display = 'flex';
  rotator.style.alignItems = 'center';
  rotator.style.justifyContent = 'center';
  rotator.style.transform = `rotate(${unit.heading}deg)`;
  rotator.style.willChange = 'transform';

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 28 28');
  svg.setAttribute('width', '28');
  svg.setAttribute('height', '28');
  svg.style.filter = 'drop-shadow(0 2px 5px rgba(0, 0, 0, 0.72))';

  const bodyPath = document.createElementNS(svgNS, 'path');
  bodyPath.setAttribute(
    'd',
    'M14 2.2C10.9 2.2 8.7 3.8 8.3 6.8L7.6 12.2L7.6 19.6C7.6 22.8 9.9 25.4 14 25.4C18.1 25.4 20.4 22.8 20.4 19.6L20.4 12.2L19.7 6.8C19.3 3.8 17.1 2.2 14 2.2Z'
  );
  bodyPath.setAttribute('fill', meta.color);
  bodyPath.setAttribute('stroke', '#090d12');
  bodyPath.setAttribute('stroke-width', '1.6');
  svg.appendChild(bodyPath);

  const windshield = document.createElementNS(svgNS, 'path');
  windshield.setAttribute('d', 'M9.7 9.4C11.1 8.2 16.9 8.2 18.3 9.4L17.6 12.4H10.4L9.7 9.4Z');
  windshield.setAttribute('fill', '#0b1220');
  windshield.setAttribute('opacity', '0.88');
  svg.appendChild(windshield);

  const rearGlass = document.createElementNS(svgNS, 'path');
  rearGlass.setAttribute('d', 'M10.4 19.6H17.6L17.0 21.8C15.2 22.5 12.8 22.5 11.0 21.8L10.4 19.6Z');
  rearGlass.setAttribute('fill', '#0b1220');
  rearGlass.setAttribute('opacity', '0.78');
  svg.appendChild(rearGlass);

  const headlightL = document.createElementNS(svgNS, 'rect');
  headlightL.setAttribute('x', '9.6');
  headlightL.setAttribute('y', '3.9');
  headlightL.setAttribute('width', '2.4');
  headlightL.setAttribute('height', '1.2');
  headlightL.setAttribute('rx', '0.6');
  headlightL.setAttribute('fill', '#f8fafc');
  svg.appendChild(headlightL);

  const headlightR = document.createElementNS(svgNS, 'rect');
  headlightR.setAttribute('x', '16.0');
  headlightR.setAttribute('y', '3.9');
  headlightR.setAttribute('width', '2.4');
  headlightR.setAttribute('height', '1.2');
  headlightR.setAttribute('rx', '0.6');
  headlightR.setAttribute('fill', '#f8fafc');
  svg.appendChild(headlightR);

  rotator.appendChild(svg);
  root.appendChild(rotator);

  const plateLabel = document.createElement('span');
  plateLabel.textContent = unit.plate;
  plateLabel.style.position = 'absolute';
  plateLabel.style.top = '37px';
  plateLabel.style.left = '50%';
  plateLabel.style.transform = 'translateX(-50%)';
  plateLabel.style.fontFamily = 'var(--font-mono)';
  plateLabel.style.fontSize = '9.5px';
  plateLabel.style.fontWeight = '700';
  plateLabel.style.lineHeight = '1';
  plateLabel.style.letterSpacing = '0.02em';
  plateLabel.style.whiteSpace = 'nowrap';
  plateLabel.style.color = isSelected ? '#ffffff' : '#f1f5f9';
  plateLabel.style.background = 'rgba(9, 13, 18, 0.9)';
  plateLabel.style.border = `1px solid ${isSelected ? meta.color : 'rgba(148, 163, 184, 0.35)'}`;
  plateLabel.style.padding = '2px 5px';
  plateLabel.style.borderRadius = '4px';
  plateLabel.style.pointerEvents = 'none';
  root.appendChild(plateLabel);

  root.addEventListener('click', (e) => {
    e.stopPropagation();
    onSelect(unit.id);
  });

  return { root, rotator, plateLabel, halo, bodyPath };
}

function buildDriverPopupElement(unit: RadarUnit, nowTs: number): HTMLDivElement {
  const meta = getMarkerColors(unit.status);
  const card = document.createElement('div');
  card.style.minWidth = '232px';
  card.style.padding = '12px 14px';
  card.style.color = '#e2e8f0';
  card.style.fontFamily = 'var(--font-sans)';

  const topRow = document.createElement('div');
  topRow.style.display = 'flex';
  topRow.style.alignItems = 'flex-start';
  topRow.style.justifyContent = 'space-between';
  topRow.style.gap = '10px';
  topRow.style.marginBottom = '10px';

  const nameBlock = document.createElement('div');
  const nameEl = document.createElement('div');
  nameEl.textContent = unit.name;
  nameEl.style.fontSize = '14px';
  nameEl.style.fontWeight = '700';
  nameEl.style.color = '#ffffff';
  nameEl.style.lineHeight = '1.2';
  nameBlock.appendChild(nameEl);

  const subEl = document.createElement('div');
  subEl.textContent = `${unit.vehicleModel} · ${unit.suburb}`;
  subEl.style.fontSize = '11px';
  subEl.style.color = '#94a3b8';
  subEl.style.marginTop = '3px';
  nameBlock.appendChild(subEl);

  topRow.appendChild(nameBlock);

  const statusTag = document.createElement('span');
  statusTag.textContent = unit.isDemo ? `${meta.label} · DEMO` : meta.label;
  statusTag.style.fontSize = '10.5px';
  statusTag.style.fontWeight = '600';
  statusTag.style.color = unit.isDemo ? '#fbbf24' : meta.badgeText;
  statusTag.style.whiteSpace = 'nowrap';
  topRow.appendChild(statusTag);

  card.appendChild(topRow);

  const divider = document.createElement('div');
  divider.style.height = '1px';
  divider.style.background = 'rgba(148, 163, 184, 0.16)';
  divider.style.marginBottom = '9px';
  card.appendChild(divider);

  const grid = document.createElement('div');
  grid.style.display = 'grid';
  grid.style.gridTemplateColumns = 'auto 1fr';
  grid.style.columnGap = '12px';
  grid.style.rowGap = '5px';
  grid.style.fontSize = '11.5px';

  const addRow = (label: string, value: string, isMono = false) => {
    const k = document.createElement('span');
    k.textContent = label;
    k.style.color = '#94a3b8';
    grid.appendChild(k);

    const v = document.createElement('span');
    v.textContent = value;
    v.style.color = '#f8fafc';
    v.style.fontWeight = '600';
    v.style.textAlign = 'right';
    v.style.fontVariantNumeric = 'tabular-nums';
    if (isMono) v.style.fontFamily = 'var(--font-mono)';
    grid.appendChild(v);
  };

  addRow('Mode', unit.isDemo ? 'DEMO (Simulated)' : 'LIVE (Operational)', false);
  addRow('Plate No', unit.plate, true);
  addRow('Phone', unit.phone, true);
  addRow(
    'Speed',
    unit.dwellRemainingSec > 0 ? `${unit.speed} km/h (Pause)` : `${unit.speed} km/h`,
    true
  );
  addRow(
    'Last Update',
    `${formatClockTime(unit.lastUpdated, unit.lastLocTs)} (${formatRelativeTime(
      unit.lastUpdated,
      unit.lastLocTs,
      nowTs
    )})`,
    true
  );

  card.appendChild(grid);
  return card;
}

interface MarkerAnimState {
  marker: mapboxgl.Marker;
  rotator: HTMLDivElement;
  plateLabel: HTMLSpanElement;
  root: HTMLButtonElement;
  halo: HTMLSpanElement;
  bodyPath: SVGPathElement;
  fromLng: number;
  fromLat: number;
  toLng: number;
  toLat: number;
  currentLng: number;
  currentLat: number;
  fromHeading: number;
  toHeading: number;
  currentHeading: number;
  startTs: number;
}

export function LiveDispatchRadar({
  onBack,
  backLabel = 'Admin Console',
  adminToken = null,
  initialMode = 'live',
}: LiveDispatchRadarProps) {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<mapboxgl.Map | null>(null);
  const popupRef = useRef<mapboxgl.Popup | null>(null);
  const markersRef = useRef<Map<string, MarkerAnimState>>(new Map());
  const rafRef = useRef<number | null>(null);
  const styleReadyRef = useRef(false);

  const allowDemoMode = !import.meta.env.PROD || import.meta.env.VITE_ALLOW_DEMO_MODE === 'true';
  const safeInitialMode: 'live' | 'demo' = allowDemoMode ? initialMode : 'live';
  const [dispatchMode, setDispatchMode] = useState<'live' | 'demo'>(safeInitialMode);
  const [socketConnected, setSocketConnected] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [liveDrivers, setLiveDrivers] = useState<DriverRecord[]>([]);
  const [liveTrips, setLiveTrips] = useState<TripRecord[]>([]);
  const [liveAvailability, setLiveAvailability] = useState<LiveAvailability | null>(null);
  const [demoDrivers, setDemoDrivers] = useState<DemoDriver[]>(() =>
    safeInitialMode === 'demo' ? createDemoDrivers() : []
  );

  const [searchQuery, setSearchQuery] = useState('');
  const [showTrails, setShowTrails] = useState(true);
  const [selectedDriverId, setSelectedDriverId] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [nowTs, setNowTs] = useState(() => Date.now());
  const [mapError, setMapError] = useState<string | null>(null);

  const dispatchModeRef = useRef<'live' | 'demo'>(dispatchMode);
  const demoDriversRef = useRef<DemoDriver[]>(demoDrivers);
  const liveUnitsMapRef = useRef<Map<string, RadarUnit>>(new Map());
  const unitsRef = useRef<RadarUnit[]>([]);
  const selectedIdRef = useRef<string | null>(selectedDriverId);
  const showTrailsRef = useRef<boolean>(showTrails);

  const isDemoMode = dispatchMode === 'demo';

  useEffect(() => {
    dispatchModeRef.current = dispatchMode;
  }, [dispatchMode]);

  useEffect(() => {
    selectedIdRef.current = selectedDriverId;
  }, [selectedDriverId]);

  useEffect(() => {
    showTrailsRef.current = showTrails;
  }, [showTrails]);

  useEffect(() => {
    const timer = window.setInterval(() => setNowTs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  // Load real live operational feed strictly when in Live Mode with an Admin JWT
  const loadLiveOverview = useCallback(async () => {
    if (!adminToken) {
      setLiveDrivers([]);
      setLiveTrips([]);
      setLiveAvailability(null);
      return;
    }
    try {
      setLiveError(null);
      const ov = await apiRequest<{
        drivers: DriverRecord[];
        active_trips: TripRecord[];
        availability?: LiveAvailability;
      }>('/api/live/overview?mode=live', { token: adminToken });
      setLiveDrivers(ov.drivers || []);
      setLiveTrips(ov.active_trips || []);
      setLiveAvailability(ov.availability || null);
    } catch (err) {
      setLiveError(err instanceof Error ? err.message : 'Unable to load live dispatch feed.');
    }
  }, [adminToken]);

  useEffect(() => {
    if (dispatchMode !== 'live') return;
    if (!adminToken) {
      setSocketConnected(false);
      setLiveDrivers([]);
      setLiveTrips([]);
      setLiveAvailability(null);
      return;
    }

    void loadLiveOverview();
    const socket = createJoyRideSocket('admin', 'radar_live', adminToken);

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
        trip_status?: TripRecord['status'] | null;
        heading_deg?: number | null;
        speed_kmh?: number | null;
        driver_updated_at?: string | null;
      }) => {
        const now = Date.now();
        const existing = liveUnitsMapRef.current.get(payload.driver_id);
        const nextTrail: [number, number][] = isOnPortMoresbyLand(payload.lat, payload.lng)
          ? [...(existing?.trail || []), [payload.lng, payload.lat] as [number, number]].slice(-10)
          : existing?.trail || [];
        if (existing) {
          existing.trail = nextTrail;
          existing.heading =
            typeof payload.heading_deg === 'number' ? payload.heading_deg : existing.heading;
          existing.speed =
            typeof payload.speed_kmh === 'number' ? Math.round(payload.speed_kmh) : existing.speed;
          existing.lastLocTs = now;
          existing.lastUpdated = payload.driver_updated_at || new Date(now).toISOString();
        }

        const entry = markersRef.current.get(payload.driver_id);
        if (entry && dispatchModeRef.current === 'live') {
          entry.fromLng = entry.currentLng;
          entry.fromLat = entry.currentLat;
          entry.toLng = payload.lng;
          entry.toLat = payload.lat;
          entry.fromHeading = entry.currentHeading;
          entry.toHeading =
            typeof payload.heading_deg === 'number' ? payload.heading_deg : entry.currentHeading;
          entry.startTs = performance.now();
        }

        setLiveDrivers((prev) =>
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
                  last_loc_ts: now,
                  gps_stale: false,
                  gps_age_sec: 0,
                }
              : d
          )
        );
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
        setLiveDrivers((prev) =>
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

    socket.on('driver:online_status', () => void loadLiveOverview());
    socket.on('trip:requested', () => void loadLiveOverview());
    socket.on('trip:accepted', () => void loadLiveOverview());
    socket.on('trip:status_changed', () => void loadLiveOverview());

    return () => {
      socket.disconnect();
      setSocketConnected(false);
    };
  }, [dispatchMode, adminToken, loadLiveOverview]);

  // Manage demo fleet lifecycle strictly when user explicitly selects Demo Mode
  useEffect(() => {
    if (dispatchMode !== 'demo') {
      demoDriversRef.current = [];
      setDemoDrivers([]);
      return;
    }
    const created = demoDriversRef.current.length > 0 ? demoDriversRef.current : createDemoDrivers();
    demoDriversRef.current = created;
    setDemoDrivers(created);
    void snapDemoRoutesWithOsrm();
  }, [dispatchMode]);

  // Build unified display units strictly from the active mode
  const units = useMemo<RadarUnit[]>(() => {
    if (isDemoMode) {
      return demoDrivers.map(demoDriverToUnit);
    }
    const nextMap = new Map<string, RadarUnit>();
    const list: RadarUnit[] = [];
    for (const drv of liveDrivers) {
      if (drv.status !== 'approved') continue;
      if (typeof drv.lat !== 'number' || typeof drv.lng !== 'number') continue;
      const prev = liveUnitsMapRef.current.get(drv.id);
      const trail =
        prev && prev.trail.length > 0
          ? prev.trail
          : isOnPortMoresbyLand(drv.lat, drv.lng)
          ? ([[drv.lng, drv.lat]] as [number, number][])
          : [];
      const unit = liveDriverToUnit(drv, trail, prev?.heading ?? 0, prev?.speed ?? 0);
      nextMap.set(unit.id, unit);
      list.push(unit);
    }
    liveUnitsMapRef.current = nextMap;
    return list;
  }, [isDemoMode, demoDrivers, liveDrivers]);

  useEffect(() => {
    unitsRef.current = units;
  }, [units]);

  const handleSelectDriver = useCallback((driverId: string) => {
    setSelectedDriverId(driverId);
    const unit = unitsRef.current.find((d) => d.id === driverId);
    const map = mapRef.current;
    if (!unit || !map) return;

    const entry = markersRef.current.get(driverId);
    const targetLng = entry ? entry.currentLng : unit.lng;
    const targetLat = entry ? entry.currentLat : unit.lat;

    map.flyTo({
      center: [targetLng, targetLat],
      zoom: Math.max(map.getZoom(), 13.5),
      speed: 1.15,
      curve: 1.25,
      essential: true,
    });

    if (!popupRef.current) {
      popupRef.current = new mapboxgl.Popup({
        offset: [0, -18],
        closeButton: true,
        closeOnClick: false,
        className: 'joyride-mapbox-popup',
        maxWidth: '280px',
      });
      popupRef.current.on('close', () => {
        if (selectedIdRef.current) {
          setSelectedDriverId(null);
        }
      });
    }

    popupRef.current
      .setLngLat([targetLng, targetLat])
      .setDOMContent(buildDriverPopupElement(unit, Date.now()))
      .addTo(map);
  }, []);

  const handleRecenter = useCallback(() => {
    mapRef.current?.flyTo({
      center: POM_CENTER_LNG_LAT,
      zoom: POM_DEMO_ZOOM,
      bearing: 0,
      pitch: 0,
      speed: 1.1,
      essential: true,
    });
  }, []);

  const syncTrailsOnMap = useCallback((list: RadarUnit[], visible: boolean, demo: boolean) => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;

    const routeSource = map.getSource('active-trip-routes') as mapboxgl.GeoJSONSource | undefined;
    if (routeSource) {
      routeSource.setData(demo ? buildDemoActiveTripRoutesGeoJson() : buildEmptyGeoJson());
    }

    const lineSource = map.getSource('driver-trails') as mapboxgl.GeoJSONSource | undefined;
    const pointSource = map.getSource('driver-trail-points') as mapboxgl.GeoJSONSource | undefined;

    if (lineSource) {
      lineSource.setData(buildTrailsGeoJson(list));
    }
    if (pointSource) {
      pointSource.setData(buildTrailPointsGeoJson(list));
    }

    const vis = visible ? 'visible' : 'none';
    if (map.getLayer('driver-trails-line')) {
      map.setLayoutProperty('driver-trails-line', 'visibility', vis);
    }
    if (map.getLayer('driver-trail-points-layer')) {
      map.setLayoutProperty('driver-trail-points-layer', 'visibility', vis);
    }
  }, []);

  // Reconcile persistent Mapbox markers whenever active units or selection change
  const reconcileMarkers = useCallback(
    (list: RadarUnit[], selectedId: string | null) => {
      const map = mapRef.current;
      if (!map) return;

      const activeIds = new Set(list.map((u) => u.id));
      for (const [id, entry] of markersRef.current.entries()) {
        if (!activeIds.has(id)) {
          entry.marker.remove();
          markersRef.current.delete(id);
        }
      }

      const startNow = performance.now();
      for (const unit of list) {
        const meta = getMarkerColors(unit.status);
        const isSelected = selectedId === unit.id;
        const existing = markersRef.current.get(unit.id);

        if (!existing) {
          const { root, rotator, plateLabel, halo, bodyPath } = createDriverMarkerElement(
            unit,
            isSelected,
            handleSelectDriver
          );
          const marker = new mapboxgl.Marker({ element: root, anchor: 'center' })
            .setLngLat([unit.lng, unit.lat])
            .addTo(map);
          markersRef.current.set(unit.id, {
            marker,
            rotator,
            plateLabel,
            root,
            halo,
            bodyPath,
            fromLng: unit.lng,
            fromLat: unit.lat,
            toLng: unit.lng,
            toLat: unit.lat,
            currentLng: unit.lng,
            currentLat: unit.lat,
            fromHeading: unit.heading,
            toHeading: unit.heading,
            currentHeading: unit.heading,
            startTs: startNow,
          });
        } else {
          existing.bodyPath.setAttribute('fill', meta.color);
          existing.halo.style.inset = isSelected ? '0px' : '4px';
          existing.halo.style.border = isSelected ? `2px solid ${meta.color}` : '1px solid transparent';
          existing.halo.style.background = isSelected ? meta.badgeBg : 'transparent';
          existing.halo.style.boxShadow = isSelected ? `0 0 18px ${meta.color}66` : 'none';
          existing.plateLabel.textContent = unit.plate;
          existing.plateLabel.style.color = isSelected ? '#ffffff' : '#f1f5f9';
          existing.plateLabel.style.border = `1px solid ${
            isSelected ? meta.color : 'rgba(148, 163, 184, 0.35)'
          }`;
          existing.root.style.zIndex = isSelected
            ? '20'
            : unit.status === 'on_trip'
            ? '14'
            : unit.status === 'online'
            ? '10'
            : '6';
          existing.toLng = unit.lng;
          existing.toLat = unit.lat;
          existing.toHeading = unit.heading;
        }
      }
    },
    [handleSelectDriver]
  );

  // Initialize Mapbox GL JS canvas once
  useEffect(() => {
    const container = mapContainerRef.current;
    if (!container) return;

    if (MAPBOX_TOKEN) {
      mapboxgl.accessToken = MAPBOX_TOKEN;
    }

    let map: mapboxgl.Map;
    try {
      map = new mapboxgl.Map({
        container,
        style: resolveMapStyle(),
        center: POM_CENTER_LNG_LAT,
        zoom: POM_DEMO_ZOOM,
        attributionControl: true,
        trackResize: true,
      });
    } catch (err) {
      setMapError(
        err instanceof Error
          ? err.message
          : 'Unable to initialize Mapbox WebGL canvas in this browser.'
      );
      return;
    }

    mapRef.current = map;

    map.addControl(
      new mapboxgl.NavigationControl({ showCompass: true, visualizePitch: false }),
      'bottom-right'
    );

    map.on('click', () => {
      if (popupRef.current?.isOpen()) {
        popupRef.current.remove();
      }
      setSelectedDriverId(null);
    });

    map.on('load', () => {
      styleReadyRef.current = true;

      map.addSource('active-trip-routes', {
        type: 'geojson',
        data:
          dispatchModeRef.current === 'demo'
            ? buildDemoActiveTripRoutesGeoJson()
            : buildEmptyGeoJson(),
      });

      map.addLayer({
        id: 'active-trip-routes-casing',
        type: 'line',
        source: 'active-trip-routes',
        layout: {
          'line-join': 'round',
          'line-cap': 'round',
        },
        paint: {
          'line-color': '#090d12',
          'line-width': 6,
          'line-opacity': 0.55,
        },
      });

      map.addLayer({
        id: 'active-trip-routes-line',
        type: 'line',
        source: 'active-trip-routes',
        layout: {
          'line-join': 'round',
          'line-cap': 'round',
        },
        paint: {
          'line-color': '#eab308',
          'line-width': 3,
          'line-opacity': 0.85,
        },
      });

      map.addSource('driver-trails', {
        type: 'geojson',
        data: buildTrailsGeoJson(unitsRef.current),
      });

      map.addSource('driver-trail-points', {
        type: 'geojson',
        data: buildTrailPointsGeoJson(unitsRef.current),
      });

      map.addLayer({
        id: 'driver-trails-line',
        type: 'line',
        source: 'driver-trails',
        layout: {
          'line-join': 'round',
          'line-cap': 'round',
          visibility: showTrailsRef.current ? 'visible' : 'none',
        },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': 2.5,
          'line-opacity': 0.75,
          'line-dasharray': [1.6, 1.4],
        },
      });

      map.addLayer({
        id: 'driver-trail-points-layer',
        type: 'circle',
        source: 'driver-trail-points',
        layout: {
          visibility: showTrailsRef.current ? 'visible' : 'none',
        },
        paint: {
          'circle-radius': 3,
          'circle-color': ['get', 'color'],
          'circle-opacity': ['get', 'opacity'],
          'circle-stroke-width': 0.8,
          'circle-stroke-color': '#090d12',
        },
      });

      syncTrailsOnMap(unitsRef.current, showTrailsRef.current, dispatchModeRef.current === 'demo');
    });

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let lastPerf = performance.now();
    let lastUiSyncPerf = lastPerf;

    const tick = (nowPerf: number) => {
      const dtSec = prefersReducedMotion
        ? 0
        : Math.min(0.12, Math.max(0.008, (nowPerf - lastPerf) / 1000));
      lastPerf = nowPerf;

      if (dispatchModeRef.current === 'demo') {
        if (dtSec > 0 && demoDriversRef.current.length > 0) {
          demoDriversRef.current = stepDemoDriversByDelta(demoDriversRef.current, dtSec, Date.now());
        }
        const demoUnits = demoDriversRef.current.map(demoDriverToUnit);
        unitsRef.current = demoUnits;

        for (const u of demoUnits) {
          const entry = markersRef.current.get(u.id);
          if (!entry) continue;
          entry.currentLng = u.lng;
          entry.currentLat = u.lat;
          entry.currentHeading = u.heading;
          entry.marker.setLngLat([u.lng, u.lat]);
          entry.rotator.style.transform = `rotate(${u.heading}deg)`;

          if (selectedIdRef.current === u.id && popupRef.current?.isOpen()) {
            popupRef.current.setLngLat([u.lng, u.lat]);
          }
        }

        if (nowPerf - lastUiSyncPerf >= TELEMETRY_SYNC_MS) {
          lastUiSyncPerf = nowPerf;
          setDemoDrivers(demoDriversRef.current);
          syncTrailsOnMap(demoUnits, showTrailsRef.current, true);
        }
      } else {
        // Smooth interpolation for real live GPS updates
        for (const [id, entry] of markersRef.current.entries()) {
          const progress = Math.min(1, Math.max(0, (nowPerf - entry.startTs) / LIVE_INTERP_MS));
          const eased = 1 - Math.pow(1 - progress, 3);
          entry.currentLng = entry.fromLng + (entry.toLng - entry.fromLng) * eased;
          entry.currentLat = entry.fromLat + (entry.toLat - entry.fromLat) * eased;
          const hDelta = shortestAngleDelta(entry.fromHeading, entry.toHeading);
          entry.currentHeading = entry.fromHeading + hDelta * eased;
          entry.marker.setLngLat([entry.currentLng, entry.currentLat]);
          entry.rotator.style.transform = `rotate(${entry.currentHeading}deg)`;
          if (selectedIdRef.current === id && popupRef.current?.isOpen()) {
            popupRef.current.setLngLat([entry.currentLng, entry.currentLat]);
          }
        }
      }

      rafRef.current = window.requestAnimationFrame(tick);
    };

    rafRef.current = window.requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (popupRef.current) {
        popupRef.current.remove();
        popupRef.current = null;
      }
      markersRef.current.forEach((entry) => entry.marker.remove());
      markersRef.current.clear();
      styleReadyRef.current = false;
      map.remove();
      mapRef.current = null;
    };
  }, [syncTrailsOnMap]);

  // Keep Mapbox markers, trails, and open popup in sync with active mode & selection
  useEffect(() => {
    reconcileMarkers(units, selectedDriverId);
    syncTrailsOnMap(units, showTrails, isDemoMode);

    if (selectedDriverId && popupRef.current?.isOpen()) {
      const selected = units.find((d) => d.id === selectedDriverId);
      if (selected) {
        popupRef.current.setDOMContent(buildDriverPopupElement(selected, nowTs));
      } else {
        popupRef.current.remove();
        setSelectedDriverId(null);
      }
    }
  }, [units, selectedDriverId, showTrails, isDemoMode, nowTs, reconcileMarkers, syncTrailsOnMap]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      mapRef.current?.resize();
    }, 220);
    return () => window.clearTimeout(id);
  }, [sidebarOpen]);

  const handleSwitchMode = (nextMode: 'live' | 'demo') => {
    const targetMode = allowDemoMode ? nextMode : 'live';
    if (targetMode === dispatchMode) return;
    if (popupRef.current?.isOpen()) {
      popupRef.current.remove();
    }
    setSelectedDriverId(null);
    setSearchQuery('');
    setDispatchMode(targetMode);
  };

  const filteredDrivers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const statusOrder: Record<RadarUnitStatus, number> = {
      on_trip: 0,
      online: 1,
      stale: 2,
      offline: 3,
    };
    return units
      .filter((d) => {
        if (!q) return true;
        return (
          d.name.toLowerCase().includes(q) ||
          d.plate.toLowerCase().includes(q) ||
          d.suburb.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const diff = statusOrder[a.status] - statusOrder[b.status];
        if (diff !== 0) return diff;
        return a.name.localeCompare(b.name);
      });
  }, [units, searchQuery]);

  const onlineAvailableCount = isDemoMode
    ? units.filter((u) => u.status === 'online').length
    : liveAvailability?.available ?? units.filter((u) => u.status === 'online').length;
  const onTripCount = isDemoMode
    ? units.filter((u) => u.status === 'on_trip').length
    : liveAvailability?.busy ?? units.filter((u) => u.status === 'on_trip').length;
  const staleCount = isDemoMode
    ? 0
    : liveAvailability?.stale ?? units.filter((u) => u.status === 'stale').length;
  const offlineCount = isDemoMode
    ? 0
    : liveAvailability?.offline ?? units.filter((u) => u.status === 'offline').length;
  const onlineTotalCount = isDemoMode
    ? units.length
    : liveAvailability?.online ?? units.filter((u) => u.status !== 'offline').length;
  const activeTripCount = isDemoMode ? DEMO_ACTIVE_TRIP_COUNT : liveTrips.length;

  const trafficStatus = isDemoMode ? getPortMoresbyTrafficStatus(nowTs) : null;

  return (
    <div className="fixed inset-0 z-50 w-screen h-[100vh] bg-[#0b1118] text-slate-100 overflow-hidden select-none">
      {/* Full-Screen 100vh Mapbox GL JS Canvas */}
      <div
        ref={mapContainerRef}
        className="absolute inset-0 w-full h-[100vh]"
        style={{ height: '100vh', minHeight: '100vh' }}
      />

      {mapError && (
        <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#090d12]/95 p-6">
          <div className="max-w-md w-full rounded-2xl border border-slate-700 bg-slate-900 p-6 text-center space-y-2">
            <h2 className="text-base font-bold text-white">Map Display Unavailable</h2>
            <p className="text-xs text-slate-300 leading-relaxed">{mapError}</p>
          </div>
        </div>
      )}

      {/* Left Dispatch Sidebar */}
      <aside
        className={`absolute top-0 left-0 bottom-0 z-30 w-[316px] sm:w-[352px] max-w-[90vw] bg-[#0b1118]/92 backdrop-blur-xl border-r border-slate-700/60 flex flex-col transition-transform duration-200 ease-out ${
          sidebarOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="px-4 pt-4 pb-3 border-b border-slate-800/90 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="font-display text-base font-extrabold tracking-tight text-white whitespace-nowrap truncate">
                  JoyRide <span className="text-emerald-400">PNG</span>
                </h1>
                {isDemoMode ? (
                  <span className="inline-flex items-center gap-1 text-[10.5px] font-bold text-amber-300 bg-amber-500/20 border border-amber-500/40 px-1.5 py-0.5 rounded whitespace-nowrap">
                    <FlaskConical className="w-3 h-3" />
                    DEMO
                  </span>
                ) : (
                  <span
                    className={`inline-flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap ${
                      !adminToken
                        ? 'text-slate-400'
                        : socketConnected
                        ? 'text-emerald-400'
                        : 'text-red-400'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        !adminToken
                          ? 'bg-slate-400'
                          : socketConnected
                          ? 'bg-emerald-400 animate-pulse'
                          : 'bg-red-400'
                      }`}
                    />
                    {!adminToken ? 'Live (Auth Req.)' : socketConnected ? 'Live Ops' : 'Reconnecting'}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5 truncate tabular-nums">
                {isDemoMode
                  ? trafficStatus?.summary || 'Simulated Port Moresby fleet'
                  : adminToken
                  ? `${onlineAvailableCount} avail · ${onTripCount} on trip · ${staleCount} stale`
                  : 'Sign in at /admin for real-time fleet feed'}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              title="Collapse sidebar"
              aria-label="Collapse sidebar"
              className="min-h-[36px] min-w-[36px] rounded-lg border border-slate-700/80 bg-slate-900/90 text-slate-300 hover:text-white hover:bg-slate-800 inline-flex items-center justify-center shrink-0"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
          </div>

          {/* Explicit Live Mode / Demo Mode Switch (Demo disabled in production builds) */}
          {allowDemoMode && (
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-slate-700/80 bg-[#0f1722] p-1 text-xs">
              <button
                type="button"
                onClick={() => handleSwitchMode('live')}
                className={`min-h-[32px] rounded-lg font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  !isDemoMode
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Radio className="w-3.5 h-3.5" />
                Live Mode
              </button>
              <button
                type="button"
                onClick={() => handleSwitchMode('demo')}
                className={`min-h-[32px] rounded-lg font-semibold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  isDemoMode
                    ? 'bg-amber-500 text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <FlaskConical className="w-3.5 h-3.5" />
                Demo Mode
              </button>
            </div>
          )}

          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="w-full min-h-[36px] px-3 rounded-lg border border-slate-700/80 bg-slate-900/80 hover:bg-slate-800 text-xs font-medium text-slate-200 inline-flex items-center gap-2 whitespace-nowrap"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-slate-400" />
              <span>Back to {backLabel}</span>
            </button>
          )}
        </div>

        {isDemoMode && (
          <div className="px-4 py-2 bg-amber-500/15 border-b border-amber-500/35 text-[11px] font-semibold text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
            <span>DEMO MODE — Simulated drivers &amp; trips (not real data)</span>
          </div>
        )}

        {!isDemoMode && liveError && (
          <div className="px-4 py-2 bg-red-500/15 border-b border-red-500/35 text-[11px] text-red-200">
            {liveError}
          </div>
        )}

        {/* Top Summary Cards */}
        <div className="px-4 py-3 border-b border-slate-800/90 space-y-3">
          <div className="grid grid-cols-2 gap-2.5">
            <div
              className={`rounded-xl border px-3 py-2.5 bg-[#0f1722] ${
                isDemoMode ? 'border-amber-500/35' : 'border-emerald-500/30'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-400">
                {isDemoMode ? 'Demo drivers' : 'Online drivers'}
              </div>
              <div
                className={`font-mono text-2xl font-extrabold tabular-nums ${
                  isDemoMode ? 'text-amber-400' : 'text-emerald-400'
                }`}
              >
                {onlineTotalCount}
              </div>
            </div>
            <div
              className={`rounded-xl border px-3 py-2.5 bg-[#0f1722] ${
                isDemoMode ? 'border-amber-500/35' : 'border-yellow-500/30'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-400">
                {isDemoMode ? 'Demo trips' : 'Active trips'}
              </div>
              <div className="font-mono text-2xl font-extrabold text-yellow-400 tabular-nums">
                {activeTripCount}
              </div>
            </div>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search driver, plate, or status..."
              aria-label="Search driver name or plate"
              className="w-full min-h-[40px] pl-9 pr-9 rounded-lg border border-slate-700/80 bg-[#0f1722] text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-1"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowTrails((v) => !v)}
            aria-pressed={showTrails}
            className={`w-full min-h-[36px] px-3 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
              showTrails
                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                : 'border-slate-700 bg-[#0f1722] text-slate-300 hover:text-white'
            }`}
          >
            <Route className="w-3.5 h-3.5" />
            <span>{showTrails ? 'Hide Driver Trails (last 10)' : 'Show Driver Trails (last 10)'}</span>
          </button>
        </div>

        {/* Driver List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-800/80">
          {!isDemoMode && !adminToken ? (
            <div className="p-6 text-center space-y-3">
              <div className="w-10 h-10 rounded-full bg-slate-800 border border-slate-700 flex items-center justify-center mx-auto">
                <Lock className="w-4 h-4 text-slate-300" />
              </div>
              <div className="space-y-1">
                <p className="text-xs font-bold text-white">Live GPS Requires Admin Auth</p>
                <p className="text-[11px] text-slate-400 leading-relaxed">
                  Real driver coordinates are restricted to authenticated administrators.
                  Demo data is never shown as live operations.
                </p>
              </div>
              <div className="flex flex-col gap-2 pt-1">
                <a
                  href="/admin"
                  className="min-h-[36px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold inline-flex items-center justify-center"
                >
                  Open Admin Sign-In
                </a>
                {allowDemoMode && (
                  <button
                    type="button"
                    onClick={() => handleSwitchMode('demo')}
                    className="min-h-[36px] px-3 rounded-lg border border-amber-500/50 bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    <FlaskConical className="w-3.5 h-3.5" />
                    View Demo Simulation
                  </button>
                )}
              </div>
            </div>
          ) : filteredDrivers.length === 0 ? (
            <div className="p-6 text-center space-y-1.5">
              <p className="text-xs font-medium text-slate-300">
                {searchQuery ? 'No matching drivers' : '0 operational drivers with GPS'}
              </p>
              <p className="text-[11px] text-slate-500">
                {searchQuery
                  ? 'Try another name, plate, or status.'
                  : 'Real drivers appear automatically when online and sending GPS.'}
              </p>
            </div>
          ) : (
            filteredDrivers.map((drv) => {
              const meta = getMarkerColors(drv.status);
              const isSelected = selectedDriverId === drv.id;
              return (
                <button
                  key={drv.id}
                  type="button"
                  onClick={() => handleSelectDriver(drv.id)}
                  className={`w-full px-4 py-3 text-left transition-colors flex items-start justify-between gap-3 ${
                    isSelected ? 'bg-emerald-500/12' : 'hover:bg-slate-800/55'
                  }`}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: meta.color }}
                        aria-hidden="true"
                      />
                      <span className="text-sm font-semibold text-white truncate">{drv.name}</span>
                    </div>

                    <div className="flex items-center gap-1.5 text-[11px] text-slate-400 pl-[18px]">
                      <span className="font-mono font-semibold text-slate-200">{drv.plate}</span>
                      <span aria-hidden="true">·</span>
                      <span className="truncate">{drv.suburb}</span>
                    </div>

                    <div
                      className="flex items-center gap-1.5 text-[11px] pl-[18px]"
                      style={{ color: meta.badgeText }}
                    >
                      <span>{meta.label}</span>
                      <span className="text-slate-600" aria-hidden="true">
                        ·
                      </span>
                      <span className="text-slate-400 inline-flex items-center gap-1 font-mono tabular-nums">
                        <Phone className="w-2.5 h-2.5" />
                        {drv.phone}
                      </span>
                    </div>
                  </div>

                  <div className="text-right shrink-0 space-y-0.5">
                    <div className="font-mono text-xs font-bold text-white tabular-nums inline-flex items-center gap-1">
                      <Navigation
                        className="w-3 h-3 text-slate-400"
                        style={{ transform: `rotate(${Math.round(drv.heading)}deg)` }}
                      />
                      <span>{drv.speed} km/h</span>
                    </div>
                    <div className="font-mono text-[10.5px] text-slate-400 tabular-nums">
                      {formatRelativeTime(drv.lastUpdated, drv.lastLocTs, nowTs)}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-slate-800/90 bg-[#090e14]/90 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-300 tabular-nums">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#22c55e]" />
            Online ({onlineAvailableCount})
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#eab308]" />
            On Trip ({onTripCount})
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-[#64748b]" />
            {isDemoMode ? 'Offline (0)' : `Off/Stale (${offlineCount + staleCount})`}
          </span>
        </div>
      </aside>

      {!sidebarOpen && (
        <button
          type="button"
          onClick={() => setSidebarOpen(true)}
          aria-label="Open driver list"
          className="absolute top-4 left-4 z-30 min-h-[42px] px-3.5 rounded-xl bg-[#0b1118]/92 backdrop-blur-xl border border-slate-700/80 text-white hover:bg-slate-800 text-xs font-semibold inline-flex items-center gap-2 shadow-lg"
        >
          <ChevronRight className="w-4 h-4 text-emerald-400" />
          <span className="tabular-nums">
            {isDemoMode ? 'DEMO ' : ''}Drivers ({onlineTotalCount} online · {activeTripCount} trips)
          </span>
        </button>
      )}

      {/* Quick Map Controls */}
      <div className="absolute top-4 right-4 z-20 flex items-center gap-2">
        <button
          type="button"
          onClick={() => setShowTrails((v) => !v)}
          aria-pressed={showTrails}
          className={`min-h-[40px] px-3.5 rounded-xl backdrop-blur-xl border text-xs font-semibold inline-flex items-center gap-1.5 shadow-lg whitespace-nowrap ${
            showTrails
              ? 'bg-[#0b1118]/92 border-emerald-500/60 text-emerald-300'
              : 'bg-[#0b1118]/92 border-slate-700/80 text-slate-300 hover:text-white'
          }`}
        >
          <Route className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">{showTrails ? 'Trails On (10)' : 'Trails Off'}</span>
        </button>

        <button
          type="button"
          onClick={handleRecenter}
          title="Recenter on Port Moresby"
          aria-label="Recenter on Port Moresby"
          className="min-h-[40px] min-w-[40px] rounded-xl bg-[#0b1118]/92 backdrop-blur-xl border border-slate-700/80 text-slate-200 hover:text-white hover:bg-slate-800 inline-flex items-center justify-center shadow-lg"
        >
          <Crosshair className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
