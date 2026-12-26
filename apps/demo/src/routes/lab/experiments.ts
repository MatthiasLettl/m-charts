import { ChartSpline, Gauge, Globe, LayoutGrid, Orbit, Palette, Radio, Sparkles, Type, type LucideIcon } from 'lucide-react';
import type { ComponentType } from 'react';

import type { LabText } from '../../intl/texts/lab.ts';
import { createLazyPage } from '../lazyPage.tsx';

interface Experiment { readonly Icon: LucideIcon; readonly id: string; readonly load: () => Promise<unknown>; readonly name: LabText; readonly Page: ComponentType }

const define = (id: string, name: LabText, Icon: LucideIcon, load: () => Promise<ComponentType>): Experiment => ({ Icon, id, name, ...createLazyPage(load) });

export const EXPERIMENTS: readonly Experiment[] = [
  define('galaxy', 'Galaxy', Orbit, async () => (await import('./GalaxyExperiment.tsx')).GalaxyExperiment),
  define('billion', 'One billion', Sparkles, async () => (await import('./BillionExperiment.tsx')).BillionExperiment),
  define('test', 'Device test', Gauge, async () => (await import('./DeviceTestExperiment.tsx')).DeviceTestExperiment),
  define('rules', 'Your rules', Palette, async () => (await import('./RulesExperiment.tsx')).RulesExperiment),
  define('wall', 'Chart wall', LayoutGrid, async () => (await import('./WallExperiment.tsx')).WallExperiment),
  define('word', 'Write with points', Type, async () => (await import('./WordExperiment.tsx')).WordExperiment),
  define('stream', 'Data stream', Radio, async () => (await import('./StreamExperiment.tsx')).StreamExperiment),
  define('globe', 'Globe', Globe, async () => (await import('./GlobeExperiment.tsx')).GlobeExperiment),
  define('lines', '10,000 lines', ChartSpline, async () => (await import('./LinesExperiment.tsx')).LinesExperiment),
];
export const findExperiment = (params: URLSearchParams) => EXPERIMENTS.find(({ id }) => id === params.get('experiment')) ?? EXPERIMENTS[0]!;

