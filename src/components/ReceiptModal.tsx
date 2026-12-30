import { Printer, X } from 'lucide-react';
import { splitFareExactToea, toeaToPgk, pgkToToea } from '../shared/money';
import { formatPGK, getCabCategoryLabel, type TripRecord } from '../shared/types';

interface ReceiptModalProps {
  trip: TripRecord;
  onClose: () => void;
  portal?: 'rider' | 'driver' | 'admin';
}

export function ReceiptModal({ trip, onClose, portal = 'rider' }: ReceiptModalProps) {
  const isPaid = trip.status === 'paid' || trip.payment_status === 'paid';
  const fareToea = Math.max(0, pgkToToea(trip.fare));
  const tipToea = Math.max(0, pgkToToea(trip.tip_amount || 0));
  const gstToea = Math.max(0, pgkToToea(trip.gst_amount || 0));
  const netExclGstPgk = toeaToPgk(Math.max(0, fareToea - gstToea));
  const totalAmount = toeaToPgk(fareToea + tipToea);
  const split = splitFareExactToea(totalAmount, trip.split_count || 1);
  const gstPctLabel = typeof trip.gst_pct_applied === 'number' ? trip.gst_pct_applied : 10;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="printable-area bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg max-w-md w-full p-6 space-y-5 text-slate-900 dark:text-slate-100">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <p className="font-display text-lg font-extrabold">
                JoyRide <span className="text-emerald-600">PNG</span>
              </p>
              <span
                className={`px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border ${
                  isPaid
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                    : 'bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                }`}
              >
                {isPaid ? 'Paid' : 'Generated at Dropoff'}
              </span>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Official Tax Receipt · Port Moresby, Papua New Guinea
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 print:hidden"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="text-xs space-y-1.5 text-slate-600 dark:text-slate-300">
          {trip.receipt_number && (
            <div className="flex justify-between">
              <span>Receipt No.</span>
              <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
                {trip.receipt_number}
              </span>
            </div>
          )}
          <div className="flex justify-between">
            <span>Trip ID</span>
            <span className="font-mono font-semibold text-slate-900 dark:text-slate-100">{trip.id}</span>
          </div>
          <div className="flex justify-between">
            <span>Dropoff / Receipt Time</span>
            <span className="tabular-nums">
              {new Date(trip.receipt_generated_at || trip.completed_at || trip.created_at).toLocaleString()}
            </span>
          </div>
          <div className="flex justify-between">
            <span>Rider</span>
            <span>{trip.rider_name}</span>
          </div>
          <div className="flex justify-between">
            <span>Driver &amp; Vehicle</span>
            <span>
              {trip.driver_name || 'Unassigned'} · {trip.vehicle_plate || '—'} ({getCabCategoryLabel(trip.vehicle_class)})
            </span>
          </div>
          <div className="flex justify-between">
            <span>Pickup</span>
            <span className="text-right max-w-[210px] truncate">{trip.pickup_address}</span>
          </div>
          <div className="flex justify-between">
            <span>Dropoff</span>
            <span className="text-right max-w-[210px] truncate">{trip.dropoff_address}</span>
          </div>
          {trip.service_mode === 'charter' && (
            <div className="flex justify-between">
              <span>Service Tier</span>
              <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                Charter Cab ({trip.charter_hours || 2}h)
              </span>
            </div>
          )}
          {trip.charter_stops && (
            <div className="flex justify-between">
              <span>Charter Stops</span>
              <span className="text-right max-w-[210px] truncate">{trip.charter_stops}</span>
            </div>
          )}
        </div>

        <div className="border-t border-b border-slate-200 dark:border-slate-800 py-3.5 space-y-1.5 text-xs tabular-nums">
          {trip.base_fare_applied > 0 && (
            <div className="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Base Fare ({getCabCategoryLabel(trip.vehicle_class)})</span>
              <span className="font-mono">{formatPGK(trip.base_fare_applied)}</span>
            </div>
          )}
          <div className="flex justify-between text-slate-600 dark:text-slate-300">
            <span>Distance Charge ({trip.distance_km.toFixed(2)} km · {getCabCategoryLabel(trip.vehicle_class)})</span>
            <span className="font-mono">{formatPGK(trip.distance_fare_applied)}</span>
          </div>
          {trip.duration_fare_applied > 0 && (
            <div className="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Duration ({trip.duration_min} min)</span>
              <span className="font-mono">{formatPGK(trip.duration_fare_applied)}</span>
            </div>
          )}
          {trip.surge_multiplier > 1 && (
            <div className="flex justify-between text-amber-700 dark:text-amber-400">
              <span>Demand Surge</span>
              <span className="font-mono">{trip.surge_multiplier}x</span>
            </div>
          )}
          {trip.zone_multiplier !== 1 && (
            <div className="flex justify-between text-slate-600 dark:text-slate-300">
              <span>Zone Rate ({trip.zone_name})</span>
              <span className="font-mono">{trip.zone_multiplier}x</span>
            </div>
          )}
          {trip.discount_applied > 0 && (
            <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
              <span>Promo ({trip.promo_code})</span>
              <span className="font-mono">-{formatPGK(trip.discount_applied)}</span>
            </div>
          )}
          <div className="flex justify-between text-slate-500 dark:text-slate-400 pt-1">
            <span>Fare Excl. GST (Net)</span>
            <span className="font-mono">{formatPGK(netExclGstPgk)}</span>
          </div>
          <div className="flex justify-between text-slate-500 dark:text-slate-400">
            <span>Included PNG GST ({gstPctLabel}% inclusive)</span>
            <span className="font-mono">{formatPGK(trip.gst_amount)}</span>
          </div>
          {(trip.tip_amount || 0) > 0 && (
            <div className="flex justify-between text-emerald-700 dark:text-emerald-400 font-medium">
              <span>Driver Tip (100% pass-through)</span>
              <span className="font-mono">+{formatPGK(trip.tip_amount || 0)}</span>
            </div>
          )}
          {(trip.refunded_amount || 0) > 0 && (
            <div className="flex justify-between text-amber-700 dark:text-amber-400 font-medium">
              <span>Refunded Amount</span>
              <span className="font-mono">-{formatPGK(trip.refunded_amount || 0)}</span>
            </div>
          )}
          <div className="flex justify-between text-base font-bold text-slate-900 dark:text-white pt-2 border-t border-slate-200 dark:border-slate-800">
            <span>
              {isPaid ? `Total Paid (${trip.payment_method || 'Settled'})` : 'Total Fare Due'}
            </span>
            <span className="font-mono">{formatPGK(totalAmount)}</span>
          </div>
          {portal !== 'rider' && (() => {
            const companyPct = Math.round(
              typeof trip.commission_pct_applied === 'number' ? trip.commission_pct_applied : 20
            );
            const ownerPct = 100 - companyPct;
            const tipAmount = trip.tip_amount || 0;
            return (
              <div className="pt-2.5 border-t border-dashed border-slate-200 dark:border-slate-800 space-y-1.5 text-[11px]">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Payment Breakup ({ownerPct}% / {companyPct}%)
                </p>
                <div className="flex justify-between text-emerald-700 dark:text-emerald-400">
                  <span>Owners Share ({ownerPct}%)</span>
                  <span className="font-mono font-semibold">{formatPGK(trip.driver_earning)}</span>
                </div>
                <div className="flex justify-between text-slate-700 dark:text-slate-300">
                  <span>Company Share ({companyPct}%)</span>
                  <span className="font-mono font-semibold">{formatPGK(trip.admin_commission)}</span>
                </div>
                {tipAmount > 0 && (
                  <div className="flex justify-between text-emerald-700 dark:text-emerald-400 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                    <span>Driver Payout incl. Tip (+100% tip)</span>
                    <span className="font-mono font-bold">{formatPGK(trip.driver_earning + tipAmount)}</span>
                  </div>
                )}
              </div>
            );
          })()}
          {split.count > 1 && (
            <div className="flex justify-between text-emerald-700 dark:text-emerald-400 font-medium">
              <span>Split ({split.count} passengers · exact)</span>
              <span className="font-mono">
                {split.per_person_min_pgk === split.per_person_max_pgk
                  ? `${formatPGK(split.per_person_min_pgk)} each`
                  : `${formatPGK(split.per_person_max_pgk)} / ${formatPGK(split.per_person_min_pgk)}`}
              </span>
            </div>
          )}
        </div>

        <div className="flex gap-2 print:hidden">
          <button
            type="button"
            onClick={() => window.print()}
            className="flex-1 py-2.5 px-4 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-md inline-flex items-center justify-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" />
            Save / Print PDF Receipt
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-md"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
