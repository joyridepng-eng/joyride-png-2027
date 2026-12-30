import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  CalendarClock,
  Car,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  Gift,
  History,
  KeyRound,
  LifeBuoy,
  LocateFixed,
  MapPin,
  MessageSquare,
  Navigation,
  Phone,
  Receipt,
  RotateCcw,
  Send,
  Share2,
  ShieldCheck,
  Smartphone,
  Star,
  Tag,
  User,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { JoyRideAssistant } from '../components/JoyRideAssistant';
import { PortMoresbyMap } from '../components/PortMoresbyMap';
import { ReceiptModal } from '../components/ReceiptModal';
import { ThemePicker } from '../components/ThemePicker';
import { apiRequest, createJoyRideSocket, getDeviceId } from '../lib/api';
import { t, type AppLang } from '../lib/i18n';
import { cacheLastTrip, getCachedLastTrip } from '../lib/offline';
import type { ThemeId, ThemePreference } from '../lib/theme';
import {
  DEFAULT_CAB_CATEGORIES,
  VEHICLE_CLASSES,
  formatPGK,
  getCabCategoryLabel,
  isWithinPortMoresbyCityLimits,
  PORT_MORESBY_CENTER,
  PORT_MORESBY_CITY_PLACES,
  PORT_MORESBY_PLACES,
  TRIP_STATUS_LABELS,
  type ComplaintRecord,
  type DriverRecord,
  type FareEstimate,
  type PaymentMethod,
  type PlaceSuggestion,
  type SavedPlaceRecord,
  type ScheduledTripRecord,
  type TripMessage,
  type TripRecord,
  type UserRecord,
  type VehicleClass,
  type WalletTransaction,
} from '../shared/types';

interface RiderAppProps {
  compact?: boolean;
  lang?: AppLang;
  isOffline?: boolean;
  themePreference?: ThemePreference;
  activeTheme?: ThemeId;
  onThemePreferenceChange?: (pref: ThemePreference) => void;
}

const RIDER_GUEST_ID_KEY = 'joyride_rider_guest_id';
const RIDER_GUEST_TOKEN_KEY = 'joyride_rider_token';
const RIDER_GUEST_USER_KEY = 'joyride_rider_user';

function createGuestId(): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
      ? Array.from(crypto.getRandomValues(new Uint8Array(6)))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('')
      : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `gst_${randomPart}`;
}

function getOrCreateLocalGuestId(forceNew = false): string {
  try {
    if (!forceNew) {
      const existing = window.localStorage.getItem(RIDER_GUEST_ID_KEY);
      if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
        return existing;
      }
    }
    const next = createGuestId();
    window.localStorage.setItem(RIDER_GUEST_ID_KEY, next);
    return next;
  } catch {
    return createGuestId();
  }
}

function loadCachedGuestSession(): { guestId: string; token: string | null; user: UserRecord | null } {
  const guestId = getOrCreateLocalGuestId(false);
  try {
    const token = window.localStorage.getItem(RIDER_GUEST_TOKEN_KEY);
    const rawUser = window.localStorage.getItem(RIDER_GUEST_USER_KEY);
    const user = rawUser ? (JSON.parse(rawUser) as UserRecord) : null;
    return { guestId, token: token || null, user };
  } catch {
    return { guestId, token: null, user: null };
  }
}

function saveCachedGuestSession(guestId: string, token: string, user: UserRecord): void {
  try {
    window.localStorage.setItem(RIDER_GUEST_ID_KEY, guestId);
    window.localStorage.setItem(RIDER_GUEST_TOKEN_KEY, token);
    window.localStorage.setItem(RIDER_GUEST_USER_KEY, JSON.stringify(user));
  } catch {
    // Non-blocking storage fallback
  }
}

function clearCachedGuestSession(): void {
  try {
    window.localStorage.removeItem(RIDER_GUEST_ID_KEY);
    window.localStorage.removeItem(RIDER_GUEST_TOKEN_KEY);
    window.localStorage.removeItem(RIDER_GUEST_USER_KEY);
  } catch {
    // ignore
  }
}

function buildGuestFallbackUser(guestId: string): UserRecord {
  const suffix = (guestId ?? '').replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() || 'POM1';
  return {
    id: guestId,
    name: `Guest ${suffix}`,
    phone: 'Guest session',
    masked_phone: 'Guest session',
    email: `${guestId}@guest.joyridepng.local`,
    role: 'rider',
    phone_verified: true,
    wallet_balance: 0,
    emergency_contact: '+675 320 0000',
    saved_places: [],
    created_at: new Date().toISOString(),
  };
}

interface VehicleClassOption {
  vehicle_class: VehicleClass;
  label: string;
  models?: string;
  seats: number;
  multiplier: number;
  estimate: FareEstimate;
}

interface GpsLocationState {
  lat: number;
  lng: number;
  accuracy?: number;
  inPortMoresby: boolean;
  nearestName: string;
  nearestSuburb: string;
  distKm: number;
  address?: string;
}

function haversineKmClient(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function findNearestPortMoresbyPlace(lat: number, lng: number) {
  let best = PORT_MORESBY_PLACES[0];
  let bestKm = haversineKmClient(lat, lng, best.lat, best.lng);
  for (const place of PORT_MORESBY_PLACES.slice(1)) {
    const km = haversineKmClient(lat, lng, place.lat, place.lng);
    if (km < bestKm) {
      best = place;
      bestKm = km;
    }
  }
  return { place: best, distKm: Math.round(bestKm * 10) / 10 };
}

function isWithinPortMoresbyServiceArea(lat: number, lng: number): boolean {
  return isWithinPortMoresbyCityLimits(lat, lng);
}

function buildCityPlaceSuggestions(
  query: string,
  remote: PlaceSuggestion[],
  savedPlaces?: SavedPlaceRecord[]
): PlaceSuggestion[] {
  const cleanQ = query.trim();
  const qLower = cleanQ.toLowerCase();

  const savedSuggestions: PlaceSuggestion[] = (savedPlaces || [])
    .filter((sp) => isWithinPortMoresbyCityLimits(sp.lat, sp.lng))
    .map((sp) => ({
      id: `saved-${sp.id}`,
      name: sp.name,
      suburb: `${sp.label} Â· ${sp.suburb}`,
      address: `${sp.name}, ${sp.suburb}`,
      lat: sp.lat,
      lng: sp.lng,
      source: 'saved' as const,
    }));

  if (qLower.length < 1) {
    return savedSuggestions.slice(0, 8);
  }

  const liveOsmMatches = remote.filter((item) => isWithinPortMoresbyCityLimits(item.lat, item.lng));
  const combined =
    liveOsmMatches.length > 0
      ? [...savedSuggestions, ...liveOsmMatches]
      : [...savedSuggestions, ...PORT_MORESBY_CITY_PLACES];
  const scored: Array<{ item: PlaceSuggestion; score: number }> = [];

  for (const item of combined) {
    if (!isWithinPortMoresbyCityLimits(item.lat, item.lng)) continue;
    const nLower = item.name.toLowerCase();
    const sLower = item.suburb.toLowerCase();
    const aLower = item.address.toLowerCase();
    let score = 0;
    if (nLower === qLower) score = 120;
    else if (nLower.startsWith(qLower)) score = 100;
    else if (nLower.includes(qLower)) score = 85;
    else if (sLower.startsWith(qLower)) score = 70;
    else if (sLower.includes(qLower) || aLower.includes(qLower)) score = 55;
    else if (item.source === 'osm') score = 45;
    if (score === 0) continue;
    if (item.source === 'saved') score += 5;
    if (item.source === 'osm') score += 3;

    const duplicateClose = scored.some(
      (existing) =>
        existing.item.name.toLowerCase() === nLower &&
        haversineKmClient(existing.item.lat, existing.item.lng, item.lat, item.lng) < 0.25
    );
    if (!duplicateClose) {
      scored.push({ item, score });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score || a.item.name.localeCompare(b.item.name))
    .slice(0, 10)
    .map((entry) => entry.item);
}

export function RiderApp({
  compact = false,
  lang = 'en',
  isOffline = false,
  themePreference = 'auto',
  activeTheme = 'pacific-emerald',
  onThemePreferenceChange,
}: RiderAppProps) {
  const initialGuest = useMemo(() => loadCachedGuestSession(), []);
  const [guestId, setGuestId] = useState<string>(initialGuest.guestId);
  const [token, setToken] = useState<string | null>(initialGuest.token);
  const [user, setUser] = useState<UserRecord | null>(initialGuest.user);
  const [referralCodeInput, setReferralCodeInput] = useState('');
  const [referralBusy, setReferralBusy] = useState(false);
  const [referralApplied, setReferralApplied] = useState(false);
  const [referralFeedback, setReferralFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const guestInitPromiseRef = useRef<Promise<{ token: string; user: UserRecord; guestId: string } | null> | null>(null);

  const [tab, setTab] = useState<'ride' | 'wallet' | 'history' | 'support' | 'profile'>('ride');
  const [tapPinMode, setTapPinMode] = useState<'pickup' | 'dropoff'>('pickup');
  const [pickupText, setPickupText] = useState('');
  const [pickupSource, setPickupSource] = useState<'gps' | 'map-pin' | 'selected' | 'typed' | 'default'>('default');
  const [selectedPickup, setSelectedPickup] = useState<PlaceSuggestion | null>(null);
  const [typedPickupMatch, setTypedPickupMatch] = useState<PlaceSuggestion | null>(null);
  const [pickupRemoteSuggestions, setPickupRemoteSuggestions] = useState<PlaceSuggestion[]>([]);
  const [pickupDropdownOpen, setPickupDropdownOpen] = useState(false);
  const [pickupHighlightIdx, setPickupHighlightIdx] = useState(-1);
  const [pickupResolving, setPickupResolving] = useState(false);

  const [passengerName, setPassengerName] = useState<string>(() => {
    try {
      const saved = window.localStorage.getItem('joyride_rider_passenger_name')?.trim();
      if (saved && saved.length >= 2) return saved;
    } catch {
      // ignore
    }
    const cachedName = initialGuest.user?.name?.trim() || '';
    return /^guest\s+[a-z0-9]{4,}$/i.test(cachedName) ? '' : cachedName;
  });
  const [selectedDropoff, setSelectedDropoff] = useState<PlaceSuggestion | null>(null);
  const [dropoffText, setDropoffText] = useState('');
  const [dropoffRemoteSuggestions, setDropoffRemoteSuggestions] = useState<PlaceSuggestion[]>([]);
  const [dropoffDropdownOpen, setDropoffDropdownOpen] = useState(false);
  const [dropoffHighlightIdx, setDropoffHighlightIdx] = useState(-1);
  const [dropoffResolving, setDropoffResolving] = useState(false);

  const [vehicleClass, setVehicleClass] = useState<VehicleClass>('standard_taxi');
  const [bookingMode, setBookingMode] = useState<'now' | 'later' | 'charter'>('now');
  const [charterHours, setCharterHours] = useState<2 | 4 | 8>(2);
  const [charterStops, setCharterStops] = useState('');
  const [scheduledFor, setScheduledFor] = useState(() => {
    const dt = new Date(Date.now() + 2 * 60 * 60 * 1000);
    return dt.toISOString().slice(0, 16);
  });
  const [splitCount, setSplitCount] = useState(1);
  const [promoCode, setPromoCode] = useState('');
  const [promoValid, setPromoValid] = useState<boolean | null>(null);

  const [estimate, setEstimate] = useState<FareEstimate | null>(null);
  const [allClasses, setAllClasses] = useState<VehicleClassOption[]>([]);
  const [estimateLoading, setEstimateLoading] = useState(false);

  const [nearbyDrivers, setNearbyDrivers] = useState<DriverRecord[]>([]);
  const [activeTrip, setActiveTrip] = useState<TripRecord | null>(null);
  const [history, setHistory] = useState<TripRecord[]>([]);
  const [scheduledTrips, setScheduledTrips] = useState<ScheduledTripRecord[]>([]);
  const [walletBalance, setWalletBalance] = useState<number>(0);
  const [walletTxs, setWalletTxs] = useState<WalletTransaction[]>([]);
  const [topupAmount, setTopupAmount] = useState('50');
  const [topupMethod, setTopupMethod] = useState<'Digicel CellMoni' | 'BSP KunduPei' | 'Visa / Mastercard'>(
    'Digicel CellMoni'
  );
  const [tickets, setTickets] = useState<ComplaintRecord[]>([]);
  const [ticketForm, setTicketForm] = useState({
    category: 'lost_item' as ComplaintRecord['category'],
    subject: '',
    details: '',
  });

  const [messages, setMessages] = useState<TripMessage[]>([]);
  const [chatText, setChatText] = useState('');
  const [showChat, setShowChat] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('cash');
  const [tipPreset, setTipPreset] = useState<0 | 2 | 5 | 10 | 'custom'>(0);
  const [customTipInput, setCustomTipInput] = useState('');
  const [ratingStars, setRatingStars] = useState(5);
  const [ratingComment, setRatingComment] = useState('');
  const [receiptTrip, setReceiptTrip] = useState<TripRecord | null>(null);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sosSent, setSosSent] = useState(false);
  const [shareCopied, setShareCopied] = useState(false);

  const [gpsCoords, setGpsCoords] = useState<GpsLocationState | null>(null);
  const [gpsState, setGpsState] = useState<'idle' | 'locating' | 'ready' | 'outside' | 'denied' | 'unavailable'>('idle');
  const [showWorldGpsOnMap, setShowWorldGpsOnMap] = useState(false);
  const [mapPinPlace, setMapPinPlace] = useState<{ lat: number; lng: number; name: string; suburb: string; address?: string } | null>(null);
  const [mapFocus, setMapFocus] = useState<{ lat: number; lng: number; zoom?: number; seq: number } | null>(null);

  const activeTripRef = useRef<TripRecord | null>(null);
  activeTripRef.current = activeTrip;
  const manualPickupChosenRef = useRef(false);
  const pickupSourceRef = useRef<'gps' | 'map-pin' | 'selected' | 'typed' | 'default'>('default');
  pickupSourceRef.current = pickupSource;
  const pickupSearchSeqRef = useRef(0);
  const dropoffSearchSeqRef = useRef(0);
  const shownReceiptKeysRef = useRef<Set<string>>(new Set());

  const openAutoReceiptIfNew = useCallback((tr: TripRecord | null | undefined) => {
    if (!tr || !['completed', 'paid'].includes(tr.status)) return;
    const key = `${tr.id}:${tr.status}`;
    if (shownReceiptKeysRef.current.has(key)) return;
    shownReceiptKeysRef.current.add(key);
    setReceiptTrip(tr);
  }, []);

  const pickup = useMemo(() => {
    const cleanTyped = pickupText.trim();
    if (pickupSource === 'selected' && selectedPickup) {
      return {
        id: selectedPickup.id || 'selected-pickup',
        name: selectedPickup.name,
        suburb: selectedPickup.suburb,
        address:
          selectedPickup.address ||
          `${selectedPickup.name}, ${selectedPickup.suburb}, Port Moresby, Papua New Guinea`,
        lat: selectedPickup.lat,
        lng: selectedPickup.lng,
      };
    }
    if (pickupSource === 'map-pin' && mapPinPlace) {
      return {
        id: 'map-pin',
        name: mapPinPlace.name || cleanTyped,
        suburb: mapPinPlace.suburb,
        address:
          mapPinPlace.address ||
          `${mapPinPlace.name}, ${mapPinPlace.suburb}, Port Moresby, Papua New Guinea`,
        lat: mapPinPlace.lat,
        lng: mapPinPlace.lng,
      };
    }
    if (pickupSource === 'typed' && typedPickupMatch) {
      return {
        id: typedPickupMatch.id || 'typed-pickup',
        name: typedPickupMatch.name,
        suburb: typedPickupMatch.suburb,
        address:
          typedPickupMatch.address ||
          `${typedPickupMatch.name}, ${typedPickupMatch.suburb}, Port Moresby, Papua New Guinea`,
        lat: typedPickupMatch.lat,
        lng: typedPickupMatch.lng,
      };
    }
    if (pickupSource === 'gps' && gpsCoords?.inPortMoresby) {
      return {
        id: 'current-gps',
        name: cleanTyped || t(lang, 'currentLocation'),
        suburb: gpsCoords.nearestSuburb || gpsCoords.nearestName,
        address:
          gpsCoords.address ||
          `${gpsCoords.nearestName}, ${gpsCoords.nearestSuburb}, Port Moresby, Papua New Guinea`,
        lat: gpsCoords.lat,
        lng: gpsCoords.lng,
      };
    }
    // Keep manually locked pickup anchored to last chosen location instead of snapping back to live GPS
    if (manualPickupChosenRef.current) {
      const anchor = selectedPickup || mapPinPlace || typedPickupMatch;
      if (anchor) {
        return {
          id: 'manual-pickup-anchor',
          name: anchor.name || cleanTyped,
          suburb: anchor.suburb,
          address:
            anchor.address ||
            `${anchor.name}, ${anchor.suburb}, Port Moresby, Papua New Guinea`,
          lat: anchor.lat,
          lng: anchor.lng,
        };
      }
    }
    if (pickupSource === 'default' && gpsCoords?.inPortMoresby) {
      return {
        id: 'default-gps-anchor',
        name: cleanTyped || t(lang, 'currentLocation'),
        suburb: gpsCoords.nearestSuburb || gpsCoords.nearestName,
        address:
          gpsCoords.address ||
          `${gpsCoords.nearestName}, ${gpsCoords.nearestSuburb}, Port Moresby, Papua New Guinea`,
        lat: gpsCoords.lat,
        lng: gpsCoords.lng,
      };
    }
    const fallback = selectedPickup || mapPinPlace || typedPickupMatch || PORT_MORESBY_CITY_PLACES[0] || PORT_MORESBY_PLACES[0];
    return {
      id: 'typed-default-anchor',
      name: cleanTyped || fallback.name,
      suburb: fallback.suburb,
      address: fallback.address || `${fallback.name}, ${fallback.suburb}, Port Moresby, Papua New Guinea`,
      lat: fallback.lat,
      lng: fallback.lng,
    };
  }, [pickupText, pickupSource, selectedPickup, typedPickupMatch, gpsCoords, mapPinPlace, lang]);

  const dropoff = selectedDropoff;

  const pickupSuggestions = useMemo(
    () => buildCityPlaceSuggestions(pickupText, pickupRemoteSuggestions, user?.saved_places),
    [pickupText, pickupRemoteSuggestions, user?.saved_places]
  );

  const dropoffSuggestions = useMemo(
    () => buildCityPlaceSuggestions(dropoffText, dropoffRemoteSuggestions, user?.saved_places),
    [dropoffText, dropoffRemoteSuggestions, user?.saved_places]
  );

  // Fetch Port Moresby city-limit suggestions when rider types Pickup
  useEffect(() => {
    const query = pickupText.trim();
    const qLower = query.toLowerCase();
    const activeChosen = pickupSource === 'selected' ? selectedPickup : typedPickupMatch;
    const exactMatchAlreadySelected =
      activeChosen &&
      (`${activeChosen.name}, ${activeChosen.suburb}`.toLowerCase() === qLower ||
        activeChosen.name.toLowerCase() === qLower);
    if ((pickupSource === 'selected' || pickupSource !== 'typed' || exactMatchAlreadySelected) && !pickupDropdownOpen) {
      setPickupRemoteSuggestions([]);
      setPickupResolving(false);
      return;
    }
    if (query.length < 2) {
      setPickupRemoteSuggestions([]);
      if (pickupSource === 'typed') setTypedPickupMatch(null);
      setPickupResolving(false);
      return;
    }

    const seq = ++pickupSearchSeqRef.current;
    const localHit = buildCityPlaceSuggestions(query, [], user?.saved_places)[0] || null;
    if (
      pickupSource === 'typed' &&
      !exactMatchAlreadySelected &&
      localHit &&
      (localHit.name.toLowerCase() === qLower ||
        `${localHit.name}, ${localHit.suburb}`.toLowerCase() === qLower)
    ) {
      setTypedPickupMatch(localHit);
    }

    let cancelled = false;
    setPickupResolving(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiRequest<{ suggestions?: PlaceSuggestion[] }>(
          `/api/places/suggest?q=${encodeURIComponent(query)}`
        );
        if (!cancelled && pickupSearchSeqRef.current === seq) {
          const list = (res.suggestions || []).filter((s) => isWithinPortMoresbyCityLimits(s.lat, s.lng));
          setPickupRemoteSuggestions(list);
          if (pickupSourceRef.current === 'typed' && !exactMatchAlreadySelected) {
            setTypedPickupMatch(localHit || list[0] || null);
          }
        }
      } catch {
        if (!cancelled && pickupSearchSeqRef.current === seq) {
          setPickupRemoteSuggestions([]);
          if (pickupSourceRef.current === 'typed' && !exactMatchAlreadySelected) {
            setTypedPickupMatch(localHit);
          }
        }
      } finally {
        if (!cancelled && pickupSearchSeqRef.current === seq) setPickupResolving(false);
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pickupText, pickupSource, pickupDropdownOpen, user?.saved_places, selectedPickup, typedPickupMatch]);

  // Fetch Port Moresby city-limit suggestions when rider types Drop-off
  useEffect(() => {
    const query = dropoffText.trim();
    const currentFull = selectedDropoff ? `${selectedDropoff.name}, ${selectedDropoff.suburb}`.toLowerCase() : '';
    const currentName = selectedDropoff ? selectedDropoff.name.toLowerCase() : '';
    if (!dropoffDropdownOpen && selectedDropoff && (query.toLowerCase() === currentFull || query.toLowerCase() === currentName)) {
      setDropoffRemoteSuggestions([]);
      setDropoffResolving(false);
      return;
    }
    if (query.length < 2) {
      setDropoffRemoteSuggestions([]);
      setDropoffResolving(false);
      return;
    }

    const seq = ++dropoffSearchSeqRef.current;
    let cancelled = false;
    setDropoffResolving(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiRequest<{ suggestions?: PlaceSuggestion[] }>(
          `/api/places/suggest?q=${encodeURIComponent(query)}`
        );
        if (!cancelled && dropoffSearchSeqRef.current === seq) {
          const list = (res.suggestions || []).filter((s) => isWithinPortMoresbyCityLimits(s.lat, s.lng));
          setDropoffRemoteSuggestions(list);
        }
      } catch {
        if (!cancelled && dropoffSearchSeqRef.current === seq) setDropoffRemoteSuggestions([]);
      } finally {
        if (!cancelled && dropoffSearchSeqRef.current === seq) setDropoffResolving(false);
      }
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [dropoffText, dropoffDropdownOpen, selectedDropoff]);

  const reverseGeocodeSeqRef = useRef<{ pickup: number; dropoff: number }>({ pickup: 0, dropoff: 0 });

  const reverseGeocodePin = useCallback(
    async (target: 'pickup' | 'dropoff', lat: number, lng: number, opts?: { updateStatus?: boolean }) => {
      if (!isWithinPortMoresbyServiceArea(lat, lng)) {
        setStatusMessage('Please keep pins inside Port Moresby city limits (NCD).');
        return;
      }
      const seq = ++reverseGeocodeSeqRef.current[target];
      const nearest = findNearestPortMoresbyPlace(lat, lng);
      const fallbackName = `Near ${nearest.place.name}`;
      const fallbackSuburb = nearest.place.suburb;
      const fallbackAddress = `${fallbackName}, ${fallbackSuburb}, Port Moresby, Papua New Guinea`;

      if (target === 'pickup') {
        manualPickupChosenRef.current = true;
        pickupSearchSeqRef.current += 1;
        setPickupSource('map-pin');
        setSelectedPickup(null);
        setMapPinPlace({ lat, lng, name: fallbackName, suburb: fallbackSuburb, address: fallbackAddress });
        setTypedPickupMatch(null);
        setPickupText(`${fallbackName}, ${fallbackSuburb}`);
        setPickupDropdownOpen(false);
        setPickupResolving(true);
        setMapFocus(null);
      } else {
        setSelectedDropoff({
          id: `pin-drop-${lat.toFixed(4)}-${lng.toFixed(4)}`,
          name: fallbackName,
          suburb: fallbackSuburb,
          address: fallbackAddress,
          lat,
          lng,
          source: 'osm',
        });
        setDropoffText(`${fallbackName}, ${fallbackSuburb}`);
        setDropoffDropdownOpen(false);
        setDropoffResolving(true);
      }

      try {
        const rev = await apiRequest<{
          lat: number;
          lng: number;
          name: string;
          road: string;
          suburb: string;
          address: string;
          label: string;
          source: string;
        }>(`/api/places/reverse?lat=${lat}&lng=${lng}`);

        if (reverseGeocodeSeqRef.current[target] !== seq) return;

        const resolvedName = rev.name || rev.road || fallbackName;
        const resolvedSuburb = rev.suburb || fallbackSuburb;
        const resolvedAddress = rev.address || `${resolvedName}, ${resolvedSuburb}, Port Moresby, Papua New Guinea`;
        const resolvedLabel = rev.label || `${resolvedName}, ${resolvedSuburb}`;

        if (target === 'pickup') {
          setMapPinPlace({
            lat: rev.lat ?? lat,
            lng: rev.lng ?? lng,
            name: resolvedName,
            suburb: resolvedSuburb,
            address: resolvedAddress,
          });
          setTypedPickupMatch({
            id: `rev-pickup-${lat.toFixed(4)}-${lng.toFixed(4)}`,
            name: resolvedName,
            suburb: resolvedSuburb,
            address: resolvedAddress,
            lat: rev.lat ?? lat,
            lng: rev.lng ?? lng,
            source: 'osm',
          });
          setPickupText(resolvedLabel);
          if (opts?.updateStatus !== false) {
            setStatusMessage(`Pickup pin set: ${resolvedAddress}`);
          }
        } else {
          setSelectedDropoff({
            id: `rev-dropoff-${lat.toFixed(4)}-${lng.toFixed(4)}`,
            name: resolvedName,
            suburb: resolvedSuburb,
            address: resolvedAddress,
            lat: rev.lat ?? lat,
            lng: rev.lng ?? lng,
            source: 'osm',
          });
          setDropoffText(resolvedLabel);
          if (opts?.updateStatus !== false) {
            setStatusMessage(`Drop-off pin set: ${resolvedAddress}`);
          }
        }
      } catch {
        // Keep nearest Port Moresby landmark fallback when Nominatim times out
      } finally {
        if (reverseGeocodeSeqRef.current[target] === seq) {
          if (target === 'pickup') setPickupResolving(false);
          else setDropoffResolving(false);
        }
      }
    },
    []
  );

  const selectPickupSuggestion = (item: PlaceSuggestion) => {
    manualPickupChosenRef.current = true;
    pickupSearchSeqRef.current += 1;
    reverseGeocodeSeqRef.current.pickup += 1;
    setPickupSource('selected');
    setSelectedPickup(item);
    setTypedPickupMatch(item);
    setMapPinPlace({
      lat: item.lat,
      lng: item.lng,
      name: item.name,
      suburb: item.suburb,
      address: item.address,
    });
    setPickupText(`${item.name}, ${item.suburb}`);
    setPickupRemoteSuggestions([]);
    setPickupResolving(false);
    setPickupDropdownOpen(false);
    setPickupHighlightIdx(-1);
    setMapFocus(null);
  };

  const selectDropoffSuggestion = (item: PlaceSuggestion) => {
    dropoffSearchSeqRef.current += 1;
    reverseGeocodeSeqRef.current.dropoff += 1;
    setSelectedDropoff(item);
    setDropoffText(`${item.name}, ${item.suburb}`);
    setDropoffRemoteSuggestions([]);
    setDropoffResolving(false);
    setDropoffDropdownOpen(false);
    setDropoffHighlightIdx(-1);
    setMapFocus(null);
  };

  const applyBrowserPosition = useCallback(
    (pos: GeolocationPosition, explicitSnap: boolean) => {
      try {
        const rawLat = pos?.coords?.latitude;
        const rawLng = pos?.coords?.longitude;
        if (typeof rawLat !== 'number' || typeof rawLng !== 'number' || !Number.isFinite(rawLat) || !Number.isFinite(rawLng)) {
          return;
        }
        const lat = Math.round(rawLat * 100000) / 100000;
        const lng = Math.round(rawLng * 100000) / 100000;
        const accuracy = Math.round(Number(pos?.coords?.accuracy) || 0);
        const inPom = isWithinPortMoresbyServiceArea(lat, lng);
        const nearest = findNearestPortMoresbyPlace(lat, lng);
        const nearestName = nearest?.place?.name ?? 'Port Moresby';
        const nearestSuburb = nearest?.place?.suburb ?? 'NCD';
        const distKm = typeof nearest?.distKm === 'number' ? nearest.distKm : 0;

        // Always keep live GPS location dot updated separately from the pickup pin
        setGpsCoords({
          lat,
          lng,
          accuracy,
          inPortMoresby: inPom,
          nearestName,
          nearestSuburb,
          distKm,
          address: `${nearestName}, ${nearestSuburb}, Port Moresby, Papua New Guinea`,
        });

        if (inPom) {
          setGpsState('ready');
          setShowWorldGpsOnMap(false);
          // Never overwrite a manually selected, typed, or pinned pickup address unless user explicitly clicks "My Location"
          const shouldSnapPickup =
            explicitSnap || (!manualPickupChosenRef.current && pickupSourceRef.current === 'default');
          if (shouldSnapPickup) {
            manualPickupChosenRef.current = false;
            pickupSearchSeqRef.current += 1;
            reverseGeocodeSeqRef.current.pickup += 1;
            const snapSeq = reverseGeocodeSeqRef.current.pickup;
            setPickupSource('gps');
            setSelectedPickup(null);
            setTypedPickupMatch(null);
            setPickupText(`Near ${nearestName}, ${nearestSuburb}`);
            void apiRequest<{
              name?: string;
              suburb?: string;
              address?: string;
              label?: string;
            }>(`/api/places/reverse?lat=${lat}&lng=${lng}`)
              .then((rev) => {
                if (!rev) return;
                setGpsCoords((prev) =>
                  prev
                    ? {
                        ...prev,
                        nearestName: rev.name || prev.nearestName,
                        nearestSuburb: rev.suburb || prev.nearestSuburb,
                        address: rev.address || prev.address,
                      }
                    : prev
                );
                if (
                  reverseGeocodeSeqRef.current.pickup === snapSeq &&
                  pickupSourceRef.current === 'gps' &&
                  !manualPickupChosenRef.current &&
                  rev.label
                ) {
                  setPickupText(rev.label);
                }
              })
              .catch(() => {});
            setSelectedDropoff((prevDrop) => {
              if (!prevDrop || typeof prevDrop.lat !== 'number' || typeof prevDrop.lng !== 'number') {
                return prevDrop ?? null;
              }
              if (haversineKmClient(lat, lng, prevDrop.lat, prevDrop.lng) < 0.08) {
                setDropoffText('');
                return null;
              }
              return prevDrop;
            });
          } else {
            // Keep live GPS dot tooltip accurate in background without touching pickup pin or input text
            void apiRequest<{
              name?: string;
              suburb?: string;
              address?: string;
            }>(`/api/places/reverse?lat=${lat}&lng=${lng}`)
              .then((rev) => {
                if (!rev) return;
                setGpsCoords((prev) =>
                  prev
                    ? {
                        ...prev,
                        nearestName: rev.name || prev.nearestName,
                        nearestSuburb: rev.suburb || prev.nearestSuburb,
                        address: rev.address || prev.address,
                      }
                    : prev
                );
              })
              .catch(() => {});
          }
          if (explicitSnap) {
            setMapFocus({ lat, lng, zoom: 15, seq: Date.now() });
          }
        } else {
          setGpsState('outside');
          if (explicitSnap) {
            setShowWorldGpsOnMap(true);
            setMapFocus({ lat, lng, zoom: 14, seq: Date.now() });
          }
        }
      } catch {
        setGpsState('unavailable');
      }
    },
    []
  );

  const detectCurrentLocation = useCallback(
    (explicitSnap = false) => {
      if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
        setGpsState('unavailable');
        return;
      }
      if (explicitSnap) {
        setGpsState('locating');
        setErrorMessage(null);
      } else {
        setGpsState((prev) => (prev === 'idle' ? 'locating' : prev));
      }

      navigator.geolocation.getCurrentPosition(
        (pos) => applyBrowserPosition(pos, explicitSnap),
        (err) => {
          setGpsState(err.code === err.PERMISSION_DENIED ? 'denied' : 'unavailable');
          if (explicitSnap) {
            setErrorMessage(
              err.code === err.PERMISSION_DENIED
                ? 'Location permission is blocked in your browser. Type your pickup location name or tap the map.'
                : 'Unable to determine your GPS position right now. Type your pickup location name or tap the map.'
            );
          }
        },
        { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
      );
    },
    [applyBrowserPosition]
  );

  useEffect(() => {
    if (tab !== 'ride') return;
    detectCurrentLocation(false);
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) return;
    const watchId = navigator.geolocation.watchPosition(
      (pos) => applyBrowserPosition(pos, false),
      () => {
        // Keep last resolved state; explicit retry handles error messaging
      },
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 15000 }
    );
    return () => {
      navigator.geolocation.clearWatch(watchId);
    };
  }, [tab, detectCurrentLocation, applyBrowserPosition]);

  const ensureGuestSession = useCallback(
    async (options?: { reset?: boolean; overrideGuestId?: string }) => {
      if (!options?.reset && guestInitPromiseRef.current) {
        return guestInitPromiseRef.current;
      }
      const nextGuestId = options?.overrideGuestId || getOrCreateLocalGuestId(Boolean(options?.reset));
      const promise = (async () => {
        try {
          const res = await apiRequest<{
            token: string;
            guest_id: string;
            user: UserRecord;
          }>('/api/auth/rider/guest', {
            method: 'POST',
            body: {
              guest_id: nextGuestId,
              device_id: getDeviceId(),
            },
          });
          setGuestId(res.guest_id);
          setToken(res.token);
          setUser(res.user);
          setWalletBalance(res.user.wallet_balance || 0);
          saveCachedGuestSession(res.guest_id, res.token, res.user);
          return { token: res.token, user: res.user, guestId: res.guest_id };
        } catch {
          return null;
        } finally {
          guestInitPromiseRef.current = null;
        }
      })();
      guestInitPromiseRef.current = promise;
      return promise;
    },
    []
  );

  useEffect(() => {
    void ensureGuestSession({ overrideGuestId: initialGuest.guestId });
  }, [ensureGuestSession, initialGuest.guestId]);

  const handleApplyReferralCode = useCallback(
    async (overrideToken?: string): Promise<boolean> => {
      const code = referralCodeInput.trim().toUpperCase();
      if (!code || referralApplied) return false;
      setReferralBusy(true);
      setReferralFeedback(null);
      try {
        const activeTok = overrideToken || token || (await ensureGuestSession())?.token;
        if (!activeTok) {
          setReferralFeedback({ type: 'err', text: 'Unable to apply code while offline. Please try again.' });
          return false;
        }
        const res = await apiRequest<{
          applied: boolean;
          bonus_pgk: number;
          balance: number;
          message: string;
          user: UserRecord;
        }>('/api/rider/apply-referral', {
          method: 'POST',
          token: activeTok,
          body: { referral_code: code },
        });
        setReferralApplied(true);
        setWalletBalance(res.balance);
        setUser(res.user);
        saveCachedGuestSession(guestId, activeTok, res.user);
        setReferralFeedback({ type: 'ok', text: res.message });
        return true;
      } catch (err) {
        setReferralFeedback({
          type: 'err',
          text: err instanceof Error ? err.message : 'Could not apply referral code.',
        });
        return false;
      } finally {
        setReferralBusy(false);
      }
    },
    [referralCodeInput, referralApplied, token, ensureGuestSession, guestId]
  );

  const fetchNearby = useCallback(async () => {
    try {
      const res = await apiRequest<{ drivers: DriverRecord[] }>(
        `/api/drivers/nearby?lat=${pickup.lat}&lng=${pickup.lng}`
      );
      setNearbyDrivers(res.drivers);
    } catch {
      // ignore transient offline poll
    }
  }, [pickup.lat, pickup.lng]);

  const fetchEstimate = useCallback(async () => {
    if (!dropoff) {
      setEstimate(null);
      setAllClasses([]);
      setPromoValid(null);
      return;
    }
    setEstimateLoading(true);
    try {
      const res = await apiRequest<{
        estimate: FareEstimate;
        all_classes: VehicleClassOption[];
        promo_valid: boolean | null;
      }>('/api/trips/estimate', {
        method: 'POST',
        body: {
          pickup_lat: pickup.lat,
          pickup_lng: pickup.lng,
          dropoff_lat: dropoff.lat,
          dropoff_lng: dropoff.lng,
          vehicle_class: vehicleClass,
          promo_code: promoCode.trim() || undefined,
          service_mode: bookingMode === 'charter' ? 'charter' : bookingMode === 'later' ? 'scheduled' : 'instant',
          charter_hours: bookingMode === 'charter' ? charterHours : undefined,
        },
      });
      setEstimate(res.estimate);
      setAllClasses(res.all_classes || []);
      setPromoValid(res.promo_valid);
    } catch {
      // ignore
    } finally {
      setEstimateLoading(false);
    }
  }, [pickup.lat, pickup.lng, dropoff?.lat, dropoff?.lng, vehicleClass, promoCode, bookingMode, charterHours]);

  const fetchRiderData = useCallback(async () => {
    if (!token) return;
    try {
      const [histRes, walRes, schRes, tktRes] = await Promise.all([
        apiRequest<{ trips: TripRecord[] }>('/api/trips/history', { token }),
        apiRequest<{ balance: number; transactions: WalletTransaction[] }>('/api/wallet/transactions', { token }),
        apiRequest<{ scheduled_trips: ScheduledTripRecord[] }>('/api/rider/scheduled-trips', { token }),
        apiRequest<{ tickets: ComplaintRecord[] }>('/api/tickets', { token }),
      ]);
      setHistory(histRes.trips);
      setWalletBalance(walRes.balance);
      setWalletTxs(walRes.transactions);
      setScheduledTrips(schRes.scheduled_trips);
      setTickets(tktRes.tickets);

      const current =
        histRes.trips.find((tr) =>
          ['searching', 'accepted', 'arrived', 'started', 'completed'].includes(tr.status)
        ) ||
        histRes.trips.find((tr) => tr.status === 'paid' && !tr.rider_rated) ||
        null;
      setActiveTrip(current);
      if (current) {
        cacheLastTrip(current);
        const msgRes = await apiRequest<{ messages: TripMessage[] }>(
          `/api/trips/${current.id}/messages`,
          { token }
        );
        setMessages(msgRes.messages);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message.toLowerCase() : '';
      if (msg.includes('401') || msg.includes('expired') || msg.includes('unauthorized') || msg.includes('invalid token') || msg.includes('auth')) {
        void ensureGuestSession();
        return;
      }
      // Offline fallback: show last cached trip safely
      const cached = getCachedLastTrip();
      if (cached && !activeTripRef.current) setActiveTrip(cached);
    }
  }, [token, ensureGuestSession]);

  useEffect(() => {
    void fetchNearby();
    void fetchEstimate();
  }, [fetchNearby, fetchEstimate]);

  useEffect(() => {
    if (token) {
      void fetchRiderData();
    }
  }, [token, fetchRiderData]);

  // Fallback 6s sync while a ride is active so driver movement & status never stall
  useEffect(() => {
    if (!token || !activeTrip || !['searching', 'accepted', 'arrived', 'started'].includes(activeTrip.status)) {
      return;
    }
    const interval = window.setInterval(() => {
      void fetchNearby();
      void fetchRiderData();
    }, 6000);
    return () => window.clearInterval(interval);
  }, [token, activeTrip?.id, activeTrip?.status, fetchNearby, fetchRiderData]);

  // Real-time Socket.io synchronization
  useEffect(() => {
    if (!token || !user) return;
    const socket = createJoyRideSocket('rider', user.id, token);

    socket.on('connect', () => {
      void fetchNearby();
      void fetchRiderData();
    });

    socket.on(
      'driver:location_update',
      (data: {
        driver_id: string;
        lat: number;
        lng: number;
        is_online: boolean;
        is_busy?: boolean;
        availability_status?: DriverRecord['availability_status'];
        vehicle_plate?: string;
        vehicle_type?: string;
        trip_id?: string | null;
        trip_status?: TripRecord['status'] | null;
        heading_deg?: number | null;
        driver_distance_km?: number | null;
        driver_eta_min?: number | null;
        driver_updated_at?: string | null;
      }) => {
        const currentTrip = activeTripRef.current;
        const isAssignedDriver = Boolean(currentTrip && currentTrip.driver_id === data.driver_id);

        setNearbyDrivers((prev) => {
          const exists = prev.some((d) => d.id === data.driver_id);
          if (exists) {
            return prev.map((d) =>
              d.id === data.driver_id
                ? {
                    ...d,
                    lat: data.lat,
                    lng: data.lng,
                    is_online: data.is_online,
                    is_busy: data.is_busy ?? d.is_busy,
                    availability_status: data.availability_status ?? d.availability_status,
                    active_trip_status: data.trip_status ?? d.active_trip_status,
                  }
                : d
            );
          }
          if (!isAssignedDriver || !currentTrip) return prev;
          const synthesized: DriverRecord = {
            id: data.driver_id,
            user_id: data.driver_id,
            name: currentTrip.driver_name || 'Assigned Driver',
            phone: currentTrip.driver_phone || '',
            masked_phone: currentTrip.driver_phone || '',
            avatar_url: currentTrip.driver_avatar || '',
            vehicle_class: currentTrip.vehicle_class,
            vehicle_plate: data.vehicle_plate || currentTrip.vehicle_plate || '',
            vehicle_type: data.vehicle_type || currentTrip.vehicle_type || '',
            level: 'Silver',
            auto_accept: false,
            max_distance_km: 15,
            is_online: data.is_online,
            is_busy: data.is_busy ?? true,
            availability_status: data.availability_status || 'busy',
            active_trip_status: data.trip_status || currentTrip.status,
            status: 'approved',
            lat: data.lat,
            lng: data.lng,
            rating: currentTrip.driver_rating || 5,
            rating_count: 1,
            total_trips: 1,
            today_earnings: 0,
            wallet_balance: 0,
          };
          return [...prev, synthesized];
        });

        if (isAssignedDriver || (currentTrip && data.trip_id && currentTrip.id === data.trip_id)) {
          setActiveTrip((prev) =>
            prev
              ? {
                  ...prev,
                  driver_lat: data.lat,
                  driver_lng: data.lng,
                  driver_heading_deg: data.heading_deg ?? prev.driver_heading_deg,
                  driver_distance_km: data.driver_distance_km ?? prev.driver_distance_km,
                  driver_eta_min: data.driver_eta_min ?? prev.driver_eta_min,
                  driver_updated_at: data.driver_updated_at ?? new Date().toISOString(),
                }
              : prev
          );
        }
      }
    );

    socket.on('driver:online_status', () => {
      void fetchNearby();
    });

    socket.on('pricing:updated', () => {
      void fetchEstimate();
    });

    const handleTripEvent = (payload: { trip?: TripRecord; driver?: DriverRecord }) => {
      const tr = payload.trip;
      if (!tr || tr.rider_id !== user.id) return;
      if (payload.driver) {
        const drv = payload.driver;
        setNearbyDrivers((prev) =>
          prev.some((d) => d.id === drv.id) ? prev.map((d) => (d.id === drv.id ? { ...d, ...drv } : d)) : [...prev, drv]
        );
      }
      // Preserve rider's private start_pin from existing activeTrip if broadcast omitted it
      setActiveTrip((prev) => {
        const merged =
          prev && prev.id === tr.id && prev.start_pin && !tr.start_pin
            ? { ...tr, start_pin: prev.start_pin }
            : tr;
        if (tr.status === 'cancelled') return null;
        cacheLastTrip(merged);
        return merged;
      });
      if (tr.status === 'completed' || tr.status === 'paid') {
        openAutoReceiptIfNew(tr);
      }
      void fetchRiderData();
    };

    socket.on('trip:accepted', handleTripEvent);
    socket.on('trip:status_changed', handleTripEvent);
    socket.on('trip:meter_update', (payload: { trip?: TripRecord }) => {
      const tr = payload.trip;
      if (!tr || tr.rider_id !== user.id) return;
      setActiveTrip((prev) =>
        prev && prev.id === tr.id
          ? {
              ...tr,
              start_pin: prev.start_pin ?? tr.start_pin,
            }
          : tr
      );
    });
    socket.on('trip:receipt_generated', (payload: { trip?: TripRecord; receipt_number?: string; stage?: string }) => {
      const tr = payload.trip;
      if (!tr || tr.rider_id !== user.id) return;
      setActiveTrip((prev) =>
        prev && prev.id === tr.id
          ? {
              ...tr,
              start_pin: prev.start_pin ?? tr.start_pin,
            }
          : tr
      );
      openAutoReceiptIfNew(tr);
      setStatusMessage(
        payload.stage === 'paid'
          ? `Receipt ${payload.receipt_number || tr.receipt_number || ''} finalized (${tr.payment_method?.toUpperCase() || 'PAID'}).`
          : `Drop-off reached! Official receipt ${payload.receipt_number || tr.receipt_number || ''} auto-generated.`
      );
      void fetchRiderData();
    });
    socket.on('trip:message', (payload: { message?: TripMessage }) => {
      if (payload.message && activeTripRef.current?.id === payload.message.trip_id) {
        setMessages((prev) =>
          prev.some((m) => m.id === payload.message!.id) ? prev : [...prev, payload.message!]
        );
      }
    });
    socket.on('wallet:updated', () => {
      void fetchRiderData();
    });
    socket.on('ticket:updated', () => {
      void fetchRiderData();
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
  }, [token, user, fetchNearby, fetchEstimate, fetchRiderData, openAutoReceiptIfNew]);

  const handleRequestRide = async () => {
    const cleanPassengerName = passengerName.trim();
    const typedPickup = pickupText.trim();
    const typedDropoff = dropoffText.trim();
    if (cleanPassengerName.length < 2) {
      setErrorMessage('Please enter your name before requesting a ride.');
      return;
    }
    if (typedPickup.length < 2) {
      setErrorMessage('Please type your pickup location name within Port Moresby city limits.');
      return;
    }
    if (!dropoff || typedDropoff.length < 2) {
      setErrorMessage('Please search and select your drop-off destination within Port Moresby.');
      return;
    }
    if (!isWithinPortMoresbyCityLimits(pickup.lat, pickup.lng) || !isWithinPortMoresbyCityLimits(dropoff.lat, dropoff.lng)) {
      setErrorMessage('Rides are available within Port Moresby city limits (NCD) only.');
      return;
    }
    if (haversineKmClient(pickup.lat, pickup.lng, dropoff.lat, dropoff.lng) < 0.08) {
      setErrorMessage('Choose a different dropoff destination in Port Moresby.');
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      try {
        window.localStorage.setItem('joyride_rider_passenger_name', cleanPassengerName);
      } catch {
        // ignore storage error
      }
      const activeTok = token || (await ensureGuestSession())?.token;
      if (!activeTok) {
        setErrorMessage('Unable to start guest session right now. Please check your connection and try again.');
        return;
      }
      if (referralCodeInput.trim() && !referralApplied) {
        await handleApplyReferralCode(activeTok);
      }
      const res = await apiRequest<{
        trip?: TripRecord;
        scheduled_trip?: ScheduledTripRecord;
        queued_for_dispatch?: boolean;
        available_drivers_count?: number;
      }>('/api/trips/request', {
        method: 'POST',
        token: activeTok,
        body: {
          passenger_name: cleanPassengerName,
          pickup_lat: pickup.lat,
          pickup_lng: pickup.lng,
          pickup_address: typedPickup.slice(0, 160),
          dropoff_lat: dropoff.lat,
          dropoff_lng: dropoff.lng,
          dropoff_address: (typedDropoff || `${dropoff.name}, ${dropoff.suburb}`).slice(0, 160),
          vehicle_class: vehicleClass,
          promo_code: promoCode.trim() || undefined,
          split_count: splitCount,
          scheduled_for: bookingMode === 'later' ? new Date(scheduledFor).toISOString() : undefined,
          service_mode: bookingMode === 'charter' ? 'charter' : bookingMode === 'later' ? 'scheduled' : 'instant',
          charter_hours: bookingMode === 'charter' ? charterHours : undefined,
          charter_stops: bookingMode === 'charter' && charterStops.trim() ? charterStops.trim() : undefined,
        },
      });
      setUser((prev) => {
        if (!prev) return prev;
        const updated = { ...prev, name: cleanPassengerName };
        saveCachedGuestSession(guestId, activeTok, updated);
        return updated;
      });
      if (res.scheduled_trip) {
        setScheduledTrips((prev) => [res.scheduled_trip!, ...prev]);
        setStatusMessage(
          `Scheduled ${getCabCategoryLabel(res.scheduled_trip.vehicle_class)} for ${new Date(
            res.scheduled_trip.scheduled_for
          ).toLocaleString()} (${formatPGK(res.scheduled_trip.estimated_fare)}).`
        );
        setBookingMode('now');
      } else if (res.trip) {
        setActiveTrip(res.trip);
        cacheLastTrip(res.trip);
        setMessages([]);
        setSosSent(false);
        setStatusMessage(
          res.trip.status === 'accepted'
            ? `${res.trip.driver_name} auto-accepted! Show Start PIN ${res.trip.start_pin}.`
            : res.queued_for_dispatch
            ? `Request submitted to dispatch! No drivers are available right now â€” the next available driver will be automatically allocated. Your 4-digit Start PIN is ${res.trip.start_pin}.`
            : res.trip.service_mode === 'charter'
            ? `Searching nearby ${getCabCategoryLabel(vehicleClass)} drivers for ${res.trip.charter_hours || 2}h Charter Cab â€” Start PIN ${res.trip.start_pin}.`
            : `Searching nearby ${getCabCategoryLabel(vehicleClass)} drivers â€” your 4-digit Start PIN is ${res.trip.start_pin}.`
        );
      }
      void fetchRiderData();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not request trip');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelTrip = async () => {
    if (!token || !activeTrip) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await apiRequest(`/api/trips/${activeTrip.id}/cancel`, { method: 'POST', token });
      setActiveTrip(null);
      setStatusMessage('Trip cancelled.');
      void fetchRiderData();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to cancel trip');
    } finally {
      setBusy(false);
    }
  };

  const resolvedTipAmount =
    tipPreset === 'custom'
      ? Math.max(0, Math.min(500, Math.round((Number(customTipInput) || 0) * 100) / 100))
      : tipPreset;

  const handlePayTrip = async () => {
    if (!token || !activeTrip) return;
    if (tipPreset === 'custom' && (!Number.isFinite(Number(customTipInput)) || Number(customTipInput) < 0 || Number(customTipInput) > 500)) {
      setErrorMessage('Enter a valid PGK tip between K 0.00 and K 500.00.');
      return;
    }
    const tipToSend = resolvedTipAmount;
    const totalToPay = Math.round((activeTrip.fare + tipToSend) * 100) / 100;
    if (paymentMethod === 'wallet' && walletBalance < totalToPay) {
      setErrorMessage(
        `Insufficient JoyRide Wallet balance (${formatPGK(walletBalance)}) for ${formatPGK(totalToPay)}. Top up or select another method.`
      );
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await apiRequest<{ trip: TripRecord }>(`/api/trips/${activeTrip.id}/pay`, {
        method: 'POST',
        token,
        body: { method: paymentMethod, tip_amount: tipToSend },
      });
      setActiveTrip(res.trip);
      setTipPreset(0);
      setCustomTipInput('');
      const paidTotal = Math.round((res.trip.fare + (res.trip.tip_amount || 0)) * 100) / 100;
      setStatusMessage(
        (res.trip.tip_amount || 0) > 0
          ? `Paid ${formatPGK(paidTotal)} (incl. ${formatPGK(res.trip.tip_amount || 0)} driver tip) via ${paymentMethod.toUpperCase()}.`
          : `Paid ${formatPGK(paidTotal)} via ${paymentMethod.toUpperCase()}.`
      );
      openAutoReceiptIfNew(res.trip);
      void fetchRiderData();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Payment failed');
    } finally {
      setBusy(false);
    }
  };

  const handleRateDriver = async () => {
    if (!token || !activeTrip) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await apiRequest(`/api/trips/${activeTrip.id}/rate`, {
        method: 'POST',
        token,
        body: { stars: ratingStars, comment: ratingComment },
      });
      setStatusMessage(`Rated ${activeTrip.driver_name || 'driver'} ${ratingStars}/5â˜…. Tenkyu!`);
      setRatingComment('');
      setActiveTrip(null);
      void fetchRiderData();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not submit rating');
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
    if (!token) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await apiRequest('/api/sos', {
        method: 'POST',
        token,
        body: {
          trip_id: activeTrip?.id,
          lat: activeTrip?.pickup_lat || pickup.lat,
          lng: activeTrip?.pickup_lng || pickup.lng,
          note: activeTrip
            ? `SOS during trip ${activeTrip.id} (${activeTrip.vehicle_plate || 'searching'})`
            : 'Emergency SOS triggered by Rider in Port Moresby',
        },
      });
      setSosSent(true);
      setStatusMessage('Emergency SOS dispatched! Live GPS sent to JoyRide PNG Admin & emergency contact.');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to send SOS');
    } finally {
      setBusy(false);
    }
  };

  const handleShareLiveTrip = () => {
    if (!activeTrip) return;
    const shareUrl = `${window.location.origin}/api/trips/share/${activeTrip.share_code}`;
    navigator.clipboard?.writeText(shareUrl).catch(() => {});
    setShareCopied(true);
    setStatusMessage(`Live trip link copied! Share Code: ${activeTrip.share_code}`);
    setTimeout(() => setShareCopied(false), 3000);
  };

  const handleSavePlace = async (label: 'Home' | 'Work' | 'Favourite') => {
    if (!token) return;
    if (!dropoff) {
      setErrorMessage('Select a drop-off destination first to save it.');
      return;
    }
    try {
      const res = await apiRequest<{ saved_places: SavedPlaceRecord[] }>('/api/rider/saved-places', {
        method: 'POST',
        token,
        body: {
          label,
          name: dropoff.name,
          suburb: dropoff.suburb,
          lat: dropoff.lat,
          lng: dropoff.lng,
        },
      });
      setUser((prev) => (prev ? { ...prev, saved_places: res.saved_places } : prev));
      setStatusMessage(`Saved "${dropoff.name}" as ${label}.`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Failed to save place');
    }
  };

  const handleTopup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      const res = await apiRequest<{ balance: number }>('/api/wallet/topup', {
        method: 'POST',
        token,
        idempotencyKey: `topup_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        body: { amount: Number(topupAmount), method: topupMethod },
      });
      setWalletBalance(res.balance);
      setStatusMessage(`Topped up ${formatPGK(Number(topupAmount))} via ${topupMethod}.`);
      void fetchRiderData();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Top-up failed');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await apiRequest('/api/tickets', {
        method: 'POST',
        token,
        body: {
          ...ticketForm,
          trip_id: activeTrip?.id || history[0]?.id,
        },
      });
      setTicketForm({ category: 'lost_item', subject: '', details: '' });
      setStatusMessage('Support ticket submitted. JoyRide PNG Support will reply in-app.');
      void fetchRiderData();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not submit ticket');
    } finally {
      setBusy(false);
    }
  };

  const handleResetGuestSession = async () => {
    clearCachedGuestSession();
    setToken(null);
    setUser(null);
    setActiveTrip(null);
    setHistory([]);
    setScheduledTrips([]);
    setWalletBalance(0);
    setWalletTxs([]);
    setTickets([]);
    setReferralCodeInput('');
    setReferralApplied(false);
    setReferralFeedback(null);
    setPassengerName('');
    try {
      window.localStorage.removeItem('joyride_rider_passenger_name');
    } catch {
      // ignore
    }
    const fresh = await ensureGuestSession({ reset: true });
    if (fresh) {
      setStatusMessage('Started a new guest session.');
    }
  };

  const displayUser = user || buildGuestFallbackUser(guestId);
  const riderInitials = (displayUser.name || 'GP')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() || '')
    .join('');

  // =========================================================
  // GUEST RIDER APP â€” INSTANT ACCESS, NO LOGIN REQUIRED
  // =========================================================
  return (
    <div className="joyride-shell-card border border-slate-200/90 dark:border-slate-800 rounded-2xl overflow-hidden flex flex-col">
      {/* Workspace Header */}
      <div className="px-4 sm:px-6 py-4 border-b border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-emerald-600/12 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 font-display font-bold text-sm flex items-center justify-center shrink-0">
            {riderInitials || 'GP'}
          </div>
          <div className="min-w-0">
            <p className="text-sm font-bold text-slate-900 dark:text-white truncate">{displayUser.name}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Port Moresby Â· Guest session
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setTab('wallet')}
            className="min-h-[44px] px-3.5 text-xs font-mono font-bold text-emerald-800 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-950 rounded-xl tabular-nums transition-colors whitespace-nowrap"
          >
            {formatPGK(walletBalance)}
          </button>
          <button
            type="button"
            onClick={handleSos}
            disabled={busy}
            title={t(lang, 'sosEmergency')}
            className="min-h-[44px] px-3.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 rounded-xl inline-flex items-center gap-1.5 transition-colors whitespace-nowrap"
          >
            <AlertTriangle className="w-4 h-4" />
            SOS
          </button>
        </div>
      </div>

      {/* Sub-Navigation */}
      <div className="flex items-center border-b border-slate-200/80 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 px-2 sm:px-5 overflow-x-auto no-scrollbar">
        {[
          { id: 'ride' as const, label: 'Ride', icon: Car },
          { id: 'wallet' as const, label: t(lang, 'wallet'), icon: Wallet },
          { id: 'history' as const, label: t(lang, 'history'), icon: History },
          { id: 'support' as const, label: t(lang, 'support'), icon: LifeBuoy },
          { id: 'profile' as const, label: 'Profile', icon: User },
        ].map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => setTab(item.id)}
            className={`min-h-[48px] px-3.5 sm:px-5 text-xs sm:text-sm font-medium inline-flex items-center justify-center gap-2 border-b-2 transition-colors whitespace-nowrap flex-1 sm:flex-none ${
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

      {/* Feedback banners */}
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

      {/* TAB 1: RIDE */}
      {tab === 'ride' && (
        <div className="p-4 sm:p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 sm:gap-5 items-start">
          {/* Map Column */}
          <div className="lg:col-span-7 space-y-2">
            {(() => {
              const trackedDriverFromList = activeTrip?.driver_id
                ? nearbyDrivers.find((d) => d.id === activeTrip.driver_id) || null
                : null;

              const trackedDriverFallback: DriverRecord | null =
                !trackedDriverFromList &&
                activeTrip?.driver_id &&
                typeof activeTrip.driver_lat === 'number' &&
                typeof activeTrip.driver_lng === 'number'
                  ? {
                      id: activeTrip.driver_id,
                      user_id: activeTrip.driver_id,
                      name: activeTrip.driver_name || 'Assigned Driver',
                      phone: activeTrip.driver_phone || '',
                      masked_phone: activeTrip.driver_phone || '',
                      avatar_url: activeTrip.driver_avatar || '',
                      vehicle_class: activeTrip.vehicle_class,
                      vehicle_plate: activeTrip.vehicle_plate || '',
                      vehicle_type: activeTrip.vehicle_type || '',
                      level: 'Silver',
                      auto_accept: false,
                      max_distance_km: 15,
                      is_online: true,
                      is_busy: true,
                      availability_status: 'busy',
                      active_trip_status: activeTrip.status,
                      status: 'approved',
                      lat: activeTrip.driver_lat,
                      lng: activeTrip.driver_lng,
                      rating: activeTrip.driver_rating || 5,
                      rating_count: 1,
                      total_trips: 1,
                      today_earnings: 0,
                      wallet_balance: 0,
                    }
                  : null;

              const trackedDriver = trackedDriverFromList
                ? {
                    ...trackedDriverFromList,
                    lat: activeTrip?.driver_lat ?? trackedDriverFromList.lat,
                    lng: activeTrip?.driver_lng ?? trackedDriverFromList.lng,
                  }
                : trackedDriverFallback;

              const mapDrivers =
                trackedDriver && !nearbyDrivers.some((d) => d.id === trackedDriver.id)
                  ? [...nearbyDrivers, trackedDriver]
                  : nearbyDrivers.map((d) =>
                      trackedDriver && d.id === trackedDriver.id ? trackedDriver : d
                    );

              const liveTarget =
                activeTrip?.status === 'started'
                  ? { lat: activeTrip.dropoff_lat, lng: activeTrip.dropoff_lng }
                  : activeTrip
                  ? { lat: activeTrip.pickup_lat, lng: activeTrip.pickup_lng }
                  : null;

              const liveDistKm =
                trackedDriver && liveTarget
                  ? Math.round(
                      haversineKmClient(trackedDriver.lat, trackedDriver.lng, liveTarget.lat, liveTarget.lng) *
                        1.25 *
                        10
                    ) / 10
                  : activeTrip?.driver_distance_km ?? null;

              const liveEtaMin =
                typeof liveDistKm === 'number'
                  ? Math.max(1, Math.round((liveDistKm / 26) * 60))
                  : activeTrip?.driver_eta_min ?? null;

              const riderStatusMonitor = activeTrip
                ? {
                    statusLabel:
                      activeTrip.status === 'searching'
                        ? 'Searching Nearby Cabs'
                        : activeTrip.status === 'accepted'
                        ? 'Driver Accepted Â· Moving to Pickup'
                        : activeTrip.status === 'arrived'
                        ? 'Driver Arrived at Pickup'
                        : activeTrip.status === 'started'
                        ? 'On Trip Â· Heading to Dropoff'
                        : TRIP_STATUS_LABELS[activeTrip.status],
                    statusTone: (activeTrip.status === 'searching'
                      ? 'searching'
                      : activeTrip.status === 'accepted'
                      ? 'accepted'
                      : activeTrip.status === 'arrived'
                      ? 'arrived'
                      : activeTrip.status === 'started'
                      ? 'started'
                      : 'completed') as 'searching' | 'accepted' | 'arrived' | 'started' | 'completed',
                    title: activeTrip.driver_name
                      ? `${activeTrip.driver_name} Â· ${activeTrip.vehicle_plate || 'Cab'}`
                      : `Looking for ${getCabCategoryLabel(activeTrip.vehicle_class)}`,
                    subtitle:
                      activeTrip.status === 'started'
                        ? `To ${activeTrip.dropoff_address}`
                        : `Pickup: ${activeTrip.pickup_address}`,
                    telemetry:
                      activeTrip.status === 'accepted' && liveDistKm !== null && liveEtaMin !== null
                        ? `${liveDistKm} km away Â· ~${liveEtaMin} min to pickup`
                        : activeTrip.status === 'started' && liveDistKm !== null && liveEtaMin !== null
                        ? `${liveDistKm} km left Â· ~${liveEtaMin} min to dropoff`
                        : activeTrip.status === 'arrived'
                        ? 'Your cab is waiting outside'
                        : null,
                    onFocusDriver:
                      trackedDriver
                        ? () =>
                            setMapFocus({
                              lat: trackedDriver.lat,
                              lng: trackedDriver.lng,
                              zoom: 15,
                              seq: Date.now(),
                            })
                        : undefined,
                  }
                : null;

              return (
                <PortMoresbyMap
                  drivers={mapDrivers}
                  pickup={
                    activeTrip
                      ? { lat: activeTrip.pickup_lat, lng: activeTrip.pickup_lng, label: activeTrip.pickup_address }
                      : { lat: pickup.lat, lng: pickup.lng, label: pickup.name }
                  }
                  dropoff={
                    activeTrip
                      ? { lat: activeTrip.dropoff_lat, lng: activeTrip.dropoff_lng, label: activeTrip.dropoff_address }
                      : dropoff
                      ? { lat: dropoff.lat, lng: dropoff.lng, label: dropoff.name }
                      : null
                  }
                  userLocation={
                    gpsCoords && (gpsCoords.inPortMoresby || showWorldGpsOnMap)
                      ? {
                          lat: gpsCoords.lat,
                          lng: gpsCoords.lng,
                          accuracy: gpsCoords.accuracy,
                          label: gpsCoords.inPortMoresby
                            ? `Live GPS Â· Near ${gpsCoords.nearestName}`
                            : `Live GPS (${gpsCoords.lat.toFixed(4)}, ${gpsCoords.lng.toFixed(4)})`,
                        }
                      : null
                  }
                  focusCenter={mapFocus}
                  onLocateMe={() => detectCurrentLocation(true)}
                  locateBusy={gpsState === 'locating'}
                  pinsDraggable={!activeTrip}
                  onPickupMove={!activeTrip ? (lat, lng) => void reverseGeocodePin('pickup', lat, lng) : undefined}
                  onDropoffMove={!activeTrip ? (lat, lng) => void reverseGeocodePin('dropoff', lat, lng) : undefined}
                  onMapClick={
                    !activeTrip
                      ? (lat, lng) => {
                          void reverseGeocodePin(tapPinMode, lat, lng);
                        }
                      : undefined
                  }
                  highlightedDriverId={activeTrip?.driver_id || null}
                  activeTripStatus={activeTrip?.status || null}
                  riderStatusMonitor={riderStatusMonitor}
                  isSearching={activeTrip?.status === 'searching'}
                  searchLabel={
                    activeTrip?.status === 'searching'
                      ? `Scanning for nearby ${getCabCategoryLabel(activeTrip.vehicle_class)} cabsâ€¦`
                      : undefined
                  }
                  heightClass={compact ? 'h-56' : 'h-60 sm:h-72 lg:h-[480px]'}
                />
              );
            })()}
            <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-slate-500 dark:text-slate-400">
              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const availableCount = nearbyDrivers.filter((d) => d.is_online && !d.is_busy).length;
                  const busyCount = nearbyDrivers.filter((d) => d.is_online && d.is_busy).length;
                  return (
                    <span className="tabular-nums">
                      {`${availableCount} available ${availableCount === 1 ? 'cab' : 'cabs'}`}
                      {busyCount > 0 ? ` Â· ${busyCount} busy` : ' in Port Moresby'}
                    </span>
                  );
                })()}
                <span className="text-slate-300 dark:text-slate-700">Â·</span>
                {gpsState === 'locating' && (
                  <span className="text-sky-700 dark:text-sky-400 font-medium">Detecting GPS locationâ€¦</span>
                )}
                {gpsState === 'ready' && gpsCoords && (
                  <span className="inline-flex items-center gap-1.5 text-sky-700 dark:text-sky-400 font-medium">
                    <LocateFixed className="w-3 h-3 shrink-0" />
                    GPS active Â· Near {gpsCoords.nearestName}
                    {pickupSource !== 'gps' && !activeTrip && (
                      <button
                        type="button"
                        onClick={() => detectCurrentLocation(true)}
                        className="underline font-semibold ml-1 hover:text-sky-800 dark:hover:text-sky-300"
                      >
                        {t(lang, 'useMyLocation')}
                      </button>
                    )}
                  </span>
                )}
                {gpsState === 'outside' && gpsCoords && (
                  <span className="inline-flex flex-wrap items-center gap-1.5 text-slate-600 dark:text-slate-300">
                    <LocateFixed className="w-3 h-3 text-sky-600 shrink-0" />
                    <span>GPS outside PNG â€” type Port Moresby pickup</span>
                    {!showWorldGpsOnMap ? (
                      <button
                        type="button"
                        onClick={() => {
                          setShowWorldGpsOnMap(true);
                          setMapFocus({ lat: gpsCoords.lat, lng: gpsCoords.lng, zoom: 14, seq: Date.now() });
                        }}
                        className="underline font-semibold text-sky-700 dark:text-sky-400"
                      >
                        View my GPS
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setShowWorldGpsOnMap(false);
                          setMapFocus({
                            lat: PORT_MORESBY_CENTER.lat,
                            lng: PORT_MORESBY_CENTER.lng,
                            zoom: 13,
                            seq: Date.now(),
                          });
                        }}
                        className="underline font-semibold text-emerald-700 dark:text-emerald-400"
                      >
                        Return to Port Moresby
                      </button>
                    )}
                  </span>
                )}
                {(gpsState === 'denied' || gpsState === 'unavailable') && (
                  <span className="inline-flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                    <span>Location blocked â€” type pickup name or tap map</span>
                    <button
                      type="button"
                      onClick={() => detectCurrentLocation(true)}
                      className="underline font-semibold"
                    >
                      Retry GPS
                    </button>
                  </span>
                )}
              </div>
              {!activeTrip ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Drag pins or tap street for:
                  </span>
                  <div className="inline-flex items-center rounded-lg bg-slate-100 dark:bg-slate-800 p-0.5">
                    <button
                      type="button"
                      onClick={() => setTapPinMode('pickup')}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-semibold transition-colors ${
                        tapPinMode === 'pickup'
                          ? 'bg-blue-600 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                      }`}
                    >
                      Pickup
                    </button>
                    <button
                      type="button"
                      onClick={() => setTapPinMode('dropoff')}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-semibold transition-colors ${
                        tapPinMode === 'dropoff'
                          ? 'bg-emerald-600 text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
                      }`}
                    >
                      Drop-off
                    </button>
                  </div>
                </div>
              ) : (
                <span className="truncate">
                  {`${activeTrip.pickup_address.split(',')[0]} â†’ ${activeTrip.dropoff_address.split(',')[0]}`}
                </span>
              )}
            </div>
          </div>

          {/* Booking / Active Trip Column */}
          <div className="lg:col-span-5">
            {activeTrip ? (
              <div className="space-y-4 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 bg-slate-50/70 dark:bg-slate-950/50">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1.5">
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                        activeTrip.status === 'searching'
                          ? 'bg-amber-50 dark:bg-amber-950/60 text-amber-900 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                          : 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                      }`}
                    >
                      {activeTrip.status === 'searching' ? (
                        <Clock className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      )}
                      {TRIP_STATUS_LABELS[activeTrip.status]}
                      {activeTrip.service_mode === 'charter'
                        ? ` Â· Charter (${activeTrip.charter_hours || 2}h)`
                        : ''}
                    </span>
                    <p className="text-sm font-semibold text-slate-900 dark:text-white leading-snug">
                      {activeTrip.pickup_address} â†’ {activeTrip.dropoff_address}
                    </p>
                    {activeTrip.charter_stops && (
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Stops: {activeTrip.charter_stops}
                      </p>
                    )}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-mono text-xl font-bold text-slate-900 dark:text-white tabular-nums">
                      {formatPGK(activeTrip.fare + (activeTrip.tip_amount || 0))}
                    </p>
                    {(activeTrip.tip_amount || 0) > 0 && (
                      <p className="text-xs font-medium text-emerald-700 dark:text-emerald-400 tabular-nums">
                        incl. {formatPGK(activeTrip.tip_amount || 0)} tip
                      </p>
                    )}
                    {activeTrip.split_count > 1 && (
                      <p className="text-xs text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {formatPGK((activeTrip.fare + (activeTrip.tip_amount || 0)) / activeTrip.split_count)} Ã— {activeTrip.split_count}
                      </p>
                    )}
                  </div>
                </div>

                {/* Active Radar / Queued Dispatch Status while Searching */}
                {activeTrip.status === 'searching' && (() => {
                  const waitingForNextDriver = nearbyDrivers.filter((d) => d.is_online && !d.is_busy).length === 0;
                  return (
                    <div
                      className={`p-3.5 rounded-xl border flex items-center gap-3 ${
                        waitingForNextDriver
                          ? 'bg-amber-50/90 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800'
                          : 'bg-emerald-50/90 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900'
                      }`}
                    >
                      <div className="relative flex h-9 w-9 items-center justify-center shrink-0">
                        <span className="joyride-radar-wave" />
                        <span className="joyride-radar-wave joyride-radar-wave-delay-1" />
                        <span
                          className={`relative h-3 w-3 rounded-full ring-2 ring-white dark:ring-slate-900 ${
                            waitingForNextDriver ? 'bg-amber-500' : 'bg-emerald-600'
                          }`}
                        />
                      </div>
                      <div className="min-w-0">
                        <p
                          className={`text-xs font-bold ${
                            waitingForNextDriver
                              ? 'text-amber-950 dark:text-amber-200'
                              : 'text-emerald-950 dark:text-emerald-200'
                          }`}
                        >
                          {waitingForNextDriver
                            ? 'Request queued with dispatch'
                            : `Finding your ${getCabCategoryLabel(activeTrip.vehicle_class)}â€¦`}
                        </p>
                        <p
                          className={`text-[11px] leading-snug ${
                            waitingForNextDriver
                              ? 'text-amber-900/90 dark:text-amber-300/90'
                              : 'text-emerald-800 dark:text-emerald-300/90'
                          }`}
                        >
                          {waitingForNextDriver
                            ? 'Submitted to administration â€” as soon as the next driver becomes available, they will be automatically allocated to your trip.'
                            : 'Broadcasting live pickup radar to verified nearby drivers in Port Moresby.'}
                        </p>
                      </div>
                    </div>
                  );
                })()}

                {/* 4-Digit Trip Verification PIN */}
                {activeTrip.start_pin && ['searching', 'accepted', 'arrived'].includes(activeTrip.status) && (
                  <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2.5">
                      <KeyRound className="w-4 h-4 text-amber-700 dark:text-amber-400 shrink-0" />
                      <div>
                        <p className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                          {t(lang, 'tripPinLabel')}
                        </p>
                        <p className="text-xs text-amber-800 dark:text-amber-300">
                          Share this PIN at pickup to start
                        </p>
                      </div>
                    </div>
                    <span className="font-mono text-xl font-extrabold tracking-widest text-amber-950 dark:text-amber-100 bg-white dark:bg-slate-900 px-3 py-1.5 rounded-lg border border-amber-300 dark:border-amber-700 tabular-nums">
                      {activeTrip.start_pin}
                    </span>
                  </div>
                )}

                {/* Live Driver Movement & Status Panel once assigned */}
                {activeTrip.driver_id && ['accepted', 'arrived', 'started'].includes(activeTrip.status) && (() => {
                  const drvFromList = nearbyDrivers.find((d) => d.id === activeTrip.driver_id);
                  const drvLat = activeTrip.driver_lat ?? drvFromList?.lat;
                  const drvLng = activeTrip.driver_lng ?? drvFromList?.lng;
                  const targetLat = activeTrip.status === 'started' ? activeTrip.dropoff_lat : activeTrip.pickup_lat;
                  const targetLng = activeTrip.status === 'started' ? activeTrip.dropoff_lng : activeTrip.pickup_lng;
                  const computedKm =
                    typeof drvLat === 'number' && typeof drvLng === 'number'
                      ? Math.round(haversineKmClient(drvLat, drvLng, targetLat, targetLng) * 1.25 * 10) / 10
                      : activeTrip.driver_distance_km ?? null;
                  const computedEta =
                    typeof computedKm === 'number'
                      ? Math.max(1, Math.round((computedKm / 26) * 60))
                      : activeTrip.driver_eta_min ?? null;

                  return (
                    <div className="p-3.5 rounded-xl bg-sky-50/90 dark:bg-sky-950/40 border border-sky-200 dark:border-sky-900 flex items-center justify-between gap-3">
                      <div className="min-w-0 space-y-0.5">
                        <p className="text-xs font-bold text-sky-950 dark:text-sky-200 inline-flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-sky-500 animate-pulse shrink-0" />
                          {activeTrip.status === 'accepted'
                            ? 'Driver Accepted Â· Moving Toward Your Pickup'
                            : activeTrip.status === 'arrived'
                            ? 'Driver Has Arrived at Your Pickup Location'
                            : 'Trip Commenced Â· Moving Toward Dropoff'}
                        </p>
                        <p className="text-[11px] text-sky-800 dark:text-sky-300 font-mono tabular-nums">
                          {activeTrip.status === 'arrived'
                            ? 'Meet your cab at the pickup point and share your 4-digit PIN.'
                            : computedKm !== null && computedEta !== null
                            ? `${computedKm} km away Â· ~${computedEta} min ETA${
                                activeTrip.driver_updated_at
                                  ? ` Â· Updated ${new Date(activeTrip.driver_updated_at).toLocaleTimeString([], {
                                      hour: '2-digit',
                                      minute: '2-digit',
                                      second: '2-digit',
                                    })}`
                                  : ''
                              }`
                            : 'Live GPS motion active on the map'}
                        </p>
                      </div>
                      {typeof drvLat === 'number' && typeof drvLng === 'number' && (
                        <button
                          type="button"
                          onClick={() =>
                            setMapFocus({
                              lat: drvLat,
                              lng: drvLng,
                              zoom: 15,
                              seq: Date.now(),
                            })
                          }
                          className="min-h-[36px] px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-sky-300 dark:border-sky-700 text-xs font-semibold text-sky-800 dark:text-sky-200 hover:bg-sky-100 dark:hover:bg-sky-900/50 inline-flex items-center gap-1 shrink-0"
                        >
                          <Navigation className="w-3.5 h-3.5 text-sky-600" />
                          Track Cab
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* Driver Details when assigned */}
                {activeTrip.driver_name && (
                  <div className="flex items-center justify-between gap-3 p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                    <div className="flex items-center gap-3 min-w-0">
                      <img
                        src={activeTrip.driver_avatar || '/src/assets/images/driver_avatar_kila_1797069582765.jpg'}
                        alt={activeTrip.driver_name}
                        referrerPolicy="no-referrer"
                        className="w-11 h-11 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <p className="text-sm font-bold text-slate-900 dark:text-white truncate">
                            {activeTrip.driver_name}
                          </p>
                          {activeTrip.driver_photo_verified && (
                            <span title="Driver photo verified">
                              <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0" />
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                          {activeTrip.vehicle_plate} Â· {activeTrip.vehicle_type}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          â˜… {activeTrip.driver_rating?.toFixed(2)} Â· {activeTrip.driver_phone}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setStatusMessage(`Masked voice relay connecting to ${activeTrip.driver_phone} (real phone hidden).`)
                        }
                        title="Masked Voice Call"
                        className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 inline-flex items-center justify-center"
                      >
                        <Phone className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowChat((v) => !v)}
                        title="In-App Chat"
                        className="w-10 h-10 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-700 inline-flex items-center justify-center"
                      >
                        <MessageSquare className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Share Live Trip + Safety Controls */}
                {['searching', 'accepted', 'arrived', 'started'].includes(activeTrip.status) && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handleShareLiveTrip}
                      className="flex-1 min-h-[44px] py-2.5 px-3.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 rounded-xl inline-flex items-center justify-center gap-1.5"
                    >
                      <Share2 className="w-3.5 h-3.5 text-emerald-600" />
                      {shareCopied ? `Copied (${activeTrip.share_code})` : `${t(lang, 'shareTrip')} Â· ${activeTrip.share_code}`}
                    </button>
                    {['searching', 'accepted', 'arrived'].includes(activeTrip.status) && (
                      <button
                        type="button"
                        onClick={handleCancelTrip}
                        disabled={busy}
                        className="min-h-[44px] px-4 py-2.5 text-xs font-semibold text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 rounded-xl"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                )}

                {sosSent && (
                  <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/50 border border-red-300 dark:border-red-800 text-xs text-red-700 dark:text-red-300 font-medium">
                    SOS Active â€” Admin Dispatch &amp; emergency contact have your live Port Moresby GPS.
                  </div>
                )}

                {/* In-app Chat Panel */}
                {showChat && activeTrip.driver_id && (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl bg-white dark:bg-slate-900 p-3 space-y-2.5">
                    <div className="max-h-36 overflow-y-auto space-y-1.5 text-xs">
                      {messages.length === 0 ? (
                        <p className="text-slate-400 text-center py-2">No messages yet. Phone numbers stay masked.</p>
                      ) : (
                        messages.map((m) => (
                          <div
                            key={m.id}
                            className={`p-2.5 rounded-xl max-w-[85%] ${
                              m.sender_role === 'rider'
                                ? 'ml-auto bg-emerald-600 text-white'
                                : 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                            }`}
                          >
                            <p className="text-[11px] opacity-80 font-semibold">{m.sender_name}</p>
                            <p>{m.text}</p>
                          </div>
                        ))
                      )}
                    </div>
                    <form onSubmit={handleSendChat} className="flex gap-2">
                      <input
                        type="text"
                        value={chatText}
                        onChange={(e) => setChatText(e.target.value)}
                        placeholder="Message driver..."
                        className="flex-1 min-h-[40px] px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      />
                      <button
                        type="submit"
                        className="min-h-[40px] px-3.5 bg-emerald-600 text-white rounded-xl hover:bg-emerald-700"
                      >
                        <Send className="w-4 h-4" />
                      </button>
                    </form>
                  </div>
                )}

                {/* Live Pickup-to-Dropoff Calculation while trip is in progress */}
                {activeTrip.status === 'started' && (
                  <div className="p-3.5 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-emerald-800 dark:text-emerald-300">
                        Live Trip Meter (Started from Pickup)
                      </span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatPGK(activeTrip.live_meter_fare ?? 0)}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
                      Distance {(activeTrip.actual_distance_km ?? 0).toFixed(2)} km Â·{' '}
                      {activeTrip.actual_duration_min ?? 0} min elapsed Â· Est. route total {formatPGK(activeTrip.fare)}
                    </p>
                  </div>
                )}

                {/* Payment Step + Auto-Generated Drop-off Receipt */}
                {activeTrip.status === 'completed' && (
                  <div className="space-y-3.5 pt-3 border-t border-slate-200 dark:border-slate-800">
                    <div className="p-3 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-800 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-emerald-900 dark:text-emerald-200">
                          Drop-off Receipt Ready {activeTrip.receipt_number ? `Â· ${activeTrip.receipt_number}` : ''}
                        </p>
                        <p className="text-[11px] text-emerald-800 dark:text-emerald-300">
                          Automatically generated at drop-off ({activeTrip.distance_km} km Â· {activeTrip.duration_min} min)
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setReceiptTrip(activeTrip)}
                        className="shrink-0 px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 text-xs font-semibold text-emerald-700 dark:text-emerald-300 inline-flex items-center gap-1"
                      >
                        <Receipt className="w-3.5 h-3.5" />
                        View Receipt
                      </button>
                    </div>
                    <p className="text-xs font-semibold text-slate-900 dark:text-white">
                      Choose PGK payment method (incl. 10% GST {formatPGK(activeTrip.gst_amount)})
                    </p>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        { id: 'mobile' as const, label: 'CellMoni / BSP', icon: Smartphone },
                        { id: 'cash' as const, label: 'Cash (PGK)', icon: Wallet },
                        { id: 'card' as const, label: 'Visa / Stripe', icon: CreditCard },
                        { id: 'wallet' as const, label: `Wallet (${formatPGK(walletBalance)})`, icon: Wallet },
                      ].map((pm) => (
                        <button
                          key={pm.id}
                          type="button"
                          onClick={() => setPaymentMethod(pm.id)}
                          className={`min-h-[44px] p-2.5 text-xs font-semibold rounded-xl border text-left flex items-center gap-2 transition-colors ${
                            paymentMethod === pm.id
                              ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-slate-300'
                          }`}
                        >
                          <pm.icon className="w-4 h-4 shrink-0" />
                          <span className="truncate">{pm.label}</span>
                        </button>
                      ))}
                    </div>

                    {/* Optional Driver Tipping (PGK) */}
                    <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-900 dark:text-white">
                          Tip {activeTrip.driver_name || 'your driver'} (PGK)
                        </span>
                        <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                          100% goes to driver
                        </span>
                      </div>

                      <div className="grid grid-cols-5 gap-1.5">
                        {([
                          { id: 0 as const, label: 'No tip' },
                          { id: 2 as const, label: 'K2' },
                          { id: 5 as const, label: 'K5' },
                          { id: 10 as const, label: 'K10' },
                          { id: 'custom' as const, label: 'Other' },
                        ]).map((opt) => (
                          <button
                            key={String(opt.id)}
                            type="button"
                            onClick={() => setTipPreset(opt.id)}
                            className={`min-h-[38px] px-2 py-1.5 text-xs font-semibold rounded-lg border transition-colors tabular-nums ${
                              tipPreset === opt.id
                                ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>

                      {tipPreset === 'custom' && (
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-mono font-bold text-slate-500">K</span>
                          <input
                            type="number"
                            min={0}
                            max={500}
                            step="1"
                            value={customTipInput}
                            onChange={(e) => setCustomTipInput(e.target.value)}
                            placeholder="Enter tip amount in PGK (e.g. 15)"
                            className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                          />
                        </div>
                      )}

                      <div className="pt-1 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400 tabular-nums">
                        <span>
                          Fare {formatPGK(activeTrip.fare)}
                          {resolvedTipAmount > 0 ? ` + Tip ${formatPGK(resolvedTipAmount)}` : ''}
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-white">
                          Total {formatPGK(activeTrip.fare + resolvedTipAmount)}
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={handlePayTrip}
                      disabled={busy}
                      className="w-full min-h-[48px] py-3 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl transition-colors tabular-nums"
                    >
                      {busy ? 'Processing...' : `Pay ${formatPGK(activeTrip.fare + resolvedTipAmount)}`}
                    </button>
                  </div>
                )}

                {/* Rating Step */}
                {activeTrip.status === 'paid' && !activeTrip.rider_rated && (
                  <div className="space-y-3 pt-3 border-t border-slate-200 dark:border-slate-800">
                    <div className="flex items-center justify-between">
                      <p className="text-xs font-semibold text-slate-900 dark:text-white">
                        Rate {activeTrip.driver_name}
                      </p>
                      <button
                        type="button"
                        onClick={() => setReceiptTrip(activeTrip)}
                        className="text-xs font-semibold text-emerald-600 hover:underline inline-flex items-center gap-1"
                      >
                        <Receipt className="w-3.5 h-3.5" />
                        PDF Receipt
                      </button>
                    </div>
                    <div className="flex items-center gap-1">
                      {[1, 2, 3, 4, 5].map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setRatingStars(s)}
                          className="p-1.5"
                        >
                          <Star
                            className={`w-6 h-6 ${
                              s <= ratingStars ? 'fill-amber-400 text-amber-400' : 'text-slate-300 dark:text-slate-700'
                            }`}
                          />
                        </button>
                      ))}
                    </div>
                    <input
                      type="text"
                      value={ratingComment}
                      onChange={(e) => setRatingComment(e.target.value)}
                      placeholder="Optional feedback about your Port Moresby ride..."
                      className="w-full min-h-[44px] px-3.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                    <button
                      type="button"
                      onClick={handleRateDriver}
                      disabled={busy}
                      className="w-full min-h-[44px] py-2.5 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
                    >
                      Submit {ratingStars}â˜… Rating
                    </button>
                  </div>
                )}
              </div>
            ) : (
              /* BOOKING INTERFACE */
              (() => {
                const availableDrivers = nearbyDrivers.filter((d) => d.is_online && !d.is_busy);
                const noDriversOnline = availableDrivers.length === 0;
                const insufficientWalletSelected =
                  paymentMethod === 'wallet' && Boolean(estimate) && walletBalance < (estimate?.fare || 0);
                const missingPassengerName = passengerName.trim().length < 2;
                const missingDestination = !dropoff;
                const requestDisabled =
                  busy ||
                  isOffline ||
                  missingPassengerName ||
                  missingDestination ||
                  insufficientWalletSelected;

                return (
                  <div className="space-y-3.5">
                    {/* Service Mode Segmented Control */}
                    <div className="grid grid-cols-3 bg-slate-100 dark:bg-slate-800/90 p-1 rounded-xl gap-1">
                      <button
                        type="button"
                        onClick={() => setBookingMode('now')}
                        className={`min-h-[44px] sm:min-h-[40px] px-2.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                          bookingMode === 'now'
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {t(lang, 'rideNow')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setBookingMode('later')}
                        className={`min-h-[44px] sm:min-h-[40px] px-2.5 py-2 text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                          bookingMode === 'later'
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        <CalendarClock className="w-3.5 h-3.5 shrink-0" />
                        {t(lang, 'scheduleLater')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setBookingMode('charter')}
                        className={`min-h-[44px] sm:min-h-[40px] px-2.5 py-2 text-xs font-semibold rounded-lg transition-colors whitespace-nowrap ${
                          bookingMode === 'charter'
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {t(lang, 'charterCab')}
                      </button>
                    </div>

                    {bookingMode === 'later' && (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                          Scheduled pickup time
                        </label>
                        <input
                          type="datetime-local"
                          value={scheduledFor}
                          onChange={(e) => setScheduledFor(e.target.value)}
                          className="w-full min-h-[44px] px-3.5 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                      </div>
                    )}

                    {bookingMode === 'charter' && (
                      <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                            Dedicated Charter Duration
                          </span>
                          <div className="flex items-center gap-1.5">
                            {([2, 4, 8] as const).map((hrs) => (
                              <button
                                key={hrs}
                                type="button"
                                onClick={() => setCharterHours(hrs)}
                                className={`min-h-[36px] px-3 text-xs font-mono font-bold rounded-lg border transition-colors ${
                                  charterHours === hrs
                                    ? 'border-emerald-600 bg-emerald-600 text-white'
                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                                }`}
                              >
                                {hrs}h
                              </button>
                            ))}
                          </div>
                        </div>
                        <input
                          type="text"
                          value={charterStops}
                          onChange={(e) => setCharterStops(e.target.value)}
                          maxLength={180}
                          placeholder="Multi-stop corridor notes (e.g. Waigani -> Town -> Jacksons)"
                          className="w-full min-h-[44px] px-3.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white"
                        />
                      </div>
                    )}

                    {/* Required Passenger Name */}
                    <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 space-y-1.5">
                      <label htmlFor="rider-passenger-name" className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Your name <span className="text-red-500">*</span>
                      </label>
                      <div className="relative">
                        <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                        <input
                          id="rider-passenger-name"
                          type="text"
                          required
                          value={passengerName}
                          onChange={(e) => setPassengerName(e.target.value)}
                          placeholder="Enter your full name for the driver"
                          maxLength={80}
                          className="w-full min-h-[44px] pl-10 pr-3.5 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400"
                        />
                      </div>
                    </div>

                    {/* Uber-style Connected Pickup & Drop-off Card */}
                    <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/50 space-y-3">
                      <div className="flex gap-3">
                        {/* Route Connector Rail */}
                        <div className="flex flex-col items-center pt-7 pb-3 shrink-0" aria-hidden="true">
                          <span className="w-2.5 h-2.5 rounded-full bg-blue-600 ring-2 ring-blue-200 dark:ring-blue-900" />
                          <span className="w-0.5 flex-1 bg-slate-300 dark:bg-slate-700 my-1.5" />
                          <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 ring-2 ring-emerald-200 dark:ring-emerald-900" />
                        </div>

                        <div className="flex-1 min-w-0 space-y-3">
                          <div className="relative">
                            <div className="flex items-center justify-between gap-2 mb-1">
                              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                                {t(lang, 'pickup')}
                              </label>
                              <button
                                type="button"
                                onClick={() => detectCurrentLocation(true)}
                                disabled={gpsState === 'locating'}
                                className="min-h-[30px] px-2 rounded-lg inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 disabled:opacity-60"
                              >
                                <LocateFixed className={`w-3.5 h-3.5 ${gpsState === 'locating' ? 'animate-spin' : ''}`} />
                                {gpsState === 'locating' ? 'Locatingâ€¦' : t(lang, 'useMyLocation')}
                              </button>
                            </div>
                            <div className="relative">
                              <input
                                type="text"
                                role="combobox"
                                aria-expanded={pickupDropdownOpen}
                                aria-autocomplete="list"
                                value={pickupText}
                                onFocus={() => {
                                  setPickupDropdownOpen(true);
                                  setPickupHighlightIdx(-1);
                                }}
                                onBlur={() => {
                                  window.setTimeout(() => setPickupDropdownOpen(false), 160);
                                }}
                                onKeyDown={(e) => {
                                  if (!pickupDropdownOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                                    setPickupDropdownOpen(true);
                                    return;
                                  }
                                  if (e.key === 'ArrowDown') {
                                    e.preventDefault();
                                    setPickupHighlightIdx((i) => Math.min(pickupSuggestions.length - 1, i + 1));
                                  } else if (e.key === 'ArrowUp') {
                                    e.preventDefault();
                                    setPickupHighlightIdx((i) => Math.max(0, i - 1));
                                  } else if (e.key === 'Enter' && pickupDropdownOpen && pickupSuggestions.length > 0) {
                                    const chosen = pickupSuggestions[Math.max(0, pickupHighlightIdx)];
                                    if (chosen) {
                                      e.preventDefault();
                                      selectPickupSuggestion(chosen);
                                    }
                                  } else if (e.key === 'Escape') {
                                    setPickupDropdownOpen(false);
                                  }
                                }}
                                onChange={(e) => {
                                  manualPickupChosenRef.current = true;
                                  setPickupSource('typed');
                                  setPickupText(e.target.value);
                                  setPickupDropdownOpen(true);
                                  setPickupHighlightIdx(-1);
                                }}
                                placeholder="Type pickup location (e.g. Waigani, Boroko, Market)"
                                maxLength={160}
                                className="w-full min-h-[44px] pl-3.5 pr-9 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white placeholder:text-slate-400"
                              />
                              {pickupText && (
                                <button
                                  type="button"
                                  aria-label="Clear pickup location"
                                  onClick={() => {
                                    manualPickupChosenRef.current = true;
                                    pickupSearchSeqRef.current += 1;
                                    reverseGeocodeSeqRef.current.pickup += 1;
                                    setPickupSource('typed');
                                    setSelectedPickup(null);
                                    setMapPinPlace(null);
                                    setTypedPickupMatch(null);
                                    setPickupText('');
                                    setPickupDropdownOpen(true);
                                  }}
                                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              )}

                              {pickupDropdownOpen && (
                                <div className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
                                  <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                    <span>Port Moresby City Limits</span>
                                    <span>
                                      {pickupResolving
                                        ? 'Searchingâ€¦'
                                        : `${pickupSuggestions.length} ${pickupSuggestions.length === 1 ? 'location' : 'locations'}`}
                                    </span>
                                  </div>
                                  <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                                    {pickupSuggestions.length === 0 ? (
                                      <p className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                                        {pickupResolving
                                          ? 'Finding matching Port Moresby locationsâ€¦'
                                          : 'No matching location found within Port Moresby city limits. Try another street, suburb, or tap the map.'}
                                      </p>
                                    ) : (
                                      pickupSuggestions.map((item, idx) => (
                                        <button
                                          key={`${item.id}-${idx}`}
                                          type="button"
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            selectPickupSuggestion(item);
                                          }}
                                          className={`w-full text-left px-3 py-2.5 flex items-start justify-between gap-2 transition-colors ${
                                            pickupHighlightIdx === idx
                                              ? 'bg-emerald-50 dark:bg-emerald-950/60'
                                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                                          }`}
                                        >
                                          <div className="flex items-start gap-2 min-w-0">
                                            <MapPin className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                                            <div className="min-w-0">
                                              <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                                {item.name}
                                              </p>
                                              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                                {item.address}
                                              </p>
                                            </div>
                                          </div>
                                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                                            {item.suburb}
                                          </span>
                                        </button>
                                      ))
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                            <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300 flex items-center gap-1 truncate" title={pickup.address}>
                              <MapPin className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0" />
                              <span className="truncate">
                                {pickupResolving
                                  ? 'Resolving nearest Port Moresby street addressâ€¦'
                                  : pickup.address}
                              </span>
                            </p>
                          </div>

                          <div className="relative">
                            <div className="flex items-center justify-between gap-2 mb-1">
                              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                                {t(lang, 'whereTo')}
                              </label>
                              <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
                                Port Moresby city limits
                              </span>
                            </div>
                            <div className="relative">
                              <input
                                type="text"
                                role="combobox"
                                aria-expanded={dropoffDropdownOpen}
                                aria-autocomplete="list"
                                value={dropoffText}
                                onFocus={() => {
                                  setDropoffDropdownOpen(true);
                                  setDropoffHighlightIdx(-1);
                                }}
                                onBlur={() => {
                                  window.setTimeout(() => setDropoffDropdownOpen(false), 160);
                                }}
                                onKeyDown={(e) => {
                                  if (!dropoffDropdownOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                                    setDropoffDropdownOpen(true);
                                    return;
                                  }
                                  if (e.key === 'ArrowDown') {
                                    e.preventDefault();
                                    setDropoffHighlightIdx((i) => Math.min(dropoffSuggestions.length - 1, i + 1));
                                  } else if (e.key === 'ArrowUp') {
                                    e.preventDefault();
                                    setDropoffHighlightIdx((i) => Math.max(0, i - 1));
                                  } else if (e.key === 'Enter' && dropoffDropdownOpen && dropoffSuggestions.length > 0) {
                                    const chosen = dropoffSuggestions[Math.max(0, dropoffHighlightIdx)];
                                    if (chosen) {
                                      e.preventDefault();
                                      selectDropoffSuggestion(chosen);
                                    }
                                  } else if (e.key === 'Escape') {
                                    setDropoffDropdownOpen(false);
                                  }
                                }}
                                onChange={(e) => {
                                  setDropoffText(e.target.value);
                                  setDropoffDropdownOpen(true);
                                  setDropoffHighlightIdx(-1);
                                }}
                                placeholder="Type destination (e.g. Boroko, Airport, Vision City)"
                                maxLength={160}
                                className="w-full min-h-[44px] pl-3.5 pr-9 py-2 text-sm rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white placeholder:text-slate-400"
                              />
                              {dropoffText && (
                                <button
                                  type="button"
                                  aria-label="Clear dropoff location"
                                  onClick={() => {
                                    dropoffSearchSeqRef.current += 1;
                                    reverseGeocodeSeqRef.current.dropoff += 1;
                                    setSelectedDropoff(null);
                                    setDropoffText('');
                                    setDropoffRemoteSuggestions([]);
                                    setDropoffDropdownOpen(true);
                                  }}
                                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <X className="w-3.5 h-3.5" />
                                </button>
                              )}

                              {dropoffDropdownOpen && (
                                <div className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl overflow-hidden">
                                  <div className="px-3 py-1.5 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                                    <span>Available Drop-off Locations (NCD)</span>
                                    <span>
                                      {dropoffResolving
                                        ? 'Searchingâ€¦'
                                        : `${dropoffSuggestions.length} ${dropoffSuggestions.length === 1 ? 'location' : 'locations'}`}
                                    </span>
                                  </div>
                                  <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                                    {dropoffSuggestions.length === 0 ? (
                                      <p className="px-3 py-2.5 text-xs text-slate-500 dark:text-slate-400">
                                        {dropoffResolving
                                          ? 'Finding Port Moresby destinationsâ€¦'
                                          : 'No destination found within Port Moresby city limits. Rides operate inside NCD only.'}
                                      </p>
                                    ) : (
                                      dropoffSuggestions.map((item, idx) => (
                                        <button
                                          key={`${item.id}-${idx}`}
                                          type="button"
                                          onMouseDown={(e) => {
                                            e.preventDefault();
                                            selectDropoffSuggestion(item);
                                          }}
                                          className={`w-full text-left px-3 py-2.5 flex items-start justify-between gap-2 transition-colors ${
                                            dropoffHighlightIdx === idx
                                              ? 'bg-emerald-50 dark:bg-emerald-950/60'
                                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                                          }`}
                                        >
                                          <div className="flex items-start gap-2 min-w-0">
                                            <MapPin className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 mt-0.5 shrink-0" />
                                            <div className="min-w-0">
                                              <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                                {item.name}
                                              </p>
                                              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                                {item.address}
                                              </p>
                                            </div>
                                          </div>
                                          <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 shrink-0">
                                            {item.suburb}
                                          </span>
                                        </button>
                                      ))
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                            <p className="mt-1 text-[11px] text-slate-600 dark:text-slate-300 flex items-center gap-1 truncate" title={dropoff?.address || ''}>
                              <MapPin className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                              <span className="truncate">
                                {dropoffResolving
                                  ? 'Searching verified Port Moresby locationsâ€¦'
                                  : dropoff
                                  ? dropoff.address
                                  : 'Search a real address or tap the map to drop the green pin'}
                              </span>
                            </p>
                          </div>
                        </div>
                      </div>

                      {/* Saved Places Quick Chips */}
                      <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pt-1 border-t border-slate-200/70 dark:border-slate-800">
                        {(displayUser.saved_places || []).map((sp) => (
                          <button
                            key={sp.id}
                            type="button"
                            onClick={() => {
                              selectDropoffSuggestion({
                                id: sp.id,
                                name: sp.name,
                                suburb: sp.suburb,
                                address: `${sp.name}, ${sp.suburb}`,
                                lat: sp.lat,
                                lng: sp.lng,
                                source: 'saved',
                              });
                            }}
                            className="min-h-[34px] px-3 py-1 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:border-emerald-500 whitespace-nowrap inline-flex items-center gap-1.5"
                          >
                            <Bookmark className="w-3 h-3 text-emerald-600" />
                            {sp.label}: {sp.name.split(' ')[0]}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => handleSavePlace('Favourite')}
                          className="min-h-[34px] px-3 py-1 text-xs font-semibold rounded-lg text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 whitespace-nowrap"
                        >
                          + Save dropoff
                        </button>
                      </div>
                    </div>

                    {/* Port Moresby Taxi & Cab Categories */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Choose a ride
                        </span>
                        <span className="text-xs text-slate-500 dark:text-slate-400">Port Moresby Cabs</span>
                      </div>
                      {estimateLoading && allClasses.length === 0 ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 animate-pulse">
                          {[1, 2, 3, 4].map((i) => (
                            <div key={i} className="h-[80px] rounded-xl bg-slate-100 dark:bg-slate-800" />
                          ))}
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {(allClasses.length > 0
                            ? allClasses
                            : VEHICLE_CLASSES.map((vc) => ({
                                vehicle_class: vc,
                                label: DEFAULT_CAB_CATEGORIES[vc].label,
                                models: DEFAULT_CAB_CATEGORIES[vc].models,
                                seats: DEFAULT_CAB_CATEGORIES[vc].seats,
                                multiplier: DEFAULT_CAB_CATEGORIES[vc].multiplier,
                                estimate: estimate!,
                              }))
                          ).map((opt) => {
                            const matchingDrivers = availableDrivers.filter(
                              (d) => d.vehicle_class === opt.vehicle_class
                            );
                            const minPickupEta =
                              matchingDrivers.length > 0
                                ? Math.min(...matchingDrivers.map((d) => d.eta_min ?? 4))
                                : null;
                            const rideMin = opt.estimate?.duration_min ?? 10;
                            const isSelected = vehicleClass === opt.vehicle_class;
                            const availabilityCopy = noDriversOnline
                              ? `Auto-assign next driver Â· ${rideMin} min ride`
                              : minPickupEta !== null
                              ? `Arrives ~${minPickupEta} min Â· ${rideMin} min ride`
                              : `Auto-assign Â· ${rideMin} min ride`;

                            return (
                              <button
                                key={opt.vehicle_class}
                                type="button"
                                onClick={() => setVehicleClass(opt.vehicle_class)}
                                className={`min-h-[76px] p-3.5 rounded-xl border text-left transition-all ${
                                  isSelected
                                    ? 'border-emerald-600 bg-emerald-50/80 dark:bg-emerald-950/40 ring-1 ring-emerald-600/20'
                                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 hover:border-slate-300 dark:hover:border-slate-700'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-white leading-tight">
                                    {opt.label}
                                  </span>
                                  <span className="font-mono text-sm font-bold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                                    {opt.estimate ? formatPGK(opt.estimate.fare) : 'â€”'}
                                  </span>
                                </div>
                                <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 leading-snug">
                                  {opt.models || DEFAULT_CAB_CATEGORIES[opt.vehicle_class]?.models}
                                </p>
                                <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                                  {opt.seats} seats Â· {availabilityCopy}
                                </p>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* Promo Code & Split Fare */}
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                      <div className="sm:col-span-7 relative">
                        <Tag className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                        <input
                          type="text"
                          value={promoCode}
                          onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
                          placeholder="Promo code"
                          className="w-full min-h-[44px] pl-10 pr-3.5 py-2 text-xs font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                        />
                        {promoValid === true && (
                          <span className="text-xs text-emerald-700 dark:text-emerald-400 font-semibold block mt-1">Promo applied</span>
                        )}
                        {promoValid === false && (
                          <span className="text-xs text-red-600 font-semibold block mt-1">Invalid promo</span>
                        )}
                      </div>
                      <div className="sm:col-span-5 min-h-[44px] flex items-center justify-between px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950">
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-400 inline-flex items-center gap-1.5">
                          <Users className="w-4 h-4" />
                          Split
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setSplitCount((c) => Math.max(1, c - 1))}
                            className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 text-sm font-bold hover:bg-slate-200 dark:hover:bg-slate-700"
                          >
                            -
                          </button>
                          <span className="text-xs font-mono font-bold tabular-nums w-4 text-center">{splitCount}</span>
                          <button
                            type="button"
                            onClick={() => setSplitCount((c) => Math.min(6, c + 1))}
                            className="w-8 h-8 rounded-lg bg-slate-100 dark:bg-slate-800 text-sm font-bold hover:bg-slate-200 dark:hover:bg-slate-700"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Sticky Booking Summary & Primary CTA */}
                    <div className="sticky bottom-0 z-10 bg-white/95 dark:bg-slate-900/95 backdrop-blur-sm pt-3 pb-1 border-t border-slate-200/80 dark:border-slate-800 space-y-2.5">
                      {/* Early Payment Method Selector & Wallet Balance */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-700 dark:text-slate-300">Payment</span>
                          <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                            Wallet: <strong className="font-mono text-slate-900 dark:text-white">{formatPGK(walletBalance)}</strong>{' '}
                            <button
                              type="button"
                              onClick={() => setTab('wallet')}
                              className="ml-1 font-semibold text-emerald-700 dark:text-emerald-400 hover:underline"
                            >
                              Top up
                            </button>
                          </span>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                          {(
                            [
                              { id: 'cash', label: 'Cash' },
                              { id: 'mobile', label: 'CellMoni' },
                              { id: 'card', label: 'Card' },
                              { id: 'wallet', label: 'Wallet' },
                            ] as const
                          ).map((pm) => (
                            <button
                              key={pm.id}
                              type="button"
                              onClick={() => setPaymentMethod(pm.id)}
                              className={`min-h-[40px] px-2.5 py-1.5 text-xs font-semibold rounded-xl border transition-colors ${
                                paymentMethod === pm.id
                                  ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300'
                                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-slate-300'
                              }`}
                            >
                              {pm.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {insufficientWalletSelected && estimate && (
                        <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                          <span>
                            Wallet balance ({formatPGK(walletBalance)}) is below {formatPGK(estimate.fare)}.
                          </span>
                          <span className="inline-flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setTab('wallet')}
                              className="font-semibold underline text-amber-950 dark:text-amber-100"
                            >
                              Top up
                            </button>
                            <button
                              type="button"
                              onClick={() => setPaymentMethod('cash')}
                              className="font-semibold underline text-emerald-700 dark:text-emerald-300"
                            >
                              Use Cash
                            </button>
                          </span>
                        </div>
                      )}

                      {bookingMode !== 'later' && noDriversOnline && (
                        <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 flex items-center justify-between gap-2">
                          <span>
                            No drivers are available right now â€” you can still submit your request and dispatch will automatically allocate the next available driver.
                          </span>
                          <button
                            type="button"
                            onClick={() => setBookingMode('later')}
                            className="font-semibold underline text-emerald-700 dark:text-emerald-300 shrink-0"
                          >
                            Schedule Later
                          </button>
                        </div>
                      )}

                      {/* Optional Referral Code (K 5.00 credit) */}
                      <div className="space-y-1.5">
                        <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                          Referral code <span className="text-slate-400 font-normal">(Optional Â· K 5.00 credit)</span>
                        </label>
                        <div className="flex items-center gap-2">
                          <div className="relative flex-1">
                            <Gift className="w-4 h-4 text-emerald-600 dark:text-emerald-400 absolute left-3.5 top-3.5" />
                            <input
                              type="text"
                              value={referralCodeInput}
                              disabled={referralApplied || referralBusy}
                              onChange={(e) => {
                                setReferralCodeInput(e.target.value.toUpperCase());
                                if (referralFeedback) setReferralFeedback(null);
                              }}
                              placeholder="Enter referral code (e.g. JOY-POM12)"
                              className="w-full min-h-[44px] pl-10 pr-3.5 py-2 text-xs font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white placeholder:text-slate-400 disabled:opacity-60"
                            />
                          </div>
                          <button
                            type="button"
                            disabled={!referralCodeInput.trim() || referralApplied || referralBusy}
                            onClick={() => void handleApplyReferralCode()}
                            className="min-h-[44px] px-4 text-xs font-semibold rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-950 disabled:opacity-50 whitespace-nowrap"
                          >
                            {referralApplied ? 'Applied' : referralBusy ? 'Applying...' : 'Apply'}
                          </button>
                        </div>
                        {referralFeedback && (
                          <p
                            className={`text-xs font-medium ${
                              referralFeedback.type === 'ok'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            {referralFeedback.text}
                          </p>
                        )}
                      </div>

                      {/* Prominent PGK Fare Preview */}
                      {estimate && (
                        <div className="px-4 py-3 rounded-xl bg-slate-900 dark:bg-slate-950 text-white flex items-center justify-between gap-3 tabular-nums">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-white truncate">
                              {bookingMode === 'charter'
                                ? `${charterHours}h Charter Â· ${estimate.distance_km} km Â· ${estimate.zone_name}`
                                : `${estimate.distance_km} km Â· ~${estimate.duration_min} min Â· ${estimate.zone_name}`}
                            </p>
                            <p className="text-[11px] text-slate-300 mt-0.5">
                              {estimate.per_km_rate ? `${estimate.distance_km.toFixed(2)} km Ã— ${formatPGK(estimate.per_km_rate)}/km Â· ` : ''}
                              Incl. 10% GST ({formatPGK(estimate.gst_amount)})
                              {estimate.surge_multiplier > 1 ? ` Â· Surge ${estimate.surge_multiplier}x` : ''}
                              {splitCount > 1 ? ` Â· ${formatPGK(estimate.fare / splitCount)} / person` : ''}
                            </p>
                          </div>
                          <div className="text-right shrink-0">
                            <span className="block text-[10px] font-medium text-slate-400">PGK Total</span>
                            <span className="font-mono text-xl font-bold text-emerald-400 leading-none">
                              {formatPGK(estimate.fare)}
                            </span>
                          </div>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={handleRequestRide}
                        disabled={requestDisabled}
                        className="w-full min-h-[48px] py-3 px-4 text-sm sm:text-base font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl shadow-sm transition-colors active:scale-[0.99] disabled:opacity-50"
                      >
                        {busy
                          ? 'Requesting ride...'
                          : missingPassengerName
                          ? 'Enter your name to book'
                          : missingDestination
                          ? 'Select a drop-off destination'
                          : bookingMode === 'later'
                          ? `${t(lang, 'scheduleRide')} (${estimate ? formatPGK(estimate.fare) : ''})`
                          : insufficientWalletSelected
                          ? 'Insufficient Wallet Balance â€” Top Up or Switch'
                          : bookingMode === 'charter'
                          ? noDriversOnline
                            ? `${t(lang, 'charterRide')} (${charterHours}h Â· Auto-assign) Â· ${estimate ? formatPGK(estimate.fare) : ''}`
                            : `${t(lang, 'charterRide')} (${charterHours}h) Â· ${estimate ? formatPGK(estimate.fare) : ''}`
                          : noDriversOnline
                          ? `Request Ride (Auto-assign) Â· ${estimate ? formatPGK(estimate.fare) : ''}`
                          : `${t(lang, 'requestRide')} Â· ${estimate ? formatPGK(estimate.fare) : ''}`}
                      </button>
                    </div>
                  </div>
                );
              })()
            )}
          </div>
        </div>
      )}

      {/* TAB 2: WALLET & REFERRALS */}
      {tab === 'wallet' && (
        <div className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-5 space-y-4">
            <div className="p-5 rounded-2xl bg-slate-900 text-white flex items-center justify-between">
              <div>
                <p className="text-xs text-slate-400">JoyRide PNG Wallet Balance</p>
                <p className="font-mono text-3xl font-bold tabular-nums mt-1">{formatPGK(walletBalance)}</p>
              </div>
              <Wallet className="w-7 h-7 text-emerald-400 shrink-0" />
            </div>

            {/* Referral Card */}
            <div className="p-4 rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/60 dark:bg-emerald-950/30 flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                  Invite friends Â· Earn K 5.00 each
                </p>
                <p className="text-sm text-emerald-800 dark:text-emerald-400 font-mono font-bold mt-0.5">
                  {displayUser.referral_code || 'â€”'}
                </p>
              </div>
              <button
                type="button"
                disabled={!displayUser.referral_code}
                onClick={() => {
                  if (!displayUser.referral_code) return;
                  navigator.clipboard?.writeText(displayUser.referral_code).catch(() => {});
                  setStatusMessage(`Referral code ${displayUser.referral_code} copied!`);
                }}
                className="min-h-[40px] px-3.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl inline-flex items-center gap-1.5 disabled:opacity-50"
              >
                <Copy className="w-3.5 h-3.5" />
                Copy
              </button>
            </div>

            {/* Top-Up Form */}
            <form onSubmit={handleTopup} className="space-y-3 border border-slate-200 dark:border-slate-800 rounded-2xl p-4">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">Top up PGK wallet</p>
              <div className="grid grid-cols-2 gap-2.5">
                <input
                  type="number"
                  min={5}
                  max={2000}
                  step="5"
                  value={topupAmount}
                  onChange={(e) => setTopupAmount(e.target.value)}
                  className="min-h-[44px] px-3.5 py-2 text-sm font-mono rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  placeholder="Amount PGK"
                />
                <select
                  value={topupMethod}
                  onChange={(e) => setTopupMethod(e.target.value as typeof topupMethod)}
                  className="min-h-[44px] px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="Digicel CellMoni">Digicel CellMoni</option>
                  <option value="BSP KunduPei">BSP KunduPei</option>
                  <option value="Visa / Mastercard">Visa / Mastercard</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full min-h-[44px] py-2.5 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
              >
                Add {formatPGK(Number(topupAmount || 0))} to Wallet
              </button>
            </form>
          </div>

          {/* Wallet Ledger */}
          <div className="lg:col-span-7 space-y-3">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">Recent transactions</p>
            {walletTxs.length === 0 ? (
              <div className="p-8 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
                No wallet transactions yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                {walletTxs.slice(0, 10).map((tx) => (
                  <div
                    key={tx.id}
                    className="p-3.5 flex items-center justify-between gap-3 text-xs bg-white dark:bg-slate-900"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 dark:text-white truncate">{tx.description}</p>
                      <p className="text-xs text-slate-500 mt-0.5">{new Date(tx.created_at).toLocaleString()}</p>
                    </div>
                    <span
                      className={`font-mono font-bold tabular-nums shrink-0 ${
                        tx.amount >= 0 ? 'text-emerald-600' : 'text-slate-900 dark:text-slate-200'
                      }`}
                    >
                      {tx.amount >= 0 ? '+' : ''}
                      {formatPGK(tx.amount)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: HISTORY & SCHEDULED */}
      {tab === 'history' && (
        <div className="p-5 sm:p-6 space-y-5 max-w-4xl">
          {scheduledTrips.filter((s) => s.status !== 'cancelled').length > 0 && (
            <div className="space-y-2.5">
              <p className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
                <Clock className="w-4 h-4 text-emerald-600" />
                Upcoming scheduled rides
              </p>
              {scheduledTrips
                .filter((s) => s.status !== 'cancelled')
                .map((s) => (
                  <div
                    key={s.id}
                    className="p-4 rounded-2xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20 text-xs flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="font-semibold text-slate-900 dark:text-white truncate">
                        {s.pickup_address} â†’ {s.dropoff_address}
                      </p>
                      <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                        {new Date(s.scheduled_for).toLocaleString()} Â· {getCabCategoryLabel(s.vehicle_class)} Â· Est{' '}
                        {formatPGK(s.estimated_fare)}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        await apiRequest(`/api/rider/scheduled-trips/${s.id}`, { method: 'DELETE', token });
                        void fetchRiderData();
                      }}
                      className="min-h-[36px] px-3 text-xs font-semibold text-red-600 hover:underline shrink-0"
                    >
                      Cancel
                    </button>
                  </div>
                ))}
            </div>
          )}

          <div className="space-y-2.5">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">Trip receipts &amp; history</p>
            {history.length === 0 ? (
              <div className="p-8 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
                No past rides yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden">
                {history.map((tr) => (
                  <div
                    key={tr.id}
                    className="p-4 text-xs space-y-1.5 bg-white dark:bg-slate-900"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-semibold text-slate-900 dark:text-white">
                        {tr.pickup_address.split(',')[0]} â†’ {tr.dropoff_address.split(',')[0]}
                      </span>
                      <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400 tabular-nums shrink-0">
                        {formatPGK(tr.fare + (tr.tip_amount || 0))}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                      <span>
                        {TRIP_STATUS_LABELS[tr.status]} Â· {tr.driver_name || 'Unassigned'} Â· {tr.distance_km} km
                        {(tr.tip_amount || 0) > 0 ? ` Â· incl. ${formatPGK(tr.tip_amount || 0)} tip` : ''}
                      </span>
                      <div className="flex items-center gap-3 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setReceiptTrip(tr);
                          }}
                          className="text-emerald-600 dark:text-emerald-400 font-semibold hover:underline inline-flex items-center gap-1"
                        >
                          <Receipt className="w-3.5 h-3.5" />
                          PDF Receipt
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: LOST ITEM & SUPPORT TICKETS */}
      {tab === 'support' && (
        <div className="p-5 sm:p-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <form onSubmit={handleSubmitTicket} className="lg:col-span-5 space-y-3 border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">Open a support ticket</p>
            <select
              value={ticketForm.category}
              onChange={(e) => setTicketForm({ ...ticketForm, category: e.target.value as ComplaintRecord['category'] })}
              className="w-full min-h-[44px] px-3.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="lost_item">Lost item report</option>
              <option value="support">General ride support</option>
              <option value="dispute">Fare dispute / Refund request</option>
              <option value="safety">Safety concern</option>
            </select>
            <input
              type="text"
              required
              value={ticketForm.subject}
              onChange={(e) => setTicketForm({ ...ticketForm, subject: e.target.value })}
              placeholder="Short summary (e.g. Left bag in back seat)"
              className="w-full min-h-[44px] px-3.5 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <textarea
              required
              rows={3}
              value={ticketForm.details}
              onChange={(e) => setTicketForm({ ...ticketForm, details: e.target.value })}
              placeholder="Provide details so JoyRide PNG Support can assist..."
              className="w-full px-3.5 py-2.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[44px] py-2.5 text-sm font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
            >
              Submit ticket
            </button>
          </form>

          <div className="lg:col-span-7 space-y-3">
            <p className="text-sm font-semibold text-slate-900 dark:text-white">My support tickets</p>
            {tickets.length === 0 ? (
              <div className="p-8 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800 text-center text-xs text-slate-500">
                No support tickets submitted.
              </div>
            ) : (
              tickets.map((tk) => (
                <div key={tk.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-800 text-xs space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{tk.subject}</span>
                    <span className="text-xs font-semibold capitalize text-emerald-600">{(tk.status ?? '').replace('_', ' ')}</span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-400 leading-relaxed">{tk.details}</p>
                  {tk.replies.length > 0 && (
                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                      {tk.replies.map((rep) => (
                        <div key={rep.id} className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 text-xs">
                          <span className="font-semibold text-emerald-800 dark:text-emerald-300">{rep.sender_name}: </span>
                          <span className="text-slate-700 dark:text-slate-200">{rep.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 5: PROFILE & SECURITY */}
      {tab === 'profile' && (
        <div className="p-5 sm:p-6 space-y-4 max-w-2xl text-sm">
          <div className="divide-y divide-slate-200 dark:divide-slate-800 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="px-4 py-3.5 flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400 text-xs">Passenger name</span>
              <span className="font-semibold text-slate-900 dark:text-white text-xs">{displayUser.name}</span>
            </div>
            <div className="px-4 py-3.5 flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400 text-xs">Local Guest ID</span>
              <span className="font-mono text-xs text-slate-900 dark:text-white">{guestId}</span>
            </div>
            <div className="px-4 py-3.5 flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400 text-xs">Phone (AES-256 encrypted)</span>
              <span className="font-mono text-xs text-slate-900 dark:text-white">{displayUser.masked_phone || displayUser.phone}</span>
            </div>
            <div className="px-4 py-3.5 flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400 text-xs">Session status</span>
              <span className="text-emerald-600 font-semibold text-xs inline-flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Guest Access (No login required)
              </span>
            </div>
            <div className="px-4 py-3.5 flex items-center justify-between gap-4">
              <span className="text-slate-500 dark:text-slate-400 text-xs">Emergency contact</span>
              <span className="font-mono text-xs text-slate-900 dark:text-white">{displayUser.emergency_contact || '+675 320 0000'}</span>
            </div>
          </div>

          {onThemePreferenceChange && (
            <ThemePicker
              portal="rider"
              preference={themePreference}
              activeTheme={activeTheme}
              onChange={onThemePreferenceChange}
              variant="panel"
            />
          )}

          <button
            type="button"
            onClick={() => void handleResetGuestSession()}
            className="min-h-[44px] px-5 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl inline-flex items-center justify-center gap-1.5"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Guest Session
          </button>
        </div>
      )}

      {receiptTrip && <ReceiptModal trip={receiptTrip} onClose={() => setReceiptTrip(null)} />}
      <JoyRideAssistant
        portal="rider"
        token={token}
        userId={user?.id || null}
        userName={passengerName.trim() || user?.name || null}
        activeTripId={activeTrip?.id || null}
        onTicketUpdated={() => void fetchRiderData()}
      />
    </div>
  );
}
