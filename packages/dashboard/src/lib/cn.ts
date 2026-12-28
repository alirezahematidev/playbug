import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

/**
 * Merge class names, letting a caller's utility win over a component default —
 * `w-full` in a base style no longer beats `w-auto` at the call site.
 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
