import type { DeviceInfo } from './describeReport.ts';
import type { TestReport } from './runDeviceTest.ts';

const KEY = 'm-charts-lab-test';

type Store = Pick<Storage, 'getItem' | 'removeItem' | 'setItem'>;
export interface TestResult {
  readonly device: DeviceInfo;
  readonly report: TestReport;
}

/** Private windows and strict settings can refuse the storage. Then a crash just stays unknown. */
const attempt = <T,>(action: () => T): T | null => {
  try {
    return action();
  } catch {
    return null;
  }
};

/** Remembers the result so far, so that a page that was closed by the browser can still show it. Another tab may test at the same time. */
export const createCrashGuard = (getStore: () => Store = () => sessionStorage) => ({
  clear: () => { attempt(() => getStore().removeItem(KEY)); },
  /** `result` is what to show in case that the browser closes the page from here on. */
  enter: (result: TestResult) => { attempt(() => getStore().setItem(KEY, JSON.stringify(result))); },
  /** The result of a test that never finished, or null. */
  read(): TestResult | null {
    const result = attempt(() => JSON.parse(getStore().getItem(KEY) ?? 'null') as TestResult | null);
    // Older versions only stored a number.
    return Array.isArray(result?.report?.steps) ? result : null;
  },
});
