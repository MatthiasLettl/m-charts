import type { RendererInfo } from '@matthiaslettl/m-charts/plots';

import type { WorkbenchTexts } from '../intl/texts/workbench.ts';

/** What a mounted plot reports about the GPU that draws it. */
export type DemoGpu = Pick<ReturnType<RendererInfo['getDiagnostics']>, 'gpu' | 'software'>;

/** The part of a browser's GPU name that people recognize, or null when the browser hides it. */
export function shortenGpuName(name: string | undefined): string | null {
  if (name === undefined) return null;
  const device = /^ANGLE \([^,]*, (.*), [^,]*\)$/u.exec(name)?.[1] ?? name;
  const short = device
    .replace(/^ANGLE Metal Renderer: /u, '')
    .replace(/, or similar$/u, '')
    .replace(/ \(0x[0-9a-f]+\)/iu, '')
    .replace(/ Direct3D.*$/u, '')
    .replace(/\((?:R|TM)\)/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  // WebGPU reports vendors in lower case, for example "apple metal-3".
  return short === '' ? null : short[0]!.toUpperCase() + short.slice(1);
}

/** Text for the diagnostics of a chart page. */
export function describeGpu(info: DemoGpu | null, t: WorkbenchTexts): string {
  if (info?.software === undefined) return t('pending');
  const name = shortenGpuName(info.gpu) ?? t('name hidden by the browser');
  return info.software ? t('none, software rendering ({$name})', { name }) : name;
}
