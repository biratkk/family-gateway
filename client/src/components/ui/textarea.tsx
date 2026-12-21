'use client';

import * as React from "react"
import { cn } from "cn"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content min-h-20 w-full rounded-[var(--radius-md)] border border-[var(--color-control-border)] bg-[var(--color-card)] px-3.5 py-2.5 text-base text-[var(--color-ink)] transition-[border-color,box-shadow] duration-150 outline-none placeholder:text-[var(--color-ink-3)] focus-visible:border-[var(--color-accent)] focus-visible:ring-4 focus-visible:ring-[color-mix(in_oklch,var(--color-accent),transparent_84%)] disabled:cursor-not-allowed disabled:bg-[var(--color-paper-2)] disabled:opacity-60 aria-invalid:border-[var(--color-danger)] md:text-sm",
        className
      )}
      {...props}
    />
  )
}

export { Textarea }
