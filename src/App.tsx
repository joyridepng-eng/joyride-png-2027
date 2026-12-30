import { useEffect, useState } from 'react';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  Bell,
  Menu,
  Moon,
  Smartphone,
  Sun,
  WifiOff,
  X,
} from 'lucide-react';
import { AdminApp } from './apps/AdminApp';
import { DriverApp } from './apps/DriverApp';
import { RiderApp } from './apps/RiderApp';
import { GuidesAndLegalModal } from './components/GuidesAndLegalModal';
import { LiveDispatchRadar } from './components/LiveDispatchRadar';
import { ThemePicker } from './components/ThemePicker';
import { createJoyRideSocket } from './lib/api';
import { subscribeFirebaseAuth } from './lib/firebase';
import { t, type AppLang } from './lib/i18n';
import {
  loadDarkModePreference,
  loadThemePreference,
  resolveActiveTheme,
  saveDarkModePreference,
  saveThemePreference,
  type PortalRole,
  type ThemePreference,
} from './lib/theme';
import type { PushNotificationRecord } from './shared/types';

interface ToastMessage {
  id: string;
  kind: 'sms' | 'push';
  title: string;
  body: string;
  code?: string;
}

/**
 * Strictly isolate the 3 JoyRide PNG platforms by dedicated route/portal:
 * - `/rider`  or `/?portal=rider`  -> JoyRide Rider App (General Public Â· Instant Guest Booking)
 * - `/driver` or `/?portal=driver` -> JoyRide Driver Partner App (Licensed Taxi & Cab Drivers only)
 * - `/admin`  or `/?portal=admin`  -> JoyRide Admin Console (Authorized Administrators only; active default view)
 * No public portal switcher or cross-portal links are ever shown.
 */
function resolvePortal(): PortalRole {
  if (typeof window === 'undefined') return 'admin';
  const params = new URLSearchParams(window.location.search);
  const queryPortal = params.get('portal')?.toLowerCase();
  const firstSegment = (window.location.pathname ?? '').toLowerCase().replace(/^\/+|\/+$/g, '').split('/')[0];
  const candidate = queryPortal || firstSegment;
  if (!candidate) {
    const appRole = import.meta.env.VITE_APP_ROLE;
    return appRole === 'rider' || appRole === 'driver' ? appRole : 'admin';
  }
  if (candidate === 'rider') return 'rider';
  if (candidate === 'driver') return 'driver';
  return 'admin';
}

function isDispatchRadarRoute(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const queryPortal = params.get('portal')?.toLowerCase();
  const firstSegment = (window.location.pathname ?? '').toLowerCase().replace(/^\/+|\/+$/g, '').split('/')[0];
  const candidate = queryPortal || firstSegment;
  return candidate === 'dispatch' || candidate === 'radar';
}

export default function App() {
  const [portal] = useState<PortalRole>(resolvePortal);
  const [showRadarPage, setShowRadarPage] = useState<boolean>(isDispatchRadarRoute);
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);

  const [darkMode, setDarkMode] = useState<boolean>(loadDarkModePreference);
  const [themePref, setThemePref] = useState<ThemePreference>(loadThemePreference);
  const [lang, setLang] = useState<AppLang>('en');
  const [isOffline, setIsOffline] = useState(() => (typeof navigator !== 'undefined' ? !navigator.onLine : false));
  const [guidesTab, setGuidesTab] = useState<'onboarding' | 'driver-guide' | 'admin-guide' | 'legal' | 'store' | null>(
    null
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const activeTheme = resolveActiveTheme(themePref, portal);

  const handleThemePrefChange = (pref: ThemePreference) => {
    setThemePref(pref);
    saveThemePreference(pref);
  };

  useEffect(() => {
    return subscribeFirebaseAuth(setFirebaseUser);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
    saveDarkModePreference(darkMode);
  }, [darkMode]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', activeTheme);
  }, [activeTheme]);

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Guest socket for SMS OTP previews ONLY on Driver & Admin portals (never expose Driver/Admin OTPs to Rider!)
  useEffect(() => {
    if (portal === 'rider') return;
    const socket = createJoyRideSocket('guest', `sms_otp_${portal}`);

    socket.on(
      'sms:preview',
      (payload: { to: string; carrier_label?: string; message: string; code_hint: string }) => {
        const isAdminMfa = (payload.carrier_label || '').includes('Admin MFA');
        if (portal === 'driver' && isAdminMfa) return;
        const id = `sms_${Date.now()}`;
        setToasts((prev) => [
          {
            id,
            kind: 'sms',
            title: `${payload.carrier_label || 'PNG SMS'} Â· ${payload.to}`,
            body: payload.message,
            code: payload.code_hint,
          },
          ...prev.slice(0, 2),
        ]);
      }
    );

    socket.on('notification:push', (payload: { notification?: PushNotificationRecord }) => {
      if (!payload.notification) return;
      const id = `push_${Date.now()}`;
      setToasts((prev) => [
        {
          id,
          kind: 'push',
          title: payload.notification!.title,
          body: payload.notification!.body,
        },
        ...prev.slice(0, 2),
      ]);
    });

    return () => {
      socket.disconnect();
    };
  }, [portal]);


  // Full-screen Flightradar24-style Mapbox GL JS live dispatch radar (/dispatch or /?portal=dispatch)
  if (showRadarPage) {
    return (
      <LiveDispatchRadar
        backLabel="Admin Console"
        onBack={() => {
          if (typeof window !== 'undefined') {
            window.history.pushState({}, '', '/admin');
          }
          setShowRadarPage(false);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[var(--joyride-canvas)] text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Clean Single-Row Responsive Top Bar */}
      <header
        style={{ backgroundColor: 'var(--joyride-header-bg)', borderColor: 'var(--joyride-border)' }}
        className="sticky top-0 z-30 backdrop-blur-md border-b print:hidden"
      >
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4 sm:gap-8">
          {/* Zone 1: Single-element Brand Wordmark */}
          <span className="font-display text-lg font-extrabold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
            JoyRide <span className="text-emerald-600 dark:text-emerald-400">PNG</span>
          </span>

          {/* Zone 2: Desktop Single-Line Navigation Links */}
          <nav className="hidden md:flex items-center gap-6">
            <button
              type="button"
              onClick={() =>
                setGuidesTab(portal === 'driver' ? 'driver-guide' : portal === 'admin' ? 'admin-guide' : 'onboarding')
              }
              className="min-h-[40px] px-1 text-sm font-medium whitespace-nowrap shrink-0 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:underline underline-offset-4"
            >
              {portal === 'driver' ? 'Driver Guide' : portal === 'admin' ? 'Operations Guide' : 'How It Works'}
            </button>
            <button
              type="button"
              onClick={() => setGuidesTab('legal')}
              className="min-h-[40px] px-1 text-sm font-medium whitespace-nowrap shrink-0 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:underline underline-offset-4"
            >
              Safety &amp; Terms
            </button>
            <button
              type="button"
              onClick={() => setLang((l) => (l === 'en' ? 'tpi' : 'en'))}
              className="min-h-[40px] px-1 text-sm font-medium whitespace-nowrap shrink-0 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:underline underline-offset-4"
            >
              {lang === 'en' ? 'Tok Pisin' : 'English'}
            </button>
          </nav>

          {/* Zone 3: Theme Toggle + Mobile Menu Trigger */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="min-h-[44px] px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-xl inline-flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              {darkMode ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-600" />}
              <span className="hidden sm:inline">{darkMode ? 'Light Mode' : 'Dark Mode'}</span>
            </button>

            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-expanded={mobileMenuOpen}
              aria-label="Open menu"
              className="md:hidden min-h-[44px] min-w-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 inline-flex items-center justify-center"
            >
              {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            </button>
          </div>
        </div>

        {/* Neat Collapsible Menu on Small Viewports */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-950 px-4 py-3 space-y-1.5 shadow-lg">
            <button
              type="button"
              onClick={() => {
                setGuidesTab(portal === 'driver' ? 'driver-guide' : portal === 'admin' ? 'admin-guide' : 'onboarding');
                setMobileMenuOpen(false);
              }}
              className="w-full min-h-[44px] px-3 text-left text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl flex items-center justify-between"
            >
              <span>{portal === 'driver' ? 'Driver Guide' : portal === 'admin' ? 'Operations Guide' : 'How It Works'}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setGuidesTab('legal');
                setMobileMenuOpen(false);
              }}
              className="w-full min-h-[44px] px-3 text-left text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl flex items-center justify-between"
            >
              <span>Safety &amp; Terms</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setLang((l) => (l === 'en' ? 'tpi' : 'en'));
                setMobileMenuOpen(false);
              }}
              className="w-full min-h-[44px] px-3 text-left text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl flex items-center justify-between"
            >
              <span>Language</span>
              <span className="text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                {lang === 'en' ? 'Switch to Tok Pisin' : 'Switch to English'}
              </span>
            </button>
          </div>
        )}
      </header>

      {/* Offline Banner */}
      {isOffline && (
        <div className="bg-amber-500 text-slate-950 px-4 py-2 text-xs font-semibold flex items-center justify-center gap-2 print:hidden">
          <WifiOff className="w-4 h-4 shrink-0" />
          <span>{t(lang, 'offlineBanner')}</span>
        </div>
      )}

      {/* Floating SMS OTP & Push Broadcast Toast Stack (Driver & Admin portals only) */}
      {toasts.length > 0 && portal !== 'rider' && (
        <div className="fixed top-20 right-4 z-50 space-y-2 max-w-xs w-full print:hidden">
          {toasts.map((toast) => (
            <div
              key={toast.id}
              className="p-4 rounded-2xl bg-slate-900 text-white border border-emerald-500/40 shadow-xl text-xs space-y-2"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="font-semibold text-emerald-400 inline-flex items-center gap-1.5">
                  {toast.kind === 'sms' ? <Smartphone className="w-3.5 h-3.5" /> : <Bell className="w-3.5 h-3.5" />}
                  {toast.title}
                </span>
                <button
                  type="button"
                  onClick={() => setToasts((prev) => prev.filter((item) => item.id !== toast.id))}
                  className="text-slate-400 hover:text-white p-0.5"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <p className="text-slate-200 leading-relaxed">{toast.body}</p>
              {toast.code && (
                <button
                  type="button"
                  onClick={() => navigator.clipboard?.writeText(toast.code!).catch(() => {})}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600/20 border border-emerald-500/40 font-mono font-semibold text-emerald-300"
                >
                  Copy OTP: {toast.code}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Main Viewport â€” Responsive Full-Presence Platform Canvas */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {portal === 'rider' && (
          <div className="max-w-6xl mx-auto">
            <RiderApp
              lang={lang}
              isOffline={isOffline}
              themePreference={themePref}
              activeTheme={activeTheme}
              onThemePreferenceChange={handleThemePrefChange}
            />
          </div>
        )}

        {portal === 'driver' && (
          <div className="max-w-6xl mx-auto">
            <DriverApp
              lang={lang}
              themePreference={themePref}
              activeTheme={activeTheme}
              onThemePreferenceChange={handleThemePrefChange}
            />
          </div>
        )}

        {portal === 'admin' && (
          <AdminApp
            firebaseUser={firebaseUser}
            lang={lang}
            isOffline={isOffline}
            themePreference={themePref}
            activeTheme={activeTheme}
            onThemePreferenceChange={handleThemePrefChange}
          />
        )}
      </main>

      {/* Quiet Editorial Footer */}
      <footer
        style={{ backgroundColor: 'var(--joyride-surface)', borderColor: 'var(--joyride-border)' }}
        className="border-t mt-auto print:hidden"
      >
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span>JoyRide PNG Â· Port Moresby, Papua New Guinea Â· PGK</span>
          <div className="flex flex-wrap items-center gap-4">
            <ThemePicker
              portal={portal}
              preference={themePref}
              activeTheme={activeTheme}
              onChange={handleThemePrefChange}
              variant="compact"
            />
            <button
              type="button"
              onClick={() => setGuidesTab('legal')}
              className="font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white"
            >
              Privacy &amp; Safety
            </button>
          </div>
        </div>
      </footer>

      {guidesTab && (
        <GuidesAndLegalModal initialTab={guidesTab} portal={portal} onClose={() => setGuidesTab(null)} />
      )}
    </div>
  );
}
