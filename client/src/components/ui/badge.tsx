'use client';

import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

const badgeVariants = cva(
  "group/badge inline-flex h-6 w-fit shrink-0 items-center justify-center gap-1.5 overflow-hidden rounded-[var(--radius-sm)] border px-2 text-xs leading-none font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)] [&>svg]:pointer-events-none [&>svg]:size-3.5!",
  {
    variants: {
      variant: {
        default:
          "border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-accent-ink)]",
        secondary:
          "border-[color-mix(in_oklch,var(--color-secondary-ink),var(--color-secondary-fill)_65%)] bg-[var(--color-secondary-fill)] text-[var(--color-secondary-ink)]",
        destructive:
          "border-[color-mix(in_oklch,var(--color-danger),transparent_80%)] bg-[var(--color-danger-soft)] text-[var(--color-danger)]",
        outline:
          "border-[var(--color-rule-2)] bg-[var(--color-card)] text-[var(--color-ink-2)]",
        ghost: "border-transparent bg-transparent text-[var(--color-ink-2)]",
        link: "h-auto border-transparent bg-transparent px-0 text-[var(--color-accent-strong)] underline-offset-4 hover:underline",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function Badge({
  className,
  variant = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "span"

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  )
}

export { Badge, badgeVariants }
