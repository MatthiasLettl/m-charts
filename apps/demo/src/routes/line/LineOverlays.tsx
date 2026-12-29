import { useEffect, useState } from 'react';
import {
  formatFastScatterColumnValueForDisplay,
  type LineColor, type LineHoverEvent, type LineHoverValue, type LineLegendItem, type LinePlotInstance,
} from '@matthiaslettl/m-charts';

import { formatValue, type TableColumn } from '../../data/explorerTable.ts';
import { cn, FOCUS_OUTLINE } from '../../lib/utils.ts';
import { Tooltip, Value } from '../PlotTooltip.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLineTexts, type LineTexts } from '../../intl/texts/line.ts';

type Overlay = ReturnType<LinePlotInstance['commands']['getOverlays']>[number];
type Layout = ReturnType<LinePlotInstance['commands']['getLayout']>;
type Measurement = ReturnType<LinePlotInstance['commands']['getStateSnapshot']>['measurement'];

export interface LegendEntry {
  readonly color: LineColor;
  readonly dash: LineLegendItem['dash'];
  /** What the legend turns off. Without it the entry only explains a color. */
  readonly key?: string;
  readonly hidden?: boolean;
  readonly label: string;
  readonly plotId: string;
}

interface Overview { readonly path: string; readonly x: { readonly max: number; readonly min: number } }

const css = ([red, green, blue]: LineColor) => `rgb(${red} ${green} ${blue})`;
const DASHES = { 'dash-dot': '6 2 1 2', dashed: '5 3', dotted: '1.5 2.5', solid: undefined };

function Swatch({ color, dash }: Pick<LegendEntry, 'color' | 'dash'>) {
  return (
    <svg aria-hidden="true" className="h-2 w-4.5 shrink-0" viewBox="0 0 18 8">
      <path d="M0 4h18" fill="none" stroke={css(color)} strokeDasharray={DASHES[dash]} strokeWidth="2.5" />
    </svg>
  );
}

/** The legend above the chart, always or only on narrow pages. */
type LegendRowWidth = 'any' | 'narrow';

export function LegendRow({ legend, onToggle, width }: { legend: readonly LegendEntry[]; onToggle: (key: string) => void; width: LegendRowWidth }) {
  const t = useTexts(getLineTexts);
  return (
    <ul aria-label={t('Lines')} className={cn('m-0 mb-1 flex list-none flex-wrap gap-1 p-0', width === 'narrow' && 'min-[1200px]:hidden')} data-testid="line-legend-row">
      {legend.map((entry) => <li key={entry.label}><LegendItem entry={entry} onToggle={onToggle} /></li>)}
    </ul>
  );
}

/** The library draws lines and axes. Legend, details and drag boxes belong to the application. */
export function LineOverlays({ formats, legend, legendRow, onToggle, overview, plot, xFormat }: {
  formats: Readonly<Record<string, TableColumn>>;
  legend: readonly LegendEntry[];
  /** Where the legend is above the chart instead. */
  legendRow: LegendRowWidth | null;
  onToggle: (key: string) => void;
  /** What the navigator shows, one unit wide and high for these values of X. */
  overview: Overview | null;
  plot: LinePlotInstance;
  /** Without it the columns say how to write X. */
  xFormat: TableColumn | null;
}) {
  const t = useTexts(getLineTexts);
  const [layout, setLayout] = useState<Layout>(() => plot.commands.getLayout());
  const [overlays, setOverlays] = useState<readonly Overlay[]>(() => plot.commands.getOverlays());
  const [hover, setHover] = useState<LineHoverEvent | null>(null);
  const [measurement, setMeasurement] = useState<Measurement>(null);
  useEffect(() => {
    const stops = [
      plot.on('layoutchange', (event) => setLayout(event.layout)),
      plot.on('overlaychange', (event) => setOverlays(event.overlays)),
      plot.on('hoverchange', setHover),
      plot.on('measurementchange', setMeasurement),
      // What moves with the data would stay behind.
      plot.on('viewportchange', () => {
        setHover(null);
        setMeasurement(null);
      }),
    ];
    return () => { for (const stop of stops) stop(); };
  }, [plot]);

  const { heightCssPx, plotRects, widthCssPx } = layout;
  const format = (yKey: string, value: number) => {
    const column = formats[yKey];
    if (column === undefined) return t.label(String(Number(value.toPrecision(6))));
    const text = formatValue(column, value, t.locale);
    if (text === null) return t('missing');
    return column.unit ? text.replace(' ', '\u00a0') : text;
  };
  // Wind minus power says nothing.
  const isComparable = measurement?.current != null && ((measurement.reference.plotId === measurement.current.plotId && measurement.reference.yAxisId === measurement.current.yAxisId) ||
    (formats[measurement.current.yKey]?.unit !== undefined && formats[measurement.current.yKey]?.unit === formats[measurement.reference.yKey]?.unit));
  const navigator = overlays.find((overlay) => overlay.kind === 'navigator');
  return (
    <>
      <svg
        aria-hidden="true"
        className="histogram-fast-interaction-overlay"
        viewBox={`0 0 ${Math.max(1, widthCssPx)} ${Math.max(1, heightCssPx)}`}
      >
        {overlays.map((overlay) => <OverlayShape key={overlay.id} overlay={overlay} />)}
      </svg>
      {navigator === undefined ? null : <Navigator navigator={navigator} overview={overview} />}
      {plotRects.map((rect) => {
        const entries = legendRow === 'any' ? [] : legend.filter(({ plotId }) => plotId === rect.id);
        return entries.length === 0 ? null : (
          <ul
            aria-label={t('Lines in {$name}', { name: rect.id })}
            className={cn('pointer-events-none absolute z-3 m-0 flex max-w-full list-none flex-wrap justify-end gap-1 p-0', legendRow === 'narrow' && 'max-[1199px]:hidden')}
            data-testid={`line-legend-${rect.id}`}
            key={rect.id}
            style={{ right: Math.max(0, widthCssPx - rect.xCssPx - rect.widthCssPx) + 6, top: rect.yCssPx + 6 }}
          >
            {entries.map((entry) => (
              <li key={entry.label}><LegendItem entry={entry} onToggle={onToggle} /></li>
            ))}
          </ul>
        );
      })}
      {measurement?.current != null ? (
        <Tooltip layout={layout} place={measurement.current.canvasPoint ?? { canvasX: 0, canvasY: 0 }} testId="line-tooltip" title={t('Difference')}>
          <Value label={t('Time')} value={formatDuration(measurement.current.x - measurement.reference.x, t)} />
          {isComparable ? (
            <Value
              label={t.known(formats[measurement.current.yKey]?.label ?? 'Value')}
              value={format(measurement.current.yKey, measurement.current.y - measurement.reference.y)}
            />
          ) : null}
        </Tooltip>
      ) : hover === null ? null : (
        <Tooltip
          layout={layout}
          place={hover.line.canvasPoint}
          subtitle={hover.line.series === undefined ? undefined : hover.line.label}
          testId="line-tooltip"
          title={xFormat !== null ? formatValue(xFormat, Math.round(hover.line.x), t.locale) ?? t('missing') : formatFastScatterColumnValueForDisplay({
            axis: layout.axisByColumn?.[layout.xKey ?? ''], encodedValue: hover.line.x, sourceIndex: hover.line.sourceIndex,
          }).label}
        >
          {hover.values.filter(({ series }) => series === hover.line.series).map((value) => (
            <Value
              color={value.color}
              isActive={value.lineId === hover.line.lineId && value.plotId === hover.line.plotId}
              key={`${value.plotId}:${value.lineId}`}
              label={t.known(getName(value, formats))}
              value={format(value.yKey, value.y)}
            />
          ))}
        </Tooltip>
      )}
    </>
  );
}

function Navigator({ navigator: { domain, rect, viewportRect }, overview }: {
  navigator: Extract<Overlay, { kind: 'navigator' }>;
  overview: Overview | null;
}) {
  const scale = rect.widthCssPx / (domain.max - domain.min);
  const left = viewportRect.xCssPx - rect.xCssPx;
  const right = left + viewportRect.widthCssPx;
  return (
    <svg
      aria-hidden="true"
      className="scatter-fast-navigator x-navigator"
      data-testid="line-navigator"
      style={{ height: rect.heightCssPx, left: rect.xCssPx, pointerEvents: 'none', top: rect.yCssPx, width: rect.widthCssPx }}
      preserveAspectRatio="none"
      viewBox={`0 0 ${rect.widthCssPx} ${rect.heightCssPx}`}
    >
      <rect className="scatter-fast-navigator-background" height={rect.heightCssPx} width={rect.widthCssPx} />
      {overview === null ? null : (
        <path
          className="scatter-fast-navigator-line" d={overview.path}
          transform={`translate(${(overview.x.min - domain.min) * scale} 4) scale(${(overview.x.max - overview.x.min) * scale} ${Math.max(1, rect.heightCssPx - 8)})`}
        />
      )}
      <rect
        className="scatter-fast-navigator-window x-navigator-window" data-testid="line-navigator-window"
        height={viewportRect.heightCssPx} width={viewportRect.widthCssPx} x={left} y={viewportRect.yCssPx - rect.yCssPx}
      />
      {[left, right].map((x, index) => (
        <line className="scatter-fast-navigator-handle" key={index === 0 ? 'left' : 'right'} x1={x} x2={x} y1={5} y2={rect.heightCssPx - 5} />
      ))}
    </svg>
  );
}

const getName = ({ label, series, yKey }: LineHoverValue, formats: Readonly<Record<string, TableColumn>>) =>
  series === undefined ? label : formats[yKey]?.label ?? yKey;

function formatDuration(ms: number, t: LineTexts): string {
  const [amount, unit] = Math.abs(ms) >= 86_400_000 ? [ms / 86_400_000, 'days'] as const : Math.abs(ms) >= 3_600_000 ? [ms / 3_600_000, 'h']
    : Math.abs(ms) >= 60_000 ? [ms / 60_000, 'min'] : [ms / 1000, 's'];
  const text = t.label(String(Number(amount.toPrecision(3))));
  return unit === 'days' ? t('{$amount} days', { amount: text }) : `${text} ${unit}`;
}

function LegendItem({ entry: { color, dash, hidden = false, key, label }, onToggle }: { entry: LegendEntry; onToggle: (key: string) => void }) {
  const t = useTexts(getLineTexts);
  const look = 'inline-flex min-h-0 items-center gap-1.5 rounded-md border border-border bg-card/85 px-1.5 py-0.5 text-[0.6875rem] font-medium text-foreground pointer-coarse:py-1.5';
  if (key === undefined) return <span className={look}><Swatch color={color} dash={dash} />{label}</span>;
  return (
    <button
      aria-pressed={!hidden}
      className={cn(look, 'pointer-events-auto cursor-pointer shadow-none hover:bg-card', hidden && 'text-muted-foreground line-through', FOCUS_OUTLINE)}
      onClick={() => onToggle(key)}
      title={hidden ? t('Show {$name}', { name: label }) : t('Hide {$name}', { name: label })}
      type="button"
    >
      <span className={cn('inline-flex', hidden && 'opacity-30')}><Swatch color={color} dash={dash} /></span>
      {label}
    </button>
  );
}

function OverlayShape({ overlay }: { overlay: Overlay }) {
  if (overlay.kind === 'rectangle-zoom' || overlay.kind === 'rectangle-selection') {
    const { heightCssPx, widthCssPx, xCssPx, yCssPx } = overlay.rect;
    return <rect className={`histogram-fast-${overlay.kind}`} height={heightCssPx} width={widthCssPx} x={xCssPx} y={yCssPx} />;
  }
  if (overlay.kind === 'lasso') {
    return <polygon className="histogram-fast-lasso" points={overlay.points.map(({ xCssPx, yCssPx }) => `${xCssPx},${yCssPx}`).join(' ')} />;
  }
  if (overlay.kind === 'measurement-guide') {
    const { current, reference } = overlay;
    return (
      <g className="histogram-fast-measurement-guide">
        <line x1={reference.xCssPx} x2={current.xCssPx} y1={reference.yCssPx} y2={current.yCssPx} />
        <circle cx={reference.xCssPx} cy={reference.yCssPx} r={5} />
        <circle cx={current.xCssPx} cy={current.yCssPx} r={5} />
      </g>
    );
  }
  if (overlay.kind === 'point-marker') {
    return (
      <g className="histogram-fast-measurement-guide">
        <line x1={overlay.line.xCssPx} x2={overlay.line.xCssPx} y1={overlay.line.y1CssPx} y2={overlay.line.y2CssPx} />
        <circle cx={overlay.point.xCssPx} cy={overlay.point.yCssPx} r={5} />
      </g>
    );
  }
  return null;
}
