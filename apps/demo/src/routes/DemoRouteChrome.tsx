import { LayoutGrid } from 'lucide-react';
import { Link } from 'react-router-dom';
import { REPOSITORY_URL } from '../state/demoRouteMeta.ts';
import { ThemeModeSwitch } from '../theme/ThemeModeSwitch.tsx';

interface DemoTopBarProps {
  overviewTo: string;
  renderer: 'webgl2' | 'webgpu';
  title: string;
  variant?: string;
}

interface InteractionCheatSheetProps {
  groups: readonly {
    items: readonly {
      action: string;
      keys: readonly string[];
    }[];
    label: string;
  }[];
  tryItems?: readonly {
    detail: string;
    label: string;
  }[];
}

export function DemoTopBar({ overviewTo, renderer, title, variant }: DemoTopBarProps) {
  return (
    <header className="app-topbar">
      <div className="app-topbar-start">
        <BrandLink to={overviewTo} />
        <span aria-hidden="true" className="app-topbar-divider">/</span>
        <h1 className="app-topbar-title">{title}</h1>
        <span className="renderer-badge" data-renderer={renderer}>
          {renderer === 'webgpu' ? 'WebGPU' : 'WebGL2'}
        </span>
        {variant === undefined ? null : (
          <>
            <span aria-hidden="true" className="app-topbar-separator" />
            <span className="app-topbar-variant">{variant}</span>
          </>
        )}
      </div>
      <nav aria-label="Plot navigation" className="app-topbar-actions">
        <Link className="btn btn-ghost btn-sm" to={overviewTo}>
          <LayoutGrid aria-hidden="true" />
          <span className="app-topbar-overview-label">Overview</span>
        </Link>
        <a
          aria-label="m-charts on GitHub"
          className="btn btn-ghost btn-icon"
          href={REPOSITORY_URL}
          rel="noreferrer"
          target="_blank"
          title="m-charts on GitHub"
        >
          <GithubMark />
        </a>
        <ThemeModeSwitch />
      </nav>
    </header>
  );
}

export function BrandLink({ to }: { to: string }) {
  return (
    <Link aria-label="m-charts home" className="brand-link" to={to}>
      <BrandMark />
      <span className="brand-name">m-charts</span>
    </Link>
  );
}

export function BrandMark() {
  return (
    <span aria-hidden="true" className="brand-mark">
      <svg fill="none" focusable="false" viewBox="0 0 24 24">
        <path
          d="M4 19V5"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="2"
        />
        <path
          d="M4 19h16"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth="2"
        />
        <circle cx="9" cy="13" fill="currentColor" r="1.6" />
        <circle cx="13" cy="9" fill="currentColor" r="1.6" />
        <circle cx="17.5" cy="11" fill="currentColor" r="1.6" />
        <circle cx="12" cy="14.5" fill="currentColor" opacity="0.55" r="1.2" />
        <circle cx="16" cy="6" fill="currentColor" opacity="0.55" r="1.2" />
      </svg>
    </span>
  );
}

export function GithubMark() {
  return (
    <svg aria-hidden="true" fill="currentColor" focusable="false" viewBox="0 0 24 24">
      <path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.83 1.19 3.09 0 4.41-2.69 5.39-5.26 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  );
}

export function InteractionCheatSheet({ groups, tryItems }: InteractionCheatSheetProps) {
  return (
    <section className="control-section interaction-cheat-sheet interaction-guide">
      <h2>How to interact</h2>
      {tryItems === undefined || tryItems.length === 0 ? null : (
        <ol className="try-this-list interaction-guide-list">
          {tryItems.map((item) => (
            <li key={item.label}>
              <strong>{item.label}</strong>
              <span>{item.detail}</span>
            </li>
          ))}
        </ol>
      )}
      <details className="control-disclosure shortcut-help">
        <summary>Advanced gestures</summary>
        <div className="control-disclosure-body">
          <div className="interaction-cheat-sheet-grid">
            {groups.map((group) => (
              <div className="interaction-cheat-sheet-group" key={group.label}>
                <strong>{group.label}</strong>
                <dl className="interaction-shortcut-list">
                  {group.items.map((item) => (
                    <div key={`${group.label}-${item.keys.join('-')}-${item.action}`}>
                      <dt>
                        {item.keys.map((key) => (
                          <kbd key={key}>{key}</kbd>
                        ))}
                      </dt>
                      <dd>{item.action}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))}
          </div>
        </div>
      </details>
    </section>
  );
}
