/**
 * Draws the scenes of the start page that `scripts/capture-clips.ts` films picture by picture. It opens them in
 * development. No page of the demo loads this file.
 */
import { createScatterClientDataView } from '@matthiaslettl/m-charts';

import { createLazyIndexedArray } from '../data/identity.ts';
import { createRoutes, earthMaker } from '../data/lab/earth.ts';
import type { Stars } from '../data/lab/galaxy.ts';
import { colorStars, loadStars } from '../data/lab/loadLabRows.ts';
import { describeRule, type Rule } from '../data/lab/rules.ts';
import { loadRows } from '../data/loadRows.ts';
import { easeInOut, getFlightPlace, type Place } from '../routes/lab/camera.ts';
import { createGlobe } from '../routes/lab/globePlot.ts';
import { BLEED, createSky, getSkyTheme } from '../routes/lab/skyPlot.ts';
import { getClipRule } from '../routes/overview/clipRule.ts';
import { createFrameMeter } from '../state/frameMeter.ts';

declare global {
  interface Window {
    /** Shows the scene as it is after a share of its time, from 0 to 1. */
    showClip: (share: number) => void;
  }
}

const ROWS = 10_000_000;
const MAX_BLUR_PX = 1.6;
const { signal } = new AbortController();
const renderer = 'webgpu';
const stage = document.querySelector<HTMLElement>('#stage')!;
const isTall = stage.clientHeight > stage.clientWidth;
const meter = createFrameMeter();
const fail = (error: unknown) => { throw error; };

function addHost(style: Partial<CSSStyleDeclaration> = {}): HTMLElement {
  const host = document.createElement('div');
  Object.assign(host.style, { position: 'absolute' }, style);
  stage.append(host);
  return host;
}
const addSkyHost = () => addHost(Object.fromEntries(Object.entries(BLEED).map(([side, value]) => [side, `${value}px`])));
const toColumns = ({ size, x, y }: Stars) => ({ ids: createLazyIndexedArray(x.length, String), size, x, y: { y } });
/** How far a part of the scene is. */
const part = (share: number, start: number, end: number) => Math.min(1, Math.max(0, (share - start) / (end - start)));

const SCENES: Readonly<Record<string, () => Promise<Window['showClip']>>> = {
  /** From all stars to single ones in an arm. */
  async galaxy() {
    const stars = await loadStars(ROWS, signal);
    const color = await colorStars(stars.kelvin, true, signal);
    const sky = await createSky(addSkyHost(), {
      canvasLabel: '', columns: { ...toColumns(stars), color, colorFormat: 'rgba32' }, fail, meter, radius: isTall ? 0.62 : 0.8, renderer, signal, theme: getSkyTheme('dark'),
    });
    const [from, to]: Place[] = [sky.home(), { span: 0.12, x: 0.79, y: -0.41 }];
    /** How many stars are in the picture, from every hundredth one. */
    const count = () => {
      const { x: { max, min }, yByPlot } = sky.plot.commands.getStateSnapshot().viewport;
      const y = yByPlot[sky.plotId]!;
      let visible = 0;
      for (let row = 0; row < ROWS; row += 100) {
        if (stars.x[row]! >= min && stars.x[row]! <= max && stars.y[row]! >= y.min && stars.y[row]! <= y.max) visible += 100;
      }
      return visible;
    };
    return (share) => {
      const way = part(share, 0.06, 0.92);
      sky.show(getFlightPlace(from!, to!, easeInOut(way)));
      // From a million stars on, the chart draws each one instead of their density. They start as bright as it was, not with a flash.
      const visible = count();
      sky.plot.update({ opacityScale: visible > 1_000_000 ? 1 : Math.min(1, (isTall ? 0.22 : 0.33) * (1_000_000 / visible) ** 0.7) });
      // Fast stars blur, as on any film. Sharp ones would take several times the data.
      const speed = 4 * Math.min(way, 1 - way) ** 2;
      stage.style.filter = `blur(${(speed * MAX_BLUR_PX).toFixed(2)}px)`;
    };
  },
  /** The lights and planes over Europe, then the whole globe while it turns. */
  async globe() {
    const earth = { routes: createRoutes(), rows: await loadRows(earthMaker, { isDark: true, lights: 3_000_000 }, signal) };
    const fill = { height: '100%', left: '0', top: '0', width: '100%' };
    const [ball, earthHost, planeHost] = [addHost({
      background: 'radial-gradient(circle at 38% 32%, rgb(24 40 74), rgb(9 16 34) 62%, rgb(5 9 20))', borderRadius: '50%',
      boxShadow: '0 0 60px 6px rgb(80 150 255 / 0.28), inset 0 0 40px rgb(110 170 255 / 0.22)',
    }), addHost(fill), addHost(fill)];
    const globe = await createGlobe({ ball, earthHost, planeHost }, earth, { fail, maxPlanes: 1500, meter, onSteer() {}, renderer, signal, themeMode: 'dark' });
    globe.setPlanes(1500);
    globe.setMotion('planes');
    const { viewport } = globe.plot.commands.getStateSnapshot();
    const zoom = viewport.zoom + (isTall ? 0.25 : 0.3);
    return (share) => {
      const way = easeInOut(part(share, 0, 0.8));
      globe.plot.commands.setViewport({ center: { x: 8 - 28 * way - 8 * share, y: 43 - 17 * way }, zoom: zoom + 1.3 * (1 - way) }, 'programmatic', 'commit');
    };
  },
  /** A rule reaches more and more stars, and then all others leave. */
  async rules() {
    const stars = await loadStars(ROWS, signal);
    const columns = toColumns(stars);
    const at = (share: number): Rule => ({ ...getClipRule(share), isDark: true });
    const view = createScatterClientDataView({ columns, fields: { kelvin: { kind: 'numeric', values: stars.kelvin } }, state: describeRule(at(0)) });
    const sky = await createSky(addSkyHost(), {
      canvasLabel: '', clientView: { view }, columns, fail, meter, radius: isTall ? 0.62 : 0.8, renderer, signal, theme: getSkyTheme('dark'),
    });
    let shown = JSON.stringify(at(0));
    return (share) => {
      const next = JSON.stringify(at(share));
      sky.show({ ...sky.home(), span: sky.home().span * (1 - 0.12 * share) });
      if (next === shown) return;
      shown = next;
      view.replaceState({ ...view.exportState(), ...describeRule(at(share)) });
    };
  },
};

window.showClip = await SCENES[new URLSearchParams(location.search).get('scene')!]!();
document.body.dataset.ready = '';
