import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { Button } from '../components/ui/button.tsx';
import { cn, FOCUS_OUTLINE } from '../lib/utils.ts';
import { REPOSITORY_URL } from '../state/demoRouteMeta.ts';
import { useDocsUrl } from '../state/useDocsUrl.ts';
import { createThemeAwareTo } from '../state/themeMode.ts';
import { ThemeModeSwitch } from '../theme/ThemeModeSwitch.tsx';
import { useThemeMode } from '../theme/ThemeModeProvider.tsx';
import { BrandLink, BrandMark, GithubMark } from './DemoRouteChrome.tsx';
import { ChartGallery } from './overview/ChartGallery.tsx';
import { ClipTour } from './overview/ClipTour.tsx';
import { InstallCommand } from './overview/CopyButton.tsx';
import { DocsLinks } from './overview/DocsLinks.tsx';
import { AgentStart, CodeStart } from './overview/QuickStart.tsx';
import { TryCards } from './overview/TryCards.tsx';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { LanguageSwitch } from '../intl/LanguageSwitch.tsx';
import { getOverviewTexts } from '../intl/texts/overview.ts';

const NPM_URL = 'https://www.npmjs.com/package/@matthiaslettl/m-charts';
const FOOTER_LINK = cn('rounded-sm px-2 py-1 text-muted-foreground no-underline hover:text-foreground max-sm:py-2.5', FOCUS_OUTLINE);
const WIDTH = 'mx-auto w-full max-w-[77rem] px-4 sm:px-6';

/** Topic, what m-charts does, what stays with the application. */
const ROLES = [
  ['Data', 'Bins, filters and transforms the rows you loaded', 'Where rows come from and which ones to load'],
  [
    'Drawing',
    'Draws your data on WebGPU or WebGL2, leaves out only what nobody could see, and can show the density instead',
    'The color and opacity of each row, and for points also size and shape',
  ],
  [
    'Interaction',
    'Zooms, pans, selects and shows what is under the pointer, with default gestures for mouse and touch',
    'What each gesture does: keep it, change it or handle it yourself',
  ],
  [
    'Selection',
    'Finds matching rows even when they are not drawn individually, can filter linked charts, and sends your code an event',
    'What happens next: update a table, save, start a query',
  ],
  [
    'Interface',
    'Optional axes, highlights, and the positions for your overlays',
    'Selection outlines, tooltips, legends and menus: your app draws them',
  ],
] as const;

export function OverviewPage() {
  const t = useTexts(getOverviewTexts);
  const docsUrl = useDocsUrl()();
  const { search } = useLocation();
  const { themePreference } = useThemeMode();
  const explorerTo = createThemeAwareTo('/explorer', search, themePreference, { preserveKeys: ['renderer'] });
  const labTo = createThemeAwareTo('/lab', search, themePreference, { preserveKeys: ['renderer'] });

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-border bg-background/90 backdrop-blur">
        <div className={cn(WIDTH, 'flex h-14 items-center justify-between')}>
          <BrandLink to={createThemeAwareTo('/', search, themePreference)} />
          <nav aria-label={t('Site')} className="-mr-2 flex items-center gap-0.5">
            <Button asChild className="max-sm:hidden" size="sm" variant="ghost"><Link to={explorerTo}>{t('Explorer')}</Link></Button>
            <Button asChild className="max-sm:hidden" size="sm" variant="ghost"><Link to={labTo}>{t('Lab')}</Link></Button>
            <Button asChild size="sm" variant="ghost">
              <a href={docsUrl} rel="noreferrer" target="_blank">{t('Docs')}</a>
            </Button>
            <Button asChild size="sm" variant="ghost">
              <a aria-label={t('m-charts on GitHub')} href={REPOSITORY_URL} rel="noreferrer" target="_blank">
                <GithubMark />
                <span className="max-sm:hidden">GitHub</span>
              </a>
            </Button>
            <LanguageSwitch />
            <ThemeModeSwitch />
          </nav>
        </div>
      </header>

      <main aria-labelledby="overview-title" className="flex-1 pb-20 lg:pb-32">
        <div className="relative isolate">
          <div aria-hidden="true" className="plot-paper absolute inset-x-0 top-0 -z-10 h-[34rem]" />
          <div className={cn(WIDTH, 'pt-10 pb-10 sm:pt-14 lg:pt-18 lg:pb-12')}>
            <p className="m-0 mb-4 font-mono text-xs leading-relaxed text-muted-foreground sm:mb-5 sm:text-[0.8125rem]">
              {t('Open source (MIT) · WebGPU · WebGL2 · Rust/WASM')}
            </p>
            <h1
              className="m-0 max-w-[50rem] text-[2.125rem] leading-[1.06] font-semibold tracking-[-0.03em] text-balance sm:text-5xl lg:text-[3.5rem] xl:text-6xl"
              id="overview-title"
            >
              {t('Explore millions of rows without giving up control')}
            </h1>
            <div className="mt-5 flex flex-wrap items-end justify-between gap-x-12 gap-y-6 lg:mt-6">
              <p className="m-0 max-w-[44rem] text-base leading-relaxed text-pretty text-muted-foreground sm:text-[1.0625rem]">
                {t('m-charts is a charting library that does the heavy work in the browser: drawing, binning, zooming, selecting and filtering. You style individual rows, assign gestures and decide how your app responds to events. It works with any framework or none.')}
              </p>
              <div className="grid gap-2.5 max-sm:w-full lg:pb-1.5">
                <div className="grid gap-2.5 sm:flex sm:*:flex-1">
                  <Button asChild size="lg">
                    <Link to={explorerTo}>
                      {t('Open the explorer')}
                      <ArrowRight aria-hidden="true" />
                    </Link>
                  </Button>
                  <Button asChild size="lg" variant="outline"><a href="#chart-gallery">{t('Browse charts')}</a></Button>
                </div>
                <InstallCommand className="rounded-md py-0.5 pr-1 pl-3" />
              </div>
            </div>
          </div>
          <div className={WIDTH}><ClipTour explorerTo={explorerTo} labTo={labTo} /></div>
        </div>

        <div className={cn(WIDTH, 'pt-18 lg:pt-28')}>
          <div aria-hidden="true" className="ruler mb-8 lg:mb-12" />
          <ChartGallery />
        </div>

        <div className={cn(WIDTH, 'pt-18 lg:pt-28')}><TryCards explorerTo={explorerTo} labTo={labTo} /></div>

        <Section
          id="role"
          text={t('m-charts does the work that has to stay fast with millions of rows. The decisions that shape your product stay in your code. Default gestures and axes get you started, and you can replace them.')}
          title={t('What m-charts does, and what it leaves to you')}
        >
          {/* Phones show the topic above both columns. The roles keep it a table there. */}
          <table className="w-full table-fixed border-collapse text-left text-[0.9375rem] leading-normal max-sm:block" role="table">
            <thead className="max-sm:sr-only" role="rowgroup">
              <tr className="text-sm text-muted-foreground" role="row">
                <th className="w-32 pb-3 font-medium" role="columnheader" scope="col">{t('Topic')}</th>
                <th className="pr-8 pb-3 font-medium" role="columnheader" scope="col">m-charts</th>
                <th className="pb-3 font-medium" role="columnheader" scope="col">{t('You decide')}</th>
              </tr>
            </thead>
            <tbody className="max-sm:block" role="rowgroup">
              {ROLES.map(([topic, library, app]) => (
                <tr className="border-t border-border max-sm:block max-sm:py-5 max-sm:first:border-t-0 max-sm:first:pt-0" key={topic} role="row">
                  <th className="py-4 pr-4 align-top font-semibold max-sm:mb-2 max-sm:block max-sm:p-0 max-sm:text-base" role="rowheader" scope="row">{t(topic)}</th>
                  {([['m-charts', library], [t('You decide'), app]] as const).map(([side, answer]) => (
                    <td className="py-4 pr-8 align-top text-pretty last:pr-0 max-sm:grid max-sm:grid-cols-[6rem_1fr] max-sm:p-0 max-sm:not-first:mt-1.5" key={side} role="cell">
                      <span aria-hidden="true" className="text-sm leading-[1.6] text-muted-foreground sm:hidden">{side}</span>
                      <span>{t(answer)}</span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <section aria-labelledby="start-title" className={cn(WIDTH, 'pt-18 lg:pt-28')}>
          <div aria-hidden="true" className="ruler mb-8 lg:mb-12" />
          {/* Two ways next to each other. The card grows, so that both columns end together. */}
          <div className="grid gap-x-12 gap-y-10 lg:grid-cols-12">
            <div className="flex min-w-0 flex-col lg:col-span-6 xl:col-span-5">
              <SectionIntro
                id="start-title"
                text={t('m-charts gives you fast building blocks, not a ready-made dashboard. Let your coding agent build the rest, or start from the example.')}
                title={t('Start with your own rows')}
              />
              <AgentStart />
            </div>
            <div className="min-w-0 lg:col-span-6 xl:col-span-7"><CodeStart /></div>
          </div>
          <DocsLinks />
        </section>
      </main>

      <footer className="border-t border-border">
        <div className={cn(WIDTH, 'flex items-center justify-between gap-x-8 gap-y-4 py-8 text-sm text-muted-foreground max-sm:flex-col max-sm:items-stretch max-sm:pt-6 max-sm:pb-[calc(1.5rem+env(safe-area-inset-bottom))]')}>
          <div className="flex items-center gap-3 max-sm:justify-between">
            <span className="flex items-center gap-2 text-[0.9375rem] font-semibold tracking-tight text-foreground"><BrandMark />m-charts</span>
            <span>{t('MIT license')}</span>
          </div>
          {/* On phones the links reach from edge to edge, like the row above. */}
          <nav aria-label={t('More')} className="-mx-2 flex max-sm:justify-between">
            {/* Phones have no room for them in the header. */}
            {([[t('Explorer'), explorerTo], [t('Lab'), labTo]] as const).map(([label, to]) => (
              <Link className={FOOTER_LINK} key={label} to={to}>{label}</Link>
            ))}
            {([[t('Docs'), docsUrl], ['npm', NPM_URL], ['GitHub', REPOSITORY_URL]] as const).map(([label, url]) => (
              <a className={FOOTER_LINK} href={url} key={label} rel="noreferrer" target="_blank">
                {label}
              </a>
            ))}
          </nav>
        </div>
      </footer>
    </div>
  );
}

/** What it is about on the left, the details on the right. */
function Section({ children, id, text, title }: { children: ReactNode; id: string; text: string; title: string }) {
  return (
    <section aria-labelledby={`${id}-title`} className={cn(WIDTH, 'pt-18 lg:pt-28')}>
      <div aria-hidden="true" className="ruler mb-8 lg:mb-12" />
      <div className="grid gap-x-12 gap-y-8 lg:grid-cols-12">
        <div className="lg:col-span-4">
          <SectionIntro id={`${id}-title`} text={text} title={title} />
        </div>
        <div className="min-w-0 lg:col-span-8">{children}</div>
      </div>
    </section>
  );
}

function SectionIntro({ id, text, title }: { id: string; text: string; title: string }) {
  return (
    <>
      <h2 className="m-0 text-[1.75rem] leading-[1.15] font-semibold tracking-[-0.02em] text-balance sm:text-4xl lg:text-[2.125rem]" id={id}>{title}</h2>
      <p className="m-0 mt-4 max-w-[34rem] text-base leading-relaxed text-pretty text-muted-foreground">{text}</p>
    </>
  );
}
