import { Geolocation, Position } from '@capacitor/geolocation';
import { Network } from '@capacitor/network';
import { Preferences } from '@capacitor/preferences';

export type AppRole = 'rider' | 'driver';
export type DriverStatus = 'offline' | 'online' | 'en_route' | 'on_trip';

export interface TelemetryPoint {
  role: AppRole;
  lat: number;
  lng: number;
  heading: number | null;
  speed: number | null;
  accuracy: number | null;
  status: DriverStatus;
  recordedAt: string;
}

const QUEUE_KEY = 'joyride_telemetry_queue_v1';
const DISCLOSURE_KEY = 'joyride_location_disclosure_accepted_v1';

export async function hasAcceptedLocationDisclosure(): Promise<boolean> {
  const { value } = await Preferences.get({ key: DISCLOSURE_KEY });
  return value === 'true';
}

export async function acceptLocationDisclosure(): Promise<void> {
  await Preferences.set({ key: DISCLOSURE_KEY, value: 'true' });
}

export async function requestForegroundLocation(): Promise<Position> {
  const perms = await Geolocation.checkPermissions();
  if (perms.location !== 'granted' && perms.coarseLocation !== 'granted') {
    const req = await Geolocation.requestPermissions();
    if (req.location !== 'granted' && req.coarseLocation !== 'granted') {
      throw new Error('Location permission denied');
    }
  }
  return Geolocation.getCurrentPosition({
    enableHighAccuracy: true,
    timeout: 15000,
  });
}

async function enqueueTelemetry(point: TelemetryPoint): Promise<void> {
  const { value } = await Preferences.get({ key: QUEUE_KEY });
  const queue: TelemetryPoint[] = value ? JSON.parse(value) : [];
  queue.push(point);
  await Preferences.set({ key: QUEUE_KEY, value: JSON.stringify(queue.slice(-250)) });
}

export async function flushTelemetryQueue(apiBaseUrl: string, authToken: string): Promise<void> {
  const status = await Network.getStatus();
  if (!status.connected) return;

  const { value } = await Preferences.get({ key: QUEUE_KEY });
  const queue: TelemetryPoint[] = value ? JSON.parse(value) : [];
  if (queue.length === 0) return;

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;

  const res = await fetch(`${apiBaseUrl}/api/telemetry/batch`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ points: queue }),
  });

  if (res.ok) {
    await Preferences.remove({ key: QUEUE_KEY });
  }
}

export async function syncLocationPoint(params: {
  role: AppRole;
  status: DriverStatus;
  apiBaseUrl: string;
  authToken: string;
}): Promise<TelemetryPoint> {
  const pos = await requestForegroundLocation();
  const point: TelemetryPoint = {
    role: params.role,
    lat: pos.coords.latitude,
    lng: pos.coords.longitude,
    heading: pos.coords.heading,
    speed: pos.coords.speed,
    accuracy: pos.coords.accuracy,
    status: params.role === 'rider' ? 'offline' : params.status,
    recordedAt: new Date().toISOString(),
  };

  await enqueueTelemetry(point);
  await flushTelemetryQueue(params.apiBaseUrl, params.authToken);
  return point;
}
