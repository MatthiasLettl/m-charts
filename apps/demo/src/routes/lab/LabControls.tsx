import type { ReactNode } from 'react';

import { SegmentedControl, SegmentedControlItem } from '../../components/ui/segmented-control.tsx';
import { cn } from '../../lib/utils.ts';

export function LabField({ children, className, label }: { children: ReactNode; className?: string; label: string }) {
  return (
    <div className={cn('grid min-w-0 gap-1', className)}>
      <span aria-hidden="true" className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

/** A few options side by side, with their name above. */
export function LabChoice<Value extends string>({ className, label, onChange, options, testId, value }: {
  className?: string;
  label: string;
  onChange: (value: Value) => void;
  options: readonly (readonly [value: Value, label: string])[];
  testId: string;
  value: Value;
}) {
  return (
    <LabField className={cn('max-sm:w-full', className)} label={label}>
      <SegmentedControl aria-label={label} className="gap-0.5 p-0.5" data-testid={testId} onValueChange={(next) => onChange(next as Value)} value={value}>
        {options.map(([option, name]) => (
          <SegmentedControlItem
            className="h-8 px-3 text-[0.8125rem] font-medium whitespace-nowrap max-sm:px-1.5 pointer-coarse:h-9 [&>span[data-state]]:hidden"
            key={option}
            value={option}
          >
            {name}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </LabField>
  );
}

export function LabSlider({ className, format, label, max, min, onChange, step, testId, value }: {
  className?: string;
  format: (value: number) => string;
  label: string;
  max: number;
  min: number;
  onChange: (value: number) => void;
  step: number;
  testId: string;
  value: number;
}) {
  return (
    <label className={cn('grid w-56 gap-1 max-sm:w-full', className)}>
      <span className="flex justify-between gap-3 text-xs text-muted-foreground">
        {label}<span className="text-foreground tabular-nums">{format(value)}</span>
      </span>
      <input
        aria-label={label} aria-valuetext={format(value)} className="m-0 h-9 pointer-coarse:h-10 w-full accent-foreground" data-testid={testId} max={max} min={min}
        onChange={({ target }) => onChange(Number(target.value))} step={step} type="range" value={value}
      />
    </label>
  );
}
