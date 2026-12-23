import { ChevronDown, Menu } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';

import { Button } from '../../components/ui/button.tsx';
import { Popover } from '../../components/ui/popover.tsx';
import { cn } from '../../lib/utils.ts';
import { shortenGpuName, type DemoGpu } from '../../state/demoGpu.ts';
import { DOCS_URL, REPOSITORY_URL } from '../../state/demoRouteMeta.ts';
import type { ResolvedDemoRenderer } from '../../state/demoRenderer.ts';
import { ThemeModeOptions, ThemeModeSwitch } from '../../theme/ThemeModeSwitch.tsx';
import { BrandLink, GithubMark, RendererSwitch } from '../DemoRouteChrome.tsx';

/** One slim line: the name, what it is, and where to read more. */
export function ExplorerHeader({ gpu, openButton, overviewTo, renderer, showSentence }: {
  gpu: DemoGpu | null;
  openButton: ReactNode;
  overviewTo: string;
  /** What draws the charts, or null while they start. */
  renderer: ResolvedDemoRenderer | null;
  showSentence: boolean;
}) {
  const links = (
    <>
      <Button asChild size="sm" variant="ghost"><Link to={overviewTo}>Overview</Link></Button>
      <Button asChild size="sm" variant="ghost"><a href={DOCS_URL} rel="noreferrer" target="_blank">Docs</a></Button>
      <Button asChild size="sm" variant="ghost">
        <a href={REPOSITORY_URL} rel="noreferrer" target="_blank"><GithubMark />GitHub</a>
      </Button>
    </>
  );
  const drawnBy = (
    <div className="flex flex-col gap-2">
      <p className="m-0 text-xs text-muted-foreground">Drawn with</p>
      <RendererSwitch resolved={renderer} />
      <p className="m-0 max-w-64 text-xs text-muted-foreground" data-testid="explorer-gpu">
        {gpu?.software === true
          ? 'This browser draws on the CPU, which is slower than with a GPU.'
          : gpu?.software === false ? `GPU: ${shortenGpuName(gpu.gpu) ?? 'name hidden by the browser'}` : 'Starting…'}
      </p>
    </div>
  );
  return (
    <header className="top-0 z-30 border-b border-border bg-card md:sticky">
      <div className="flex h-14 min-w-0 items-center gap-3 px-3 sm:px-4">
        <BrandLink to={overviewTo} />
        {showSentence ? (
          <p className="m-0 min-w-0 truncate text-[0.8125rem] text-muted-foreground max-sm:hidden md:max-lg:hidden" data-testid="explorer-sentence">
            <span className="xl:hidden">Charts for millions of points</span>
            <span className="hidden xl:inline">
              Charts for millions of points in the browser. m-charts draws and selects. Your app decides the rest.
            </span>
          </p>
        ) : null}
        <nav aria-label="Site" className="ml-auto flex shrink-0 items-center gap-0.5 max-md:hidden">
          <Popover aria-label="Renderer" content={drawnBy} size="sm" variant="ghost">
            <span
              aria-hidden="true"
              className={cn('size-1.5 rounded-full', gpu?.software === true ? 'bg-amber-500'
                : renderer === null ? 'bg-muted-foreground' : renderer === 'webgpu' ? 'bg-brand' : 'bg-sky-500')}
            />
            {renderer === 'webgl2' ? 'WebGL2' : 'WebGPU'}
            <ChevronDown aria-hidden="true" className="size-3.5" />
          </Popover>
          {links}
          <ThemeModeSwitch />
        </nav>
        <div className="flex shrink-0 items-center gap-1 max-md:ml-auto">
          {openButton}
          <span className="md:hidden">
            <Popover
              aria-label="Menu"
              content={(
                <div className="flex flex-col gap-3">
                  <nav aria-label="Site" className="flex flex-col items-stretch [&>*]:justify-start [&>*]:px-0">{links}</nav>
                  <div className="border-t border-border pt-3">{drawnBy}</div>
                  <div className="border-t border-border pt-3"><ThemeModeOptions /></div>
                </div>
              )}
              size="icon"
              variant="ghost"
            >
              <Menu aria-hidden="true" />
            </Popover>
          </span>
        </div>
      </div>
    </header>
  );
}
