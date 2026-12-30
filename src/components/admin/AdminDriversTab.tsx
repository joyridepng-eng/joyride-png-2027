import { Fragment, useState } from 'react';
import { ChevronDown, ChevronUp, Plus, X } from 'lucide-react';
import {
  DEFAULT_CAB_CATEGORIES,
  VEHICLE_CLASSES,
  formatPGK,
  getCabCategoryLabel,
  getOperatorTypeLabel,
  type DriverApprovalStatus,
  type DriverOperatorType,
  type DriverRecord,
  type VehicleClass,
} from '../../shared/types';

export interface RegisterDriverPayload {
  name: string;
  username: string;
  phone: string;
  email?: string;
  password: string;
  operator_type: DriverOperatorType;
  vehicle_type: string;
  vehicle_class: VehicleClass;
  vehicle_plate: string;
  license_number: string;
  status: DriverApprovalStatus;
}

interface AdminDriversTabProps {
  drivers: DriverRecord[];
  onViewEncryptedDocs: (driverId: string) => void;
  onUpdateDriverStatus: (driverId: string, status: DriverApprovalStatus) => void;
  onRegisterDriver: (payload: RegisterDriverPayload) => Promise<void>;
}

const INITIAL_DRIVER_FORM: RegisterDriverPayload = {
  name: '',
  username: '',
  phone: '',
  email: '',
  password: '',
  operator_type: 'licensed_taxi',
  vehicle_type: 'Toyota Mark II',
  vehicle_class: 'standard_taxi',
  vehicle_plate: '',
  license_number: '',
  status: 'approved',
};

export function AdminDriversTab({
  drivers,
  onViewEncryptedDocs,
  onUpdateDriverStatus,
  onRegisterDriver,
}: AdminDriversTabProps) {
  const [expandedDriverId, setExpandedDriverId] = useState<string | null>(null);
  const [showRegisterForm, setShowRegisterForm] = useState(false);
  const [form, setForm] = useState<RegisterDriverPayload>(INITIAL_DRIVER_FORM);
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormBusy(true);
    setFormError(null);
    try {
      await onRegisterDriver({
        ...form,
        name: form.name.trim(),
        username: form.username.trim().toLowerCase(),
        phone: form.phone.trim(),
        email: form.email?.trim() || undefined,
        vehicle_type: form.vehicle_type.trim(),
        vehicle_plate: form.vehicle_plate.trim().toUpperCase(),
        license_number: form.license_number.trim().toUpperCase(),
      });
      setForm(INITIAL_DRIVER_FORM);
      setShowRegisterForm(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to register driver.');
    } finally {
      setFormBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Registered Drivers ({drivers.length})
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Only drivers registered here by Admin can sign into the Driver Portal.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setShowRegisterForm((v) => !v);
            setFormError(null);
          }}
          className="min-h-[38px] px-3.5 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center gap-1.5"
        >
          {showRegisterForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          {showRegisterForm ? 'Close Form' : 'Register Driver'}
        </button>
      </div>

      {showRegisterForm && (
        <form
          onSubmit={handleSubmit}
          className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-lg p-4 sm:p-5 space-y-4"
        >
          <div className="space-y-0.5">
            <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
              Register New Driver Account
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Create credentials and assign a verified vehicle so the driver can sign in immediately.
            </p>
          </div>

          {formError && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Full Name *
              </label>
              <input
                type="text"
                required
                minLength={2}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="e.g. John Tau"
                className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Driver Username *
              </label>
              <input
                type="text"
                required
                minLength={3}
                maxLength={32}
                pattern="[a-zA-Z0-9._-]+"
                value={form.username}
                onChange={(e) =>
                  setForm({
                    ...form,
                    username: e.target.value.replace(/[^a-zA-Z0-9._-]/g, '').toLowerCase(),
                  })
                }
                placeholder="e.g. johntau_cab"
                className="w-full min-h-[40px] px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                PNG Mobile Number *
              </label>
              <input
                type="tel"
                required
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                placeholder="+675 7123 4567"
                className="w-full min-h-[40px] px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Temporary Password *
              </label>
              <input
                type="password"
                required
                minLength={8}
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="Min 8 characters"
                className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Email (Optional)
              </label>
              <input
                type="email"
                value={form.email || ''}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="driver@example.com"
                className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Operator Type
              </label>
              <select
                value={form.operator_type}
                onChange={(e) => setForm({ ...form, operator_type: e.target.value as DriverOperatorType })}
                className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="licensed_taxi">Licensed Taxi</option>
                <option value="private_cab">Private Cab</option>
                <option value="executive_cab">Airport / Executive Cab</option>
              </select>
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Vehicle Class
              </label>
              <select
                value={form.vehicle_class}
                onChange={(e) => setForm({ ...form, vehicle_class: e.target.value as VehicleClass })}
                className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {VEHICLE_CLASSES.map((vc) => (
                  <option key={vc} value={vc}>
                    {DEFAULT_CAB_CATEGORIES[vc].label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Vehicle Model *
              </label>
              <input
                type="text"
                required
                value={form.vehicle_type}
                onChange={(e) => setForm({ ...form, vehicle_type: e.target.value })}
                placeholder="e.g. Toyota Mark II"
                className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Plate Number *
              </label>
              <input
                type="text"
                required
                value={form.vehicle_plate}
                onChange={(e) => setForm({ ...form, vehicle_plate: e.target.value.toUpperCase() })}
                placeholder="e.g. NCD-550"
                className="w-full min-h-[40px] px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                MVIL License Number *
              </label>
              <input
                type="text"
                required
                value={form.license_number}
                onChange={(e) => setForm({ ...form, license_number: e.target.value.toUpperCase() })}
                placeholder="e.g. MVIL-991042"
                className="w-full min-h-[40px] px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div className="space-y-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Account Status
              </label>
              <select
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as DriverApprovalStatus })}
                className="w-full min-h-[40px] px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="approved">Approved (Ready to drive)</option>
                <option value="pending">Pending review</option>
                <option value="suspended">Suspended</option>
              </select>
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setShowRegisterForm(false)}
              className="min-h-[38px] px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={formBusy}
              className="min-h-[38px] px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
            >
              {formBusy ? 'Registering...' : 'Create Driver Account'}
            </button>
          </div>
        </form>
      )}

      <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-lg overflow-x-auto">
      <table className="w-full text-xs text-left">
        <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400">
          <tr>
            <th className="py-3.5 px-4 font-semibold">Driver &amp; Tier</th>
            <th className="py-3.5 px-4 font-semibold">Vehicle</th>
            <th className="py-3.5 px-4 font-semibold">Status</th>
            <th className="py-3.5 px-4 font-semibold">Rating / Trips</th>
            <th className="py-3.5 px-4 font-semibold">Week Revenue (80/20)</th>
            <th className="py-3.5 px-4 font-semibold">Wallet</th>
            <th className="py-3.5 px-4 font-semibold text-right">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
          {drivers.length === 0 ? (
            <tr>
              <td colSpan={7} className="py-8 px-4 text-center text-slate-500 dark:text-slate-400">
                No registered taxi or cab partners yet.
              </td>
            </tr>
          ) : (
            drivers.map((d) => {
              const report = d.revenue_report;
              const cw = report?.current_week;
              const ownerPct = report?.owner_pct ?? 80;
              const companyPct = report?.company_pct ?? 20;
              const isExpanded = expandedDriverId === d.id;

              return (
                <Fragment key={d.id}>
                  <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 transition-colors">
                    <td className="py-3.5 px-4">
                      <div className="flex items-center gap-3">
                        <img
                          src={d.avatar_url}
                          alt={d.name}
                          referrerPolicy="no-referrer"
                          className="w-9 h-9 rounded-full object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                        />
                        <div>
                          <p className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                            {d.name}
                            <span className="text-[11px] font-semibold text-amber-600">{d.level}</span>
                          </p>
                          <p className="text-[11px] text-slate-500 font-mono">
                            {d.username ? `@${d.username} · ` : ''}
                            {d.masked_phone}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <p className="font-medium text-slate-900 dark:text-white">{d.vehicle_plate}</p>
                      <p className="text-[11px] text-slate-500">
                        {d.vehicle_type} · {getCabCategoryLabel(d.vehicle_class)} · {getOperatorTypeLabel(d.operator_type)}
                      </p>
                    </td>
                    <td className="py-3.5 px-4">
                      <span
                        className={`font-semibold capitalize ${
                          d.status === 'approved'
                            ? 'text-green-600 dark:text-green-400'
                            : d.status === 'pending'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-red-600 dark:text-red-400'
                        }`}
                      >
                        {d.status}
                      </span>
                      <p
                        className={`text-[11px] font-medium ${
                          !d.is_online
                            ? 'text-slate-500'
                            : d.is_busy || d.availability_status === 'busy'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-emerald-600 dark:text-emerald-400'
                        }`}
                      >
                        {!d.is_online
                          ? 'Offline'
                          : d.is_busy || d.availability_status === 'busy'
                          ? `Busy${d.active_trip_status ? ` · ${d.active_trip_status}` : ''}`
                          : 'Available'}
                      </p>
                      {d.flagged_for_review && (
                        <p className="text-[11px] font-semibold text-red-600">Flagged (&lt;3.5★)</p>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums">
                      ★ {d.rating.toFixed(2)} · {d.total_trips}
                    </td>
                    <td className="py-3.5 px-4 font-mono tabular-nums">
                      {cw ? (
                        <div className="space-y-0.5">
                          <p className="font-bold text-slate-900 dark:text-white">
                            {formatPGK(cw.gross_fare)}{' '}
                            <span className="text-[10px] font-normal text-slate-500">({cw.trips_count} rides)</span>
                          </p>
                          <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                            {ownerPct}%: {formatPGK(cw.owner_share)}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {companyPct}%: {formatPGK(cw.company_share)}
                          </p>
                        </div>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-mono font-bold tabular-nums">
                      {formatPGK(d.wallet_balance)}
                    </td>
                    <td className="py-3.5 px-4 text-right space-x-1.5 whitespace-nowrap">
                      {report && (
                        <button
                          type="button"
                          onClick={() => setExpandedDriverId(isExpanded ? null : d.id)}
                          className={`min-h-[34px] px-3 py-1.5 text-xs font-semibold rounded-md border inline-flex items-center gap-1 ${
                            isExpanded
                              ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
                              : 'border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          Records
                          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onViewEncryptedDocs(d.id)}
                        className="min-h-[34px] px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        Encrypted Docs
                      </button>
                      {d.status !== 'approved' && (
                        <button
                          type="button"
                          onClick={() => onUpdateDriverStatus(d.id, 'approved')}
                          className="min-h-[34px] px-3 py-1.5 text-xs font-semibold rounded-md bg-emerald-600 hover:bg-emerald-700 text-white"
                        >
                          Approve
                        </button>
                      )}
                      {d.status === 'approved' && (
                        <button
                          type="button"
                          onClick={() => onUpdateDriverStatus(d.id, 'suspended')}
                          className="min-h-[34px] px-3 py-1.5 text-xs font-semibold rounded-md bg-amber-600 hover:bg-amber-700 text-white"
                        >
                          Suspend
                        </button>
                      )}
                    </td>
                  </tr>

                  {isExpanded && report && cw && (
                    <tr className="bg-slate-50/80 dark:bg-slate-950/50">
                      <td colSpan={7} className="p-4 space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <p className="text-sm font-semibold text-slate-900 dark:text-white">
                              {d.name} — Daily &amp; Weekly Revenue Records
                            </p>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                              Week {cw.week_start} to {cw.week_end} · {report.timezone} · Split {ownerPct}% owners / {companyPct}% company
                            </p>
                          </div>
                          <div className="flex flex-wrap gap-2 text-xs font-mono tabular-nums">
                            <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700">
                              Gross {formatPGK(cw.gross_fare)}
                            </span>
                            <span className="px-2.5 py-1 rounded-md bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 font-semibold">
                              Owners ({ownerPct}%) {formatPGK(cw.owner_share)}
                            </span>
                            <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-semibold">
                              Company ({companyPct}%) {formatPGK(cw.company_share)}
                            </span>
                            <span className="px-2.5 py-1 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-500">
                              Tips {formatPGK(cw.tips)}
                            </span>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
                          <div className="xl:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
                            <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                              Daily Records (This Week)
                            </div>
                            <table className="w-full text-xs text-left tabular-nums">
                              <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                                <tr>
                                  <th className="py-2 px-3">Day</th>
                                  <th className="py-2 px-3 text-right">Rides</th>
                                  <th className="py-2 px-3 text-right">Gross</th>
                                  <th className="py-2 px-3 text-right">Owners ({ownerPct}%)</th>
                                  <th className="py-2 px-3 text-right">Company ({companyPct}%)</th>
                                  <th className="py-2 px-3 text-right">Tips</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                                {report.daily_records.map((day) => (
                                  <tr key={day.date} className={day.day_label === 'Today' ? 'bg-emerald-50/40 dark:bg-emerald-950/20' : ''}>
                                    <td className="py-2 px-3 font-medium text-slate-900 dark:text-white whitespace-nowrap">
                                      {day.full_label}
                                      {day.day_label === 'Today' && (
                                        <span className="ml-1.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-400 uppercase">Today</span>
                                      )}
                                    </td>
                                    <td className="py-2 px-3 text-right font-mono">{day.trips_count}</td>
                                    <td className="py-2 px-3 text-right font-mono">{formatPGK(day.gross_fare)}</td>
                                    <td className="py-2 px-3 text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400">{formatPGK(day.owner_share)}</td>
                                    <td className="py-2 px-3 text-right font-mono text-slate-600 dark:text-slate-300">{formatPGK(day.company_share)}</td>
                                    <td className="py-2 px-3 text-right font-mono text-slate-500">{formatPGK(day.tips)}</td>
                                  </tr>
                                ))}
                              </tbody>
                              <tfoot className="bg-slate-50 dark:bg-slate-950/60 border-t-2 border-slate-200 dark:border-slate-700 font-bold">
                                <tr>
                                  <td className="py-2 px-3 text-slate-900 dark:text-white">Week Total</td>
                                  <td className="py-2 px-3 text-right font-mono">{cw.trips_count}</td>
                                  <td className="py-2 px-3 text-right font-mono">{formatPGK(cw.gross_fare)}</td>
                                  <td className="py-2 px-3 text-right font-mono text-emerald-700 dark:text-emerald-400">{formatPGK(cw.owner_share)}</td>
                                  <td className="py-2 px-3 text-right font-mono text-slate-700 dark:text-slate-200">{formatPGK(cw.company_share)}</td>
                                  <td className="py-2 px-3 text-right font-mono text-slate-700 dark:text-slate-200">{formatPGK(cw.tips)}</td>
                                </tr>
                              </tfoot>
                            </table>
                          </div>

                          <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
                            <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                              4-Week Revenue Summary
                            </div>
                            <table className="w-full text-xs text-left tabular-nums">
                              <thead className="bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                                <tr>
                                  <th className="py-2 px-3">Week</th>
                                  <th className="py-2 px-3 text-right">Rides</th>
                                  <th className="py-2 px-3 text-right">Gross</th>
                                  <th className="py-2 px-3 text-right">Owners</th>
                                  <th className="py-2 px-3 text-right">Company</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                                {report.weekly_records.map((wk) => (
                                  <tr key={wk.week_start} className={wk.label === 'This Week' ? 'bg-emerald-50/40 dark:bg-emerald-950/20 font-medium' : ''}>
                                    <td className="py-2 px-3 text-slate-900 dark:text-white whitespace-nowrap">
                                      {wk.label}
                                      <span className="block text-[10px] text-slate-500 font-normal">
                                        {wk.week_start} – {wk.week_end}
                                      </span>
                                    </td>
                                    <td className="py-2 px-3 text-right font-mono">{wk.trips_count}</td>
                                    <td className="py-2 px-3 text-right font-mono">{formatPGK(wk.gross_fare)}</td>
                                    <td className="py-2 px-3 text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400">{formatPGK(wk.owner_share)}</td>
                                    <td className="py-2 px-3 text-right font-mono text-slate-600 dark:text-slate-300">{formatPGK(wk.company_share)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })
          )}
        </tbody>
      </table>
      </div>
    </div>
  );
}
