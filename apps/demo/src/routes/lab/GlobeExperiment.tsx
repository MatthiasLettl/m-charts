import { useCallback, useEffect, useRef, useState } from 'react';

import { createRoutes, earthMaker } from '../../data/lab/earth.ts';
import { loadRows } from '../../data/loadRows.ts';
import { isSmallDevice } from '../../data/loadTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getLabTexts } from '../../intl/texts/lab.ts';
import { useDemoRenderer } from '../../state/demoRenderer.ts';
import { useThemeMode } from '../../theme/ThemeModeProvider.tsx';
import { prefersReducedMotion } from './camera.ts';
import { createGlobe, type Globe, type Motion } from './globePlot.ts';
import { LabChoice, LabSlider } from './LabControls.tsx';
import { PlotHost } from './PlotHost.tsx';
import { SKY, toCssColor } from './skyPlot.ts';
import { Stage } from './Stage.tsx';
import { useSteeringKeys } from './steering.ts';
import { useLabParam } from './useLabParam.ts';
import { useLabRun, type LabTools } from './useLabRun.ts';

const LIGHTS = { few: 300_000, some: 1_000_000, many: 3_000_000, most: 10_000_000 } as const;
type Lights = keyof typeof LIGHTS;

const BALL = {
  dark: { background: 'radial-gradient(circle at 38% 32%, rgb(24 40 74), rgb(9 16 34) 62%, rgb(5 9 20))', boxShadow: '0 0 60px 6px rgb(80 150 255 / 0.28), inset 0 0 40px rgb(110 170 255 / 0.22)' },
  light: { background: 'radial-gradient(circle at 38% 32%, rgb(255 255 255), rgb(232 239 248) 65%, rgb(206 220 238))', boxShadow: '0 12px 60px 0 rgb(60 90 140 / 0.22), inset 0 0 40px rgb(90 130 190 / 0.18)' },
} as const;

export function GlobeExperiment() {
  const t = useTexts(getLabTexts);
  const { themeMode } = useThemeMode();
  const [renderer] = useDemoRenderer();
  const [isSmall] = useState(isSmallDevice);
  const options = isSmall ? ['few', 'some'] as const : ['some', 'many', 'most'] as const;
  const [size, setSize] = useLabParam<Lights>('lights', options, isSmall ? 'few' : 'many');
  const count = LIGHTS[size];
  const maxPlanes = isSmall ? 10_000 : 50_000;
  const [planes, setPlanes] = useState(isSmall ? 500 : 2000);
  const [motion, setMotion] = useState<Motion>(() => (prefersReducedMotion() ? 'none' : 'all'));
  const ballRef = useRef<HTMLDivElement>(null);
  const planesRef = useRef<HTMLDivElement>(null);

  const create = useCallback(async (host: HTMLElement, { fail, meter, onProgress, signal }: LabTools): Promise<Globe> => {
    onProgress(0);
    const earth = { routes: createRoutes(), rows: await loadRows(earthMaker, { isDark: themeMode === 'dark', lights: count }, signal, { onProgress }) };
    onProgress(null);
    return createGlobe({ ball: ballRef.current!, earthHost: host, planeHost: planesRef.current! }, earth, { fail, maxPlanes, meter, onSteer: () => setMotion((before) => (before === 'all' ? 'planes' : before)), renderer, signal, themeMode });
  }, [count, maxPlanes, renderer, themeMode]);
  const session = useLabRun(create);
  const { hostRef, run } = session;
  useSteeringKeys(hostRef, run?.steering ?? null);
  useEffect(() => { run?.setPlanes(planes); }, [planes, run]);
  useEffect(() => { run?.setMotion(motion); }, [motion, run]);
  return (
    <Stage
      background={toCssColor(SKY[themeMode])}
      busy={t('Turning on {$count :number} lights…', { count })}
      controls={(
        <>
          <LabChoice<Lights> label={t('Lights')} onChange={setSize} options={options.map((value) => [value, t.number(LIGHTS[value], { notation: 'compact' })] as const)} testId="lab-lights" value={size} />
          <LabSlider format={(value) => t.number(value)} label={t('Planes')} max={maxPlanes} min={0} onChange={setPlanes} step={100} testId="lab-planes" value={planes} />
          <LabChoice<Motion>
            label={t('What moves')} onChange={(next) => { setMotion(next); if (next === 'all') run?.reset(); }}
            options={[['all', t('everything')], ['planes', t('the planes')], ['none', t('nothing')]]} testId="lab-motion" value={motion}
          />
        </>
      )}
      facts={[
        { isShort: true, label: t('Lights'), value: t('{$count :number} lights', { count }) },
        { isShort: true, label: t('Planes'), value: t('{$count :number} planes', { count: planes }) },
      ]}
      isImmersive
      session={session}
      text={t('Every light is a row with a longitude and a latitude, and every plane gets a new place in every picture. Drag to turn the globe, scroll or pinch to come closer.')}
      title={t('Globe')}
    >
      <div className="absolute rounded-full" data-testid="lab-ball" ref={ballRef} style={{ ...BALL[themeMode], visibility: run === null ? 'hidden' : 'visible' }} />
      <div className="absolute inset-0 touch-none">
        <div className="absolute inset-0"><PlotHost hostRef={hostRef} /></div>
        <div className="pointer-events-none absolute inset-0"><div className="size-full" ref={planesRef} /></div>
      </div>
    </Stage>
  );
}
