import { cn } from '../lib/utils.ts';

/** A few options side by side. */
export function Choice({ className, label, onChange, options, rows = 1, testId, value }: {
  className?: string;
  label: string;
  onChange: (value: string) => void;
  options: readonly (readonly [value: string, label: string])[];
  /** For names that do not fit next to each other. */
  rows?: 1 | 2;
  testId: string;
  value: string;
}) {
  return (
    <div
      aria-label={label} className={cn('segmented-control dataset-size-control', className)} data-testid={testId} role="group"
      style={rows === 1 ? undefined : { gridAutoFlow: 'row', gridTemplateColumns: `repeat(${Math.ceil(options.length / rows)}, 1fr)` }}
    >
      {options.map(([option, text]) => (
        <button
          aria-pressed={option === value} className={option === value ? 'is-active' : undefined} key={option}
          onClick={() => { if (option !== value) onChange(option); }} type="button"
        >
          {text}
        </button>
      ))}
    </div>
  );
}

export function Slider({ format, label, max, min, onChange, step, value }: {
  format: (value: number) => string;
  label: string;
  max: number;
  min: number;
  onChange: (value: number) => void;
  step: number;
  value: number;
}) {
  return (
    <label className="grid gap-1 text-[0.8125rem] text-muted-foreground">
      <span className="flex justify-between">{label}<span className="text-foreground tabular-nums">{format(value)}</span></span>
      <input
        aria-label={label} className="m-0 w-full accent-foreground pointer-coarse:h-9" max={max} min={min}
        onChange={({ target }) => onChange(Number(target.value))} step={step} type="range" value={value}
      />
    </label>
  );
}
