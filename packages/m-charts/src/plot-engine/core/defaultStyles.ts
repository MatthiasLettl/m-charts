const installedStyles = new WeakMap<object, Map<string, { count: number; remove: () => void }>>();

/** Adds the default styles of one part to the document or shadow root, once for all plots in it. */
export function installDefaultStyles(host: HTMLElement, name: string, css: string): () => void {
  const root = typeof host.getRootNode === 'function' ? host.getRootNode() : host.ownerDocument;
  const target = root as (Document | ShadowRoot) & { adoptedStyleSheets?: CSSStyleSheet[] };
  let sheets = installedStyles.get(target);
  if (sheets === undefined) installedStyles.set(target, sheets = new Map());
  const installedSheets = sheets;
  let entry = sheets.get(name);
  if (entry === undefined) {
    let remove: () => void = () => undefined;
    const SheetCtor = (host.ownerDocument.defaultView ?? globalThis).CSSStyleSheet;
    if (Array.isArray(target.adoptedStyleSheets) && typeof SheetCtor === 'function' &&
        typeof SheetCtor.prototype.replaceSync === 'function') {
      // Constructed sheets avoid inline <style> elements, which strict CSPs block.
      const sheet = new SheetCtor();
      sheet.replaceSync(css);
      target.adoptedStyleSheets = [sheet, ...target.adoptedStyleSheets];
      remove = () => {
        target.adoptedStyleSheets = target.adoptedStyleSheets!.filter((item) => item !== sheet);
      };
    } else {
      const parent = 'head' in target && target.head ? target.head : target;
      if (typeof (parent as ParentNode).prepend === 'function') {
        const style = host.ownerDocument.createElement('style');
        style.setAttribute('data-m-charts', name);
        style.textContent = css;
        (parent as ParentNode).prepend(style);
        remove = () => style.remove();
      }
    }
    entry = { count: 0, remove };
    installedSheets.set(name, entry);
  }
  entry.count += 1;
  const installed = entry;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    installed.count -= 1;
    if (installed.count === 0) {
      installed.remove();
      installedSheets.delete(name);
    }
  };
}
