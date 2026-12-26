import { useCallback, useEffect, useMemo, useState } from 'react';
import { ClientPipelinePanel, ClientPipelineState, ClientViewItemList } from './ClientPipelinePanel';
import type { ClientDataPredicate, ClientDataViewInstance, ClientDataViewState, ClientStyleRule, ClientDataExpression } from '@matthiaslettl/m-charts';
import { useClientViewState } from '../state/demoClientView';
import { findRule, getNumberedRuleId, getRuleId } from '../state/ruleIds.ts';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getWorkbenchTexts } from '../intl/texts/workbench.ts';

export type ClientPipelineAction = 'filter' | 'selection' | 'transformation' | 'style' | 'reset' | 'import';

const SELECT_ROWS_NOTE = 'Select rows to keep inside or outside rows. Filters combine; remove a rule to restore rows. Source filters → transformations → result filters → styles.';
const FILTER_NOTES = {
  histogram: 'Select bins to keep inside or outside rows. Filters combine; remove a rule to restore rows. Source filters → transformations → result filters → styles.',
  line: SELECT_ROWS_NOTE,
  map: SELECT_ROWS_NOTE,
  table: 'Select rows to keep inside or outside rows. The bars above the table follow. Filters combine; remove a rule to restore rows. Source filters → transformations → result filters → styles.',
  parallel: 'Brush an axis or select lines to keep inside or outside rows. Filters combine; remove a rule to restore rows. Source filters → transformations → result filters → styles.',
} as const;
const STYLE_NOTES = {
  histogram: 'Color and opacity style source rows before they are grouped into bin stacks. Apply adds a rule over the selected base. Later matching rules override only the checked channels.',
  line: 'Color and opacity style each line from a source row to the next one. Apply adds a rule over the selected base. Later matching rules override only the checked channels.',
  map: 'Color and opacity style the point and the line of each source row. Apply adds a rule over the selected base. Later matching rules override only the checked channels.',
  parallel: 'Color and opacity style the lines for each source row. Apply adds a rule over the selected base. Later matching rules override only the checked channels.',
  table: 'Color and opacity style whole rows of the table. Apply adds a rule over the selected base. Later matching rules override only the checked channels.',
} as const;
/** The rule lists its rows one by one. With more of them the page would stop for many seconds. */
const MAX_LISTED_RIDES = 2_000_000;
/** What the buttons of the panel refer to. */
const GENERATED_FIELDS = {
  category: { field: 'group', values: [0, 1] },
  categoryId: 'group',
  flag: { op: 'eq', field: 'isReferenceMember', value: true } as ClientDataPredicate,
  numericField: undefined as string | undefined,
  partitions: [['group', 'Group'], ['isReferenceMember', 'Reference membership']],
  row: { field: 'sourceRow', first: 0 },
  texts: { category: 'Keep groups 0 + 1', colors: 'Hashed group colors', flag: 'Keep reference members' },
} as const;
const RIDE_FIELDS = {
  category: { field: 'zone', values: ['Airport'] },
  // The page has a style with the id `zone`.
  categoryId: 'airport',
  flag: { op: 'gt', field: 'tip', value: 0 } as ClientDataPredicate,
  numericField: 'distance' as string | undefined,
  partitions: [['driver', 'Driver'], ['zone', 'Zone']],
  row: { field: 'ride', first: 1 },
  texts: { category: 'Keep airport rides', colors: 'One color per zone', flag: 'Keep rides with a tip' },
} as const;

export function ClientViewControls({ view, selectedSourceIndices, selectedCount, resolveSelectedSourceIndices, onApplied, chart, uploads, sourceDomains, textFieldKeys = [], transformedDomains }: {
  view: ClientDataViewInstance;
  selectedSourceIndices: ArrayLike<number>;
  selectedCount?: number;
  resolveSelectedSourceIndices?: () => ArrayLike<number>;
  onApplied?: (action: ClientPipelineAction) => void;
  chart: 'histogram' | 'line' | 'map' | 'parallel' | 'table';
  sourceDomains?: Readonly<Record<string, { min: number; max: number }>>;
  /** Fields with texts. The panel reads values of the others to find out. */
  textFieldKeys?: readonly string[];
  transformedDomains?: Readonly<Record<string, { min: number; max: number }>>;
  uploads?: { sourceUploadBytes: number; viewUploadBytes: number };
}) {
  const t = useTexts(getWorkbenchTexts);
  const state = useClientViewState(view)!;
  const evaluation = view.evaluate();
  const { category, categoryId, flag, numericField, partitions, row: rowField, texts } = chart === 'table' ? RIDE_FIELDS : GENERATED_FIELDS;
  const numericFields = Object.entries(evaluation.fields).filter(([key, field]) => field.kind === 'numeric' && key !== rowField.field).map(([key]) => key);
  const [fieldChoice, setFieldChoice] = useState(numericField ?? numericFields[0] ?? '');
  const field = numericFields.includes(fieldChoice) ? fieldChoice : numericFields[0] ?? 'sourceRow';
  const sourceFields = view.dataset.fields;
  const [filterStage, setFilterStage] = useState<'source' | 'transformed'>('source');
  const rangeFields = filterStage === 'transformed' ? evaluation.fields : sourceFields;
  const defaultRange = useMemo(() => {
    const values = rangeFields[field]?.values;
    const domain = (filterStage === 'transformed' ? transformedDomains : sourceDomains)?.[field];
    let low = domain?.min ?? Infinity; let high = domain?.max ?? -Infinity;
    // The range is only a suggestion, so a million of the values are enough.
    if (domain === undefined && values) for (let i = 0, step = Math.max(1, Math.floor(values.length / 1_000_000)); i < values.length; i += step) {
      const value = values[i];
      if (typeof value === 'number' && Number.isFinite(value)) { low = Math.min(low, value); high = Math.max(high, value); }
    }
    if (!Number.isFinite(low)) return ['0', '1'] as const;
    return [String(Number((low + (high - low) * 0.25).toPrecision(6))), String(Number((low + (high - low) * 0.75).toPrecision(6)))] as const;
  }, [field, rangeFields, filterStage, sourceDomains, transformedDomains]);
  const [ranges, setRanges] = useState<Record<string, [string, string]>>({});
  const rangeKey = `${filterStage}:${field}`;
  const [min, max] = ranges[rangeKey] ?? defaultRange;
  const setMin = (value: string) => setRanges({ ...ranges, [rangeKey]: [value, max!] });
  const setMax = (value: string) => setRanges({ ...ranges, [rangeKey]: [min!, value] });
  const [factor, setFactor] = useState('1.25');
  const [offset, setOffset] = useState('-0.15');
  const [direction, setDirection] = useState<'forward' | 'backward'>('forward');
  const [missingValue, setMissingValue] = useState<'null' | 'zero'>('null');
  const [partitionBy, setPartitionBy] = useState('');
  const [orderBy, setOrderBy] = useState('');
  const [colorMode, setColorMode] = useState('group');
  const [colorEnabled, setColorEnabled] = useState(true);
  const [opacityEnabled, setOpacityEnabled] = useState(true);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [calculation, setCalculation] = useState('abs');
  const [otherField, setOtherField] = useState('');
  const [textField, setTextField] = useState('');
  const [textQuery, setTextQuery] = useState('');
  const textFields = Object.entries(filterStage === 'transformed' ? evaluation.fields : sourceFields)
    // The zones have other names in German, and two other filters for them.
    .filter(([key, field]) => field.kind === 'categorical' && !(chart === 'table' && key === 'zone') && (textFieldKeys.includes(key) || Array.from({ length: Math.min(field.values.length, 32) }, (_, row) => field.values[row]).some((value) => typeof value === 'string')))
    .map(([key]) => key);
  const selectedTextField = textFields.includes(textField) ? textField : textFields[0];
  const apply = useCallback(async (action: () => void, kind: ClientPipelineAction = 'filter') => {
    setPending(true);
    try {
      const applied = await view.batchAsync(action);
      if (applied) { setError(''); onApplied?.(kind); }
      return applied;
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); return false; }
    finally { setPending(false); }
  }, [view, onApplied]);
  const upsertFilter = (filter: ClientDataViewState['filters'][number]) => {
    // Ranges and texts can change from click to click. The other buttons always add the same filter.
    const known = findRule(view.getFilters(), filter, ({ predicate }) => (
      predicate.op === 'between' || predicate.op === 'contains' ? [predicate.op, predicate.field] : [JSON.stringify(Object.entries(predicate).sort())]
    ));
    if (known === undefined) view.addFilter({ ...filter, id: getRuleId(view, filter.id) });
    else view.updateFilter(known, { ...filter, id: known });
  };
  const upsertTransformation = (transformation: ClientDataViewState['transformations'][number]) => {
    const known = findRule(view.getTransformations(), transformation, (item) => [item.op, item.output]);
    if (known === undefined) view.addTransformation({ ...transformation, id: getRuleId(view, transformation.id) });
    else view.updateTransformation(known, { ...transformation, id: known });
  };
  const nextId = (prefix: string) => getNumberedRuleId(view, prefix, state.revision + 1);
  const valid = (...values: string[]) => values.every((v) => v.trim() !== '' && Number.isFinite(Number(v)));
  const reset = () => view.replaceState({ ...view.exportState(), filters: [], transformations: [], styles: [], sourceStyleMode: 'preserve' });
  const selectionCount = selectedCount ?? selectedSourceIndices.length;
  const keepSelection = useCallback((inside: boolean) => {
    if (pending || selectionCount === 0) return;
    void apply(() => {
      if (chart === 'table' && selectionCount > MAX_LISTED_RIDES) throw new Error(t('Too many rows for a rule. Use “Only selected rows” above the table instead.'));
      // Histogram membership is deferred until an action needs exact source rows.
      const values = Array.from(resolveSelectedSourceIndices?.() ?? selectedSourceIndices, (row) => row + rowField.first);
      if (values.length === 0) throw new Error(t('The selection has no available source rows. Select rows again.'));
      view.addFilter({ id: getNumberedRuleId(view, 'selection', view.getState().revision + 1), predicate: {
        op: inside ? 'in' : 'notIn', field: rowField.field, values,
      } });
    }, 'selection');
  }, [apply, chart, pending, resolveSelectedSourceIndices, rowField, selectedSourceIndices, selectionCount, t, view]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.repeat || (event.target instanceof HTMLElement && event.target.closest('input, select, textarea, [contenteditable="true"]'))) return;
      const key = event.key.toLowerCase();
      if (key !== 'i' && key !== 'o') return;
      event.preventDefault(); keepSelection(key === 'i');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [keepSelection]);
  const items = (kind: 'filters' | 'styles' | 'transformations') => {
    const action = kind === 'transformations' ? 'transformation' : kind === 'styles' ? 'style' : 'filter';
    return <ClientViewItemList items={state[kind]}
      onToggle={(id, enabled) => { void apply(() => view.replaceState({ ...view.exportState(), [kind]: view.getState()[kind].map((item) => item.id === id ? { ...item, enabled } : item) }), action); }}
      onMove={(id, direction) => { void apply(() => {
        const ordered = [...view.getState()[kind]]; const index = ordered.findIndex((item) => item.id === id); const other = index + direction;
        if (index < 0 || other < 0 || other >= ordered.length) return;
        [ordered[index], ordered[other]] = [ordered[other]!, ordered[index]!];
        view.replaceState({ ...view.exportState(), [kind]: ordered });
      }, action); }}
      onRemove={(id) => { void apply(() => view.replaceState({ ...view.exportState(), [kind]: view.getState()[kind].filter((item) => item.id !== id) }), action); }} />;
  };
  return <ClientPipelinePanel state={state} visibleRows={evaluation.metrics.activeRowCount}
    pending={pending} error={error} onReset={() => { void apply(reset, 'reset'); }}
    fieldControl={<label>{t('Numeric field')}<select aria-label={t('Client numeric field')} value={field} onChange={(event) => setFieldChoice(event.target.value)}>
      {numericFields.map((key) => <option key={key}>{key}</option>)}
    </select></label>}
    filters={<>
      <p className="compact-note">{t(FILTER_NOTES[chart])}</p>
      <label>{t('Filter values')}<select aria-label={t('Filter stage')} value={filterStage} onChange={(e) => setFilterStage(e.target.value as typeof filterStage)}><option value="source">{t('Before transformations')}</option><option value="transformed">{t('After transformations')}</option></select></label>
      <div className="scatter-client-inputs">
        <label>{t('Minimum')}<input type="number" step="any" aria-label={t('Client filter minimum')} value={min} onChange={(e) => setMin(e.target.value)} /></label>
        <label>{t('Maximum')}<input type="number" step="any" aria-label={t('Client filter maximum')} value={max} onChange={(e) => setMax(e.target.value)} /></label>
      </div>
      <div className="button-row scatter-client-view-actions">
        <button type="button" data-testid="client-filter-range" disabled={!valid(min, max) || Number(min) > Number(max)} onClick={() => apply(() => upsertFilter({ id: `range-${field}-${filterStage}`, stage: filterStage, predicate: { op: 'between', field, min: Number(min), max: Number(max) } }))}>{t('Keep range')}</button>
        <button type="button" data-testid="client-filter-category" onClick={() => apply(() => upsertFilter({ id: categoryId, predicate: { op: 'in', ...category } }))}>{t(texts.category)}</button>
        <button type="button" data-testid="client-filter-boolean" onClick={() => apply(() => upsertFilter({ id: chart === 'table' ? 'tip' : 'reference', predicate: flag }))}>{t(texts.flag)}</button>
      </div>
      <div className="button-row scatter-client-view-actions">
        <button type="button" data-testid="client-filter-selection-inside" disabled={selectionCount === 0} onClick={() => keepSelection(true)} title="Alt+I">{t('Keep inside · remove outside')}</button>
        <button type="button" data-testid="client-filter-selection-outside" disabled={selectionCount === 0} onClick={() => keepSelection(false)} title="Alt+O">{t('Keep outside · remove inside')}</button>
      </div>
      {textFields.length > 0 && <div>
        <label>{t('Text field')}<select value={selectedTextField} onChange={(e) => setTextField(e.target.value)}>{textFields.map((key) => <option key={key}>{key}</option>)}</select></label>
        <label>{t('Contains text')}<input value={textQuery} onChange={(e) => setTextQuery(e.target.value)} /></label>
        <button type="button" disabled={!textQuery} onClick={() => apply(() => upsertFilter({ id: `text-${selectedTextField}-${filterStage}`, stage: filterStage, predicate: { op: 'contains', field: selectedTextField!, value: textQuery, caseSensitive: false } }))}>{t('Keep matching text')}</button>
      </div>}{items('filters')}
    </>}
    transformations={<>
      <p className="compact-note">{t('Numeric field: {$name}. Applied in the order listed, between source and result filters. Updating a transform keeps its position.', { name: field })}</p>
      {chart === 'table' ? <p className="compact-note">{t('The bars above the table keep the original values.')}</p> : null}
      <div className="scatter-client-inputs">
        <label>{t('Scale factor')}<input type="number" step="any" aria-label={t('Client transform factor')} value={factor} onChange={(e) => setFactor(e.target.value)} /></label>
        <label>{t('Offset')}<input type="number" step="any" aria-label={t('Client transform offset')} value={offset} onChange={(e) => setOffset(e.target.value)} /></label>
      </div>
      <p className="compact-note">{t('value′ = value × {$factor} + ({$offset})', { factor: t.label(factor || '?'), offset: t.label(offset || '?') })}</p>
      {!valid(factor, offset) && <p role="alert" className="compact-note">{t('Enter finite numbers for factor and offset.')}</p>}
      <button type="button" data-testid="client-transform-affine" disabled={!valid(factor, offset)} onClick={() => apply(() => upsertTransformation({ id: `linear-${field}`, op: 'affine', input: field, output: field, factor: Number(factor), offset: Number(offset) }), 'transformation')}>{t('Apply linear transform')}</button>
      <label>{t('Difference direction')}<select aria-label={t('Difference direction')} value={direction} onChange={(e) => setDirection(e.target.value as typeof direction)}><option value="forward">{t('Forward: next − current')}</option><option value="backward">{t('Backward: current − previous')}</option></select></label>
      <label>{t('Missing neighbor')}<select aria-label={t('Missing neighbor')} value={missingValue} onChange={(e) => setMissingValue(e.target.value as typeof missingValue)}><option value="null">{t('Missing (null)')}</option><option value="zero">{t('Use zero')}</option></select></label>
      <label>{t('Partition by')}<select aria-label={t('Difference partition')} value={partitionBy} onChange={(e) => setPartitionBy(e.target.value)}><option value="">{t('All rows')}</option>{partitions.map(([key, label]) => <option key={key} value={key}>{t(label)}</option>)}</select></label>
      <label>{t('Difference order')}<select aria-label={t('Difference order')} value={orderBy} onChange={(event) => setOrderBy(event.target.value)}><option value="">{t('Source row order')}</option>{numericFields.map((key) => <option key={key}>{key}</option>)}</select></label>
      <p className="compact-note">{t('Differences use rows remaining after source filters, ordered by {$name}. To scale a difference, apply it before the linear transform.', { name: orderBy || t('source row') })}</p>
      <button type="button" data-testid="client-transform-delta" onClick={() => apply(() => upsertTransformation({ id: `difference-${field}`, op: 'difference', input: field, output: field, direction, missingValue, ...(partitionBy ? { partitionBy: [partitionBy] } : {}), ...(orderBy ? { orderBy } : {}) }), 'transformation')}>{t('Apply difference')}</button>
      <label>{t('Calculation')}<select aria-label={t('Client calculation')} value={calculation} onChange={(e) => setCalculation(e.target.value)}>
        {['abs', 'log', 'log10', 'sqrt', 'round', 'add', 'subtract', 'multiply', 'divide'].map((op) => <option key={op} value={op}>{t.known(op)}</option>)}
      </select></label>
      {['add', 'subtract', 'multiply', 'divide'].includes(calculation) && <label>{t('Other numeric field')}<select aria-label={t('Other numeric field')} value={otherField || field} onChange={(e) => setOtherField(e.target.value)}>{numericFields.map((key) => <option key={key}>{key}</option>)}</select></label>}
      <button type="button" onClick={() => apply(() => {
        const input: ClientDataExpression = { op: 'field', field };
        const expression: ClientDataExpression = ['add', 'subtract', 'multiply', 'divide'].includes(calculation)
          ? { op: calculation as 'add' | 'subtract' | 'multiply' | 'divide', left: input, right: { op: 'field', field: otherField || field } }
          : { op: calculation as 'abs' | 'log' | 'log10' | 'sqrt' | 'round', input };
        view.addTransformation({ id: nextId('calculate'), op: 'calculate', output: field, expression });
      }, 'transformation')}>{t('Apply calculation')}</button>
      {items('transformations')}
    </>}
    styles={<>
      <p className="compact-note">{t('Base styling')}</p>
      <div className="segmented-control" aria-label={t('Client pipeline base styling')}>
        {(['preserve', 'ignore'] as const).map((mode) => <button type="button" key={mode} data-testid={mode === 'preserve' ? 'client-style-dataset-base' : 'client-style-data-only'} aria-pressed={(state.sourceStyleMode ?? 'preserve') === mode} className={(state.sourceStyleMode ?? 'preserve') === mode ? 'is-active' : undefined} onClick={() => apply(() => view.replaceState({ ...view.exportState(), sourceStyleMode: mode }), 'style')}>{mode === 'preserve' ? t('Dataset styles') : t('Theme defaults')}</button>)}
      </div>
      <fieldset className="scatter-client-channels"><legend>{t('Compute channels')}</legend>
        <label><input type="checkbox" checked={colorEnabled} onChange={(e) => setColorEnabled(e.target.checked)} />{t('Color')}</label>
        <label><input type="checkbox" checked={opacityEnabled} onChange={(e) => setOpacityEnabled(e.target.checked)} />{t('Opacity')}</label>
      </fieldset>
      <label>{t('Color mapping')}<select aria-label={t('Client color mapping')} value={colorMode} onChange={(e) => setColorMode(e.target.value)}><option value="group">{t(texts.colors)}</option><option value="continuous">{t('Continuous numeric gradient')}</option></select></label>
      <p className="compact-note">{t(STYLE_NOTES[chart])}</p>
      <button type="button" data-testid="client-style-preset" disabled={!colorEnabled && !opacityEnabled} onClick={() => apply(() => {
        let low = Infinity; let high = -Infinity;
        const values = evaluation.fields[field]!.values;
        for (const row of evaluation.activeSourceIndices) { const v = Number(values[row]); if (Number.isFinite(v)) { low = Math.min(low, v); high = Math.max(high, v); } }
        if (!Number.isFinite(low)) { low = 0; high = 1; }
        const channels: ClientStyleRule['channels'] = {
          ...(colorEnabled ? { color: colorMode === 'group' ? { op: 'hashedColor' as const, field: category.field } : { op: 'continuous' as const, field, domain: [low, high > low ? high : low + 1] as const, range: ['#2855d9', '#f37252'] as const } } : {}),
          ...(opacityEnabled ? { opacity: { op: 'case' as const, branches: [{ when: flag, value: { op: 'constant' as const, value: 1 } }], fallback: { op: 'constant' as const, value: 0.35 } } } : {}),
        };
        view.addStyle({ id: nextId('style'), channels });
      }, 'style')}>{t('Use client-computed preset')}</button>{items('styles')}
    </>}
    diagnostics={<ClientPipelineState view={view} state={state} metrics={evaluation.metrics}
      filename={`${chart}-client-view.json`} uploads={uploads}
      onImport={(json) => { void apply(() => view.replaceState(JSON.parse(json) as ClientDataViewState), 'import'); }} />}
  />;
}
