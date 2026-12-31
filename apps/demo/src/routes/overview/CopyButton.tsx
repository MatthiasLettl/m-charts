import { Check, Copy, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '../../components/ui/button.tsx';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getOverviewTexts } from '../../intl/texts/overview.ts';
import { cn } from '../../lib/utils.ts';

const PACKAGE = '@matthiaslettl/m-charts';

/** Only an icon, or a button with its label on it. */
export function CopyButton({ hasLabel = false, label, text }: { hasLabel?: boolean; label: string; text: string }) {
  const t = useTexts(getOverviewTexts);
  const [result, setResult] = useState<'copied' | 'failed'>();
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(undefined), 1600);
    return () => clearTimeout(timer);
  }, [result]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult('copied');
    } catch {
      // Without permission the text stays selectable.
      setResult('failed');
    }
  }
  const words = [label, t('Copied'), t('Not copied')];
  const shown = words[result === 'copied' ? 1 : result === 'failed' ? 2 : 0];
  const Icon = result === 'copied' ? Check : result === 'failed' ? X : Copy;
  return (
    <Button
      aria-label={shown}
      onClick={() => void copy()}
      size={hasLabel ? 'lg' : 'icon'}
      title={hasLabel ? undefined : shown}
      variant={hasLabel ? 'default' : 'ghost'}
    >
      <Icon aria-hidden="true" />
      {/* All words keep their place, so the button never changes its width. */}
      {hasLabel ? (
        <span className="grid">
          {words.map((word) => <span className={cn('[grid-area:1/1]', word !== shown && 'invisible')} key={word}>{word}</span>)}
        </span>
      ) : null}
    </Button>
  );
}

export function InstallCommand({ className }: { className?: string }) {
  const t = useTexts(getOverviewTexts);
  return (
    <div className={cn('flex items-center justify-between gap-1 rounded-xl border border-border bg-card py-2 pr-2 pl-4 shadow-xs', className)}>
      {/* Small phones show the package on a second line. */}
      <code className="min-w-0 bg-transparent p-0 pl-[2ch] -indent-[2ch] text-[0.8125rem] text-foreground">
        <span aria-hidden="true" className="text-muted-foreground select-none">$ </span>
        npm install <span className="inline-block indent-0 whitespace-nowrap">{PACKAGE}</span>
      </code>
      <CopyButton label={t('Copy the install command')} text={`npm install ${PACKAGE}`} />
    </div>
  );
}
