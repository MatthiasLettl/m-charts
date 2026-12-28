/** More would not help either, for example when the memory is not enough for the chart. */
const MAX_RESTARTS = 3;

interface DeviceLifecycle {
  onContextLost?(info: GPUDeviceLostInfo): void;
  onContextRestored?(): void;
  onError?(error: unknown): void;
}

/** Work on a lost device can end just before the loss is known. */
const nextTask = () => new Promise<void>((resolve) => { setTimeout(resolve); });

/**
 * Starts a chart again each time its device is lost. After several starts in a row without a
 * picture, it reports an error instead. `waitForPicture` is for charts that draw after `start`.
 */
export function createDeviceRestart(
  start: () => Promise<void>, lifecycle: DeviceLifecycle | undefined, waitForPicture = () => Promise.resolve(),
) {
  let losses = 0;
  let restarts = 0;
  return async (info: GPUDeviceLostInfo): Promise<void> => {
    const loss = ++losses;
    lifecycle?.onContextLost?.(info);
    if (info.reason === 'destroyed') return;
    try {
      if (restarts === MAX_RESTARTS) {
        throw new Error('The graphics card was lost several times before the chart was drawn. Its memory may not be enough.');
      }
      // The first restart comes at once. After that, a driver may need a moment.
      if (restarts > 0) await new Promise((resolve) => { setTimeout(resolve, restarts * 1_000); });
      restarts += 1;
      await start().finally(nextTask);
      if (loss !== losses) return;
      lifecycle?.onContextRestored?.();
      void waitForPicture().then(nextTask).then(() => { if (loss === losses) restarts = 0; }, () => undefined);
    } catch (error) {
      if (loss === losses) lifecycle?.onError?.(error);
    }
  };
}
