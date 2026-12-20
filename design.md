# Design — Family Gateway

A locked design system for this app. Every page reads this file before changing UI. Extend it when the system needs to grow; do not restyle one page differently.

## Genre
modern-minimal (ledger console)

## Macrostructure family
- Marketing landing: asymmetric split editorial format on a full-bleed light ledger canvas, adapting the composition DNA of the NFT Website reference without its brand, copy or artwork — oversized left-aligned Manrope display title, quiet descriptor, one-sentence lede, 4px primary CTA, outline secondary button with arrow, gating note on the left, and a six-tile product specimen board of real provider and flow statuses in two columns on the right; then four sections separated by centered 1px hairlines, each with a centered heading and product UI sitting directly on the canvas (request flow panel, bordered provider ledger cards with smaller badges below each title, bordered capability cards, bordered house rules + closing panel) without redundant grey outer frames.
- App pages: Workbench — short page title on the canvas, then stacked white panels; the dashboard opens with a weighted allowance overview next to quiet grey stat cards.
- Docs pages: Long Document — persistent left sidebar (search plus grouped navigation) and a reading column capped at `--docs-content`; overview carries a status ledger and link-card grid, guide pages use stepped blocks, callouts and a previous/next pager. Below 1024px the sidebar collapses behind one docs menu button.
- Auth pages: single centred panel on the shared canvas with header and footer.

## Theme
- `--color-page` (outer page canvas) same neutral as `--color-paper` — near-white, with no dark outer frame
- `--color-paper` (canvas) `oklch(98.8% 0.0015 258)` — near-white
- `--color-card` (panels) `oklch(100% 0 0)`
- `--color-paper-2` (quiet cards, subtle surfaces) `oklch(96.6% 0.004 258)`
- `--color-ink` `oklch(17% 0.016 264)` — near-black navy
- `--color-ink-2` `oklch(41% 0.014 262)`
- `--color-ink-3` `oklch(52% 0.013 260)`
- `--color-rule` `oklch(91.2% 0.006 260)`
- `--color-control-border` `oklch(62% 0.012 260)` — outline button boundary with at least 3:1 contrast against card and paper surfaces
- `--color-accent` `oklch(49% 0.19 260)` — signal blue from the logo
- `--color-accent-strong` `oklch(28% 0.13 264)` — logo navy
- `--color-accent-soft` `oklch(96% 0.024 258)`
- `--color-warn` / `--color-warn-soft` amber tones for gated states
- `--color-danger` / `--color-danger-soft` for destructive or refused states
- `--color-focus` = accent

## Typography
- Display: Manrope, roman, weights 500–600 only. Hero, landing section and page titles use weight 600.
- Body: IBM Plex Sans, weights 400–600.
- Mono: IBM Plex Mono for meta, labels and scale marks.
- Tracking: `-0.03em` only on the large landing hero title (40px and above). Every other heading, label and body style uses zero or positive tracking; no small text gets negative tracking.
- Short headings and page titles carry no trailing period; no personalized greeting headlines. Page titles name the context (`Your ledger`, `Provider connections`, `Coding tools`).
- Explanatory copy: landing section intros and cards use at most one concise, plain, memorable sentence. Essential limitations stay explicit; dense caveats and security disclosures live on the relevant app page (Providers and Coding tools).

## Spacing
4-point named scale in `tokens.css` (`--space-1` … `--space-28`). Panels: 20 mobile / 28–32 desktop. Landing sections: generous vertical padding with centered hairlines. Quiet cards share one internal padding rhythm. Docs layout uses `--docs-nav` (236px) and `--docs-content` (880px) with the same spacing scale.

## Shape and depth
- Every UI surface and control uses a consistent 4px corner radius: panels, cards, navigation links, buttons, inputs, badges, menus and progress meters. The full-bleed `.app-frame` page canvas is the intentional 0px exception. Semantic status dots (and the signature eyebrow/status chip dots) stay circular.
- Depth comes from white panels and 1px hairlines on a full-bleed near-white ledger canvas with no dark outer desk or frame. No decorative inset shadows or inset outlines. Only floating auth surfaces use the soft neutral `--shadow-lift`.
- Logged-in pages keep white panels, ledger outlines, status alerts, focus rings and 4px corners meaningful; form fields, empty states, and disclosure notes sit directly on the canvas without extra grey boxes or dashed frames.
- Group activity is a semantic table with Time, Actor, Event and Details columns that stacks with visible field labels on narrow screens. Member rows are compact roster rows: blue initial, name with quiet `(you)` marker, email below, and a quiet role badge above the joined date on the right, moving below the email on narrow screens.
- No gradients, glows, colored shadows, blobs or decorative left-edge borders. All borders are 1px and consistent on all sides.
- Touch targets: header controls (brand, navigation links, Sign in, Sign out, mobile menu), footer brand and links, primary/secondary landing actions, and provider documentation links are at least 44px in both width and height at every viewport.

## Motion
- One easing curve: `--ease-out: cubic-bezier(0.22, 1, 0.36, 1)`.
- Durations: 140ms for colour and press feedback, 200ms for menus, 320ms for larger entrances.
- Transitions name their properties (colour, border, background, transform, opacity). No looping animation.

## Signature
- Small status dot inside every status chip (coloured with the chip's current text colour), plus a blue dot before allowance and overview titles. Dots mark state, never decoration for its own sake.
- The real Family Gateway mark (`client/public/brand/family-gateway-mark.png`) sits beside the Manrope wordmark. Never redraw or recolour it.
- Navigation stays light with a dark active pill; never make the whole bar dark.

## Honesty and disclosures
- Landing product moments use only real existing statuses (provider readiness, request flow, capability availability, OpenCode pilot availability). No fake metrics, fake screenshots or invented features.
- Gating stays explicit: sharing is off for every launch provider, OpenCode is an opt-in experimental pilot off by default and unavailable on PostgreSQL, and T3Code and Pi are unavailable.
- Detailed security and reporting disclosures live on the Providers page (key secrecy, media-neutral disconnect cleanup caveat, OpenRouter estimate/calculated/unknown labels), the Coding tools page (pilot billing, cap, revocation and scope limits), and the Group and dashboard privacy copy. The `/docs` guide repeats those limits for readers without changing the product disclosures.
- Docs navigation uses the same top bar and footer as the site; Docs is added to site, app, and footer navigation. Guides link back to the live app pages instead of duplicating controls.
- Dashboard usage window badges show only real provider data: estimated resets derived from a reported cadence are labelled estimated, weekly limits are labelled provider-reported, and missing values say `Not available` or `Unknown` rather than inventing reset times or limits. Expired estimates or snapshots show `Estimate expired · refresh to update` with the last verified time instead of presenting stale values as current, and weekly badges keep last verified context.
- Analytics render only from real loaded values. The allowance meter renders only when the provider reported a positive limit and spend; raw over-limit percentages stay unclamped in text while only the visual bar clamps. Missing spend and unknown limits stay labelled unknown.
- Zero limits never render a meter or produce non-finite values.

## Rules
- Every panel and primary action fits at 320, 375, 414, 768 and desktop without horizontal scroll.
- Keyboard focus stays visible on every control, link and focusable readiness card.
- Mobile navigation collapses into one menu button below 900px; `Sign in` stays visible in the top bar on marketing pages. Docs navigation collapses into one docs menu button below 1024px, with search inside the opened panel.
