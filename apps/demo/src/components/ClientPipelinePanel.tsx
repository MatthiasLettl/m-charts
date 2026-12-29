import { useState, type ReactNode } from 'react';
import type { ClientDataViewInstance, ClientDataViewState, ClientDataViewEvaluation } from '@matthiaslettl/m-charts';
import { hasKeptRows, removeKeptRows } from '../state/demoClientView.ts';
import { useTexts } from '../intl/LanguageProvider.tsx';
import { getWorkbenchTexts } from '../intl/texts/workbench.ts';

export function ClientPipelinePanel({ state, visibleRows, pending, error, onReset, filters, transformations, styles, diagnostics, fieldControl, testId = 'client-view-panel' }: {
  state: ClientDataViewState;
  visibleRows: number;
  pending: boolean;
  error: string;
  onReset: () => void;
  filters: ReactNode;
  transformations: ReactNode;
  styles: ReactNode;
  diagnostics: ReactNode;
  fieldControl?: ReactNode;
  testId?: string;
}) {
  const t = useTexts(getWorkbenchTexts);
  const activeRuleCount = [...state.filters, ...state.transformations, ...state.styles]
    .filter((rule) => rule.enabled !== false).length;
  return <section className="control-section scatter-client-view-panel chart-client-view-panel" data-testid={testId}>
    <details className="control-disclosure client-pipeline-disclosure">
      <summary>
        <h2>{t('Client data pipeline')}</h2>
        <span className="client-pipeline-summary-meta">
          {activeRuleCount === 0 ? t('Filter, transform, restyle') : activeRuleCount === 1 ? t('1 active rule') : t('{$count :number} active rules', { count: activeRuleCount })}
        </span>
      </summary>
      <fieldset disabled={pending} className="client-pipeline-fieldset" aria-busy={pending}>
        <div className="control-section-heading-row">
          <p className="compact-note">{t('Filters, transformations, and styles run locally over resident data.')}</p>
          <button type="button" data-testid="client-view-reset" onClick={onReset}>{t('Reset all')}</button>
        </div>
        <div className="scatter-client-view-summary" aria-label={t('Client pipeline summary')}>
          <span>{t('{$count :number} visible', { count: visibleRows })}</span>
          <span>{state.filters.length === 1 ? t('1 filter') : t('{$count :number} filters', { count: state.filters.length })}</span>
          <span>{state.transformations.length === 1 ? t('1 transform') : t('{$count :number} transforms', { count: state.transformations.length })}</span>
          <span>{state.styles.length === 1 ? t('1 style') : t('{$count :number} styles', { count: state.styles.length })}</span>
          <span data-testid="client-view-style-source">{state.sourceStyleMode === 'ignore' ? t('Theme base') : t('Dataset base')}</span>
        </div>
        {fieldControl}
        <details className="control-disclosure" open><summary>{t('Filters')}</summary><div className="control-disclosure-body">{filters}</div></details>
        <details className="control-disclosure"><summary>{t('Transformations')}</summary><div className="control-disclosure-body">{transformations}</div></details>
        <details className="control-disclosure"><summary>{t('Styles')}</summary><div className="control-disclosure-body">{styles}</div></details>
        <details className="control-disclosure"><summary>{t('Pipeline diagnostics and state')}</summary><div className="control-disclosure-body">{diagnostics}</div></details>
      </fieldset>
    </details>
    {pending && <p role="status">{t('Applying pipeline…')}</p>}
    {error && <p role="alert">{t.known(error)}</p>}
  </section>;
}

export function ClientViewItemList({ items, onToggle, onMove, onRemove, view }: {
  items: readonly { readonly id: string; readonly op?: string; readonly enabled?: boolean }[];
  onToggle: (id: string, enabled: boolean) => void;
  onMove: (id: string, direction: number) => void;
  onRemove: (id: string) => void;
  /** Lists the rows that this view keeps without a rule. */
  view?: ClientDataViewInstance;
}) {
  const t = useTexts(getWorkbenchTexts);
  const hasRows = view !== undefined && hasKeptRows(view);
  if (items.length === 0 && !hasRows) return <p className="compact-note">{t('No rules applied.')}</p>;
  return <ul className="scatter-client-view-items">{items.map((item, index) => <li key={item.id}>
    <label><input type="checkbox" checked={item.enabled !== false} onChange={(event) => onToggle(item.id, event.target.checked)} /><span>{item.id}{item.op === undefined ? '' : ` · ${item.op}`}</span></label>
    <div className="button-row">
      <button type="button" aria-label={t('Move {$name} up', { name: item.id })} disabled={index === 0} onClick={() => onMove(item.id, -1)}>↑</button>
      <button type="button" aria-label={t('Move {$name} down', { name: item.id })} disabled={index === items.length - 1} onClick={() => onMove(item.id, 1)}>↓</button>
      <button type="button" aria-label={t('Remove {$name}', { name: item.id })} onClick={() => onRemove(item.id)}>{t('Remove')}</button>
    </div>
  </li>)}{hasRows && <li>
    <span title={t('Too many rows for a rule, so a saved state does not contain them.')}>{t('Rows you picked')}</span>
    <div className="button-row"><button type="button" aria-label={t('Remove {$name}', { name: t('Rows you picked') })} onClick={() => removeKeptRows(view)}>{t('Remove')}</button></div>
  </li>}</ul>;
}

export function ClientPipelineState({ view, state, metrics, filename, onImport, uploads }: {
  view: ClientDataViewInstance;
  state: ClientDataViewState;
  metrics: ClientDataViewEvaluation['metrics'];
  filename: string;
  onImport: (json: string) => void;
  uploads?: { sourceUploadBytes: number; viewUploadBytes: number };
}) {
  const t = useTexts(getWorkbenchTexts);
  const [importText, setImportText] = useState('');
  const formatBytes = (bytes: number) => bytes === 0 ? '0 B' : bytes < 1024 * 1024
    ? `${t.fixed(bytes / 1024, 1)} KiB` : `${t.fixed(bytes / (1024 * 1024), 1)} MiB`;
  return <>
    <dl className="diagnostic-list">
      <div><dt>{t('Revision')}</dt><dd data-testid="client-view-revision">{state.revision}</dd></div>
      <div><dt>{t('Resident rows')}</dt><dd>{t.number(metrics.rowCount)}</dd></div>
      <div><dt>{t('Visible rows')}</dt><dd data-testid="client-view-visible-count">{t.number(metrics.activeRowCount)}</dd></div>
      <div><dt>{t('Evaluation')}</dt><dd>{t.fixed(metrics.durationMs, 1)} ms</dd></div>
      <div><dt>{t('Evaluator backend')}</dt><dd>{metrics.backend}</dd></div>
      {uploads && <>
        <div><dt>{t('Source re-upload')}</dt><dd data-testid="client-view-source-upload">{formatBytes(uploads.sourceUploadBytes)}</dd></div>
        <div><dt>{t('View upload')}</dt><dd data-testid="client-view-view-upload">{formatBytes(uploads.viewUploadBytes)}</dd></div>
      </>}
      <div><dt>{t('Network refetch')}</dt><dd data-testid="client-view-network-refetch">{t('none')}</dd></div>
    </dl>
    <p className="compact-note">{t('State preview limits long arrays to 200 entries. Download includes the complete state.')}</p>
    <button type="button" onClick={() => {
      const url = URL.createObjectURL(new Blob([JSON.stringify(view.exportState(), null, 2)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = filename; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    }}>{t('Download pipeline state')}</button>
    <label>{t('Import state JSON')}<textarea aria-label={t('Import client state JSON')} value={importText} onChange={(event) => setImportText(event.target.value)} /></label>
    <button type="button" disabled={!importText.trim()} onClick={() => onImport(importText)}>{t('Import state')}</button>
    <pre className="compact-code-block" data-testid="client-view-state-json"><code>{JSON.stringify(state,
      (_key, value: unknown) => Array.isArray(value) && value.length > 200 ? [...value.slice(0, 200), `… ${value.length - 200} more entries`] : value, 2,
    )}</code></pre>
  </>;
}
