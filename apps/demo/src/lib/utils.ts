import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

// Opaque keyboard focus outline shared by Tailwind-styled links. outline-solid
// is required: outline-hidden resets --tw-outline-style to none.
export const FOCUS_OUTLINE =
  'outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-2 focus-visible:outline-foreground';
