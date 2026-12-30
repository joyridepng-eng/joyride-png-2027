import { Geolocation, Position } from '@capacitor/geolocation';

export type AppRole = 'rider' | 'driver' | 'admin';

export interface DriverLocationUpdate {
  driverId: string;
  isAvailable: boolean;
  lat: number;
  lng: number;
  heading?: number | null;
  speedKmh?: number | null;
  accuracyM?: number | null;
  updatedAt: string;
}

const INITIAL_PROMPT_KEY = 'joyride_initial_gps_prompted_v1';

export async function requestInitialLocationAccess(): Promise<{
  granted: boolean;
  coords?: { lat: number; lng: number; accuracy: number };
}> {
  const alreadyPrompted = localStorage.getItem(INITIAL_PROMPT_KEY) === '1';
  let perm = await Geolocation.checkPermissions();

  if (perm.location !== 'granted' && (!alreadyPrompted || perm.location === 'prompt')) {
    localStorage.setItem(INITIAL_PROMPT_KEY, '1');
    perm = await Geolocation.requestPermissions();
  }

  if (perm.location !== 'granted') {
    return { granted: false };
  }

  try {
    const pos: Position = await Geolocation.getCurrentPosition({
      enableHighAccuracy: true,
      timeout: 10000,
    });
    return {
      granted: true,
      coords: {
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
      },
    };
  } catch {
    return { granted: true };
  }
}

export async function startDriverAvailabilityStream(params: {
  driverId: string;
  onUpdate: (update: DriverLocationUpdate) => void;
  minIntervalMs?: number;
}): Promise<() => Promise<void>> {
  const minIntervalMs = params.minIntervalMs ?? 3000;
  let lastSent = 0;

  const perm = await Geolocation.checkPermissions();
  if (perm.location !== 'granted') {
    const req = await Geolocation.requestPermissions();
    if (req.location !== 'granted') {
      throw new Error('Location permission is required to go Available for Service.');
    }
  }

  const watchId = await Geolocation.watchPosition(
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 2000 },
    (pos, err) => {
      if (err || !pos) return;
      const now = Date.now();
      if (now - lastSent < minIntervalMs) return;
      lastSent = now;

      params.onUpdate({
        driverId: params.driverId,
        isAvailable: true,
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        heading: pos.coords.heading,
        speedKmh: pos.coords.speed != null ? pos.coords.speed * 3.6 : null,
        accuracyM: pos.coords.accuracy,
        updatedAt: new Date().toISOString(),
      });
    }
  );

  return async () => {
    await Geolocation.clearWatch({ id: watchId });
    params.onUpdate({
      driverId: params.driverId,
      isAvailable: false,
      lat: 0,
      lng: 0,
      updatedAt: new Date().toISOString(),
    });
  };
}
