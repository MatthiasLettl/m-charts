import { Check, ChevronDown, Copy } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '../../components/ui/button.tsx';
import { Code } from '../../components/ui/code.tsx';
import { createLazyIndexedArray } from '../../data/identity.ts';
import { loadLabRows } from '../../data/lab/loadLabRows.ts';
import { RULE_LOOKS, type RuleLook, type RuleResult } from '../../data/lab/rules.ts';
import { drawsOnCpu, isSmallDevice } from '../../data/loadTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabText } from '../../intl/texts/lab.ts';
import { useDemoRenderer } from '../../state/demoRenderer.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { createRuler } from './createRuler.ts';
import { DragShape } from './DragShape.tsx';
import { LabChoice, LabSlider } from './LabControls.tsx';
import { PlotHost } from './PlotHost.tsx';
import { BLEED, createSky, getSkyTheme, SKY, toCssColor, type Sky, ZOOM } from './skyPlot.ts';
import { Stage } from './Stage.tsx';
import { steerSky, useSteeringKeys } from './steering.ts';
import { useLabParam } from './useLabParam.ts';
import { useLabRun, type LabRun, type LabTools } from './useLabRun.ts';

const DRAGS = ['pan', 'zoom', 'select'] as const;
type Drag = (typeof DRAGS)[number];
const DRAG_NAMES = { pan: 'moves', select: 'selects', zoom: 'zooms' } as const satisfies Record<Drag, LabText>;
const LOOK_NAMES = { alone: 'stand alone', color: 'glow', shape: 'become triangles' } as const satisfies Record<RuleLook, LabText>;
/** Close enough to see shapes. */
const CLOSE = { span: 0.03, x: 0.8, y: -0.43 } as const;

interface Rules extends LabRun { readonly apply: (rule: Parameters<ReturnType<typeof createRuler>['apply']>[0]) => void; readonly sky: Sky }

/** The code behind what is on the stage, as an application would write it. */
function writeCode(above: number, look: RuleLook, drag: Drag, note: string): string {
  const action = drag === 'zoom' ? "{ action: 'zoom', axisMode: 'xy' }" : `'${drag}'`;
  const rule = {
    alone: `const activeMask = new Uint32Array(Math.ceil(rows / 32));
for (let row = 0; row < rows; row += 1) {
  if (kelvin[row] > ${above}) {
    activeMask[row >>> 5] |= 1 << (row & 31);
  }
}
plot.update({ columns: { ...columns, activeMask } });`,
    color: `const color = new Uint32Array(rows);
for (let row = 0; row < rows; row += 1) {
  color[row] = kelvin[row] > ${above} ? GLOW : DIM;
}
plot.update({ columns: { ...columns, color } });`,
    shape: `const shape = new Uint8Array(rows);
for (let row = 0; row < rows; row += 1) {
  shape[row] = kelvin[row] > ${above} ? TRIANGLE : CIRCLE;
}
plot.update({ columns: { ...columns, shape, size } });`,
  }[look];
  return `// ${note}
${rule}

plot.use(createDefaultScatterBindings({
  gestures: {
    drag: ${action},
    'touch-drag': ${action},
    wheel: { action: 'zoom', axisMode: 'xy' },
  },
}));`;
}

export function RulesExperiment() {
  const t = useTexts(getLabTexts);
  const { themeMode } = useThemeMode();
  const [renderer] = useDemoRenderer();
  const [count] = useState(() => (drawsOnCpu() ? 200_000 : isSmallDevice() ? 1_000_000 : 10_000_000));
  const [above, setAbove] = useState(9000);
  const [look, setLook] = useLabParam('look', RULE_LOOKS);
  const [drag, setDrag] = useState<Drag>('pan');
  const [result, setResult] = useState<{ readonly matches: number; readonly milliseconds: number } | null>(null);
  const isDark = themeMode === 'dark';
  const latestRef = useRef({ look, themeMode });
  useEffect(() => { latestRef.current = { look, themeMode }; }, [look, themeMode]);

  const create = useCallback(async (host: HTMLElement, { fail, meter, onProgress, signal }: LabTools): Promise<Rules> => {
    onProgress(0);
    const stars = await loadLabRows({ count, kind: 'stars' }, signal, onProgress);
    onProgress(null);
    const own = { colorFormat: 'rgba32' as const, ids: createLazyIndexedArray(count, String), size: stars.size, x: stars.x, y: { y: stars.y } };
    const sky = await createSky(host, {
      canvasLabel: '', columns: { ...own, color: stars[latestRef.current.themeMode] }, fail, meter, radius: 1,
      // New looks for every row reach the graphics card sooner with WebGL2.
      renderer: renderer === 'auto' ? 'webgl2' : renderer, signal, theme: getSkyTheme(latestRef.current.themeMode),
      ...(latestRef.current.look === 'shape' ? { start: () => CLOSE } : {}),
    });
    const show = ({ matches, ...columns }: RuleResult, startedAt: number) => {
      sky.plot.update({ columns: { ...own, color: stars[latestRef.current.themeMode], ...columns } });
      setResult({ matches, milliseconds: performance.now() - startedAt });
    };
    let ruler: ReturnType<typeof createRuler>;
    try {
      ruler = createRuler({ size: stars.size, temperature: stars.temperature }, show, fail);
    } catch (error) {
      sky.dispose();
      throw error;
    }
    return {
      apply: ruler.apply,
      dispose() {
        ruler.dispose();
        sky.dispose();
        setResult(null);
      },
      info: sky.plot.getDiagnostics(), sky,
    };
  }, [count, renderer]);
  const session = useLabRun(create);
  const { hostRef, run } = session;
  const sky = run?.sky ?? null;
  useEffect(() => { sky?.plot.update({ theme: getSkyTheme(themeMode) }); }, [sky, themeMode]);
  useEffect(() => { run?.apply({ above, isDark, look }); }, [above, isDark, look, run]);
  useEffect(() => {
    const action = drag === 'zoom' ? ZOOM : drag;
    sky?.setGestures({ 'double-click': 'undo', drag: action, 'touch-drag': action });
    if (drag !== 'select') sky?.plot.commands.clearSelection();
  }, [drag, sky]);
  // Nobody gets lost in a small box.
  useEffect(() => sky?.plot.on('viewportundorequest', () => { void sky.fly(sky.home(), 900); }), [sky]);
  useSteeringKeys(hostRef, useMemo(() => (sky === null ? null : steerSky(sky)), [sky]));

  const chooseLook = (next: RuleLook) => {
    setLook(next);
    if (next === 'shape') void sky?.fly(CLOSE, 1600);
    else if (look === 'shape') void sky?.fly(sky.home(), 1200);
  };
  const code = useMemo(() => writeCode(above, look, drag, t('Your rule, for {$count :number} rows', { count })), [above, count, drag, look, t]);
  return (
    <Stage
      background={toCssColor(SKY[themeMode])}
      busy={t('Placing {$count :number} stars…', { count })}
      controls={(
        <>
          <LabSlider format={(value) => t('{$value :number} K', { value })} label={t('Stars hotter than')} max={16_000} min={3000} onChange={setAbove} step={100} testId="lab-above" value={above} />
          <LabChoice<RuleLook> label={t('should')} onChange={chooseLook} options={RULE_LOOKS.map((value) => [value, t(LOOK_NAMES[value])] as const)} testId="lab-look" value={look} />
          <LabChoice<Drag> label={t('and dragging')} onChange={setDrag} options={DRAGS.map((value) => [value, t(DRAG_NAMES[value])] as const)} testId="lab-drag-choice" value={drag} />
          <CodeFold code={code} />
        </>
      )}
      facts={[
        { isShort: true, label: t('Stars'), value: t('{$count :number} stars', { count }) },
        ...(result === null ? [] : [
          { label: t('Match your rule'), value: t.number(result.matches) },
          { label: t('The last rule took'), value: t('{$value} ms', { value: t.number(Math.round(result.milliseconds)) }) },
        ]),
      ]}
      isImmersive
      session={session}
      text={t('You decide how each row looks and what each gesture does. Move the slider and watch both the stars and the code.')}
      title={t('Your rules')}
    >
      <div className="absolute" style={BLEED}>
        <PlotHost hostRef={hostRef} />
        <DragShape plot={sky?.plot ?? null} />
      </div>
      {run === null ? null : <CodePanel code={code} status={result === null ? '' : t('{$matches :number} stars match. Done in {$time :number} ms.', { matches: result.matches, time: Math.round(result.milliseconds) })} />}
    </Stage>
  );
}

/** Next to the stars on wide screens, and folded up below the controls on all others. */
function CodePanel({ code, status }: { code: string; status: string }) {
  const t = useTexts(getLabTexts);
  return (
    <aside aria-label={t('The code for this')} className="absolute top-24 right-5 z-10 hidden w-[27rem] rounded-xl border border-border bg-card shadow-lg spacious:block">
      <CodeText code={code} />
      <p className="m-0 border-t border-border px-4 py-2.5 text-xs text-muted-foreground tabular-nums" data-testid="lab-rule-status">{status}</p>
    </aside>
  );
}

function CodeFold({ code }: { code: string }) {
  const t = useTexts(getLabTexts);
  return (
    <details className="group w-full spacious:hidden" data-testid="lab-code-fold">
      <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 text-[0.8125rem] font-medium [&::-webkit-details-marker]:hidden">
        <ChevronDown aria-hidden="true" className="size-4 transition-transform group-open:rotate-180" />{t('The code for this')}
      </summary>
      <div className="relative mt-1 max-h-[40dvh] md:roomy:max-h-[24dvh] overflow-auto rounded-lg border border-border bg-background"><CodeText code={code} /></div>
    </details>
  );
}

function CodeText({ code }: { code: string }) {
  const t = useTexts(getLabTexts);
  const [isCopied, setIsCopied] = useState(false);
  return (
    <>
      <pre className="m-0 overflow-x-auto p-4 pr-12 font-mono text-xs leading-[1.65] text-foreground" data-testid="lab-code"><code className="bg-transparent p-0 text-[length:inherit]"><Code source={code} /></code></pre>
      <Button
        aria-label={isCopied ? t('Copied') : t('Copy the code')} className="absolute top-1.5 right-1.5"
        onClick={() => void navigator.clipboard?.writeText(code).then(() => { setIsCopied(true); setTimeout(() => setIsCopied(false), 1600); }, () => {})}
        size="icon" variant="ghost"
      >
        {isCopied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      </Button>
    </>
  );
}
