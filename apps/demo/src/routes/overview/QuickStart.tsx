import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '../../components/ui/button.tsx';
import exampleSource from './quickStart.example.ts?raw';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getOverviewTexts } from '../../intl/texts/overview.ts';

const PACKAGE = '@matthiaslettl/m-charts';
const INSTALL = `npm install ${PACKAGE}`;
const EXAMPLE = exampleSource.slice(exampleSource.indexOf('\nimport ')).trim();

export function QuickStart() {
  const t = useTexts(getOverviewTexts);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-1 rounded-xl border border-border bg-card py-2 pr-2 pl-4 shadow-xs">
        {/* Small phones show the package on a second line. */}
        <code className="min-w-0 bg-transparent p-0 pl-[2ch] -indent-[2ch] text-[0.8125rem] text-foreground sm:text-sm">
          <span aria-hidden="true" className="text-muted-foreground select-none">$ </span>
          npm install <span className="inline-block indent-0 whitespace-nowrap">{PACKAGE}</span>
        </code>
        <CopyButton label={t('Copy the install command')} text={INSTALL} />
      </div>
      <div className="relative rounded-xl border border-border bg-card shadow-xs">
        <div className="absolute top-2 right-2 rounded-md bg-card"><CopyButton label={t('Copy the example')} text={EXAMPLE} /></div>
        <pre
          aria-label={t('Example')}
          className="m-0 overflow-x-auto rounded-xl p-4 pt-5 font-mono text-[0.8125rem] leading-[1.65] text-foreground outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-foreground sm:p-5"
          role="region"
          tabIndex={0}
        >
          <code className="bg-transparent p-0 text-[length:inherit]">{highlight(EXAMPLE)}</code>
        </pre>
      </div>
    </div>
  );
}

function CopyButton({ label, text }: { label: string; text: string }) {
  const t = useTexts(getOverviewTexts);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      aria-label={copied ? t('Copied') : label}
      // Without permission the text stays selectable.
      onClick={() => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {})}
      size="icon"
      title={copied ? t('Copied') : label}
      variant="ghost"
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </Button>
  );
}

/** Comments, strings and keywords are all this example needs. */
function highlight(source: string) {
  return source.split(/(\/\/.*|'[^']*'|\b(?:import|from|const|await)\b)/u).map((part, index) => {
    if (index % 2 === 0) return part;
    const className = part.startsWith('//') ? 'text-muted-foreground' : part.startsWith("'") ? 'text-code-string' : 'text-code-keyword';
    return <span className={className} key={index}>{part}</span>;
  });
}
