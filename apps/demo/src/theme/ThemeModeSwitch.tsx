import { Moon, Sun } from 'lucide-react';

import { Button } from '../components/ui/button.tsx';
import { useThemeMode } from './ThemeModeProvider.tsx';

export function ThemeModeSwitch() {
  const { setThemeMode, themeMode } = useThemeMode();
  const nextMode = themeMode === 'dark' ? 'light' : 'dark';

  return (
    <Button
      aria-label={`Switch to ${nextMode} mode`}
      aria-pressed={themeMode === 'dark'}
      className="theme-mode-switch"
      data-testid="theme-mode-switch"
      onClick={() => setThemeMode(nextMode)}
      size="icon"
      title={`Switch to ${nextMode} mode`}
      type="button"
      variant="ghost"
    >
      {themeMode === 'dark' ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
    </Button>
  );
}
