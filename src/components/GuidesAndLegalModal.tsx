import { useState } from 'react';
import { BookOpen, FileCheck, Printer, ShieldCheck, Smartphone, X } from 'lucide-react';
import { PortMoresbyMap } from './PortMoresbyMap';
import { PORT_MORESBY_PLACES } from '../shared/types';

interface GuidesAndLegalModalProps {
  initialTab?: 'onboarding' | 'driver-guide' | 'admin-guide' | 'legal' | 'store';
  portal?: 'rider' | 'driver' | 'admin';
  onClose: () => void;
}

export function GuidesAndLegalModal({
  initialTab = 'onboarding',
  portal = 'rider',
  onClose,
}: GuidesAndLegalModalProps) {
  const allTabs = [
    { id: 'onboarding' as const, label: '3-Step Tour', icon: Smartphone, roles: ['rider', 'driver', 'admin'] },
    { id: 'driver-guide' as const, label: 'Driver Guide', icon: BookOpen, roles: ['driver', 'admin'] },
    { id: 'admin-guide' as const, label: 'Operations Guide (PDF)', icon: FileCheck, roles: ['admin'] },
    { id: 'legal' as const, label: 'Terms, Privacy & Safety', icon: ShieldCheck, roles: ['rider', 'driver', 'admin'] },
    { id: 'store' as const, label: 'App Info', icon: Smartphone, roles: ['rider', 'driver', 'admin'] },
  ];
  const visibleTabs = allTabs.filter((item) => item.roles.includes(portal));
  const safeInitial = visibleTabs.some((t) => t.id === initialTab) ? initialTab : visibleTabs[0].id;
  const [tab, setTab] = useState(safeInitial);
  const [step, setStep] = useState(1);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="printable-area bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg max-w-3xl w-full max-h-[88vh] flex flex-col overflow-hidden text-slate-900 dark:text-slate-100">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4 print:hidden">
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {visibleTabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap inline-flex items-center gap-1.5 transition-colors ${
                  tab === item.id
                    ? 'bg-emerald-600 text-white'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <item.icon className="w-3.5 h-3.5" />
                {item.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-sm">
          {tab === 'onboarding' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-emerald-600">Step {step} of 3 · Port Moresby Quick Start Guide</p>
                  <h2 className="text-xl font-bold mt-0.5">
                    {step === 1
                      ? '1. Sign In with Gmail & Choose Your Vehicle'
                      : step === 2
                      ? '2. Confirm Driver Photo & 4-Digit Start PIN'
                      : '3. Track Live, Pay in PGK & Stay Safe with SOS'}
                  </h2>
                </div>
                <div className="flex gap-1.5">
                  {[1, 2, 3].map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setStep(s)}
                      className={`w-7 h-7 rounded-lg text-xs font-bold ${
                        step === s
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>

              <PortMoresbyMap
                pickup={PORT_MORESBY_PLACES[0]}
                dropoff={PORT_MORESBY_PLACES[1]}
                heightClass="h-52"
              />

              <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                {step === 1 &&
                  'General public riders sign in securely using any Gmail account, pick Instant Dispatch, Scheduled Pickup, or Dedicated Charter Cab (2h, 4h, or 8h), choose from Economy Cab, Standard Taxi, Executive Cab, or Large / Airport Cab, and view an upfront PGK fare before booking.'}
                {step === 2 &&
                  'When a Gold, Silver, or Bronze driver accepts within 30 seconds, the Rider sees the verified driver photo, masked phone, plate number, and a private 4-digit Start PIN that the driver must enter to begin the trip.'}
                {step === 3 &&
                  'Watch the driver move smoothly across Waigani, Boroko, Gordons, and Jacksons Airport. Share a live tracking code with family, trigger Emergency SOS if needed, tip in PGK (K2, K5, K10, or Custom), and pay via Cash, Digicel CellMoni, BSP KunduPei, Card, or JoyRide Wallet.'}
              </p>

              <div className="flex justify-between pt-2">
                <button
                  type="button"
                  disabled={step === 1}
                  onClick={() => setStep((s) => Math.max(1, s - 1))}
                  className="px-4 py-2 text-xs font-semibold rounded-xl bg-slate-100 dark:bg-slate-800 disabled:opacity-40"
                >
                  Previous
                </button>
                {step < 3 ? (
                  <button
                    type="button"
                    onClick={() => setStep((s) => Math.min(3, s + 1))}
                    className="px-5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
                  >
                    Next Step
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={onClose}
                    className="px-5 py-2 text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 rounded-xl"
                  >
                    Start Using JoyRide PNG
                  </button>
                )}
              </div>
            </div>
          )}

          {tab === 'driver-guide' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-bold">JoyRide PNG Driver Operations Guide</h2>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 text-xs font-semibold bg-emerald-600 text-white rounded-lg inline-flex items-center gap-1.5 print:hidden"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print / Save PDF
                </button>
              </div>
              <div className="space-y-3 text-slate-600 dark:text-slate-300 leading-relaxed">
                <p><strong>1. Going Online &amp; Priority Levels:</strong> Ensure your PNG Class 3 MVIL license and vehicle registration are approved. Drivers progress through Bronze, Silver (50+ trips, 4.65★), and Gold (120+ trips, 4.85★) to earn priority Port Moresby airport and Waigani dispatches.</p>
                <p><strong>2. Accepting Requests &amp; Trip PIN:</strong> You have 30 seconds to accept incoming requests (or enable Auto-Accept with a max km filter). Upon arrival at pickup, ask the passenger for their 4-digit Verification PIN and enter it to start the metered trip.</p>
                <p><strong>3. Anti-Spoofing GPS Rules:</strong> Keep live GPS active while online. Location jumps over 5 km in 5 seconds are automatically blocked and flagged for review.</p>
                <p><strong>4. Instant 80% Earnings &amp; Payouts:</strong> You keep 80% of every PGK fare automatically credited to your Driver Wallet upon completion, plus active peak quest bonuses. Request payouts anytime to BSP Bank, KunduPei, or Digicel CellMoni.</p>
                <p><strong>5. Quality &amp; Safety Standards:</strong> Maintain a rating above 3.5★. Never share passenger details outside masked in-app chat/call, and use the Emergency SOS button if you feel unsafe.</p>
              </div>
            </div>
          )}

          {tab === 'admin-guide' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-xl font-bold">JoyRide PNG Port Moresby Operations Hub Guide</h2>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-3 py-1.5 text-xs font-semibold bg-emerald-600 text-white rounded-md inline-flex items-center gap-1.5 print:hidden"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Export PDF Guide
                </button>
              </div>
              <div className="space-y-3 text-slate-600 dark:text-slate-300 leading-relaxed">
                <p><strong>Role-Based Access Control (RBAC):</strong> Choose Operations Manager (full control), Support Ops (driver approvals, tickets, SOS, rider blocks), or Finance Ops (pricing, surge, zones, payouts, refunds, CSV reports). Every action is logged with actor, IP, and timestamp in the SHA-256 Audit Log.</p>
                <p><strong>Dynamic Zone &amp; Surge Pricing:</strong> Adjust base fare, per km, per min, GST (10%), Auto-Surge threshold, and zone multipliers (Waigani, Jacksons Airport, Boroko, Gordons, Ela Beach). Changes take effect instantly across all connected Rider apps.</p>
                <p><strong>Fraud &amp; SOS Operations:</strong> Monitor real-time Emergency SOS pins on the Live Map and inspect flagged fake GPS jumps, duplicate devices, collusion alerts, and low-rating drivers (&lt; 3.5★ over 10 trips).</p>
                <p><strong>Payouts, Refunds &amp; Backups:</strong> Approve or mark Driver payouts as paid, issue full or partial dispute refunds directly to Rider wallets, download CSV ledgers, and verify automated daily backups (7-day retention).</p>
              </div>
            </div>
          )}

          {tab === 'legal' && (
            <div className="space-y-4 text-slate-600 dark:text-slate-300 leading-relaxed">
              <h2 className="text-xl font-bold text-slate-900 dark:text-white">Terms, Privacy Policy &amp; PNG Safety Guidelines</h2>
              <div>
                <h3 className="font-bold text-slate-900 dark:text-white">Terms of Service</h3>
                <p>JoyRide PNG connects verified Port Moresby passengers with licensed independent drivers. All fares are calculated exclusively by the JoyRide server in Papua New Guinea Kina (PGK) including applicable GST.</p>
              </div>
              <div>
                <h3 className="font-bold text-slate-900 dark:text-white">Privacy &amp; Data Protection</h3>
                <p>Sensitive personal fields including PNG phone numbers and MVIL license numbers are encrypted at rest using AES-256-GCM. Rider and driver phone numbers are masked during trips. You may sign out of all devices at any time from your Profile.</p>
              </div>
              <div>
                <h3 className="font-bold text-slate-900 dark:text-white">Port Moresby Safety Guidelines</h3>
                <p>Always verify the driver&apos;s photo and NCD vehicle plate before entering. Never share your 4-digit Start PIN until seated inside the vehicle. Use Share Live Trip for evening travel and press Emergency SOS to alert JoyRide Dispatch and your emergency contact with live GPS coordinates.</p>
              </div>
            </div>
          )}

          {tab === 'store' && (
            <div className="space-y-5">
              <h2 className="text-xl font-bold">App Icons, Splash Screens &amp; Google Play Store Listing</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex items-center gap-4">
                  <div className="w-16 h-16 rounded-2xl bg-emerald-600 text-white flex flex-col items-center justify-center font-display font-extrabold text-xl shrink-0">
                    JR
                    <span className="text-[9px] font-semibold tracking-wider text-emerald-100">PNG</span>
                  </div>
                  <div className="text-xs space-y-1">
                    <p className="font-bold text-slate-900 dark:text-white">JoyRide PNG — Rider App</p>
                    <p className="text-slate-500 dark:text-slate-400">Adaptive Icon 512×512 · Splash #16A34A</p>
                    <p className="text-slate-600 dark:text-slate-300">Fast, safe metered PGK rides across Port Moresby with Cash, CellMoni &amp; BSP.</p>
                  </div>
                </div>
                <div className="border border-slate-200 dark:border-slate-800 rounded-2xl p-4 flex items-center gap-4">
                  <div className="w-16 h-16 rounded-2xl bg-slate-900 text-emerald-400 border border-emerald-500/40 flex flex-col items-center justify-center font-display font-extrabold text-xl shrink-0">
                    JR
                    <span className="text-[9px] font-semibold tracking-wider text-white">DRIVER</span>
                  </div>
                  <div className="text-xs space-y-1">
                    <p className="font-bold text-slate-900 dark:text-white">JoyRide PNG — Driver Partner</p>
                    <p className="text-slate-500 dark:text-slate-400">Adaptive Icon 512×512 · Splash #0F172A</p>
                    <p className="text-slate-600 dark:text-slate-300">Keep 80% of every PGK fare with instant wallet payouts and demand heatmaps.</p>
                  </div>
                </div>
              </div>
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-4 text-xs space-y-2 text-slate-600 dark:text-slate-300">
                <p className="font-bold text-slate-900 dark:text-white">Play Store Description (English &amp; Tok Pisin)</p>
                <p>
                  Move across Port Moresby safely with JoyRide PNG. Book licensed taxis and private cabs — Economy Cab (Toyota Corolla), Standard Taxi (Toyota Mark II), Executive Cab (Crown, Mark X), or Large / Airport Cab (Wish, Noah) — with upfront PGK pricing, 4-digit PIN boarding security, masked phone numbers, live family trip sharing, and 24/7 Emergency SOS dispatch. Pay easily with Cash, Digicel CellMoni, BSP KunduPei, Visa, or JoyRide Wallet. — Raun long Pot Mosbi wantaim sef na isi pe long PGK!
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
