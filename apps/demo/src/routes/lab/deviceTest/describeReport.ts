import type { LabTexts } from '../../../intl/texts/lab.ts';
import { SITE_URL } from '../../../pageMeta.ts';
import type { PlotInfo } from '../useLabRun.ts';
import { LATE_MS, SLOWER, type TestReport } from './runDeviceTest.ts';

export interface DeviceInfo {
  readonly gpu: string | null;
  /** What the chart said about itself. */
  readonly info: PlotInfo;
  readonly isSoftware: boolean;
  readonly looks: 'density' | 'points';
  readonly pixels: readonly [width: number, height: number];
  readonly renderer: 'webgl2' | 'webgpu';
}

/** The largest level that worked, or null. */
export const findBest = ({ failedAt, steps }: TestReport): number | null => steps.filter(({ count }) => count !== failedAt).at(-1)?.count ?? null;

export const formatMs = (value: number, t: LabTexts): string => (
  value < 100 ? t('{$value} ms', { value: t.number(value, { maximumFractionDigits: value < 10 ? 1 : 0 }) })
    : t('{$value} s', { value: t.number(value / 1000, { maximumFractionDigits: 2, minimumFractionDigits: 2 }) })
);

export function describeHeadline(report: TestReport, t: LabTexts): string {
  const best = findBest(report);
  if (report.end === 'hidden') return t('The test stopped because the page was hidden.');
  if (report.end === 'resized') return t('The test stopped because the size of the chart or the screen changed.');
  if (report.end === 'aborted') return best === null ? t('Test cancelled.') : t('Cancelled. Smooth up to {$count :number} points so far.', { count: best });
  if (best === null) return t('Even the smallest level was too much for this device.');
  if (report.end === 'top' && report.later === null && report.blockedAt === null) return t('No limit found up to {$count :number} points.', { count: best });
  // The other reasons may have nothing to do with the number of points.
  return report.end === 'failed' || (report.end === 'top' && report.later !== null) ? t('Smooth up to {$count :number} points.', { count: best })
    : t('Limit reached: smooth up to {$count :number} points.', { count: best });
}

/** Why it ended there, and what else to know about the numbers. */
export function describeNotes(report: TestReport, { isSoftware }: DeviceInfo, t: LabTexts): readonly string[] {
  const { blockedAt, cause, end, failedAt, later, limitMs, next, screenMs, slowdown, steps, variants } = report;
  const count = failedAt ?? 0;
  const hasBoth = variants.some(({ isSmall }) => isSmall) && variants.some(({ count: all }) => all < count);
  const notes = [
    end === 'slow' ? t('At {$count :number} points, more than one picture in 20 took longer than {$limit}\u00A0ms in both runs. That is when movement starts to look choppy.', { count, limit: String(Math.round(limitMs)) }) : null,
    end === 'late' ? t('At {$count :number} points, movement was smooth, but the chart often took longer than {$limit}\u00A0ms to draw the points anew. Until then it moves the last picture, which gets blurred and has empty edges.', { count, limit: String(LATE_MS) }) : null,
    end === 'mixed' ? t('At {$count :number} points, both runs were too slow, each in its own way.', { count }) : null,
    end === 'incomplete' ? t('At {$count :number} points, the complete picture took longer than a second in both runs.', { count }) : null,
    end === 'memory' ? t('At {$count :number} points, the memory ran out.', { count }) : null,
    end === 'lost' ? t('At {$count :number} points, the graphics card gave up.', { count }) : null,
    end === 'failed' ? t('At {$count :number} points, the chart did not start.', { count }) : null,
    end === 'closed' ? t('At {$count :number} points, the browser closed the page. That is probably where its memory ends.', { count }) : null,
    blockedAt === null ? null : t('For {$count :number} points, this browser gets too little memory on the graphics card.', { count: blockedAt }),
    end === 'top' && later === null && blockedAt === null && next.length === 0 ? t('The test ends here. This is not the limit of the device.') : null,
    cause === 'pixels' ? t('A quarter of the pixels helped most: the graphics card has too many pixels to fill. A smaller window is faster.') : null,
    cause === 'points' ? t('A quarter of the points helped most: the number of points is the limit.') : null,
    cause === 'renderer' ? t('The other renderer helped most. You can switch in the header.') : null,
    cause === 'unknown' && !hasBoth ? t('Some comparisons could not run, so the cause is unclear.') : null,
    cause !== 'unknown' || !hasBoth ? null : variants.some(({ isOtherRenderer }) => isOtherRenderer)
      ? t('Neither fewer pixels nor fewer points nor the other renderer helped much. Other programs or the processor may be the limit.')
      : t('Neither fewer pixels nor fewer points helped much. Other programs or the processor may be the limit.'),
    later === 'memory' ? t('After that, the memory ran out, and the test ended there.') : null,
    later === 'lost' ? t('After that, the graphics card gave up, and the test ended there.') : null,
    later === 'closed' ? t('After that, the browser closed the page, probably for lack of memory, and the test ended there.') : null,
    later === 'failed' ? t('After that, the first level did not start again.') : null,
    isSoftware ? t('This browser draws without the graphics card. With one it would be much faster.') : null,
    slowdown !== null && slowdown > SLOWER ? t('At the end the first level took {$share} longer than at the start. The device got slower, for example from heat.', {
      share: t.number(slowdown - 1, { style: 'percent' }),
    }) : null,
    screenMs > 0 && steps.length > 0 ? t('Before the test, this browser showed about {$count :number} pictures per second. No chart is faster than the screen.', { count: Math.round(1000 / screenMs) }) : null,
  ];
  return notes.filter((note) => note !== null);
}

/** The result as text, for a chat or an issue. */
export function writeReport(report: TestReport, device: DeviceInfo, t: LabTexts): string {
  const { gpu, looks, pixels: [width, height], renderer } = device;
  return [
    `m-charts · ${t('Device test')} · ${new Date().toLocaleDateString(t.locale, { dateStyle: 'medium' })}`,
    describeHeadline(report, t),
    [renderer === 'webgpu' ? 'WebGPU' : 'WebGL2', gpu, `${width} × ${height} px`, looks === 'density' ? t('Density') : t('Points')].filter((part) => part !== null).join(' · '),
    '',
    ...report.steps.map((step) => `${t.number(step.count)}: ${t('{$fps :number} fps', { fps: Math.round(step.fps) })}, ${t('slowest')} ${formatMs(step.slowestMs, t)}, ${
      t('drawn anew')} ${t('{$count :number} per second', { count: Math.round(step.newPointsPerSecond) })}, ${t('start')} ${formatMs(step.startMs, t)}, ${t('complete')} ${formatMs(step.completeMs, t)}, ${t('selection')} ${formatMs(step.selectMs, t)}`),
    '',
    ...describeNotes(report, device, t),
    `${SITE_URL}/lab?experiment=test`,
  ].join('\n');
}
