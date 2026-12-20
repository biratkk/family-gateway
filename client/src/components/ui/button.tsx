import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { Slot } from "radix-ui"

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center gap-2 rounded-[var(--radius-md)] border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,transform,opacity] duration-150 select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-focus)] active:not-aria-[haspopup]:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-[var(--color-danger)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--color-accent)] text-[var(--color-accent-ink)] hover:bg-[color-mix(in_oklch,var(--color-accent),var(--color-ink)_12%)]",
        outline:
          "border-[var(--color-control-border)] bg-[var(--color-card)] text-[var(--color-ink)] hover:border-[var(--color-ink-3)] hover:bg-[var(--color-paper-2)]",
        secondary:
          "border-[color-mix(in_oklch,var(--color-secondary-ink),var(--color-secondary-fill)_65%)] bg-[var(--color-secondary-fill)] text-[var(--color-secondary-ink)] hover:bg-[var(--color-secondary-fill-hover)]",
        ghost:
          "text-[var(--color-ink-2)] hover:bg-[var(--color-paper-2)] hover:text-[var(--color-ink)]",
        destructive:
          "border-[color-mix(in_oklch,var(--color-danger),transparent_78%)] bg-[var(--color-danger-soft)] text-[var(--color-danger)] hover:bg-[color-mix(in_oklch,var(--color-danger-soft),var(--color-danger)_12%)]",
        link: "h-auto px-0 text-[var(--color-accent-strong)] underline-offset-4 hover:underline",
      },
      size: {
        default: "h-11 gap-2 px-4",
        xs: "h-7 gap-1 px-2.5 text-xs",
        sm: "h-9 gap-1.5 px-3.5 text-[0.8125rem]",
        lg: "h-12 gap-2 px-5 text-[0.9375rem]",
        icon: "size-11",
        "icon-xs": "size-8",
        "icon-sm": "size-9",
        "icon-lg": "size-11",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : "button"

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
