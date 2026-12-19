import { useLayoutEffect } from 'react';
import type { SetURLSearchParams } from 'react-router-dom';

/**
 * `?generate=auto` (set by the overview links) lets the WebGPU scatter and
 * parallel routes create a missing default dataset right away instead of
 * showing the "Generate" step. Larger sizes keep the explicit step because
 * they use far more browser storage.
 */
export const WEBGPU_AUTO_GENERATE_PARAM = 'generate';
export const WEBGPU_AUTO_GENERATE_VALUE = 'auto';
/** About 8 MB of IndexedDB storage. */
export const WEBGPU_AUTO_GENERATE_MAX_POINTS = 1_000_000;

export type WebgpuDatasetStatus = 'error' | 'generating' | 'loaded' | 'loading' | 'missing';
export type WebgpuAutoGenerateAction = 'generate' | 'none' | 'strip';

/**
 * Pure decision for one render: wait while the dataset is loading or being
 * generated, generate a missing dataset up to the size limit, and otherwise
 * just drop the one-shot parameter.
 */
export function decideWebgpuAutoGenerate({
  datasetStatus,
  enabled,
  pointCount,
  requested,
}: {
  datasetStatus: WebgpuDatasetStatus;
  enabled: boolean;
  pointCount: number | null;
  requested: boolean;
}): WebgpuAutoGenerateAction {
  if (!enabled || !requested) return 'none';
  if (datasetStatus === 'loading' || datasetStatus === 'generating') return 'none';
  if (
    datasetStatus === 'missing' &&
    pointCount !== null &&
    pointCount <= WEBGPU_AUTO_GENERATE_MAX_POINTS
  ) {
    return 'generate';
  }
  return 'strip';
}

/**
 * Starts the generation once for an auto-generate link and removes the
 * parameter, so a reload or a later deletion never regenerates on its own.
 * Returns true while a generation is about to start, so the route can show
 * the automatic progress screen instead of flashing the Generate step.
 */
export function useWebgpuAutoGenerate({
  datasetStatus,
  enabled,
  generate,
  pointCount,
  searchParams,
  setSearchParams,
}: {
  datasetStatus: WebgpuDatasetStatus;
  enabled: boolean;
  generate: (options: { automatic: true }) => void;
  pointCount: number | null;
  searchParams: URLSearchParams;
  setSearchParams: SetURLSearchParams;
}): boolean {
  const action = decideWebgpuAutoGenerate({
    datasetStatus,
    enabled,
    pointCount,
    requested: searchParams.get(WEBGPU_AUTO_GENERATE_PARAM) === WEBGPU_AUTO_GENERATE_VALUE,
  });
  // Layout effect: the switch to "generating" lands before the browser paints.
  useLayoutEffect(() => {
    if (action === 'none') return;
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete(WEBGPU_AUTO_GENERATE_PARAM);
        return next;
      },
      { replace: true },
    );
    if (action === 'generate') generate({ automatic: true });
  }, [action, generate, setSearchParams]);
  return action === 'generate';
}
