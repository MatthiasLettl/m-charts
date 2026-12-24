import { Link, useLocation } from 'react-router-dom';

import { Button } from '../components/ui/button.tsx';
import { createThemeAwareTo } from '../state/themeMode.ts';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { BrandLink } from './DemoRouteChrome.tsx';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getCommonTexts } from '../intl/texts/common.ts';

export function NotFoundPage() {
  const t = useTexts(getCommonTexts);
  const { search } = useLocation();
  const { themePreference } = useThemeMode();
  const overviewTo = createThemeAwareTo('/', search, themePreference);
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background px-4 text-center text-foreground">
      <BrandLink to={overviewTo} />
      <h1 className="m-0 text-3xl font-bold tracking-tight">{t('Page not found')}</h1>
      <p className="m-0 text-base text-muted-foreground">{t('There is no page at this address.')}</p>
      <Button asChild size="lg">
        <Link to={overviewTo}>{t('Go to the overview')}</Link>
      </Button>
    </main>
  );
}
