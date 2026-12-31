import { Download } from 'lucide-react';
import { Fragment } from 'react';

import { version } from '../../../../../packages/m-charts/package.json';
import { AGENT_PROMPT } from '../../../../docs/agentPrompt.ts';
import { Button } from '../../components/ui/button.tsx';
import { Code } from '../../components/ui/code.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getOverviewTexts } from '../../intl/texts/overview.ts';
import { DOCS_FILE_URL } from '../../state/demoRouteMeta.ts';
import { CopyButton, InstallCommand } from './CopyButton.tsx';
import exampleSource from './quickStart.example.ts?raw';

const EXAMPLE = exampleSource.slice(exampleSource.indexOf('\nimport ')).trim();
const HEADING = 'm-0 text-lg leading-snug font-semibold tracking-tight';

/** An agent does it. */
export function AgentStart() {
  const t = useTexts(getOverviewTexts);
  return (
    <section aria-labelledby="start-agent" className="mt-8 flex grow flex-col rounded-xl border border-border bg-card p-4 shadow-xs sm:p-5">
      <h3 className={HEADING} id="start-agent">{t('With your coding agent')}</h3>
      <p className="m-0 mt-1 text-[0.9375rem] leading-normal text-pretty text-muted-foreground">
        {t('The prompt tells your agent to install m-charts and read the documentation in the package. For chats without access to your project, download the documentation as a file.')}
      </p>
      <p className="m-0 mt-4 grow rounded-lg bg-muted p-4 font-mono text-xs leading-[1.65] wrap-anywhere whitespace-pre-line text-foreground sm:text-[0.8125rem]" lang="en">
        {/* Addresses break after a slash, and the name never at its hyphen. */}
        {AGENT_PROMPT.split(/((?:@matthiaslettl\/)?m-charts\/?|[^:/]\/)/u).map((part, index) => (index % 2 === 0 ? part : (
          <Fragment key={index}><span className="whitespace-nowrap">{part}</span>{part.endsWith('/') ? <wbr /> : null}</Fragment>
        )))}
      </p>
      <div className="mt-4 flex flex-wrap gap-2.5 *:grow">
        <CopyButton hasLabel label={t('Copy prompt')} text={AGENT_PROMPT} />
        <Button asChild size="lg" variant="outline">
          <a download={`m-charts-${version}.md`} href={DOCS_FILE_URL}><Download aria-hidden="true" />{t('Download docs as a file')}</a>
        </Button>
      </div>
    </section>
  );
}

/** You write the first lines yourself. */
export function CodeStart() {
  const t = useTexts(getOverviewTexts);
  return (
    <section aria-labelledby="start-code">
      <h3 className={HEADING} id="start-code">{t('Write it yourself')}</h3>
      <InstallCommand className="mt-4" />
      <div className="relative mt-3 rounded-xl border border-border bg-card shadow-xs">
        <div className="absolute top-2 right-2 rounded-md bg-card"><CopyButton label={t('Copy the example')} text={EXAMPLE} /></div>
        <pre
          aria-label={t('Example')}
          className="m-0 overflow-x-auto rounded-xl p-4 pt-5 font-mono text-xs leading-[1.65] text-foreground outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-foreground sm:p-5 sm:text-[0.8125rem]"
          role="region"
          tabIndex={0}
        >
          <code className="bg-transparent p-0 text-[length:inherit]"><Code source={EXAMPLE} /></code>
        </pre>
      </div>
    </section>
  );
}
