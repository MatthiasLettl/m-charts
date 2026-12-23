import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router-dom';

import {
  parseThemePreference,
  writeThemePreference,
  type ThemeMode,
  type ThemePreference,
} from '../state/themeMode.ts';

interface ThemeModeContextValue {
  setThemePreference: (preference: ThemePreference) => void;
  /** What the page shows: the preference, or the device's mode for `system`. */
  themeMode: ThemeMode;
  themePreference: ThemePreference;
}

const deviceDarkMode = window.matchMedia('(prefers-color-scheme: dark)');

function subscribeToDevice(onChange: () => void) {
  deviceDarkMode.addEventListener('change', onChange);
  return () => deviceDarkMode.removeEventListener('change', onChange);
}

const getDeviceThemeMode = (): ThemeMode => (deviceDarkMode.matches ? 'dark' : 'light');

const ThemeModeContext = createContext<ThemeModeContextValue | null>(null);

export function ThemeModeProvider({ children }: { children: ReactNode }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const themePreference = parseThemePreference(searchParams);
  const deviceThemeMode = useSyncExternalStore(subscribeToDevice, getDeviceThemeMode);
  const themeMode = themePreference === 'system' ? deviceThemeMode : themePreference;

  useEffect(() => {
    document.documentElement.dataset.theme = themeMode;
    document.documentElement.style.colorScheme = themeMode;
    document.querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', themeMode === 'dark' ? '#09090b' : '#fafafa');
  }, [themeMode]);

  const value = useMemo<ThemeModeContextValue>(
    () => ({
      setThemePreference: (preference) => {
        // Routes write some state straight to history, so start from the live URL.
        const params = new URLSearchParams(window.location.search);
        setSearchParams(writeThemePreference(params, preference), { replace: true });
      },
      themeMode,
      themePreference,
    }),
    [setSearchParams, themeMode, themePreference],
  );

  return (
    <ThemeModeContext.Provider value={value}>{children}</ThemeModeContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useThemeMode(): ThemeModeContextValue {
  const value = useContext(ThemeModeContext);

  if (value === null) {
    throw new Error('useThemeMode must be used within ThemeModeProvider.');
  }

  return value;
}
