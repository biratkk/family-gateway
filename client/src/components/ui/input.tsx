import * as React from 'react';
import { cn } from '../../lib/utils.ts';

export function Input({ className, ...props }: React.ComponentProps<'input'>) {
  return <input className={cn('input', className)} {...props} />;
}
