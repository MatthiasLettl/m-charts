import { Check, Link2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';

import { Button } from '../../components/ui/button.tsx';
import { createLazyIndexedArray } from '../../data/identity.ts';
import { brakeTurn, FLIGHTS, type Flight, type Flock, flyMaker, isResting, launchMaker, type Pointer, pointMaker, startTurn } from '../../data/lab/flock.ts';
import { letterMaker, type Places } from '../../data/lab/letters.ts';
import { deriveRows, loadRows } from '../../data/loadRows.ts';
import { isSmallDevice } from '../../data/loadTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabText } from '../../intl/texts/lab.ts';
import { useDemoRenderer } from '../../state/demoRenderer.ts';
import type { ThemeMode } from '../../state/themeMode.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { prefersReducedMotion } from './camera.ts';
import { drawWord } from './drawWord.ts';
import { LabChoice, LabField } from './LabControls.tsx';
import { BLEED, createSky, getSkyTheme, SKY, toCssColor } from './skyPlot.ts';
import { Stage } from './Stage.tsx';
import { useLabParam } from './useLabParam.ts';
import { useLabRun, type LabRun, type LabTools } from './useLabRun.ts';

const COUNTS = { huge: 3_000_000, large: 1_000_000, medium: 300_000, small: 100_000 } as const;
type Count = keyof typeof COUNTS;
const FLIGHT_NAMES = { burst: 'burst', rain: 'fall like rain', swirl: 'swirl' } as const satisfies Record<Flight, LabText>;
const MAX_LENGTH = 40;
const MAX_DRAW_MS = 250;
/** Time to type the next letter before the points take off again. */
const TYPING_MS = 220;

/** From the left end of the word to the right one. */
const GRADIENTS = {
  dark: [[255, 94, 134], [255, 168, 76], [250, 226, 110], [92, 224, 168], [80, 178, 255], [168, 128, 255]],
  light: [[214, 24, 84], [222, 96, 6], [176, 130, 0], [4, 140, 92], [16, 96, 216], [112, 56, 214]],
} as const satisfies Record<ThemeMode, readonly (readonly [number, number, number])[]>;

/** Small enough to see single points in the letters, and large enough to fill them. */
const getPointScale = (count: number) => (isSmallDevice() ? 0.55 : 1) * (count > 2_000_000 ? 0.12 : count > 500_000 ? 0.2 : count > 200_000 ? 0.27 : 0.42);

function withWord(params: URLSearchParams, word: string | null): URLSearchParams {
  const after = new URLSearchParams(params);
  if (word === null || word.trim() === '') after.delete('word');
  else after.set('word', word);
  return after;
}

interface Writing extends LabRun {
  readonly point: (pointer: Pointer | null) => void;
  readonly write: (word: string, flight: Flight) => void;
}

/** The bar that Safari lays over the page above its keyboard, and some room. */
const KEYBOARD_BAR_PX = 68;
/** Phones only make room for the keyboard. A field at the lower end would hide behind the bar above it. */
function liftAboveKeyboard(field: HTMLElement) {
  const view = window.visualViewport;
  if (view === null) return;
  const lift = () => {
    if (view.height > innerHeight * 0.85) return;
    const hidden = field.getBoundingClientRect().bottom + KEYBOARD_BAR_PX - view.offsetTop - view.height;
    if (hidden > 0) scrollBy({ top: hidden });
  };
  view.addEventListener('resize', lift);
  // The browser moves the page as well, a moment later.
  view.addEventListener('scroll', lift);
  field.addEventListener('blur', () => {
    view.removeEventListener('resize', lift);
    view.removeEventListener('scroll', lift);
  }, { once: true });
}

export function WordExperiment() {
  const t = useTexts(getLabTexts);
  const { themeMode } = useThemeMode();
  const [renderer] = useDemoRenderer();
  const [params, setParams] = useSearchParams();
  const linked = params.get('word')?.slice(0, MAX_LENGTH) ?? null;
  /** Null until someone writes, or opens a link with a word. */
  const [typed, setTyped] = useState(linked);
  // The address follows the field a moment later. When it changes by itself, someone went back or forward.
  const [address, setAddress] = useState({ seen: linked, written: linked });
  if (linked !== address.seen) {
    setAddress({ seen: linked, written: linked });
    if (linked !== address.written) setTyped(linked);
  }
  const word = typed ?? t('Hello!');
  const [isSmall] = useState(isSmallDevice);
  const [size, setSize] = useLabParam<Count>('points', isSmall ? ['small', 'medium'] : ['small', 'large', 'huge'], isSmall ? 'small' : 'large');
  const count = COUNTS[size];
  const [flight, setFlight] = useLabParam('flight', FLIGHTS);
  const [caption, setCaption] = useState<string | null>(null);
  const isGreeting = typed === null;

  const create = useCallback(async (host: HTMLElement, { fail, meter, signal }: LabTools): Promise<Writing> => {
    const { fontFamily } = getComputedStyle(host);
    const { color, pace } = await loadRows(pointMaker, { count, stops: GRADIENTS[themeMode] }, signal);
    const own = { color, colorFormat: 'rgba32' as const, ids: createLazyIndexedArray(count, String) };
    const nowhere = new Float32Array(count).fill(99);
    const sky = await createSky(host, {
      canvasLabel: '', columns: { ...own, x: nowhere, y: { y: nowhere } }, fail, meter, overviewMode: 'points', pointSizeScale: getPointScale(count), radius: 1,
      // It takes new places for every point in every picture sooner than WebGPU.
      renderer: renderer === 'auto' ? 'webgl2' : renderer, signal, theme: getSkyTheme(themeMode),
    });
    let flock: Flock | null = null;
    // The chart keeps the columns it draws, so every step writes into the other ones.
    let spare: Flock | undefined;
    let target: { readonly flight: Flight | null; readonly isNew: boolean; readonly places: Places } | null = null;
    let pointer: Pointer | null = null;
    let turn = 0;
    let [frame, last, late] = [0, 0, 0];
    let [hasNewPlaces, isBusy, isMoving] = [false, false, false];
    let current = '';
    let turns = 0;
    // A slow graphics card skips steps, and never has more to do than one picture.
    let drawing: number | null = null;
    sky.plot.on('metrics', ({ phase }) => { if (phase === 'render') drawing = null; });
    const draw = () => {
      const now = performance.now();
      if (drawing !== null && now - drawing < MAX_DRAW_MS) return;
      drawing = now;
      hasNewPlaces = false;
      const { x, y } = flock!;
      sky.plot.update({ columns: { ...own, x, y: { y } } });
    };
    const moveTo = (next: Flock) => { [flock, spare] = [next, flock ?? undefined]; };
    /** The workers move all points while the page draws the last step. */
    const fly = async (steps: number) => {
      const { flight, isNew, places: to } = target!;
      if (isNew) {
        target = { flight, isNew: false, places: to };
        turn = startTurn(flight);
        if (flight !== 'swirl') moveTo(await deriveRows(launchMaker, { flight, from: flock, seed: Math.floor(performance.now()), to }, signal, spare));
      }
      moveTo(await deriveRows(flyMaker, { from: flock!, pace, pointer, steps, to, turn }, signal, spare));
      turn = brakeTurn(turn, steps);
      hasNewPlaces = true;
      isMoving = target!.isNew || !isResting(flock!);
    };
    const step = (now: number) => {
      late = Math.min(3, late + (now - last) * 60 / 1000);
      last = now;
      if (hasNewPlaces) draw();
      if (isMoving && !isBusy && late >= 1) {
        const steps = Math.floor(late);
        late -= steps;
        isBusy = true;
        fly(steps).catch(fail).finally(() => { isBusy = false; });
      }
      // The last step has to arrive.
      frame = isBusy || isMoving || hasNewPlaces ? requestAnimationFrame(step) : 0;
    };
    const wake = () => {
      if (target === null) return;
      isMoving = true;
      if (frame !== 0) return;
      last = performance.now();
      late = 1;
      frame = requestAnimationFrame(step);
    };
    const placeWord = async (text: string, next: Flight) => {
      const { span } = sky.home();
      const aspect = Math.max(0.2, host.parentElement!.parentElement!.clientWidth / Math.max(1, host.parentElement!.parentElement!.clientHeight));
      const size = { height: span * 0.5, width: span * aspect * 0.86 };
      const ink = drawWord(text, fontFamily, size.width / size.height);
      if (ink.cells.length === 0) return;
      const own = turns += 1;
      const places = await deriveRows(letterMaker, { count, ink, size }, signal);
      // Someone wrote something else in the meantime, or the window changed.
      if (own !== turns) return;
      const isFirst = target === null;
      target = { flight: prefersReducedMotion() ? null : isFirst && next === 'swirl' ? 'burst' : next, isNew: true, places };
      wake();
    };
    const write = (text: string, next: Flight) => {
      current = text;
      placeWord(text, next).catch(fail);
    };
    let [width, height] = [host.clientWidth, host.clientHeight];
    const resizing = new ResizeObserver(() => {
      // The bars of a phone come and go, which changes the height a little.
      if ((host.clientWidth === width && Math.abs(host.clientHeight / height - 1) < 0.15) || current === '') return;
      [width, height] = [host.clientWidth, host.clientHeight];
      write(current, 'swirl');
    });
    resizing.observe(host);
    return {
      dispose() {
        cancelAnimationFrame(frame);
        resizing.disconnect();
        sky.dispose();
      },
      info: sky.plot.getDiagnostics(),
      point(next) {
        pointer = next;
        wake();
      },
      write,
    };
  }, [count, renderer, themeMode]);
  const session = useLabRun(create);
  const { hostRef, run } = session;

  useEffect(() => {
    // Without a word the page greets again, as a link without one does.
    const text = word.trim() === '' ? t('Hello!') : word;
    let isLatest = true;
    const timer = setTimeout(() => {
      // Each script has a font file of its own. Before it is there, the letters would have another shape.
      void document.fonts.load(`800 160px ${getComputedStyle(hostRef.current!).fontFamily}`, text).catch(() => {}).then(() => { if (isLatest) run?.write(text, flight); });
    }, TYPING_MS);
    return () => {
      isLatest = false;
      clearTimeout(timer);
    };
  }, [flight, hostRef, run, t, word]);

  // Browsers refuse an address that changes with every letter of a fast writer.
  useEffect(() => {
    const next = typed === null || typed.trim() === '' ? null : typed;
    if (next === linked) return undefined;
    const timer = setTimeout(() => {
      setAddress((before) => ({ ...before, written: next }));
      setParams((before) => withWord(before, next), { replace: true });
    }, TYPING_MS);
    return () => clearTimeout(timer);
  }, [linked, setParams, typed]);

  // The pointer pushes the points away. A finger does the same.
  useEffect(() => {
    const frame = hostRef.current!.parentElement!.parentElement!;
    if (run === null) return undefined;
    const listening = new AbortController();
    const { signal } = listening;
    const move = ({ clientX, clientY }: PointerEvent) => {
      const { height, left, top, width } = frame.getBoundingClientRect();
      // The whole circle of 1 is visible, whatever the shape of the frame.
      const unit = 2 * Math.max(1, height / width) / height;
      run.point({ x: (clientX - left - width / 2) * unit, y: (top + height / 2 - clientY) * unit });
    };
    const leave = () => run.point(null);
    frame.addEventListener('pointermove', move, { signal });
    frame.addEventListener('pointerdown', move, { signal });
    frame.addEventListener('pointerleave', leave, { signal });
    frame.addEventListener('pointercancel', leave, { signal });
    return () => listening.abort();
  }, [hostRef, run]);

  useEffect(() => {
    if (run === null || !isGreeting) return undefined;
    const timers = [setTimeout(() => setCaption(t('Now write something of your own.')), 3200), setTimeout(() => setCaption(null), 7200)];
    return () => {
      timers.forEach(clearTimeout);
      setCaption(null);
    };
  }, [isGreeting, run, t]);

  return (
    <Stage
      background={toCssColor(SKY[themeMode])}
      busy={t('Getting ready…')}
      // It has a place between the word and the controls, if there is one.
      caption={caption === null ? null : <span className="block roomy:relative roomy:top-6 roomy:text-2xl [@media(max-width:72rem)]:roomy:hidden [@media(max-height:42rem)]:roomy:hidden">{caption}</span>}
      controls={(
        <>
          <LabField className="w-64 max-sm:w-full" label={t('Your text')}>
            <input
              aria-label={t('Your text')} autoComplete="off"
              className="m-0 h-9 w-full pointer-coarse:h-10 rounded-lg border border-input bg-transparent px-3 text-base text-foreground shadow-xs outline-hidden placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 sm:text-sm"
              data-testid="lab-word" enterKeyHint="done" maxLength={MAX_LENGTH} onChange={({ target }) => setTyped(target.value)}
              // The first letter replaces the word that was there for show.
              onFocus={({ target }) => {
                if (isGreeting) target.select();
                liftAboveKeyboard(target);
              }}
              onKeyDown={({ currentTarget, key }) => { if (key === 'Enter') currentTarget.blur(); }}
              placeholder={t('A word, a name, an emoji')} spellCheck={false} value={word}
            />
          </LabField>
          <LabChoice<Count>
            label={t('Points')} onChange={setSize}
            options={(isSmall ? ['small', 'medium'] as const : ['small', 'medium', 'large'] as const).map((value) => [value, t.number(COUNTS[value], { notation: 'compact' })] as const)}
            testId="lab-word-points" value={size}
          />
          <LabChoice<Flight> label={t('that')} onChange={setFlight} options={FLIGHTS.map((value) => [value, t(FLIGHT_NAMES[value])] as const)} testId="lab-flight" value={flight} />
          <CopyLink word={typed} />
        </>
      )}
      facts={[
        { isShort: true, label: t('Points'), value: t('{$count :number} points', { count }) },
        { label: t('New places in every picture'), value: t.number(count) },
      ]}
      hasVeil={false}
      isImmersive
      session={session}
      text={t('Every point is a row of data and gets a new place in every single picture. Type something, then chase the points with your pointer or finger.')}
      title={t('Write with points')}
    >
      <div className="absolute touch-none" style={BLEED}>
        <div className="size-full" data-testid="lab-plot" ref={hostRef} />
      </div>
    </Stage>
  );
}

function CopyLink({ word }: { word: string | null }) {
  const t = useTexts(getLabTexts);
  const [isCopied, setIsCopied] = useState(false);
  const copy = () => void navigator.clipboard?.writeText(`${location.origin}${location.pathname}?${withWord(new URLSearchParams(location.search), word).toString()}`).then(() => {
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 1600);
  }, () => {});
  return (
    <Button className="h-9 pointer-coarse:h-10 min-w-32 max-sm:w-full" data-testid="lab-copy-link" onClick={copy} variant="outline">
      {isCopied ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />}{isCopied ? t('Copied') : t('Copy link')}
    </Button>
  );
}
