import { createClientDataFingerprint } from '../../client-data-view/core/fingerprint.js';
import { decodeClientField, projectClientField } from '../../client-data-view/core/encoding.js';
import { extendEvaluation } from '../../client-data-view/core/evaluation.js';
import { getFormula } from '../../client-data-view/core/formulaColumn.js';
import {
  createClientDataView, type ClientDataField, type ClientDataSet,
  type ClientDataView, type ClientDataViewEvaluation, type CreateClientDataViewOptions,
} from '../../client-data-view/index.js';
import { composeClientRowColors, createClientRowPainting } from '../../client-data-view/core/chartProjection.js';
import type { ParallelBuffers, ParallelRawValuesByAxis } from './buffers.js';
import { boundParallelBuffers } from './keptLineCounts.js';
import { createPaintedStyles } from './paintedStyles.js';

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
    const { values } = decodeClientField(raw, metadata, true);
    if (values !== raw) decodedSources.set(values, raw);
    fields[key] = { kind, values };
  }
  return { fields, rowCount: buffers.recordCount, datasetKey: options.datasetKey, datasetVersion: options.datasetVersion ?? (options.fingerprint ? createClientDataFingerprint({ fields, rowCount: buffers.recordCount }, buffers.ids) : undefined) };
}
export function createParallelClientDataView(options: CreateParallelClientDataViewOptions): ClientDataView {
  return createClientDataView({ dataset: createParallelClientDataSet(options), state: options.state, asyncEvaluator: options.asyncEvaluator, onListenerError: options.onListenerError });
}
const caches = new WeakMap<ParallelClientViewBinding, {
  source: ParallelBuffers; fields: ClientDataViewEvaluation['fields']; mapping: string;
  coordinates: ParallelBuffers; result: ParallelClientViewEvaluation; fallback: string;
}>();
export function evaluateParallelClientView(
  binding: ParallelClientViewBinding, source: ParallelBuffers,
  defaultColor: readonly number[] = [25, 95, 170, 255],
): ParallelClientViewEvaluation {
  const evaluation = binding.view.evaluate();
  if (evaluation.metrics.rowCount !== source.recordCount) throw new TypeError('Parallel client view row count does not match source buffers.');
  const previous = caches.get(binding);
  const mapping = JSON.stringify(binding.fieldByAxis);
  let coordinates = previous?.source === source && previous.fields === evaluation.fields && previous.mapping === mapping
    ? previous.coordinates : undefined;
  if (coordinates === undefined) {
    let coordinatesChanged = false;
    const rawValuesByAxis: ParallelRawValuesByAxis = {};
    const domainsByAxis = { ...source.domainsByAxis };
    const axisMetadataByAxis = { ...source.axisMetadataByAxis };
    for (const key of source.axisOrder) {
      const field = evaluation.fields[binding.fieldByAxis?.[key] ?? key];
      if (field === undefined) throw new TypeError(`Parallel client-view field for "${key}" is missing.`);
      const metadata = source.axisMetadataByAxis?.[key];
      if (getFormula(field) === undefined && [field.values, decodedSources.get(field.values)].includes(source.rawValuesByAxis[key])) { rawValuesByAxis[key] = source.rawValuesByAxis[key]!; continue; }
      coordinatesChanged = true;
      const projection = projectClientField(field, source.rawValuesByAxis[key]!, metadata);
      const output = projection.values instanceof Float64Array || projection.values instanceof Float32Array ? projection.values : Float64Array.from(projection.values);
      rawValuesByAxis[key] = output;
      const range = projection.encoding.domain ?? { min: 0, max: 1 };
      const domain = { ...range, span: range.max - range.min };
      domainsByAxis[key] = domain;
      axisMetadataByAxis[key] = { ...metadata, ...projection.encoding, domain,
        ...(projection.encoding.datetimeOriginNs === undefined ? {} : { datetimeOriginNsBigInt: BigInt(projection.encoding.datetimeOriginNs) }),
      } as NonNullable<ParallelBuffers['axisMetadataByAxis']>[string];

    }
    coordinates = !coordinatesChanged ? source : { ...source, rawValuesByAxis, domainsByAxis, axisMetadataByAxis,
      normalizedValuesDerivedFromRaw: true, normalizedValuesByAxis: {}, webgpuPackedData: undefined, webglSegmentBuffers: undefined };
  }
  const sourceStyleMode = binding.view.getState().sourceStyleMode ?? 'preserve';
  const fallback = JSON.stringify(defaultColor);
  const reuseStyles = previous?.source === source && previous.result.styles === evaluation.styles && previous.result.sourceStyleMode === sourceStyleMode && previous.fallback === fallback;
  let styleBuffers = reuseStyles ? previous.result.buffers.styleBuffers : undefined;
  if (!reuseStyles) {
    if (evaluation.styles.color === undefined && evaluation.styles.opacity === undefined) {
      styleBuffers = sourceStyleMode === 'preserve' ? source.styleBuffers : undefined;
    } else {
      const colorArgs = [evaluation, sourceStyleMode === 'preserve', source.styleBuffers?.color, false, defaultColor, source.styleBuffers?.opacity] as const;
      const painting = createClientRowPainting(...colorArgs, true);
      styleBuffers = painting === null ? undefined : createPaintedStyles(painting, source.recordCount);
      const color = styleBuffers === undefined ? composeClientRowColors(...colorArgs) : undefined;
      if (color !== undefined) styleBuffers = { color, colorFormat: 'rgba8', opacity: new Float32Array(0), styledRecordCount: source.recordCount };
    }
  }
  const result = extendEvaluation(evaluation, { sourceStyleMode, buffers: { ...coordinates, activeMask: evaluation.activeMask, styleBuffers,
    // Packed pages encode source styles; transformed styling must be repacked.
    webgpuPackedData: styleBuffers === source.styleBuffers ? coordinates.webgpuPackedData : undefined,
  } });
  boundParallelBuffers.add(result.buffers);
  caches.set(binding, { source, fields: evaluation.fields, mapping, coordinates, result, fallback });
  return result;
}
