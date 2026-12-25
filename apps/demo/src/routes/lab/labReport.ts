import { createContext } from 'react';

import type { PlotInfo } from './useLabRun.ts';

/** Tells the header of the page what draws the experiment. */
export const LabReportContext = createContext<(info: PlotInfo | null) => void>(() => {});
