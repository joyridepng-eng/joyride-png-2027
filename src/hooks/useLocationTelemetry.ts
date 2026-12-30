import { useCallback, useEffect, useRef, useState } from 'react';
import { App } from '@capacitor/app';
import { Network } from '@capacitor/network';
import {
  AppRole,
  DriverStatus,
  TelemetryPoint,
  flushTelemetryQueue,
  hasAcceptedLocationDisclosure,
  syncLocationPoint,
} from '../services/locationTelemetry';

interface UseLocationTelemetryOptions {
  role: AppRole;
  status: DriverStatus;
  apiBaseUrl: string;
  authToken: string;
  enabled: boolean;
  intervalMs?: number;
}

export function useLocationTelemetry({
  role,
  status,
  apiBaseUrl,
  authToken,
  enabled,
  intervalMs = 10000,
}: UseLocationTelemetryOptions) {
  const [needsDisclosure, setNeedsDisclosure] = useState(false);
  const [lastPoint, setLastPoint] = useState<TelemetryPoint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  const checkDisclosure = useCallback(async () => {
    const accepted = await hasAcceptedLocationDisclosure();
    setNeedsDisclosure(!accepted);
    return accepted;
  }, []);

  const syncNow = useCallback(async () => {
    try {
      setError(null);
      const accepted = await checkDisclosure();
      if (!accepted) return null;
      const point = await syncLocationPoint({ role, status, apiBaseUrl, authToken });
      setLastPoint(point);
      return point;
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Telemetry sync failed';
      setError(message);
      return null;
    }
  }, [apiBaseUrl, authToken, checkDisclosure, role, status]);

  useEffect(() => {
    void checkDisclosure();
  }, [checkDisclosure]);

  useEffect(() => {
    if (!enabled) {
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    void syncNow();
    timerRef.current = window.setInterval(() => {
      void syncNow();
    }, intervalMs);

    const networkSub = Network.addListener('networkStatusChange', (net) => {
      if (net.connected) {
        void flushTelemetryQueue(apiBaseUrl, authToken);
      }
    });

    const appSub = App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) {
        void flushTelemetryQueue(apiBaseUrl, authToken);
      }
    });

    return () => {
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      void networkSub.then((h) => h.remove());
      void appSub.then((h) => h.remove());
    };
  }, [apiBaseUrl, authToken, enabled, intervalMs, syncNow]);

  return {
    needsDisclosure,
    setNeedsDisclosure,
    lastPoint,
    error,
    syncNow,
    checkDisclosure,
  };
}
