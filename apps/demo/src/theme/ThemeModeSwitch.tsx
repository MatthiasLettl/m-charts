import { Monitor, Moon, Sun } from 'lucide-react';

import { Popover } from '../components/ui/popover.tsx';
import { SegmentedControl, SegmentedControlItem } from '../components/ui/segmented-control.tsx';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getCommonTexts } from '../intl/texts/common.ts';
import { THEME_PREFERENCES, type ThemePreference } from '../state/themeMode.ts';
import { useThemeMode } from './ThemeModeProvider.tsx';

const THEME_OPTION = {
  system: { Icon: Monitor, label: 'System' },
  light: { Icon: Sun, label: 'Light' },
  dark: { Icon: Moon, label: 'Dark' },
} as const satisfies Record<ThemePreference, unknown>;

/** The theme choice behind one icon button, for the page headers. */
export function ThemeModeSwitch() {
  const t = useTexts(getCommonTexts);
  const { themePreference } = useThemeMode();
  const { Icon, label } = THEME_OPTION[themePreference];

  return (
    <Popover
      aria-label={t('Theme: {$name}', { name: t(label) })}
      content={<ThemeModeOptions />}
      data-testid="theme-mode-switch"
      size="icon"
      title={t('Theme: {$name}', { name: t(label) })}
      variant="ghost"
    >
      <Icon aria-hidden="true" />
    </Popover>
  );
}

export function ThemeModeOptions() {
  const t = useTexts(getCommonTexts);
  const { setThemePreference, themePreference } = useThemeMode();

  return (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-xs text-muted-foreground">{t('Theme')}</p>
      <SegmentedControl
        aria-label={t('Theme')}
        className="gap-0.5 p-0.5"
        onValueChange={(value) => setThemePreference(value as ThemePreference)}
        value={themePreference}
      >
        {THEME_PREFERENCES.map((preference) => {
          const { Icon, label } = THEME_OPTION[preference];
          return (
            <SegmentedControlItem
              className="flex-row gap-1.5 px-2 py-1 pr-5 pointer-coarse:py-2 pointer-coarse:[&>span]:top-2.5 font-medium whitespace-nowrap"
              key={preference}
              value={preference}
            >
              <Icon aria-hidden="true" className="size-3.5" />
              {t(label)}
            </SegmentedControlItem>
          );
        })}
      </SegmentedControl>
    </div>
  );
}
