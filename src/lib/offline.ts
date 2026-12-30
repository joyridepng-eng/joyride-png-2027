import type { TripRecord } from '../shared/types';

const LAST_TRIP_KEY = 'joyride_last_trip_cache_v1';
const QUEUE_KEY = 'joyride_offline_action_queue_v1';

export interface OfflineQueuedAction {
  id: string;
  path: string;
  method: 'POST' | 'PATCH' | 'PUT';
  body: unknown;
  createdAt: string;
}

// Note: Only caches non-sensitive display trip summaries & offline retry queue — NEVER auth tokens!
export function cacheLastTrip(trip: TripRecord | null): void {
  try {
    if (!trip) return;
    const safeCopy = { ...trip, start_pin: undefined };
    window.localStorage.setItem(LAST_TRIP_KEY, JSON.stringify(safeCopy));
  } catch {
    // ignore quota errors
  }
}

export function getCachedLastTrip(): TripRecord | null {
  try {
    const raw = window.localStorage.getItem(LAST_TRIP_KEY);
    return raw ? (JSON.parse(raw) as TripRecord) : null;
  } catch {
    return null;
  }
}

export function enqueueOfflineAction(action: Omit<OfflineQueuedAction, 'id' | 'createdAt'>): OfflineQueuedAction[] {
  const existing = getOfflineQueue();
  const next: OfflineQueuedAction[] = [
    ...existing,
    { ...action, id: `q_${Date.now()}`, createdAt: new Date().toISOString() },
  ].slice(-15);
  try {
    window.localStorage.setItem(QUEUE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

export function getOfflineQueue(): OfflineQueuedAction[] {
  try {
    const raw = window.localStorage.getItem(QUEUE_KEY);
    return raw ? (JSON.parse(raw) as OfflineQueuedAction[]) : [];
  } catch {
    return [];
  }
}

export function clearOfflineQueue(): void {
  try {
    window.localStorage.removeItem(QUEUE_KEY);
  } catch {
    // ignore
  }
}
