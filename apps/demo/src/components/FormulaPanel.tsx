import type { ClientDataViewInstance } from '@matthiaslettl/m-charts';
import { Pause, Play, Plus, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { FORMULA_CHARTS, NO_FORMULAS, type FormulaChart } from '../data/formulas/charts.ts';
import { FORMULA_PROBLEMS, type FormulaError } from '../data/formulas/parse.ts';
import {
  hasFormulaRules, PALETTES, replaceFormulaRules, settleFormulas, SLIDERS, type FormulaColumn, type FormulaRules, type Formulas, type Palette,
} from '../data/formulas/rules.ts';
import { isSmallDevice } from '../data/loadTable.ts';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getFormulaTexts } from '../intl/texts/formulas.ts';
import { cn } from '../lib/utils.ts';
import { useClientViewState } from '../state/demoClientView.ts';
import { getDemoSizes, isLargeSize, ROWS_PARAM } from '../state/demoRows.ts';
import { beginStep } from '../state/liveNumbers.ts';
import { Button } from './ui/button.tsx';

const FORMULAS_PARAM = 'formulas';
/** With fewer rows, nobody would notice how fast a formula is. Small devices keep the rows they have. */
const PRESET_ROWS = 10_000_000;
/** One turn of the slider that plays. */
const TURN_MS = 8_000;
const NO_RULES: FormulaRules = { filters: [], styles: [], transformations: [] };
const CHANNEL_NAMES = { color: 'Color', opacity: 'Opacity', rotation: 'Rotation', shape: 'Shape', size: 'Size' } as const;

/** Other rows start the page anew, but the formulas stay. */
const remembered = new Map<FormulaChart, Formulas>();

interface PanelState { readonly formulas: Formulas; readonly valid: Formulas }
const start = (formulas: Formulas): PanelState => ({ formulas, valid: formulas });

/** Styles, filters and columns of every row from formulas, which visitors change while they look at the chart. */
export function FormulaPanel({ chart, onMove, rows, view }: {
  chart: FormulaChart;
  /** Calculated columns replaced an axis, or stopped doing so. */
  onMove?: () => void;
  rows: number;
  view: ClientDataViewInstance;
}) {
  const t = useTexts(getFormulaTexts);
  const [searchParams, setSearchParams] = useSearchParams();
  const { channels, getFields, preset } = FORMULA_CHARTS[chart];
  const fields = useMemo(() => getFields(rows, isLargeSize(rows)), [getFields, rows]);
  /** Null while the panel is off. */
  const [state, setState] = useState<PanelState | null>(() => (searchParams.has(FORMULAS_PARAM) ? start(remembered.get(chart) ?? preset) : null));
  const [isPlaying, setIsPlaying] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const settled = useMemo(() => (state === null ? null : settleFormulas(state.formulas, state.valid, fields)), [fields, state]);
  const rules = settled?.rules ?? NO_RULES;
  const latestMove = useRef(onMove);
  useClientViewState(view);

  useEffect(() => { latestMove.current = onMove; });
  useEffect(() => {
    if (rules === NO_RULES && !hasFormulaRules(view.getState())) return;
    // The page itself may add rules when it starts, and these have to come last.
    const frame = requestAnimationFrame(() => {
      const movedBefore = getAxisColumns(view, fields);
      view.replaceStateAsync(replaceFormulaRules(view.exportState(), rules)).then((isApplied) => {
        setHasFailed(false);
        if (isApplied && getAxisColumns(view, fields) !== movedBefore) latestMove.current?.();
      }).catch((error: unknown) => {
        console.error(error);
        setHasFailed(true);
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [fields, rules, view]);

  const change = (update: (formulas: Formulas) => Formulas) => setState((before) => {
    if (before === null) return null;
    const { valid } = settleFormulas(before.formulas, before.valid, fields);
    const formulas = update(before.formulas);
    remembered.set(chart, formulas);
    return { formulas, valid };
  });
  useEffect(() => {
    if (!isPlaying) return;
    let last = performance.now();
    let frame = requestAnimationFrame(function turn(now) {
      const step = (now - last) / TURN_MS;
      last = now;
      beginStep(now);
      setState((before) => before && {
        ...before, formulas: { ...before.formulas, sliders: { ...before.formulas.sliders, a: (before.formulas.sliders.a + step) % 1 } },
      });
      frame = requestAnimationFrame(turn);
    });
    return () => cancelAnimationFrame(frame);
  }, [isPlaying]);

  const open = (formulas: Formulas) => {
    const next = new URLSearchParams(window.location.search);
    next.set(FORMULAS_PARAM, '1');
    if (formulas === preset && rows < PRESET_ROWS && !isSmallDevice() && getDemoSizes().includes(PRESET_ROWS)) next.set(ROWS_PARAM, String(PRESET_ROWS));
    remembered.set(chart, formulas);
    setState(start(formulas));
    setSearchParams(next, { replace: true });
  };
  const close = () => {
    const next = new URLSearchParams(window.location.search);
    next.delete(FORMULAS_PARAM);
    remembered.delete(chart);
    setIsPlaying(false);
    setState(null);
    setSearchParams(next, { replace: true });
  };

  if (state === null || settled === null) {
    return (
      <section className="control-section" data-testid="formula-panel">
        <h2>{t('Formulas')}</h2>
        <p className="compact-note">{t('Every single row gets its own look from formulas, which you change while you watch.')}</p>
        <div className="flex flex-wrap gap-2">
          <Button data-testid="formula-everything" onClick={() => open(preset)} size="sm">{t('Everything at once')}</Button>
          <Button onClick={() => open({ ...NO_FORMULAS, channels: { color: `share(${fields[0]!.name})` } })} size="sm" variant="outline">{t('Write my own')}</Button>
        </div>
      </section>
    );
  }
  const { formulas } = state;
  const { problems } = settled;
  const { activeRowCount } = view.evaluate().metrics;
  const nextId = (prefix: string, lines: readonly { readonly id: string }[]) => `${prefix}-${Math.max(0, ...lines.map(({ id }) => Number(id.split('-')[1]))) + 1}`;
  const setColumn = (column: FormulaColumn) => change((before) => ({ ...before, columns: before.columns.map((other) => (other.id === column.id ? column : other)) }));
  return (
    <section className="control-section" data-testid="formula-panel">
      <div className="flex items-center justify-between gap-2">
        <h2>{t('Formulas')}</h2>
        <Button className="-my-1.5 h-7 text-xs" onClick={close} size="sm" variant="ghost">{t('Remove all')}</Button>
      </div>
      <p className="m-0 text-xs text-muted-foreground tabular-nums" data-testid="formula-rows" role="status">
        {t('{$shown :number} of {$count :number} rows', { count: rows, shown: activeRowCount })}
      </p>
      {hasFailed ? <p className="m-0 text-xs text-destructive" data-testid="formula-failed" role="alert">{t('The chart could not follow the formulas, so it stays as it was.')}</p> : null}
      <div className="grid gap-1.5">
        {SLIDERS.map((name) => (
          <div className="grid min-h-7 grid-cols-[1.25rem_1fr_2.25rem_1.75rem] items-center gap-1.5 text-xs pointer-coarse:grid-cols-[1.25rem_1fr_2.25rem_2.25rem]" key={name}>
            <code className="justify-self-start">{name}</code>
            <input
              aria-label={t('Slider {$name}', { name })} className="m-0 w-full min-w-0 accent-foreground pointer-coarse:h-9" data-testid={`formula-slider-${name}`} max={1} min={0}
              onChange={({ target }) => {
                if (name === 'a') setIsPlaying(false);
                change((before) => ({ ...before, sliders: { ...before.sliders, [name]: Number(target.value) } }));
              }}
              step={0.01} type="range" value={formulas.sliders[name]}
            />
            <span className="text-right text-muted-foreground tabular-nums">{t.fixed(formulas.sliders[name], 2)}</span>
            {name !== 'a' ? null : (
              <Button
                aria-label={isPlaying ? t('Stop a') : t('Play a')} aria-pressed={isPlaying} className="size-7 pointer-coarse:size-9" onClick={() => setIsPlaying(!isPlaying)}
                size="icon" title={isPlaying ? t('Stop a') : t('Play a')} variant="ghost"
              >
                {isPlaying ? <Pause aria-hidden="true" className="size-3.5" /> : <Play aria-hidden="true" className="size-3.5" />}
              </Button>
            )}
          </div>
        ))}
      </div>
      <Group action={<PaletteChoice onChange={(palette) => change((before) => ({ ...before, palette }))} palette={formulas.palette} />} label={t('Look of every row')}>
        {channels.map((channel) => (
          <FormulaInput
            key={channel}
            label={chart === 'line' && channel === 'size' ? t('Width') : t(CHANNEL_NAMES[channel])}
            onChange={(text) => change((before) => ({ ...before, channels: { ...before.channels, [channel]: text } }))}
            problem={problems[channel]} testId={`formula-${channel}`} text={formulas.channels[channel] ?? ''}
          />
        ))}
      </Group>
      <Group
        action={<Add label={t('Own columns')} onClick={() => change((before) => ({ ...before, columns: [...before.columns, { id: nextId('column', before.columns), name: `x${before.columns.length + 1}`, text: '' }] }))} />}
        label={t('Own columns')}
      >
        {formulas.columns.map((column) => (
          <FormulaInput
            action={<Remove onClick={() => change((before) => ({ ...before, columns: before.columns.filter(({ id }) => id !== column.id) }))} />}
            key={column.id}
            label={(
              <input
                aria-label={t('Name of the column')} className="-ml-1 m-0 h-7 min-h-0 w-full pointer-coarse:h-9 min-w-0 rounded-sm border-transparent bg-transparent px-1 py-0 font-mono text-xs shadow-none hover:border-border"
                onChange={({ target }) => setColumn({ ...column, name: target.value })} spellCheck={false} value={column.name}
              />
            )}
            name={t('Formula of {$name}', { name: column.name })}
            onChange={(text) => setColumn({ ...column, text })} problem={problems[column.id]} testId={`formula-${column.id}`} text={column.text}
          />
        ))}
      </Group>
      <Group
        action={<Add label={t('Show only rows where')} onClick={() => change((before) => ({ ...before, filters: [...before.filters, { id: nextId('filter', before.filters), text: '' }] }))} />}
        label={t('Show only rows where')}
      >
        {formulas.filters.map(({ id, text }, index) => (
          <FormulaInput
            action={<Remove onClick={() => change((before) => ({ ...before, filters: before.filters.filter((other) => other.id !== id) }))} />}
            key={id} name={t('Condition {$number}', { number: String(index + 1) })}
            onChange={(next) => change((before) => ({ ...before, filters: before.filters.map((other) => (other.id === id ? { id, text: next } : other)) }))}
            problem={problems[id]} testId={`formula-${id}`} text={text}
          />
        ))}
      </Group>
      <details className="control-disclosure">
        <summary>{t('What formulas can use')}</summary>
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs [&_dd]:m-0 [&_dd]:text-muted-foreground">
          {fields.map(({ name, range }) => (
            <Help key={name} name={name}>
              {range === undefined ? t('Text')
                : t('{$from} to {$to}', { from: t.number(range.min, { maximumFractionDigits: 0 }), to: t.number(range.max, { maximumFractionDigits: 0 }) })}
            </Help>
          ))}
          <Help name="share(x)">{t('0 to 1 over the range of a column')}</Help>
          <Help name="wave(x)">{t('0 to 1 and back, again and again')}</Help>
          <Help name="mix(x, y, s)">{t('x at 0, y at 1')}</Help>
          <Help name="if(test, x, y)">{t('x where the test is true, else y')}</Help>
          <Help name="min max abs sqrt exp log log10 round floor ceil">{t('as usual')}</Help>
          <Help name="+ − * / % ^">{t('% is the rest, ^ the power')}</Help>
          <Help name="< > = != and or not">{t('for conditions')}</Help>
          {fields.every(({ range }) => range !== undefined) ? null : <Help name={'contains(driver, "ada")'}>{t('for texts')}</Help>}
        </dl>
      </details>
    </section>
  );
}

/** In place of the panel, where a chart could not hold the look of every row. */
export function FormulaLimit({ rows }: { readonly rows: number }) {
  const t = useTexts(getFormulaTexts);
  return (
    <section className="control-section" data-testid="formula-limit">
      <h2>{t('Formulas')}</h2>
      <p className="compact-note">{t('An own look for each of so many rows needs too much memory here. Formulas work with up to {$count :number} rows.', { count: rows })}</p>
    </section>
  );
}

const Help = ({ children, name }: { children: string; name: string }) => <><dt className="max-w-32 font-mono">{name}</dt><dd>{children}</dd></>;

/** The calculated columns that a chart shows in place of its own. */
const getAxisColumns = (view: ClientDataViewInstance, fields: readonly { readonly key: string }[]) =>
  JSON.stringify(view.getTransformations().filter(({ output }) => fields.some(({ key }) => key === output)));

function Group({ action, children, label }: { action: React.ReactNode; children: React.ReactNode; label: string }) {
  return (
    <fieldset className="m-0 grid min-w-0 gap-1.5 border-0 p-0">
      <legend className="float-left flex min-h-7 w-full items-center justify-between p-0 text-xs font-medium pointer-coarse:min-h-9">{label}{action}</legend>
      {children}
    </fieldset>
  );
}

function Add({ label, onClick }: { label: string; onClick: () => void }) {
  const t = useTexts(getFormulaTexts);
  return <Button aria-label={t('Add: {$name}', { name: label })} className="size-7 pointer-coarse:size-9" onClick={onClick} size="icon" variant="ghost"><Plus aria-hidden="true" className="size-3.5" /></Button>;
}

function Remove({ onClick }: { onClick: () => void }) {
  const t = useTexts(getFormulaTexts);
  return <Button aria-label={t('Remove')} className="size-7 text-muted-foreground pointer-coarse:size-9" onClick={onClick} size="icon" variant="ghost"><X aria-hidden="true" className="size-3.5" /></Button>;
}

function PaletteChoice({ onChange, palette }: { onChange: (palette: Palette) => void; palette: Palette }) {
  const t = useTexts(getFormulaTexts);
  return (
    <div aria-label={t('Colors')} className="flex gap-2.5" role="group">
      {(Object.keys(PALETTES) as Palette[]).map((name) => (
        <button
          aria-label={t(name)} aria-pressed={name === palette}
          className="h-4 min-h-0 w-8 rounded-full border-0 p-0 outline-offset-2 aria-pressed:outline-2 aria-pressed:outline-foreground pointer-coarse:h-6"
          key={name} onClick={() => onChange(name)} style={{ background: `linear-gradient(90deg, ${PALETTES[name].join(', ')})` }} title={t(name)} type="button"
        />
      ))}
    </div>
  );
}

function FormulaInput({ action, label, name, onChange, problem, testId, text }: {
  action?: React.ReactNode;
  label?: React.ReactNode;
  /** For screen readers, when the label is no text. */
  name?: string;
  onChange: (text: string) => void;
  problem: FormulaError | undefined;
  testId: string;
  text: string;
}) {
  const t = useTexts(getFormulaTexts);
  const id = useId();
  // Not every browser fits a field to its text yet. The letters are larger where a finger types them, see `index.css`.
  const letters = (37 - (label === undefined ? 0 : 9) - (action === undefined ? 0 : 4)) * (matchMedia('(pointer: coarse)').matches ? 0.75 : 1);
  return (
    <div className="grid gap-0.5 text-xs">
      <div className="flex items-start gap-1">
        {label === undefined ? null : (
          <div className="flex min-h-7 w-15 shrink-0 items-center text-muted-foreground pointer-coarse:min-h-9">{typeof label === 'string' ? <label htmlFor={id}>{label}</label> : label}</div>
        )}
        <textarea
          aria-invalid={problem !== undefined} aria-label={name}
          className={cn('m-0 field-sizing-content min-h-7 w-full min-w-0 resize-none rounded-md px-2 py-0.75 font-mono text-xs/5 pointer-coarse:py-1.25 pointer-coarse:leading-6', problem !== undefined && 'border-destructive')}
          data-testid={testId} id={id}
          onChange={({ target }) => onChange(target.value.replaceAll('\n', ' '))}
          rows={Math.max(1, Math.ceil(text.length / letters))} spellCheck={false} value={text}
        />
        {action}
      </div>
      {problem === undefined ? null : <p className="m-0 text-xs text-destructive" role="alert">{t(FORMULA_PROBLEMS[problem.problem], problem.values)}</p>}
    </div>
  );
}
