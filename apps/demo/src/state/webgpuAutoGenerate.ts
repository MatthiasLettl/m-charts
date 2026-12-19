import { useEffect } from 'react';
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

type DatasetStatus = 'error' | 'generating' | 'loaded' | 'loading' | 'missing';

/**
 * Starts the generation once for an auto-generate link and removes the
 * parameter, so a reload or a later deletion never regenerates on its own.
 */
export function useWebgpuAutoGenerate({
  datasetStatus,
  generate,
  pointCount,
  searchParams,
  setSearchParams,
}: {
  datasetStatus: DatasetStatus;
  generate: (options: { automatic: true }) => void;
  pointCount: number | null;
  searchParams: URLSearchParams;
  setSearchParams: SetURLSearchParams;
}): void {
  const requested =
    searchParams.get(WEBGPU_AUTO_GENERATE_PARAM) === WEBGPU_AUTO_GENERATE_VALUE;
  useEffect(() => {
    if (!requested || datasetStatus === 'loading' || datasetStatus === 'generating') {
      return;
    }
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.delete(WEBGPU_AUTO_GENERATE_PARAM);
        return next;
      },
      { replace: true },
    );
    if (
      datasetStatus === 'missing' &&
      pointCount !== null &&
      pointCount <= WEBGPU_AUTO_GENERATE_MAX_POINTS
    ) {
      generate({ automatic: true });
    }
  }, [datasetStatus, generate, pointCount, requested, setSearchParams]);
}
