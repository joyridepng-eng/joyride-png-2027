import React, { useState } from 'react';
import { AppRole, DriverStatus, TelemetryPoint } from '../services/locationTelemetry';
import { useLocationTelemetry } from '../hooks/useLocationTelemetry';
import { LocationDisclosureModal } from './LocationDisclosureModal';

interface TelemetryGateProps {
  role: AppRole;
  status: DriverStatus;
  apiBaseUrl: string;
  authToken: string;
  enabled: boolean;
  intervalMs?: number;
  onTelemetryPoint?: (point: TelemetryPoint) => void;
  children: React.ReactNode;
}

export const TelemetryGate: React.FC<TelemetryGateProps> = ({
  role,
  status,
  apiBaseUrl,
  authToken,
  enabled,
  intervalMs = 10000,
  onTelemetryPoint,
  children,
}) => {
  const [disclosureDeclined, setDisclosureDeclined] = useState(false);

  const { needsDisclosure, setNeedsDisclosure, lastPoint, error, syncNow } = useLocationTelemetry({
    role,
    status,
    apiBaseUrl,
    authToken,
    enabled: enabled && !disclosureDeclined,
    intervalMs,
  });

  React.useEffect(() => {
    if (lastPoint && onTelemetryPoint) {
      onTelemetryPoint(lastPoint);
    }
  }, [lastPoint, onTelemetryPoint]);

  const handleAccepted = async () => {
    setDisclosureDeclined(false);
    setNeedsDisclosure(false);
    await syncNow();
  };

  const handleDeclined = () => {
    setDisclosureDeclined(true);
    setNeedsDisclosure(false);
  };

  return (
    <>
      {needsDisclosure && (
        <LocationDisclosureModal
          role={role}
          onAccepted={() => void handleAccepted()}
          onDeclined={handleDeclined}
        />
      )}

      {error && (
        <div className="mb-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          Location sync notice: {error}
        </div>
      )}

      {children}
    </>
  );
};
