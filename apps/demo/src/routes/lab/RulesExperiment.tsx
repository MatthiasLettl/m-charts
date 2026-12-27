import { Check, ChevronDown, Copy } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createScatterClientDataView } from '@matthiaslettl/m-charts';

import { Button } from '../../components/ui/button.tsx';
import { Code } from '../../components/ui/code.tsx';
import { createLazyIndexedArray } from '../../data/identity.ts';
import { loadStars } from '../../data/lab/loadLabRows.ts';
import { createStarCounter, describeRule, kelvinCounter, type Rule, RULE_COLORS, RULE_LOOKS, type RuleLook, TRIANGLE } from '../../data/lab/rules.ts';
import { deriveRows } from '../../data/loadRows.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts, type LabText } from '../../intl/texts/lab.ts';
import { useDemoRenderer } from '../../state/demoRenderer.ts';
import { checkRows } from '../../state/demoRows.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { DragShape } from './DragShape.tsx';
import { isNewPicture } from '../../state/frameMeter.ts';
import { LabChoice, LabSlider } from './LabControls.tsx';
import { PlotHost } from './PlotHost.tsx';
import { BLEED, createSky, getSkyTheme, SKY, toCssColor, type Sky, ZOOM } from './skyPlot.ts';
import { Stage } from './Stage.tsx';
import { getStarCounts } from './starCounts.ts';
import { steerSky, useSteeringKeys } from './steering.ts';
import { useLabParam } from './useLabParam.ts';
import { useLabRun, type LabRun, type LabTools } from './useLabRun.ts';

const DRAGS = ['pan', 'zoom', 'select'] as const;
type Drag = (typeof DRAGS)[number];
const DRAG_NAMES = { pan: 'moves', select: 'selects', zoom: 'zooms' } as const satisfies Record<Drag, LabText>;
const LOOK_NAMES = { alone: 'stand alone', color: 'glow', shape: 'be triangles' } as const satisfies Record<RuleLook, LabText>;
/** Close enough to see shapes. */
const CLOSE = { span: 0.03, x: 0.8, y: -0.43 } as const;

interface Rules extends LabRun {
  readonly apply: (rule: Rule) => void;
  readonly countHotter: (above: number) => number;
  readonly sky: Sky;
}


/** The code behind what is on the stage, as an application would write it. */
function writeCode({ above, isDark, look }: Rule, drag: Drag, note: string): string {
  const action = drag === 'zoom' ? "{ action: 'zoom', axisMode: 'xy' }" : `'${drag}'`;
  const isHot = `{ field: 'kelvin', op: 'gt', value: ${above} }`;
  const channels = look === 'shape' ? `shape: { op: 'constant', value: ${TRIANGLE.shape} },
    size: { op: 'constant', value: ${TRIANGLE.size} },` : `color: { op: 'constant', value: '${RULE_COLORS[isDark ? 'dark' : 'light'].glow}' },`;
  const rule = look === 'alone' ? `view.updateFilter('rule', {
  id: 'rule',
  predicate: ${isHot},
});` : `view.updateStyle('rule', {
  id: 'rule',
  when: ${isHot},
  channels: {
    ${channels}
  },
});`;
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
  const [counts] = useState(getStarCounts);
  const [points, setPoints] = useLabParam('points', counts);
  const count = Number(points);
  const [above, setAbove] = useState(9000);
  const [look, setLook] = useLabParam('look', RULE_LOOKS);
  const [drag, setDrag] = useState<Drag>('pan');
  /** Null until somebody changes the rule. */
  const [milliseconds, setMilliseconds] = useState<number | null>(null);
  const isDark = themeMode === 'dark';
  const rule = useMemo((): Rule => ({ above, isDark, look }), [above, isDark, look]);
  const latestRef = useRef(rule);
  useEffect(() => { latestRef.current = rule; }, [rule]);

  const create = useCallback(async (host: HTMLElement, { fail, meter, onProgress, signal }: LabTools): Promise<Rules> => {
    onProgress(0);
    await checkRows(count, renderer === 'webgl2' ? 'webgl2' : 'webgpu');
    const stars = await loadStars(count, signal, onProgress);
    onProgress(null);
    const countHotter = createStarCounter((await deriveRows(kelvinCounter, { kelvin: stars.kelvin }, signal)).counts);
    const columns = { ids: createLazyIndexedArray(stars.x.length, String), size: stars.size, x: stars.x, y: { y: stars.y } };
    const first = latestRef.current;
    const view = createScatterClientDataView({ columns, fields: { kelvin: { kind: 'numeric', values: stars.kelvin } }, state: describeRule(first) });
    const sky = await createSky(host, {
      canvasLabel: '', clientView: { view }, columns, fail, meter, radius: 1, renderer, signal, theme: getSkyTheme(first.isDark ? 'dark' : 'light'),
      ...(first.look === 'shape' ? { start: () => CLOSE } : {}),
    });
    let shown = first;
    let startedAt: number | null = null;
    sky.plot.on('metrics', (event) => {
      if (startedAt === null || !isNewPicture(event)) return;
      setMilliseconds(performance.now() - startedAt);
      startedAt = null;
    });
    return {
      apply(next) {
        if (next === shown) return;
        shown = next;
        startedAt ??= performance.now();
        view.replaceState({ ...view.exportState(), ...describeRule(next) });
      },
      dispose() {
        sky.dispose();
        view.dispose();
        setMilliseconds(null);
      },
      countHotter, info: sky.plot.getDiagnostics(), sky,
    };
  }, [count, renderer]);
  const session = useLabRun(create);
  const { hostRef, run } = session;
  const sky = run?.sky ?? null;
  useEffect(() => { sky?.plot.update({ theme: getSkyTheme(themeMode) }); }, [sky, themeMode]);
  useEffect(() => { run?.apply(rule); }, [rule, run]);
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
  const code = useMemo(() => writeCode(rule, drag, t('Your rule, for {$count :number} rows', { count })), [count, drag, rule, t]);
  const matches = useMemo(() => run?.countHotter(above) ?? null, [above, run]);
  return (
    <Stage
      background={toCssColor(SKY[themeMode])}
      busy={t('Placing {$count :number} stars…', { count })}
      controls={(
        <>
          <LabSlider format={(value) => t('{$value :number} K', { value })} label={t('Stars hotter than')} max={16_000} min={3000} onChange={setAbove} step={100} testId="lab-above" value={above} />
          <LabChoice<RuleLook> label={t('should')} onChange={chooseLook} options={RULE_LOOKS.map((value) => [value, t(LOOK_NAMES[value])] as const)} testId="lab-look" value={look} />
          <LabChoice<Drag> label={t('and dragging')} onChange={setDrag} options={DRAGS.map((value) => [value, t(DRAG_NAMES[value])] as const)} testId="lab-drag-choice" value={drag} />
          <LabChoice label={t('Stars')} onChange={setPoints} options={[...counts].sort((a, b) => Number(a) - Number(b)).map((value) => [value, t.compact(Number(value))] as const)} testId="lab-points" value={points} />
          <CodeFold code={code} />
        </>
      )}
      facts={[
        { isShort: true, label: t('Stars'), value: t('{$count :number} stars', { count }) },
        ...(matches === null ? [] : [{ label: t('Match your rule'), value: t.number(matches) }]),
        ...(milliseconds === null ? [] : [{ label: t('The last rule took'), value: t('{$value} ms', { value: t.number(Math.round(milliseconds)) }) }]),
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
      {matches === null ? null : (
        <CodePanel
          code={code}
          status={milliseconds === null ? t('{$matches :number} stars match.', { matches }) : t('{$matches :number} stars match. Done in {$time :number} ms.', { matches, time: Math.round(milliseconds) })}
        />
      )}
    </Stage>
  );
}

/** Next to the stars on wide screens, and folded up below the controls on all others. */
function CodePanel({ code, status }: { code: string; status: string }) {
  const t = useTexts(getLabTexts);
  return (
    <aside aria-label={t('The code for this')} className="absolute top-24 right-5 z-10 hidden w-[30rem] rounded-xl border border-border bg-card shadow-lg spacious:block">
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
