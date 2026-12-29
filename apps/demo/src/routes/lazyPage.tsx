import { type ComponentType, lazy, useState } from 'react';

/**
 * A component whose code comes later. Once `load` is done, it renders at once. When React itself has to wait for the code,
 * it shows an empty page first, and then holds back the next picture for 300 ms, which is `FALLBACK_THROTTLE_MS` of react-dom.
 */
export function createLazyPage(loadCode: () => Promise<ComponentType>): { readonly load: () => Promise<unknown>; readonly Page: ComponentType } {
  let loaded: ComponentType | undefined;
  const load = async () => {
    loaded = await loadCode();
    return { default: loaded };
  };
  const LazyPage = lazy(load);
  return {
    load,
    Page: function Page() {
      // `lazy` waits at least once, even for code that is there.
      const [Content] = useState(() => loaded ?? LazyPage);
      return <Content />;
    },
  };
}
