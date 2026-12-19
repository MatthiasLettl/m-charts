import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { Check } from 'lucide-react';
import type { ComponentProps } from 'react';

import { cn } from '../../lib/utils.ts';

// shadcn/ui-style segmented control (tabs-list look) built on a radio group,
// so arrow keys move focus and selection together.
export function SegmentedControl({
  className,
  ...props
}: ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return (
    <RadioGroupPrimitive.Root
      className={cn('grid auto-cols-fr grid-flow-col gap-1 rounded-lg bg-muted p-1', className)}
      data-slot="segmented-control"
      orientation="horizontal"
      {...props}
    />
  );
}

export function SegmentedControlItem({
  children,
  className,
  ...props
}: ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return (
    <RadioGroupPrimitive.Item
      className={cn(
        'relative inline-flex min-h-0 min-w-0 flex-col items-center justify-center gap-0 rounded-md border border-transparent bg-transparent px-2 py-1.5 text-xs leading-tight text-foreground/70 shadow-none transition-[color,background-color,box-shadow] outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-foreground disabled:cursor-not-allowed disabled:text-muted-foreground disabled:opacity-100 disabled:hover:text-muted-foreground data-[state=checked]:border-border-strong data-[state=checked]:bg-card data-[state=checked]:text-foreground data-[state=checked]:shadow-xs dark:data-[state=checked]:bg-input',
        className,
      )}
      data-slot="segmented-control-item"
      {...props}
    >
      {children}
      {/* Non-colour selection cue that also survives forced-colors mode. */}
      <RadioGroupPrimitive.Indicator className="absolute top-1 right-1 text-foreground">
        <Check aria-hidden="true" className="size-3" strokeWidth={2.5} />
      </RadioGroupPrimitive.Indicator>
    </RadioGroupPrimitive.Item>
  );
}
