import { Fragment, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

import { AGGREGATION_BACKEND_PARAM } from '../state/aggregationBackend.ts';

/** Starts a chart page anew when it shall show other rows, without loading the document again. */
export function DataPage({ children }: { children: ReactNode }) {
  const params = new URLSearchParams(useLocation().search);
  const key = ['points', 'table', 'tables', 'turbines', 'webgpuData', 'histMode', AGGREGATION_BACKEND_PARAM].map((name) => params.get(name)).join();
  return <Fragment key={key}>{children}</Fragment>;
}
