# Design — Family Gateway

A locked design system for this app. Every page reads this file before changing UI. Extend it when the system needs to grow; do not restyle one page differently.

## Genre
modern-minimal (ledger console)

## Macrostructure family
- Marketing pages: Marquee Hero (copy left, live readiness preview right) followed by four rounded document panels inside one near-white canvas.
- App pages: Workbench — page title on canvas, then stacked white panels; the dashboard opens with a weighted allowance overview next to quiet grey stat cards.
- Auth pages: single centred panel on the shared canvas with header and footer.

## Theme
- `--color-page` (outer desk) `oklch(95.6% 0.005 258)` — light grey
- `--color-paper` (canvas) `oklch(98.8% 0.0015 258)` — near-white
- `--color-card` (panels) `oklch(100% 0 0)`
- `--color-paper-2` (quiet cards) `oklch(96.6% 0.004 258)`
- `--color-ink` `oklch(17% 0.016 264)` — near-black navy
- `--color-ink-2` `oklch(41% 0.014 262)`
- `--color-ink-3` `oklch(52% 0.013 260)`
- `--color-rule` `oklch(91.2% 0.006 260)`
- `--color-accent` `oklch(49% 0.19 260)` — signal blue from the logo (6.3:1 with white)
- `--color-accent-strong` `oklch(28% 0.13 264)` — logo navy
- `--color-accent-soft` `oklch(96% 0.024 258)`
- `--color-warn` / `--color-warn-soft` amber tones for gated states
- `--color-danger` / `--color-danger-soft` for destructive or refused states
- `--color-focus` = accent

## Typography
- Display: Manrope, weights 600–800, roman. Page titles 800, section titles 800, figures 800 with tabular figures.
- Body: IBM Plex Sans, weights 400–600.
- Mono: IBM Plex Mono for meta, labels and scale marks.
- Display tracking: -0.032em on page titles, -0.038em on the landing headline; zero or positive on small text.
- Type scale anchor: `--text-display: clamp(2.5rem, 5.8vw, 4.5rem)`.

## Spacing
4-point named scale in `tokens.css` (`--space-1` … `--space-28`). Panels: 20 mobile / 28–32 desktop. Canvas: 16 desktop, 14–16 mobile. Quiet cards share one internal padding rhythm.

## Shape and depth
- Frame radius 28 desktop / 22 mobile; panels 22; quiet cards and ledger lists 18; controls 10; status chips 8.
- Depth comes from the near-white canvas, white panels and 1px hairlines. Only floating preview/auth surfaces use the soft neutral `--shadow-lift`.
- No gradients, glows, colored shadows, blobs or thick decorative left-edge borders. No inset outlines as decoration.

## Motion
- One easing curve: `--ease-out: cubic-bezier(0.22, 1, 0.36, 1)`.
- Durations: 140ms for colour and press feedback, 200ms for menus, 320ms for larger entrances.
- Transitions name their properties (colour, border, background, transform, opacity). No looping animation.

## Signature
- Small status dot inside every status chip (coloured with the chip's current text colour), plus a blue dot before allowance and overview titles. Dots mark state, never decoration for its own sake.
- The real Family Gateway mark (`client/public/brand/family-gateway-mark.png`) sits beside the Manrope wordmark. Never redraw or recolour it.

## Rules
- Honest gating: analytics appear only from real loaded values. The allowance meter only renders when the provider reported both a limit and spend; missing spend stays labelled unknown.
- Every panel and primary action fits at 320, 375, 414, 768 and desktop without horizontal scroll.
- Keyboard focus stays visible on every control, link and focusable readiness card.
- Mobile navigation collapses into one menu button below 900px; `Sign in` stays visible in the top bar on marketing pages.
