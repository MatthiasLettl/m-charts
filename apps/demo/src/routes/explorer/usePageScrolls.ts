import { useSyncExternalStore } from 'react';

const root = document.documentElement;
const read = () => root.scrollHeight > root.clientHeight + 1;

function subscribe(listener: () => void) {
  const observer = new ResizeObserver(listener);
  observer.observe(root);
  observer.observe(document.body);
  window.addEventListener('resize', listener);
  return () => {
    observer.disconnect();
    window.removeEventListener('resize', listener);
  };
}

/** Whether the page is taller than the window, and so needs the wheel for itself. */
export const usePageScrolls = () => useSyncExternalStore(subscribe, read);
