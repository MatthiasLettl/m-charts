import { ChevronDown } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { Button } from '../../components/ui/button.tsx';
import { Popover } from '../../components/ui/popover.tsx';
import { parseAddress } from '../../data/loadTable.ts';
import { useTexts } from '../../intl/LanguageProvider.tsx';
import { getExplorerTexts } from '../../intl/texts/explorer.ts';

/** Next to the button for files: opens one from a server. */
export function AddressButton({ onOpen }: { onOpen: (address: URL) => void }) {
  const t = useTexts(getExplorerTexts);
  const [text, setText] = useState('');
  const open = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const address = parseAddress(text);
    if (address === null) return;
    event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
    onOpen(address);
  };
  return (
    <Popover
      aria-label={t('Open from a server')}
      className="w-7 rounded-l-none border-l border-l-background/25 px-0"
      content={(
        <form className="flex w-96 max-w-full flex-col gap-2" onSubmit={open}>
          <label className="flex flex-col gap-1 font-semibold">
            {t('Address of a CSV or Parquet file')}
            <input
              autoFocus
              className="h-9 w-full rounded-md border border-border bg-background px-2.5 font-normal text-foreground placeholder:text-muted-foreground"
              onChange={({ target }) => {
                setText(target.value);
                target.setCustomValidity(target.value === '' || parseAddress(target.value) !== null ? '' : t('Please enter an address with https://'));
              }}
              placeholder="https://"
              required
              type="url"
              value={text}
            />
          </label>
          <p className="m-0 text-xs text-muted-foreground">
            {t('The first rows appear while the rest is on its way. The file comes straight from its server, which has to allow other websites (CORS).')}
          </p>
          <Button className="self-end" size="sm" type="submit">{t('Open')}</Button>
        </form>
      )}
      size="sm"
      title={t('Open from a server')}
    >
      <ChevronDown aria-hidden="true" className="size-3.5" />
    </Popover>
  );
}
