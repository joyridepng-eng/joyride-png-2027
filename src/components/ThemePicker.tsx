import { Check, Palette } from 'lucide-react';
import {
  PORTAL_DEFAULT_THEMES,
  THEME_CATALOG,
  getThemeMeta,
  type PortalRole,
  type ThemeId,
  type ThemePreference,
} from '../lib/theme';

interface ThemePickerProps {
  portal: PortalRole;
  preference: ThemePreference;
  activeTheme: ThemeId;
  onChange: (pref: ThemePreference) => void;
  variant?: 'compact' | 'panel';
}

export function ThemePicker({
  portal,
  preference,
  activeTheme,
  onChange,
  variant = 'panel',
}: ThemePickerProps) {
  const defaultMeta = getThemeMeta(PORTAL_DEFAULT_THEMES[portal]);
  const currentMeta = getThemeMeta(activeTheme);

  if (variant === 'compact') {
    return (
      <div className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
        <Palette className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
        <label htmlFor="joyride-footer-theme" className="text-slate-500 dark:text-slate-400 whitespace-nowrap">
          Theme:
        </label>
        <select
          id="joyride-footer-theme"
          value={preference}
          onChange={(e) => onChange(e.target.value as ThemePreference)}
          className="px-2.5 py-1 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
        >
          <option value="auto">Portal Match ({defaultMeta.label})</option>
          {THEME_CATALOG.map((theme) => (
            <option key={theme.id} value={theme.id}>
              {theme.label}
            </option>
          ))}
        </select>
      </div>
    );
  }

  return (
    <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Palette className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
          <div>
            <p className="text-xs font-bold text-slate-900 dark:text-white">Interface Theme</p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Active: {currentMeta.label}
              {preference === 'auto' ? ' (Matched to portal)' : ''}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onChange('auto')}
          className={`px-2.5 py-1 text-[11px] font-semibold rounded-lg border transition-colors ${
            preference === 'auto'
              ? 'border-emerald-600 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300'
              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
          }`}
        >
          Auto Match ({defaultMeta.label})
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {THEME_CATALOG.map((theme) => {
          const isSelected = preference === theme.id || (preference === 'auto' && activeTheme === theme.id);
          return (
            <button
              key={theme.id}
              type="button"
              onClick={() => onChange(theme.id)}
              className={`p-2.5 rounded-xl border text-left transition-all flex items-start gap-2.5 ${
                isSelected
                  ? 'border-emerald-600 bg-emerald-50/70 dark:bg-emerald-950/30'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700'
              }`}
            >
              <span
                aria-hidden="true"
                className="w-4 h-4 rounded-md mt-0.5 shrink-0 border border-black/10 dark:border-white/20"
                style={{ backgroundColor: theme.swatchHex }}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                    {theme.label}
                  </span>
                  {isSelected && <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />}
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 leading-snug">
                  {theme.portalPairLabel}
                </p>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
