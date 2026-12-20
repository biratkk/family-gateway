import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils.ts';

const alertVariants = cva('callout', {
  variants: {
    variant: {
      neutral: '',
      accent: 'callout--accent',
      warn: 'callout--warn',
      danger: 'callout--danger',
    },
  },
  defaultVariants: { variant: 'neutral' },
});

export interface AlertProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof alertVariants> {}

export function Alert({ className, variant, role, ...props }: AlertProps) {
  return (
    <div
      role={role ?? (variant === 'danger' ? 'alert' : 'status')}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}
