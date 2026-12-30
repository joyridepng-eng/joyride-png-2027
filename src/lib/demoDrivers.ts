import type { DriverRecord, TripRecord } from '../shared/types';

export const POM_DEMO_CENTER = { lat: -9.478, lng: 147.149 } as const;
export const POM_DEMO_ZOOM = 12.5;
export const DEMO_ACTIVE_TRIP_COUNT = 2;

export const DEMO_SUBURBS = [
  'Boroko',
  'Waigani',
  'Gerehu',
  'Gordons',
  'Town',
  'Koki',
  'Hohola',
  'Badili',
  'Konedobu',
  '6 Mile',
] as const;

export type DemoRouteId =
  | 'town_koki_badili'
  | 'badili_boroko_6mile'
  | 'waigani_wards_road'
  | 'kumul_flyover_saraga'
  | 'gerehu_waigani_drive'
  | 'konedobu_poreporena_boroko'
  | 'trip_waigani_town'
  | 'trip_gordons_boroko';

export type TrafficZoneKind = 'cbd_market' | 'roundabout_pmv' | 'arterial' | 'freeway';

export interface TrafficZoneSpec {
  id: string;
  label: string;
  kind: TrafficZoneKind;
  lat: number;
  lng: number;
  radiusMeters: number;
  minKmh: number;
  maxKmh: number;
  /** Optional dwell pause range (seconds) when passing a PMV stop or busy roundabout */
  dwellSecRange?: [number, number];
}

export interface PortMoresbyTrafficStatus {
  periodLabel: string;
  multiplier: number;
  pomTime: string;
  summary: string;
}

/**
 * High-resolution OpenStreetMap road-snapped Port Moresby polylines ([lat, lng]) fetched via OSRM.
 * Coordinates stay strictly on drivable NCD carriageways and away from Fairfax Harbour / piers / bay.
 */
export const POM_ROAD_POLYLINES: Record<DemoRouteId, [number, number][]> = {
  town_koki_badili: [
    [-9.47664, 147.14749], [-9.47704, 147.14777], [-9.47723, 147.14920], [-9.47600, 147.15116],
    [-9.47562, 147.15147], [-9.47639, 147.15140], [-9.47805, 147.15149], [-9.47868, 147.15192],
    [-9.48023, 147.15284], [-9.48006, 147.15335], [-9.47942, 147.15591], [-9.47918, 147.15681],
    [-9.47912, 147.15738], [-9.47857, 147.16008], [-9.47822, 147.16081], [-9.47856, 147.16167],
    [-9.48009, 147.16380], [-9.48155, 147.16612], [-9.48131, 147.16684], [-9.47984, 147.16862],
    [-9.47959, 147.16902], [-9.47958, 147.16980], [-9.47910, 147.17038], [-9.47799, 147.17114],
    [-9.47722, 147.17234], [-9.47691, 147.17251], [-9.47662, 147.17265], [-9.47668, 147.17306],
    [-9.47689, 147.17337], [-9.47834, 147.17606], [-9.47942, 147.17845], [-9.48123, 147.18119],
    [-9.48184, 147.18141], [-9.48207, 147.18122], [-9.48316, 147.18080], [-9.48341, 147.18053],
  ],
  badili_boroko_6mile: [
    [-9.48341, 147.18053], [-9.48305, 147.18085], [-9.48123, 147.18119], [-9.47901, 147.17756],
    [-9.47701, 147.17348], [-9.47703, 147.17266], [-9.47664, 147.17262], [-9.47664, 147.17322],
    [-9.47485, 147.17456], [-9.47483, 147.17560], [-9.47533, 147.17735], [-9.47489, 147.17873],
    [-9.47473, 147.18023], [-9.47564, 147.18266], [-9.47570, 147.18347], [-9.47469, 147.18430],
    [-9.47184, 147.18599], [-9.46991, 147.18831], [-9.46894, 147.18980], [-9.46608, 147.19331],
    [-9.46395, 147.19470], [-9.46281, 147.19474], [-9.45670, 147.19055], [-9.45852, 147.19182],
    [-9.45908, 147.19325], [-9.46007, 147.19286], [-9.46322, 147.19541], [-9.46110, 147.19775],
    [-9.45900, 147.20050], [-9.45876, 147.20119], [-9.45754, 147.20319], [-9.45609, 147.20377],
    [-9.45435, 147.20342], [-9.45253, 147.20287], [-9.45226, 147.20325], [-9.45185, 147.20416],
    [-9.45293, 147.20605], [-9.45329, 147.20720], [-9.45371, 147.20890], [-9.45172, 147.20957],
  ],
  waigani_wards_road: [
    [-9.44652, 147.17779], [-9.44739, 147.17781], [-9.44780, 147.17775], [-9.44896, 147.17877],
    [-9.44867, 147.18064], [-9.44850, 147.18100], [-9.44849, 147.18118], [-9.44818, 147.18180],
    [-9.44785, 147.18202], [-9.44525, 147.18293], [-9.44291, 147.18185], [-9.44146, 147.18110],
    [-9.44001, 147.18055], [-9.43902, 147.18203], [-9.43810, 147.18346], [-9.43754, 147.18497],
    [-9.44083, 147.18639], [-9.44279, 147.18731], [-9.44286, 147.18913], [-9.44279, 147.18931],
    [-9.44280, 147.18951], [-9.44296, 147.18958], [-9.44321, 147.18953], [-9.44400, 147.18986],
    [-9.44456, 147.19043], [-9.44496, 147.19127], [-9.44525, 147.19221], [-9.44550, 147.19268],
    [-9.44568, 147.19296], [-9.44621, 147.19363], [-9.44731, 147.19450], [-9.44762, 147.19509],
    [-9.44771, 147.19561], [-9.44767, 147.19583], [-9.44518, 147.19629], [-9.44518, 147.19639],
  ],
  kumul_flyover_saraga: [
    [-9.45964, 147.19310], [-9.46157, 147.19401], [-9.46321, 147.19547], [-9.46160, 147.19706],
    [-9.45933, 147.20037], [-9.45876, 147.20069], [-9.45875, 147.20127], [-9.45796, 147.20260],
    [-9.45723, 147.20344], [-9.45560, 147.20377], [-9.45435, 147.20342], [-9.45266, 147.20294],
    [-9.45203, 147.20275], [-9.44890, 147.20140], [-9.44455, 147.20074], [-9.44228, 147.20080],
    [-9.43990, 147.20136], [-9.43903, 147.20206], [-9.43839, 147.20195], [-9.43823, 147.20214],
    [-9.43864, 147.20222], [-9.43983, 147.20153], [-9.44099, 147.20113], [-9.44346, 147.20076],
    [-9.44509, 147.20096], [-9.44936, 147.20169], [-9.45223, 147.20312], [-9.45223, 147.20351],
    [-9.45175, 147.20436], [-9.45293, 147.20605], [-9.45323, 147.20701], [-9.45365, 147.20834],
    [-9.45358, 147.20898], [-9.45172, 147.20957],
  ],
  gerehu_waigani_drive: [
    [-9.38512, 147.16375], [-9.38428, 147.16375], [-9.38510, 147.16621], [-9.38517, 147.16632],
    [-9.38835, 147.16441], [-9.39091, 147.16289], [-9.39147, 147.16259], [-9.39410, 147.16095],
    [-9.39639, 147.15973], [-9.39719, 147.16004], [-9.39814, 147.15991], [-9.39863, 147.16003],
    [-9.40324, 147.16344], [-9.40455, 147.16441], [-9.40839, 147.16468], [-9.40872, 147.16501],
    [-9.40884, 147.16599], [-9.41116, 147.16953], [-9.41298, 147.17245], [-9.41313, 147.17272],
    [-9.41818, 147.17581], [-9.41842, 147.17601], [-9.41863, 147.17606], [-9.42029, 147.17674],
    [-9.42175, 147.17784], [-9.42257, 147.17835], [-9.42464, 147.17901], [-9.42589, 147.17936],
    [-9.42775, 147.17989], [-9.42867, 147.17986], [-9.43119, 147.17931], [-9.43296, 147.17935],
    [-9.43663, 147.17982], [-9.43813, 147.18013], [-9.43962, 147.18063], [-9.43860, 147.18268],
    [-9.43641, 147.18432], [-9.43506, 147.18658],
  ],
  konedobu_poreporena_boroko: [
    [-9.46939, 147.15447], [-9.46837, 147.15548], [-9.46824, 147.15589], [-9.46807, 147.15550],
    [-9.46786, 147.15541], [-9.46753, 147.15559], [-9.46616, 147.15619], [-9.46585, 147.15616],
    [-9.46571, 147.15616], [-9.46514, 147.15593], [-9.46431, 147.15599], [-9.46378, 147.15631],
    [-9.46346, 147.15678], [-9.46219, 147.16065], [-9.46094, 147.16444], [-9.46087, 147.16532],
    [-9.46092, 147.16613], [-9.46122, 147.16707], [-9.46276, 147.16906], [-9.46373, 147.17002],
    [-9.46411, 147.17079], [-9.46428, 147.17173], [-9.46422, 147.17230], [-9.46376, 147.17333],
    [-9.46150, 147.17547], [-9.45913, 147.17791], [-9.45284, 147.18572], [-9.45195, 147.18666],
    [-9.45173, 147.18676], [-9.45161, 147.18698], [-9.45185, 147.18727], [-9.45266, 147.18755],
    [-9.45368, 147.18813], [-9.45551, 147.18965], [-9.45852, 147.19182], [-9.45964, 147.19310],
  ],
  trip_waigani_town: [
    [-9.43506, 147.18658], [-9.43722, 147.18482], [-9.44001, 147.18075], [-9.44439, 147.18274],
    [-9.44701, 147.18388], [-9.44906, 147.18510], [-9.45144, 147.18667], [-9.45167, 147.18711],
    [-9.45231, 147.18748], [-9.45244, 147.18717], [-9.45311, 147.18579], [-9.45749, 147.18019],
    [-9.45998, 147.17714], [-9.46101, 147.17615], [-9.46262, 147.17460], [-9.46423, 147.17262],
    [-9.46432, 147.17099], [-9.46361, 147.16969], [-9.46169, 147.16772], [-9.46109, 147.16658],
    [-9.46097, 147.16545], [-9.46104, 147.16443], [-9.46273, 147.15942], [-9.46358, 147.15682],
    [-9.46401, 147.15627], [-9.46451, 147.15605], [-9.46529, 147.15611], [-9.46574, 147.15644],
    [-9.46590, 147.15637], [-9.46723, 147.15583], [-9.46792, 147.15571], [-9.46808, 147.15557],
    [-9.46990, 147.15338], [-9.47168, 147.15248], [-9.47338, 147.15237], [-9.47449, 147.15172],
    [-9.47544, 147.15150], [-9.47598, 147.15125], [-9.47726, 147.14937], [-9.47755, 147.14794],
    [-9.47707, 147.14726], [-9.47664, 147.14749],
  ],
  trip_gordons_boroko: [
    [-9.44518, 147.19639], [-9.44768, 147.19607], [-9.44784, 147.19610], [-9.44841, 147.19593],
    [-9.44906, 147.19583], [-9.44983, 147.19576], [-9.45017, 147.19586], [-9.45053, 147.19628],
    [-9.45095, 147.19648], [-9.45135, 147.19644], [-9.45179, 147.19614], [-9.45187, 147.19566],
    [-9.45170, 147.19534], [-9.45157, 147.19491], [-9.45165, 147.19305], [-9.45194, 147.18878],
    [-9.45210, 147.18779], [-9.45219, 147.18760], [-9.45266, 147.18755], [-9.45308, 147.18775],
    [-9.45385, 147.18823], [-9.45528, 147.18944], [-9.45573, 147.18984], [-9.45852, 147.19182],
    [-9.45990, 147.19318], [-9.45964, 147.19310],
  ],
};

/**
 * Default speed profile per route corridor when not inside a specific slow zone/stop.
 */
const ROUTE_DEFAULT_KIND: Record<DemoRouteId, TrafficZoneKind> = {
  town_koki_badili: 'arterial',
  badili_boroko_6mile: 'arterial',
  waigani_wards_road: 'arterial',
  kumul_flyover_saraga: 'freeway',
  gerehu_waigani_drive: 'arterial',
  konedobu_poreporena_boroko: 'freeway',
  trip_waigani_town: 'freeway',
  trip_gordons_boroko: 'arterial',
};

/**
 * Real Port Moresby CBD/Market zones (10â€“22 km/h) and Roundabouts/PMV stops (5â€“15 km/h, 2â€“6s dwell).
 */
export const POM_TRAFFIC_ZONES: TrafficZoneSpec[] = [
  // Roundabouts / Intersections / PMV Stops (brief 2â€“6s dwell/crawl)
  { id: 'konedobu_rbt', label: 'Konedobu Roundabout', kind: 'roundabout_pmv', lat: -9.46825, lng: 147.15545, radiusMeters: 180, minKmh: 5, maxKmh: 15, dwellSecRange: [2, 5] },
  { id: 'manu_pmv', label: '3 Mile / Manu PMV Stop', kind: 'roundabout_pmv', lat: -9.46991, lng: 147.18831, radiusMeters: 190, minKmh: 5, maxKmh: 15, dwellSecRange: [3, 6] },
  { id: 'fourmile_rbt', label: '4 Mile Roundabout', kind: 'roundabout_pmv', lat: -9.45210, lng: 147.18779, radiusMeters: 190, minKmh: 5, maxKmh: 15, dwellSecRange: [2, 5] },
  { id: 'erima_rbt', label: 'Erima Flyover Junction', kind: 'roundabout_pmv', lat: -9.44455, lng: 147.20074, radiusMeters: 200, minKmh: 5, maxKmh: 15, dwellSecRange: [2, 6] },
  { id: 'waigani_jct', label: 'Vision City / Waigani Jct', kind: 'roundabout_pmv', lat: -9.43860, lng: 147.18268, radiusMeters: 190, minKmh: 5, maxKmh: 15, dwellSecRange: [2, 5] },
  { id: 'koki_pmv', label: 'Koki Market PMV Bay', kind: 'roundabout_pmv', lat: -9.47722, lng: 147.17234, radiusMeters: 165, minKmh: 5, maxKmh: 14, dwellSecRange: [3, 6] },
  { id: 'gordons_pmv', label: 'Gordons Market PMV Bay', kind: 'roundabout_pmv', lat: -9.44518, lng: 147.19639, radiusMeters: 175, minKmh: 5, maxKmh: 14, dwellSecRange: [3, 6] },
  // CBD / Market Zones (10â€“22 km/h)
  { id: 'town_cbd', label: 'Town CBD', kind: 'cbd_market', lat: -9.47664, lng: 147.14920, radiusMeters: 460, minKmh: 10, maxKmh: 22 },
  { id: 'boroko_plaza', label: 'Boroko CBD', kind: 'cbd_market', lat: -9.45964, lng: 147.19310, radiusMeters: 340, minKmh: 10, maxKmh: 22 },
  { id: 'six_mile_market', label: '6 Mile / Saraga Market', kind: 'cbd_market', lat: -9.45250, lng: 147.20780, radiusMeters: 360, minKmh: 10, maxKmh: 22 },
  { id: 'badili_shops', label: 'Badili Market Strip', kind: 'cbd_market', lat: -9.48200, lng: 147.18080, radiusMeters: 320, minKmh: 10, maxKmh: 22 },
  { id: 'gerehu_market', label: 'Gerehu Market Zone', kind: 'cbd_market', lat: -9.38610, lng: 147.16450, radiusMeters: 360, minKmh: 10, maxKmh: 22 },
];

const KIND_SPEED_RANGE: Record<TrafficZoneKind, [number, number]> = {
  cbd_market: [10, 22],
  roundabout_pmv: [5, 15],
  arterial: [25, 45],
  freeway: [40, 55],
};

const KIND_LABEL: Record<TrafficZoneKind, string> = {
  cbd_market: 'CBD / Market',
  roundabout_pmv: 'Roundabout / PMV Stop',
  arterial: 'Main Arterial',
  freeway: 'Freeway / Flyover',
};

/**
 * Returns live time-of-day congestion multiplier based on Port Moresby local time (UTC+10).
 */
export function getPortMoresbyTrafficStatus(nowMs = Date.now()): PortMoresbyTrafficStatus {
  const pomDate = new Date(nowMs + 10 * 3600_000);
  const hour = pomDate.getUTCHours();
  const min = pomDate.getUTCMinutes();
  const hhmm = hour + min / 60;
  const pomTime = `${String(hour).padStart(2, '0')}:${String(min).padStart(2, '0')} PGT`;

  let periodLabel = 'Off-Peak Flow';
  let multiplier = 1.0;

  if (hhmm >= 7.0 && hhmm < 9.5) {
    periodLabel = 'AM Peak';
    multiplier = 0.66;
  } else if (hhmm >= 16.0 && hhmm < 18.75) {
    periodLabel = 'PM Peak';
    multiplier = 0.62;
  } else if ((hhmm >= 11.5 && hhmm < 13.5) || (hhmm >= 14.5 && hhmm < 16.0)) {
    periodLabel = 'Midday Traffic';
    multiplier = 0.84;
  } else if (hhmm >= 18.75 && hhmm < 20.5) {
    periodLabel = 'Evening Ease';
    multiplier = 0.92;
  }

  return {
    periodLabel,
    multiplier,
    pomTime,
    summary: `${periodLabel} Â· ${multiplier.toFixed(2)}Ã— Â· ${pomTime}`,
  };
}

/**
 * Strict NCD Port Moresby land guard rejecting Fairfax Harbour, Town Wharf,
 * container piers, cargo terminals, and Coral Sea / Ela Beach bay water.
 */
export function isOnPortMoresbyLand(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  // NCD drivable urban bounds
  if (lat < -9.495 || lat > -9.375 || lng < 147.145 || lng > 147.235) return false;
  // Town Wharf / Main Container Terminal / Fairfax Harbour west of Champion Parade
  if (lat <= -9.469 && lat >= -9.486 && lng < 147.1470) return false;
  // Fairfax Harbour & Motukea cargo piers north-west of Konedobu / Poreporena
  if (lat <= -9.448 && lat > -9.469 && lng < 147.1528) return false;
  // Coral Sea / Ela Beach bay south of Ela Beach Road (piecewise shoreline guard)
  if (lng >= 147.151 && lng <= 147.1715) {
    const maxSouthLat =
      lng <= 147.161
        ? -9.4809 - ((lng - 147.151) / 0.01) * 0.0007
        : -9.4818 - ((lng - 147.161) / 0.0105) * 0.0004;
    if (lat < maxSouthLat) return false;
  }
  return true;
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLng = (lng2 - lng1) * toRad;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function computeBearing(fromLng: number, fromLat: number, toLng: number, toLat: number): number {
  const toRad = Math.PI / 180;
  const lat1 = fromLat * toRad;
  const lat2 = toLat * toRad;
  const dLng = (toLng - fromLng) * toRad;
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

interface RouteMetrics {
  points: [number, number][];
  cumDist: number[];
  totalDist: number;
}

const routeMetricsCache = new Map<DemoRouteId, RouteMetrics>();

function getRouteMetrics(routeId: DemoRouteId): RouteMetrics {
  const cached = routeMetricsCache.get(routeId);
  if (cached) return cached;
  const raw = POM_ROAD_POLYLINES[routeId];
  const points = raw.filter(([lat, lng]) => isOnPortMoresbyLand(lat, lng));
  const safePoints: [number, number][] = points.length >= 2 ? points : raw;
  const cumDist: number[] = [0];
  let total = 0;
  for (let i = 1; i < safePoints.length; i++) {
    total += haversineMeters(
      safePoints[i - 1][0],
      safePoints[i - 1][1],
      safePoints[i][0],
      safePoints[i][1]
    );
    cumDist.push(total);
  }
  const metrics = { points: safePoints, cumDist, totalDist: Math.max(1, total) };
  routeMetricsCache.set(routeId, metrics);
  return metrics;
}

let osrmSnapAttempted = false;
/**
 * Optionally refreshes all demo corridors in-memory with full-resolution OSRM road geometry.
 * Always falls back cleanly to the embedded verified OSRM polylines if offline or throttled.
 */
export async function snapDemoRoutesWithOsrm(): Promise<void> {
  if (osrmSnapAttempted || typeof fetch === 'undefined') return;
  osrmSnapAttempted = true;
  const entries = Object.entries(POM_ROAD_POLYLINES) as Array<[DemoRouteId, [number, number][]]>;
  await Promise.allSettled(
    entries.map(async ([routeId, pts]) => {
      if (pts.length < 2) return;
      const start = pts[0];
      const mid = pts[Math.floor(pts.length / 2)];
      const end = pts[pts.length - 1];
      const q = `${start[1]},${start[0]};${mid[1]},${mid[0]};${end[1]},${end[0]}`;
      try {
        const res = await fetch(
          `https://router.project-osrm.org/route/v1/driving/${q}?overview=full&geometries=geojson`,
          { signal: AbortSignal.timeout(4500) }
        );
        if (!res.ok) return;
        const data = (await res.json()) as {
          code?: string;
          routes?: Array<{ geometry?: { coordinates?: [number, number][] } }>;
        };
        const raw = data.routes?.[0]?.geometry?.coordinates;
        if (data.code === 'Ok' && Array.isArray(raw) && raw.length >= 10) {
          const snapped = raw
            .map(([lng, lat]) => [Number(lat.toFixed(5)), Number(lng.toFixed(5))] as [number, number])
            .filter(([lat, lng]) => isOnPortMoresbyLand(lat, lng));
          if (snapped.length >= 10) {
            POM_ROAD_POLYLINES[routeId] = snapped;
            routeMetricsCache.delete(routeId);
          }
        }
      } catch {
        // Keep embedded OSRM-verified polylines
      }
    })
  );
}

function sampleRouteByDistance(
  routeId: DemoRouteId,
  distMeters: number,
  direction: 1 | -1
): { lat: number; lng: number; heading: number } {
  const { points, cumDist, totalDist } = getRouteMetrics(routeId);
  const d = Math.max(0, Math.min(totalDist, distMeters));

  let segIdx = 0;
  for (let i = 0; i < cumDist.length - 1; i++) {
    if (d >= cumDist[i] && d <= cumDist[i + 1]) {
      segIdx = i;
      break;
    }
  }
  const d0 = cumDist[segIdx];
  const d1 = cumDist[segIdx + 1] ?? d0 + 1;
  const t = d1 > d0 ? (d - d0) / (d1 - d0) : 0;

  const p0 = points[segIdx];
  const p1 = points[Math.min(points.length - 1, segIdx + 1)];
  const lat = Number((p0[0] + (p1[0] - p0[0]) * t).toFixed(6));
  const lng = Number((p0[1] + (p1[1] - p0[1]) * t).toFixed(6));
  const heading =
    direction === 1
      ? computeBearing(p0[1], p0[0], p1[1], p1[0])
      : computeBearing(p1[1], p1[0], p0[1], p0[0]);

  return { lat, lng, heading };
}

function evaluateTrafficZone(
  lat: number,
  lng: number,
  routeId: DemoRouteId
): { kind: TrafficZoneKind; label: string; zoneId: string | null; minKmh: number; maxKmh: number; dwellSecRange?: [number, number] } {
  // Check PMV stops & roundabouts first (highest priority slow zones)
  for (const z of POM_TRAFFIC_ZONES) {
    if (z.kind !== 'roundabout_pmv') continue;
    if (haversineMeters(lat, lng, z.lat, z.lng) <= z.radiusMeters) {
      return { kind: z.kind, label: z.label, zoneId: z.id, minKmh: z.minKmh, maxKmh: z.maxKmh, dwellSecRange: z.dwellSecRange };
    }
  }
  // Then CBD & market zones
  for (const z of POM_TRAFFIC_ZONES) {
    if (z.kind !== 'cbd_market') continue;
    if (haversineMeters(lat, lng, z.lat, z.lng) <= z.radiusMeters) {
      return { kind: z.kind, label: z.label, zoneId: z.id, minKmh: z.minKmh, maxKmh: z.maxKmh };
    }
  }
  const fallbackKind = ROUTE_DEFAULT_KIND[routeId];
  const [minKmh, maxKmh] = KIND_SPEED_RANGE[fallbackKind];
  return {
    kind: fallbackKind,
    label: KIND_LABEL[fallbackKind],
    zoneId: null,
    minKmh,
    maxKmh,
  };
}

export function getDemoTripRoadGeometry(tripId: string): [number, number][] | null {
  if (tripId === 'demo-trip-01') return getRouteMetrics('trip_waigani_town').points;
  if (tripId === 'demo-trip-02') return getRouteMetrics('trip_gordons_boroko').points;
  return null;
}

export interface DemoDriver {
  id: string;
  name: string;
  plate: string;
  phone: string;
  suburb: (typeof DEMO_SUBURBS)[number];
  vehicleModel: string;
  lat: number;
  lng: number;
  status: 'online';
  onTrip: boolean;
  speed: number;
  heading: number;
  lastUpdated: string;
  last_loc_ts: number;
  /** Last 10 [lng, lat] vertices strictly on verified Port Moresby road geometry */
  trail: [number, number][];
  /** Distance-based cursor along the route's OSRM polyline */
  routeId: DemoRouteId;
  distanceMeters: number;
  direction: 1 | -1;
  /** Live corridor telemetry */
  trafficZone: string;
  trafficKind: TrafficZoneKind;
  congestionMultiplier: number;
  dwellRemainingSec: number;
  lastStopZoneId: string | null;
  stopCooldownSec: number;
  /** Per-driver seed variance so vehicles don't move at identical speeds */
  paceFactor: number;
}

const DEMO_SEED_PROFILES: Array<{
  id: string;
  name: string;
  plate: string;
  phone: string;
  suburb: (typeof DEMO_SUBURBS)[number];
  vehicleModel: string;
  onTrip: boolean;
  routeId: DemoRouteId;
  startFrac: number;
  direction: 1 | -1;
  paceFactor: number;
}> = [
  { id: 'demo-01', name: 'John K - DEMO', plate: 'BAA-123', phone: '+675 7124 8810', suburb: 'Boroko', vehicleModel: 'Toyota Corolla Fielder', onTrip: false, routeId: 'badili_boroko_6mile', startFrac: 0.52, direction: 1, paceFactor: 0.96 },
  { id: 'demo-02', name: 'Peter M - DEMO', plate: 'BAB-241', phone: '+675 7255 1904', suburb: 'Waigani', vehicleModel: 'Toyota Aqua Hybrid', onTrip: true, routeId: 'trip_waigani_town', startFrac: 0.24, direction: 1, paceFactor: 1.04 },
  { id: 'demo-03', name: 'Grace W - DEMO', plate: 'BAC-318', phone: '+675 7310 4421', suburb: 'Gerehu', vehicleModel: 'Honda Fit Shuttle', onTrip: false, routeId: 'gerehu_waigani_drive', startFrac: 0.36, direction: 1, paceFactor: 0.94 },
  { id: 'demo-04', name: 'Steven Y - DEMO', plate: 'BAD-405', phone: '+675 7189 3307', suburb: 'Gordons', vehicleModel: 'Toyota Prius', onTrip: true, routeId: 'trip_gordons_boroko', startFrac: 0.28, direction: 1, paceFactor: 0.98 },
  { id: 'demo-05', name: 'Martha P - DEMO', plate: 'BAE-512', phone: '+675 7402 6618', suburb: 'Town', vehicleModel: 'Nissan Note', onTrip: false, routeId: 'town_koki_badili', startFrac: 0.14, direction: 1, paceFactor: 0.91 },
  { id: 'demo-06', name: 'Kila T - DEMO', plate: 'BAF-629', phone: '+675 7284 5109', suburb: 'Koki', vehicleModel: 'Toyota Corolla Axio', onTrip: false, routeId: 'town_koki_badili', startFrac: 0.64, direction: -1, paceFactor: 0.95 },
  { id: 'demo-07', name: 'Helen R - DEMO', plate: 'BAG-734', phone: '+675 7358 2945', suburb: 'Hohola', vehicleModel: 'Toyota Vitz', onTrip: false, routeId: 'waigani_wards_road', startFrac: 0.22, direction: 1, paceFactor: 0.99 },
  { id: 'demo-08', name: 'Michael N - DEMO', plate: 'BAH-847', phone: '+675 7163 7782', suburb: 'Badili', vehicleModel: 'Suzuki Swift', onTrip: false, routeId: 'badili_boroko_6mile', startFrac: 0.16, direction: 1, paceFactor: 1.02 },
  { id: 'demo-09', name: 'David A - DEMO', plate: 'BAI-956', phone: '+675 7491 1206', suburb: 'Konedobu', vehicleModel: 'Toyota Mark X', onTrip: false, routeId: 'konedobu_poreporena_boroko', startFrac: 0.34, direction: 1, paceFactor: 1.06 },
  { id: 'demo-10', name: 'Lina S - DEMO', plate: 'BAJ-068', phone: '+675 7217 9530', suburb: '6 Mile', vehicleModel: 'Mazda Demio', onTrip: false, routeId: 'kumul_flyover_saraga', startFrac: 0.48, direction: 1, paceFactor: 1.01 },
];

const MAX_TRAIL_POINTS = 10;
const TRAIL_MIN_SPACING_METERS = 35;

/**
 * Immediately creates all 10 Port Moresby demo drivers placed strictly on OSRM-verified streets.
 */
export function createDemoDrivers(): DemoDriver[] {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const traffic = getPortMoresbyTrafficStatus(nowMs);

  const list: DemoDriver[] = DEMO_SEED_PROFILES.map((p) => {
    const metrics = getRouteMetrics(p.routeId);
    const startDist = metrics.totalDist * p.startFrac;
    const sampled = sampleRouteByDistance(p.routeId, startDist, p.direction);
    const zone = evaluateTrafficZone(sampled.lat, sampled.lng, p.routeId);
    const baseKmh = ((zone.minKmh + zone.maxKmh) / 2) * p.paceFactor;
    const speed = Math.round(Math.max(zone.minKmh, Math.min(zone.maxKmh, baseKmh * traffic.multiplier)));

    // Pre-seed short behind-vehicle road trail (strictly from verified land road vertices)
    const trail: [number, number][] = [];
    for (let k = 4; k >= 1; k--) {
      const backDist = Math.max(0, Math.min(metrics.totalDist, startDist - p.direction * k * 90));
      const bPt = sampleRouteByDistance(p.routeId, backDist, p.direction);
      if (isOnPortMoresbyLand(bPt.lat, bPt.lng)) {
        trail.push([bPt.lng, bPt.lat]);
      }
    }
    if (isOnPortMoresbyLand(sampled.lat, sampled.lng)) {
      trail.push([sampled.lng, sampled.lat]);
    }

    return {
      id: p.id,
      name: p.name,
      plate: p.plate,
      phone: p.phone,
      suburb: p.suburb,
      vehicleModel: p.vehicleModel,
      lat: sampled.lat,
      lng: sampled.lng,
      status: 'online',
      onTrip: p.onTrip,
      speed,
      heading: Math.round(sampled.heading),
      lastUpdated: nowIso,
      last_loc_ts: nowMs,
      trail: trail.slice(-MAX_TRAIL_POINTS),
      routeId: p.routeId,
      distanceMeters: startDist,
      direction: p.direction,
      trafficZone: zone.label,
      trafficKind: zone.kind,
      congestionMultiplier: traffic.multiplier,
      dwellRemainingSec: 0,
      lastStopZoneId: null,
      stopCooldownSec: 6,
      paceFactor: p.paceFactor,
    };
  });

  console.log('Demo drivers loaded: 10');
  return list;
}

/**
 * Advances each demo driver smoothly along its verified road polyline using true delta-time,
 * corridor speed limits, time-of-day congestion, and realistic 2â€“6s PMV/roundabout dwell pauses.
 */
export function stepDemoDriversByDelta(
  prev: DemoDriver[],
  dtSec: number,
  nowMs = Date.now()
): DemoDriver[] {
  const safeDt = Math.max(0, Math.min(dtSec, 4.0));
  if (safeDt <= 0) return prev;

  const nowIso = new Date(nowMs).toISOString();
  const traffic = getPortMoresbyTrafficStatus(nowMs);

  return prev.map((drv) => {
    const metrics = getRouteMetrics(drv.routeId);
    if (metrics.points.length < 2) return drv;

    const zone = evaluateTrafficZone(drv.lat, drv.lng, drv.routeId);
    let dwellRemainingSec = drv.dwellRemainingSec;
    let lastStopZoneId = drv.lastStopZoneId;
    let stopCooldownSec = Math.max(0, drv.stopCooldownSec - safeDt);

    // Trigger brief 2â€“6s crawl/dwell pause once per approach to a PMV stop or roundabout
    if (
      dwellRemainingSec <= 0 &&
      stopCooldownSec <= 0 &&
      zone.kind === 'roundabout_pmv' &&
      zone.zoneId &&
      zone.zoneId !== lastStopZoneId &&
      zone.dwellSecRange
    ) {
      const [minDwell, maxDwell] = zone.dwellSecRange;
      dwellRemainingSec = minDwell + Math.random() * (maxDwell - minDwell);
      lastStopZoneId = zone.zoneId;
      stopCooldownSec = 22;
    }

    if (zone.zoneId !== lastStopZoneId && stopCooldownSec <= 0) {
      lastStopZoneId = null;
    }

    let targetSpeedKmh: number;
    if (dwellRemainingSec > 0) {
      dwellRemainingSec = Math.max(0, dwellRemainingSec - safeDt);
      // Either stopped briefly (0 km/h) or crawling (5â€“9 km/h) at the stop/roundabout
      targetSpeedKmh = dwellRemainingSec > 1.2 ? 0 : 7;
    } else {
      const wave = 0.85 + 0.3 * Math.sin(nowMs / 8500 + drv.distanceMeters / 150);
      const span = zone.maxKmh - zone.minKmh;
      const rawKmh = zone.minKmh + span * 0.72 * drv.paceFactor * wave * traffic.multiplier;
      targetSpeedKmh = Math.max(zone.minKmh, Math.min(zone.maxKmh, rawKmh));
    }

    const speedKmh = Math.round(targetSpeedKmh);
    const stepMeters = (targetSpeedKmh / 3.6) * safeDt;

    let direction = drv.direction;
    let distanceMeters = drv.distanceMeters + direction * stepMeters;

    if (distanceMeters >= metrics.totalDist) {
      distanceMeters = metrics.totalDist;
      direction = -1;
    } else if (distanceMeters <= 0) {
      distanceMeters = 0;
      direction = 1;
    }

    const sampled = sampleRouteByDistance(drv.routeId, distanceMeters, direction);
    const onLand = isOnPortMoresbyLand(sampled.lat, sampled.lng);
    const safeLat = onLand ? sampled.lat : drv.lat;
    const safeLng = onLand ? sampled.lng : drv.lng;

    let trail = drv.trail;
    if (onLand) {
      const lastPt = trail[trail.length - 1];
      if (
        !lastPt ||
        haversineMeters(lastPt[1], lastPt[0], safeLat, safeLng) >= TRAIL_MIN_SPACING_METERS
      ) {
        trail = [...trail, [safeLng, safeLat] as [number, number]].slice(-MAX_TRAIL_POINTS);
      }
    }

    return {
      ...drv,
      lat: safeLat,
      lng: safeLng,
      heading: Math.round(sampled.heading),
      speed: speedKmh,
      lastUpdated: nowIso,
      last_loc_ts: nowMs,
      trail,
      distanceMeters,
      direction,
      trafficZone: zone.label,
      trafficKind: zone.kind,
      congestionMultiplier: traffic.multiplier,
      dwellRemainingSec,
      lastStopZoneId,
      stopCooldownSec,
    };
  });
}

/**
 * Convenience wrapper for 3-second tick intervals.
 */
export function moveDemoDrivers(prev: DemoDriver[]): DemoDriver[] {
  return stepDemoDriversByDelta(prev, 3.0);
}

/**
 * Converts a DemoDriver into the standard DriverRecord shape for PortMoresbyMap.
 */
export function toDriverRecord(drv: DemoDriver): DriverRecord {
  return {
    id: drv.id,
    user_id: `user-${drv.id}`,
    name: `${drv.name} (${drv.suburb})`,
    phone: drv.phone,
    masked_phone: (drv.phone ?? '').replace(/(\d{4})\s+(\d{4})$/, 'â€¢â€¢â€¢â€¢ $2'),
    avatar_url: '',
    vehicle_plate: drv.plate,
    vehicle_type: `${drv.vehicleModel} Â· ${drv.speed} km/h Â· ${drv.trafficZone}`,
    vehicle_class: 'standard_taxi',
    level: 'Gold',
    auto_accept: false,
    max_distance_km: 15,
    is_online: true,
    is_busy: drv.onTrip,
    availability_status: drv.onTrip ? 'busy' : 'available',
    active_trip_status: drv.onTrip ? 'started' : null,
    status: 'approved',
    lat: drv.lat,
    lng: drv.lng,
    last_loc_ts: drv.last_loc_ts,
    gps_stale: false,
    gps_age_sec: 0,
    socket_connected: false,
    is_demo: true,
    rating: 4.9,
    rating_count: 42,
    total_trips: 128,
    today_earnings: 245,
    wallet_balance: 680,
  };
}

/**
 * Creates 2 live demo active trips anchored strictly to OSRM-verified Port Moresby road endpoints.
 */
export function createDemoActiveTrips(demoDrivers: DemoDriver[]): TripRecord[] {
  const tripDrivers = demoDrivers.filter((d) => d.onTrip).slice(0, DEMO_ACTIVE_TRIP_COUNT);
  const nowIso = new Date().toISOString();

  return tripDrivers.map((drv, i) => {
    const isFirst = i === 0;
    const roadPts = isFirst
      ? getRouteMetrics('trip_waigani_town').points
      : getRouteMetrics('trip_gordons_boroko').points;
    const [pickupLat, pickupLng] = roadPts[0];
    const [dropoffLat, dropoffLng] = roadPts[roadPts.length - 1];
    const fare = isFirst ? 28.0 : 34.5;
    const adminCommission = Number((fare * 0.2).toFixed(2));
    const driverEarning = Number((fare - adminCommission).toFixed(2));
    const gstAmount = Number((fare * 0.1).toFixed(2));

    return {
      id: `demo-trip-0${i + 1}`,
      rider_id: `demo-rider-0${i + 1}`,
      rider_name: isFirst ? 'Mary K (DEMO)' : 'Joseph L (DEMO)',
      rider_phone: isFirst ? '+675 7100 â€¢â€¢21' : '+675 7200 â€¢â€¢48',
      driver_id: drv.id,
      driver_name: drv.name,
      driver_phone: drv.phone,
      driver_avatar: null,
      vehicle_type: drv.vehicleModel,
      vehicle_class: 'standard_taxi',
      vehicle_plate: drv.plate,
      driver_rating: 4.9,
      driver_lat: drv.lat,
      driver_lng: drv.lng,
      driver_heading_deg: drv.heading,
      driver_distance_km: isFirst ? 3.2 : 1.9,
      driver_eta_min: isFirst ? 6 : 4,
      driver_updated_at: drv.lastUpdated,
      pickup_lat: pickupLat,
      pickup_lng: pickupLng,
      pickup_address: isFirst ? 'Waigani Drive, Port Moresby' : 'Gordons Market, Port Moresby',
      dropoff_lat: dropoffLat,
      dropoff_lng: dropoffLng,
      dropoff_address: isFirst ? 'Town CBD, Port Moresby' : 'Boroko Plaza, Port Moresby',
      zone_name: isFirst ? 'Waigani' : 'Gordons',
      status: 'started',
      start_pin: isFirst ? '4821' : '7390',
      pin_verified: true,
      share_code: isFirst ? 'JR-4821' : 'JR-7390',
      split_count: 1,
      search_radius_km: 5,
      fare,
      gst_amount: gstAmount,
      surge_multiplier: 1,
      zone_multiplier: 1,
      vehicle_multiplier: 1,
      base_fare_applied: 5,
      distance_fare_applied: Number((fare - 5).toFixed(2)),
      duration_fare_applied: 0,
      discount_applied: 0,
      promo_code: null,
      driver_earning: driverEarning,
      admin_commission: adminCommission,
      commission_pct_applied: 20,
      distance_km: isFirst ? 7.4 : 2.8,
      duration_min: isFirst ? 14 : 7,
      started_at: nowIso,
      payment_method: 'cash',
      payment_status: 'unpaid',
      rider_rated: false,
      created_at: nowIso,
      updated_at: nowIso,
    };
  });
}
