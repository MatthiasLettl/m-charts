import { createClientDataFingerprint, keepListFingerprint } from '../../client-data-view/core/fingerprint.js';
import { continues, markAppended } from '../../plot-engine/core/appendedRows.js';
import { extendColumn } from '../../plot-engine/core/growingColumn.js';
import { createBlockReader, measureColumn } from '../../client-data-view/core/columnScan.js';
import { decodeClientField, projectClientField, type ClientProjection } from '../../client-data-view/core/encoding.js';
import { extendEvaluation } from '../../client-data-view/core/evaluation.js';
import { getFormula, isFormulaField, setValueRows } from '../../client-data-view/core/formulaColumn.js';
import { getStylePaints } from '../../client-data-view/core/styles.js';
import {
  createClientDataView, type ClientDataField, type ClientDataSet,
  type ClientDataView, type ClientDataViewEvaluation, type CreateClientDataViewOptions,
} from '../../client-data-view/index.js';
import { composeClientRowColors, createClientRowPainting } from '../../client-data-view/core/chartProjection.js';
import type { ParallelAxisDomain, ParallelBuffers, ParallelRawValuesByAxis, ParallelStyleBuffers } from './buffers.js';
import { partlyShownColumns } from './columnRange.js';
import { changeAxisMetadata, createTimeField, getAxisTimes } from './axisTimes.js';
import { boundParallelBuffers } from './keptLineCounts.js';
import { createPaintedStyles, getPaintedRows } from './paintedStyles.js';
import { hasMovedAxes } from './movedAxes.js';

export interface ParallelClientViewBinding {
  readonly view: ClientDataView;
  readonly fieldByAxis?: Readonly<Record<string, string>>;
}
export interface CreateParallelClientDataViewOptions {
  readonly buffers: ParallelBuffers;
  /** Compute a content/identity fingerprint once when no server version is supplied. */
  readonly fingerprint?: boolean;
  readonly datasetKey?: string;
  readonly datasetVersion?: string;
  readonly fields?: Readonly<Record<string, ClientDataField>>;
  readonly state?: CreateClientDataViewOptions['state'];
  readonly asyncEvaluator?: CreateClientDataViewOptions['asyncEvaluator'];
  readonly onListenerError?: CreateClientDataViewOptions['onListenerError'];
}
export interface ParallelClientViewEvaluation extends ClientDataViewEvaluation {
  readonly buffers: ParallelBuffers;
  readonly sourceStyleMode: 'preserve' | 'ignore';
}

const decodedSources = new WeakMap<object, ParallelRawValuesByAxis[string]>();

export function createParallelClientDataSet(options: CreateParallelClientDataViewOptions): ClientDataSet {
  const { buffers } = options;
  const fields: Record<string, ClientDataField> = { ...options.fields };
  for (const key of buffers.axisOrder) {
    if (fields[key] !== undefined) continue;
    const metadata = buffers.axisMetadataByAxis?.[key];
    const kind = metadata?.kind ?? 'numeric';
    const raw = buffers.rawValuesByAxis[key]!;
    const times = getAxisTimes(metadata);
    const field = times === undefined ? { kind, values: decodeClientField(raw, metadata, true).values } : createTimeField(times);
    if (field.values !== raw) decodedSources.set(field.values, raw);
    if (times !== undefined) keepListFingerprint(field.values);
    fields[key] = field;
  }
  return { fields, rowCount: buffers.recordCount, datasetKey: options.datasetKey, datasetVersion: options.datasetVersion ?? (options.fingerprint ? createClientDataFingerprint({ fields, rowCount: buffers.recordCount }, buffers.ids) : undefined) };
}
export function createParallelClientDataView(options: CreateParallelClientDataViewOptions): ClientDataView {
  return createClientDataView({ dataset: createParallelClientDataSet(options), state: options.state, asyncEvaluator: options.asyncEvaluator, onListenerError: options.onListenerError });
}
/** An axis with other values than the ones of the source buffers. */
interface ProjectedAxis {
  readonly domain: ParallelAxisDomain;
  readonly field: ClientDataField;
  readonly metadata: NonNullable<ParallelBuffers['axisMetadataByAxis']>[string];
  readonly projection: ClientProjection;
  readonly values: ParallelRawValuesByAxis[string];
}
const caches = new WeakMap<ParallelClientViewBinding, {
  axes: ReadonlyMap<string, ProjectedAxis>; evaluation: ClientDataViewEvaluation; source: ParallelBuffers; mapping: string;
  coordinates: ParallelBuffers; result: ParallelClientViewEvaluation; fallback: string;
}>();

export function evaluateParallelClientView(
  binding: ParallelClientViewBinding, source: ParallelBuffers,
  defaultColor: readonly number[] = [25, 95, 170, 255],
): ParallelClientViewEvaluation {
  const evaluation = binding.view.evaluate();
  if (evaluation.metrics.rowCount !== source.recordCount) throw new TypeError('Parallel client view row count does not match source buffers.');
  const known = caches.get(binding);
  const isMoved = known !== undefined && known.source !== source && hasMovedAxes(source, known.source);
  const previous = known?.source === source || isMoved ? known : undefined;
  const mapping = JSON.stringify(binding.fieldByAxis);
  /** The last result is right for the first rows. */
  const first = known !== undefined && previous === undefined && known.mapping === mapping &&
    continues(source, known.source) && continues(evaluation, known.evaluation) ? known : undefined;
  const axes = new Map<string, ProjectedAxis>();
  for (const key of source.axisOrder) {
    const field = evaluation.fields[binding.fieldByAxis?.[key] ?? key];
    if (field === undefined) throw new TypeError(`Parallel client-view field for "${key}" is missing.`);
    if (!isFormulaField(field) && [field.values, decodedSources.get(field.values)].includes(source.rawValuesByAxis[key])) continue;
    axes.set(key, projectAxis(field, source, key, previous?.axes.get(key), first?.axes.get(key)?.projection));
  }
  // Nothing about the lines but their rows changes with a filter, so a chart keeps what it has of them.
  const isSame = previous !== undefined && previous.mapping === mapping && previous.axes.size === axes.size && [...axes].every(([key, axis]) => previous.axes.get(key) === axis);
  const overlay = <T>(all: Readonly<Record<string, T>> | undefined, pick: (axis: ProjectedAxis) => T) =>
    ({ ...all, ...Object.fromEntries([...axes].map(([key, axis]) => [key, pick(axis)])) });
  const { axisOrder, webglSegmentBuffers, webgpuPackedData } = source;
  const coordinates = isSame ? isMoved ? { ...previous.coordinates, axisOrder, ...(axes.size === 0 && { webglSegmentBuffers, webgpuPackedData }) } : previous.coordinates : axes.size === 0 ? source : {
    ...source, axisMetadataByAxis: overlay(source.axisMetadataByAxis, ({ metadata }) => metadata), domainsByAxis: overlay(source.domainsByAxis, ({ domain }) => domain),
    rawValuesByAxis: overlay(source.rawValuesByAxis, ({ values }) => values),
    normalizedValuesDerivedFromRaw: true, normalizedValuesByAxis: {}, webgpuPackedData: undefined, webglSegmentBuffers: undefined,
  };
  const sourceStyleMode = binding.view.getState().sourceStyleMode ?? 'preserve';
  const fallback = JSON.stringify(defaultColor);
  const reuseStyles = previous !== undefined && previous.result.sourceStyleMode === sourceStyleMode && previous.fallback === fallback && hasSameColors(previous.result.styles, evaluation.styles);
  let styleBuffers = reuseStyles ? previous.result.buffers.styleBuffers : undefined;
  if (!reuseStyles) {
    if (evaluation.styles.color === undefined && evaluation.styles.opacity === undefined) {
      styleBuffers = sourceStyleMode === 'preserve' ? source.styleBuffers : undefined;
    } else {
      const colorArgs = [evaluation, sourceStyleMode === 'preserve', source.styleBuffers?.color, false, defaultColor, source.styleBuffers?.opacity] as const;
      const painting = createClientRowPainting(...colorArgs, true);
      const known = first?.result.sourceStyleMode === sourceStyleMode && first.fallback === fallback ? first.result.buffers.styleBuffers : undefined;
      styleBuffers = painting === null ? undefined : createPaintedStyles(painting, source.recordCount, known);
      styleBuffers ??= composeStyles((from) => composeClientRowColors(...colorArgs, from), source.recordCount, known);
    }
  }
  const result = extendEvaluation(evaluation, { sourceStyleMode, buffers: { ...coordinates, activeMask: evaluation.activeMask, styleBuffers,
    // Packed pages encode source styles; transformed styling must be repacked.
    webgpuPackedData: styleBuffers === source.styleBuffers ? coordinates.webgpuPackedData : undefined,
  } });
  boundParallelBuffers.add(result.buffers);
  setValueRows(result.buffers, source.axisOrder.map((key) => [result.buffers.rawValuesByAxis[key]!, evaluation.fields[binding.fieldByAxis?.[key] ?? key]]));
  if (first !== undefined) {
    markAppended(evaluation.activeMask, first.result.activeMask);
    markAppended(result.buffers, first.result.buffers);
  }
  caches.set(binding, { axes, evaluation, source, mapping, coordinates, result, fallback });
  return result;
}

/** Gives the same axis back if neither its values nor its domain are other ones. `first` has the first rows. */
function projectAxis(
  field: ClientDataField, source: ParallelBuffers, key: string, previous: ProjectedAxis | undefined, first: ClientProjection | undefined,
): ProjectedAxis {
  if (previous?.field === field) return previous;
  const given = source.axisMetadataByAxis?.[key];
  const raw = source.rawValuesByAxis[key]!;
  const projection = projectClientField(field, raw, given, first, true);
  const { encoding } = projection;
  // A formula can turn times into numbers. Their origin and texts have nothing to do with these.
  const isOther = given !== undefined && projection.changed && encoding.kind !== given.kind;
  const sourceMetadata = isOther ? { domain: given.domain, key, kind: 'numeric', label: given.label, source: given.source, unit: given.unit } as const : given;
  const values = projection.values as ParallelRawValuesByAxis[string];
  // An axis that was filled again keeps its categories, and shows all of its new numbers.
  const isMeasured = !projection.changed && values !== raw && field.kind !== 'boolean' && field.kind !== 'categorical';
  const { max, min } = (isMeasured ? measureColumn(values.length, createBlockReader(values)) : projection.changed ? encoding.domain : source.domainsByAxis[key]) ?? { max: 1, min: 0 };
  if (isFormulaField(field) && previous?.values === values && previous.domain.max === max && previous.domain.min === min) return previous;
  if (getFormula(field) !== undefined) partlyShownColumns.add(values);
  const domain = { max, min, span: max - min };
  const metadata = changeAxisMetadata(sourceMetadata, { ...(encoding !== given && encoding), domain,
    ...(encoding.datetimeOriginNs !== undefined && { datetimeOriginNsBigInt: BigInt(encoding.datetimeOriginNs) }),
  } as Partial<ProjectedAxis['metadata']>);
  return { domain, field, projection, values, metadata };
}

/** `known` has the colors of the first rows. */
function composeStyles(
  compose: (from: number) => Uint8Array | undefined, rowCount: number, known: ParallelStyleBuffers | undefined,
): ParallelStyleBuffers | undefined {
  // Arrays of few rows have no colors where a filter hides them.
  const before = known === undefined || getPaintedRows(known) !== undefined ? undefined : known.color as Uint8Array;
  const from = before === undefined ? 0 : Math.floor(before.length / 128) * 32;
  const added = compose(from);
  if (added === undefined) return undefined;
  let color = added;
  if (before !== undefined) {
    color = extendColumn(before, rowCount * 4, from * 4);
    color.set(added, from * 4);
  }
  const styles: ParallelStyleBuffers = { color, colorFormat: 'rgba8', opacity: new Float32Array(0), styledRecordCount: rowCount };
  if (before !== undefined) markAppended(styles, known!);
  return styles;
}

/** Whether all rows have the colors that they had. Only the ones of a painting do not depend on the visible rows. */
function hasSameColors(left: ClientDataViewEvaluation['styles'], right: ClientDataViewEvaluation['styles']): boolean {
  return left === right || ([[left.color, right.color], [left.opacity, right.opacity]] as const).every(([before, after]) =>
    before === after || before !== undefined && after !== undefined && getStylePaints(before) !== undefined && getStylePaints(before) === getStylePaints(after));
}
