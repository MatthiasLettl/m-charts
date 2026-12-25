/** Unlike timers, messages are not delayed in nested calls or background tabs. */
export function yieldToPage(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/** Work this long at once still leaves time for input and drawing. */
const MAX_WORK_MS = 10;

/** Returns a function that waits for the page when the work since the last pause took too long. */
export function createPauses(): () => Promise<void> | undefined {
  let last = performance.now();
  return () => performance.now() - last < MAX_WORK_MS ? undefined : yieldToPage().then(() => { last = performance.now(); });
}
