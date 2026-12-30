import React from 'react';
import { AppRole, acceptLocationDisclosure } from '../services/locationTelemetry';

interface Props {
  role: AppRole;
  onAccepted: () => void;
  onDeclined: () => void;
}

export const LocationDisclosureModal: React.FC<Props> = ({ role, onAccepted, onDeclined }) => {
  const isDriver = role === 'driver';

  const handleAccept = async () => {
    await acceptLocationDisclosure();
    onAccepted();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
      <div className="w-full max-w-md rounded-xl bg-white p-6 text-slate-900 shadow-xl">
        <h2 className="text-lg font-semibold">
          {isDriver ? 'Driver Shift Location Disclosure' : 'Location Access for Bookings'}
        </h2>
        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          {isDriver
            ? 'JoyRide PNG Driver collects location data while you are Online or On Trip—including when the app is in the background—to sync live telemetry with the Admin screen, dispatch jobs, and show your approximate availability to nearby riders.'
            : 'JoyRide PNG Rider uses your foreground location while the app is open to set pickup points, display nearby available drivers, and track your active trip.'}
        </p>
        <p className="mt-2 text-xs text-slate-500">
          Points may be queued offline and synced to /api/telemetry/batch once connectivity returns.
        </p>
        <div className="mt-5 flex justify-end gap-3">
          <button
            type="button"
            onClick={onDeclined}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700"
          >
            Not Now
          </button>
          <button
            type="button"
            onClick={handleAccept}
            className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-medium text-white"
          >
            Continue
          </button>
        </div>
      </div>
    </div>
  );
};
