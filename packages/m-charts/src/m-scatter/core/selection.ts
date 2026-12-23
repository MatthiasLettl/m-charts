import {
  createXySelectionState as createFastScatterSelectionState,
  ensureSortedUniqueSelectionSourceIndices,
  mergeXySelectionSourceIndices as mergeFastScatterSelectionSourceIndices,
  type CreateXySelectionStateOptions as CreateFastScatterSelectionStateOptions,
  type XySelectionState as FastScatterSelectionState,
} from '../../xy-plot/core/selection.js';
import {
  materializeFastScatterBubbleSourceIndices,
  materializeFastScatterHeatmapCellSourceIndices,
} from './aggregation.js';
import type {
  FastScatterBubbleSubplotAggregation,
  FastScatterHeatmapSubplotAggregation,
  FastScatterPointColumns,
  FastScatterSelectionKind,
} from './types.js';

export interface ResolveFastScatterAggregateSelectionOptions
  extends CreateFastScatterSelectionStateOptions {
  readonly currentSourceIndices?: Uint32Array;
  readonly preserveEmptyReplace?: boolean;
  readonly selectionKind?: FastScatterSelectionKind;
}

export interface FastScatterAggregateSelectionResult
  extends FastScatterSelectionState {
  readonly empty: boolean;
}

export function applyFastScatterAggregateSelection(
  aggregateSourceIndices: Uint32Array,
  options: ResolveFastScatterAggregateSelectionOptions = {},
): Uint32Array {
  const currentSourceIndices = options.currentSourceIndices ?? new Uint32Array(0);
  const selectionKind = options.selectionKind ?? 'replace';
  const preserveEmptyReplace = options.preserveEmptyReplace ?? true;
  const normalizedAggregate = ensureSortedUniqueSelectionSourceIndices(
    aggregateSourceIndices,
  );

  if (selectionKind === 'append') {
    return mergeFastScatterSelectionSourceIndices(
      currentSourceIndices,
      normalizedAggregate,
    );
  }

  if (preserveEmptyReplace && normalizedAggregate.length === 0) {
    return ensureSortedUniqueSelectionSourceIndices(currentSourceIndices);
  }

  return normalizedAggregate;
}

export function selectFastScatterBubbleAggregateSourceIndices(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  aggregation: FastScatterBubbleSubplotAggregation,
  aggregateIndex: number,
  options: ResolveFastScatterAggregateSelectionOptions = {},
): FastScatterAggregateSelectionResult {
  const aggregateSourceIndices = materializeFastScatterBubbleSourceIndices(
    aggregation,
    aggregateIndex,
  );
  const sourceIndices = applyFastScatterAggregateSelection(
    aggregateSourceIndices,
    options,
  );

  return {
    ...createFastScatterSelectionState(columns, sourceIndices, options),
    empty: aggregateSourceIndices.length === 0,
  };
}

export function selectFastScatterHeatmapCellSourceIndices(
  columns: Pick<FastScatterPointColumns, 'ids' | 'sourceIndex'>,
  aggregation: FastScatterHeatmapSubplotAggregation,
  cellIndex: number,
  options: ResolveFastScatterAggregateSelectionOptions = {},
): FastScatterAggregateSelectionResult {
  const aggregateSourceIndices = materializeFastScatterHeatmapCellSourceIndices(
    aggregation,
    cellIndex,
  );
  const sourceIndices = applyFastScatterAggregateSelection(
    aggregateSourceIndices,
    options,
  );

  return {
    ...createFastScatterSelectionState(columns, sourceIndices, options),
    empty: aggregateSourceIndices.length === 0,
  };
}

export {
  selectXySourceIndicesInBounds as selectFastScatterSourceIndicesInBounds,
  estimateXySelectionCandidateCount as estimateFastScatterSelectionCandidateCount,
  selectXySourceIndicesInPolygon as selectFastScatterSourceIndicesInPolygon,
  createRowTest,
  getXySelectionPolygonBounds as getFastScatterSelectionPolygonBounds,
  isPointInPolygon as isFastScatterPointInPolygon,
  createXySelectionState as createFastScatterSelectionState,
  mergeXySelectionSourceIndices as mergeFastScatterSelectionSourceIndices,
  normalizeSelectionSourceIndices,
  materializeXySelectedIdSample as materializeFastScatterSelectedIdSample,
  materializeXySelectedIds as materializeFastScatterSelectedIds,
  serializeXySelectedIdsForExport as serializeFastScatterSelectedIdsForExport,
  materializeXySelectedRecords as materializeFastScatterSelectedRecords,
  serializeXySelectedRecordsForExport as serializeFastScatterSelectedRecordsForExport,
} from '../../xy-plot/core/selection.js';
export type {
  XySelectionBounds as FastScatterSelectionBounds,
  XySelectionPoint as FastScatterSelectionPoint,
  XySelectionPolygon as FastScatterSelectionPolygon,
  XyPolygonSelectionDiagnostics as FastScatterPolygonSelectionDiagnostics,
  XyPolygonSelectionResult as FastScatterPolygonSelectionResult,
  XySelectionState as FastScatterSelectionState,
  XySelectedRecord as FastScatterSelectedRecord,
  CreateXySelectionStateOptions as CreateFastScatterSelectionStateOptions,
  SelectionColumns,
} from '../../xy-plot/core/selection.js';
