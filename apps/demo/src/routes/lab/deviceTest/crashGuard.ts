const KEY = 'm-charts-lab-test';

type Store = Pick<Storage, 'getItem' | 'removeItem' | 'setItem'>;

/** Private windows and strict settings can refuse the storage. Then a crash just stays unknown. */
const attempt = <T,>(action: () => T): T | null => {
  try {
    return action();
  } catch {
    return null;
  }
};

/** Remembers the running level, so that a page that was closed by the browser can tell where it ended. Another tab may test at the same time. */
export const createCrashGuard = (getStore: () => Store = () => sessionStorage) => ({
  clear: () => { attempt(() => getStore().removeItem(KEY)); },
  enter: (count: number) => { attempt(() => getStore().setItem(KEY, String(count))); },
  /** The level that never finished, or null. */
  read(): number | null {
    const count = Number(attempt(() => getStore().getItem(KEY)) ?? Number.NaN);
    return Number.isFinite(count) && count > 0 ? count : null;
  },
});
