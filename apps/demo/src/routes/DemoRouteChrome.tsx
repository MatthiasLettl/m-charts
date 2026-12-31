import { BookOpen, Cpu, LayoutGrid } from 'lucide-react';
import { Link } from 'react-router-dom';
import { LiveNumbersBar, LiveNumbersSwitch } from '../components/LiveNumbers.tsx';
import { Button } from '../components/ui/button.tsx';
import { SegmentedControl, SegmentedControlItem } from '../components/ui/segmented-control.tsx';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { LanguageSwitch } from '../intl/LanguageSwitch.tsx';
import { getCommonTexts } from '../intl/texts/common.ts';
import { cn, FOCUS_OUTLINE } from '../lib/utils.ts';
import { REPOSITORY_URL } from '../state/demoRouteMeta.ts';
import { useDocsUrl } from '../state/useDocsUrl.ts';
import { shortenGpuName, type DemoGpu } from '../state/demoGpu.ts';
import {
  DEMO_RENDERERS,
  useDemoRenderer,
  type DemoRenderer,
  type ResolvedDemoRenderer,
} from '../state/demoRenderer.ts';
import { useWebgpuSupport } from '../state/webgpuSupport.ts';
import { ThemeModeSwitch } from '../theme/ThemeModeSwitch.tsx';

interface DemoTopBarProps {
  /** GPU of the mounted plot, or null while it starts. */
  gpu: DemoGpu | null;
  overviewTo: string;
  /** Renderer the mounted plot uses, or null while it starts. A table has no choice, since it always draws on a 2D canvas. */
  renderer: ResolvedDemoRenderer | 'canvas2d' | null;
  /** For the live numbers. Null while the rows are on their way. */
  rows: number | null;
  title: string;
  variant?: string;
}

interface InteractionCheatSheetProps {
  groups: readonly {
    items: readonly {
      action: string;
      keys: readonly string[];
    }[];
    label: string;
  }[];
  tryItems?: readonly {
    detail: string;
    label: string;
  }[];
}

export function DemoTopBar({ gpu, overviewTo, renderer, rows, title, variant }: DemoTopBarProps) {
  const t = useTexts(getCommonTexts);
  const docsUrl = useDocsUrl()();
  return (
    <header className="app-topbar sticky top-0 z-30 min-w-0 border-b border-border bg-card">
      <div className="flex h-14 min-w-0 items-center justify-between gap-3 px-[clamp(0.6rem,1.2vw,1rem)]">
        <div className="flex min-w-0 items-center gap-2">
          <BrandLink compact to={overviewTo} />
          <span aria-hidden="true" className="text-xl font-light text-muted-foreground/50 max-[700px]:hidden">
            /
          </span>
          <h1
            className={cn(
              'app-topbar-title m-0 min-w-0 truncate min-[521px]:shrink-0 max-[520px]:text-[0.8125rem] text-[0.9375rem] font-semibold tracking-tight text-foreground',
              // The switch needs the room on a phone.
              renderer !== 'canvas2d' && 'max-[430px]:sr-only',
            )}
          >
            <span className="max-[520px]:hidden">{title}</span>
            {/* Narrow bars drop the "m-" prefix so the chart name fits next to the switch. */}
            <span className="hidden max-[520px]:inline">{title.replace(/^m-/, '')}</span>
          </h1>
          {renderer === 'canvas2d' ? (
            <span
              className="shrink-0 rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium text-foreground/75"
              title={t('The table needs neither WebGPU nor WebGL2')}
            >
              Canvas 2D
            </span>
          ) : <RendererSwitch resolved={renderer} />}
          <GpuBadge info={gpu} />
          {variant === undefined ? null : (
            <>
              <span aria-hidden="true" className="mx-1 h-5 w-px bg-border max-[860px]:hidden" />
              <span className="app-topbar-variant truncate text-[0.8125rem] text-muted-foreground max-[860px]:hidden">
                {variant}
              </span>
            </>
          )}
        </div>
        <nav aria-label={t('Plot navigation')} className="flex shrink-0 items-center gap-1">
          {/* Below 520 px the brand logo links to the overview, freeing room for the chart title. */}
          <Button asChild className="max-[520px]:hidden" size="sm" variant="ghost">
            <Link to={overviewTo}>
              <LayoutGrid aria-hidden="true" />
              <span className="max-[860px]:sr-only">{t('Overview')}</span>
            </Link>
          </Button>
          <Button asChild className="max-[620px]:hidden" size="sm" variant="ghost">
            <a href={docsUrl} rel="noreferrer" target="_blank" title={t('Docs')}>
              <BookOpen aria-hidden="true" />
              <span className="max-[1100px]:sr-only">{t('Docs')}</span>
            </a>
          </Button>
          <Button asChild className="max-[520px]:hidden" size="icon" variant="ghost">
            <a
              aria-label={t('m-charts on GitHub')}
              href={REPOSITORY_URL}
              rel="noreferrer"
              target="_blank"
              title={t('m-charts on GitHub')}
            >
              <GithubMark />
            </a>
          </Button>
          <LiveNumbersSwitch />
          <LanguageSwitch />
          <ThemeModeSwitch />
        </nav>
      </div>
      <LiveNumbersBar renderer={renderer} rows={rows} />
      {gpu?.software === true ? (
        <p className="m-0 flex items-center gap-1.5 bg-amber-500/15 px-[clamp(0.6rem,1.2vw,1rem)] py-1 text-xs text-amber-800 min-[960px]:hidden dark:text-amber-200">
          <Cpu aria-hidden="true" className="size-3.5 shrink-0" />
          {t('Software rendering, slower than with a GPU')}
        </p>
      ) : null}
    </header>
  );
}

/** Names the GPU where there is room. Narrow screens get the warning about software below the bar. */
function GpuBadge({ info }: { info: DemoGpu | null }) {
  const t = useTexts(getCommonTexts);
  if (info?.software === undefined) return null;
  const name = shortenGpuName(info.gpu);
  if (info.software) {
    return (
      <span
        className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-amber-500/40 max-[960px]:hidden bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-800 dark:text-amber-200"
        data-software="true"
        data-testid="gpu-badge"
        title={name === null ? t('This browser draws on the CPU. Charts are slower than with a GPU.')
          : t('This browser draws on the CPU ({$name}). Charts are slower than with a GPU.', { name })}
      >
        <Cpu aria-hidden="true" className="size-3.5" />
        {t('Software rendering')}
      </span>
    );
  }
  if (name === null) return null;
  return (
    <span
      className="min-w-0 truncate text-xs text-muted-foreground max-[1000px]:hidden"
      data-software="false"
      data-testid="gpu-badge"
      title={`GPU: ${info.gpu}`}
    >
      GPU: {name}
    </span>
  );
}

const RENDERER_LABEL: Readonly<Record<DemoRenderer, string>> = {
  auto: 'Auto',
  webgl2: 'WebGL2',
  webgpu: 'WebGPU',
};

/** Picks the renderer through the `renderer` URL parameter. The plot keeps its data. */
export function RendererSwitch({ className, resolved }: { className?: string; resolved: ResolvedDemoRenderer | null }) {
  const t = useTexts(getCommonTexts);
  const [renderer, setRenderer] = useDemoRenderer();
  const webgpuSupport = useWebgpuSupport();
  const autoDetail = resolved === null ? t('starting') : t('using {$name}', { name: RENDERER_LABEL[resolved] });
  return (
    <SegmentedControl
      aria-label={t('Renderer')}
      className={cn('shrink-0 gap-0.5 p-0.5', className)}
      data-resolved-renderer={resolved ?? undefined}
      data-testid="renderer-switch"
      onValueChange={(value) => {
        if (DEMO_RENDERERS.includes(value as DemoRenderer)) setRenderer(value as DemoRenderer);
      }}
      value={renderer}
    >
      {DEMO_RENDERERS.map((value) => {
        const unavailable = value === 'webgpu' && webgpuSupport === 'unavailable';
        return (
          <SegmentedControlItem
            aria-label={value === 'auto' ? t('Auto, {$detail}', { detail: autoDetail }) : RENDERER_LABEL[value]}
            // Narrow screens drop the check mark; the raised border still marks the choice.
            className="flex-row gap-1.5 px-2 py-1 pr-5 font-medium whitespace-nowrap max-[520px]:px-2 max-[520px]:[&>span[data-state]]:hidden max-[380px]:px-1.5 max-[380px]:text-[0.6875rem]"
            disabled={unavailable && renderer !== 'webgpu'}
            key={value}
            title={unavailable ? t('WebGPU is not available in this browser') : value === 'auto' ? t('Auto: {$detail}', { detail: autoDetail }) : undefined}
            value={value}
          >
            {value === 'auto' && renderer === 'auto' && resolved !== null ? (
              <span
                aria-hidden="true"
                className={cn('size-1.5 rounded-full', resolved === 'webgpu' ? 'bg-brand' : 'bg-sky-500')}
                data-testid="renderer-switch-resolved"
                data-renderer={resolved}
              />
            ) : null}
            {RENDERER_LABEL[value]}
          </SegmentedControlItem>
        );
      })}
    </SegmentedControl>
  );
}

export function RendererBadge({
  className,
  renderer,
}: {
  className?: string;
  renderer: 'webgl2' | 'webgpu';
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border bg-muted px-2 py-0.5 font-mono text-[0.6875rem] font-medium text-foreground/75',
        className,
      )}
      data-renderer={renderer}
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-1.5 rounded-full',
          renderer === 'webgpu' ? 'bg-brand' : 'bg-sky-500',
        )}
      />
      {renderer === 'webgpu' ? 'WebGPU' : 'WebGL2'}
    </span>
  );
}

/** The m-charts logo link. `compact` hides the word mark on narrow screens. */
export function BrandLink({ compact = false, to }: { compact?: boolean; to: string }) {
  const t = useTexts(getCommonTexts);
  return (
    <Link
      aria-label={t('m-charts home')}
      className={cn(
        'inline-flex shrink-0 items-center gap-2 rounded-md text-[0.9375rem] font-semibold tracking-tight text-foreground no-underline',
        FOCUS_OUTLINE,
      )}
      to={to}
    >
      <BrandMark />
      <span className={cn(compact && 'max-[700px]:hidden')}>m-charts</span>
    </Link>
  );
}

/** The logo in the drawing for 24 to 32 pixels. `docs/logo` has all of them. */
export function BrandMark() {
  return (
    <span
      aria-hidden="true"
      className="inline-grid size-7 shrink-0 place-items-center rounded-[22%] bg-primary text-primary-foreground shadow-xs"
    >
      <svg className="size-full" fill="currentColor" focusable="false" viewBox="0 0 24 24">
        <circle cx="6.5" cy="6.5" r="4.5" /><circle cx="6.5" cy="17.5" r="4.5" /><circle cx="17.5" cy="17.5" r="4.5" />
        <circle cx="15" cy="4" r="2" /><circle cx="15" cy="9" r="2" /><circle cx="20" cy="9" r="2" /><circle cx="20" cy="4" r="1.1" />
      </svg>
    </span>
  );
}

export function GithubMark() {
  return (
    <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 24 24">
      <path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

export function InteractionCheatSheet({ groups, tryItems }: InteractionCheatSheetProps) {
  const t = useTexts(getCommonTexts);
  return (
    <section className="control-section interaction-cheat-sheet interaction-guide">
      <h2>{t('How to interact')}</h2>
      {tryItems === undefined || tryItems.length === 0 ? null : (
        <ol className="try-this-list interaction-guide-list">
          {tryItems.map((item) => (
            <li key={item.label}>
              <strong>{item.label}</strong>
              <span>{item.detail}</span>
            </li>
          ))}
        </ol>
      )}
      <details className="control-disclosure shortcut-help">
        <summary>{t('Advanced gestures')}</summary>
        <div className="control-disclosure-body">
          <div className="interaction-cheat-sheet-grid">
            {groups.map((group) => (
              <div className="interaction-cheat-sheet-group" key={group.label}>
                <strong>{group.label}</strong>
                <dl className="interaction-shortcut-list">
                  {group.items.map((item) => (
                    <div key={`${group.label}-${item.keys.join('-')}-${item.action}`}>
                      <dt>
                        {item.keys.map((key) => (
                          <kbd key={key}>{key}</kbd>
                        ))}
                      </dt>
                      <dd>{item.action}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </div>
      </details>
    </section>
  );
}
