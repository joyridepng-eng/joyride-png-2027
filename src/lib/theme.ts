export type PortalRole = 'rider' | 'driver' | 'admin';

export type ThemeId =
  | 'pacific-emerald'
  | 'harbour-teal'
  | 'executive-cobalt'
  | 'highland-gold';

export type ThemePreference = 'auto' | ThemeId;

export interface ThemeMeta {
  id: ThemeId;
  label: string;
  description: string;
  portalPairLabel: string;
  swatchHex: string;
  darkSwatchHex: string;
}

export const PORTAL_DEFAULT_THEMES: Record<PortalRole, ThemeId> = {
  rider: 'pacific-emerald',
  driver: 'pacific-emerald',
  admin: 'pacific-emerald',
};

export const THEME_CATALOG: ThemeMeta[] = [
  {
    id: 'pacific-emerald',
    label: 'Pacific Emerald',
    description: 'Crisp mobility green paired with cool alabaster and deep pine surfaces.',
    portalPairLabel: 'Rider default',
    swatchHex: '#059669',
    darkSwatchHex: '#34d399',
  },
  {
    id: 'harbour-teal',
    label: 'Harbour Teal',
    description: 'Focused maritime teal paired with mineral slate for on-road dispatch clarity.',
    portalPairLabel: 'Driver default',
    swatchHex: '#0d9488',
    darkSwatchHex: '#2dd4bf',
  },
  {
    id: 'executive-cobalt',
    label: 'Executive Cobalt',
    description: 'Precision corporate cobalt and architectural slate for command operations.',
    portalPairLabel: 'Admin default',
    swatchHex: '#2563eb',
    darkSwatchHex: '#60a5fa',
  },
  {
    id: 'highland-gold',
    label: 'Highland Gold',
    description: 'Warm mineral stone and deep bronze gold inspired by PNG heritage.',
    portalPairLabel: 'Executive heritage',
    swatchHex: '#b45309',
    darkSwatchHex: '#fbbf24',
  },
];

const THEME_STORAGE_KEY = 'joyride_theme_pref_v1';
const DARK_MODE_STORAGE_KEY = 'joyride_dark_mode_v1';

export function isValidThemeId(value: string | null | undefined): value is ThemeId {
  return (
    value === 'pacific-emerald' ||
    value === 'harbour-teal' ||
    value === 'executive-cobalt' ||
    value === 'highland-gold'
  );
}

export function loadThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'auto';
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'auto' || isValidThemeId(raw)) {
      return raw;
    }
  } catch {
    // ignore storage restriction
  }
  return 'auto';
}

export function saveThemePreference(pref: ThemePreference): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // ignore storage restriction
  }
}

export function loadDarkModePreference(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const raw = window.localStorage.getItem(DARK_MODE_STORAGE_KEY);
    if (raw === '1' || raw === 'true') return true;
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // ignore storage restriction
  }
  return false;
}

export function saveDarkModePreference(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DARK_MODE_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage restriction
  }
}

export function resolveActiveTheme(preference: ThemePreference, portal: PortalRole): ThemeId {
  if (preference !== 'auto') return preference;
  return PORTAL_DEFAULT_THEMES[portal];
}

export function getThemeMeta(themeId: ThemeId): ThemeMeta {
  return THEME_CATALOG.find((t) => t.id === themeId) || THEME_CATALOG[0];
}
