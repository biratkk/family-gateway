# Design — Family Gateway

A locked design system for this app. Every page reads this file before changing UI. Extend it when the system needs to grow; do not restyle one page differently.

## Genre
modern-minimal (gateway console) with an editorial travel palette adapted from the shadcnblocks Exploremiam theme direction: warm cream full-bleed canvas, navy ink, emerald primary and solid emerald default badges, dark-slate filled secondary controls with near-white text, Inter 600 headings, and a deep-navy full-bleed dark canvas with no contrasting outer frame.

## Macrostructure family
- Marketing landing: concise left-aligned editorial hero on a full-bleed cream canvas with no outer desk or frame, followed only by the site footer after scroll. The page contains the navbar, the hero, and the footer; no additional landing sections, carousel, or feature illustrations render below the hero. The hero uses `min-height: calc(100svh - var(--site-nav-height, 73px))` with a `100vh` fallback and a measured navbar height CSS variable so the navbar and hero fill one desktop viewport without fixed clipping; content grows naturally and shorter phones scroll. The hero is a left-aligned split layout: copy sits on the left with a quiet eyebrow "Private AI usage for groups", an oversized Inter 600 display title "Manage AI access for your family", a positive one-sentence lede ("Create a private group, connect your AI providers, and see the OpenRouter spend and limits that OpenRouter reports."), one quiet planned-sharing line ("Private groups and OpenRouter usage today; sharing unused AI usage is planned") placed directly above the actions, two 12px `rounded-xl` CTAs labelled exactly "Create a family" (emerald primary) and "Join a family" (dark-slate secondary) with near-white text, and a quiet cue "Joining a family needs an invitation link from a group owner." linked to the Join action; signed-out CTAs link to `/signin` with a safe same-origin `returnTo` destination, while signed-in CTAs open `/app?focus=create-family` and `/app?focus=join-family` so the existing dashboard focuses the group-name creation form or the Groups section. Only two very small circular provider logos (Anthropic and OpenAI) use unmodified local official assets that switch to the official dark-surface variants in dark mode. The original local hero SVG created for Family Gateway by GPT-6.2 Sol (OpenAI) sits on the right on desktop and right-aligned beneath the copy/actions on narrow screens, never centered, with alt text "Three people gather around a closed emerald gate with a small chip emblem." and no invented figures or metrics. Short landscape windows from 480px wide use a compact hero with readable type (28px+ title, 14px+ body and buttons, 13px+ meta), 44px targets, a single column below 900px with the illustration scrolling naturally beneath the copy, and a split column from 900px so the availability line and CTAs stay visible without overlap or clipping. The footer starts after the first viewport and keeps its link columns and essential sharing disclosure without colophon claims. Retained local unDraw files under `client/public/illustrations/undraw/` are documented in `NOTICE.md`; the landing page does not reference them.
- App pages: Workbench — short page title on the canvas, then stacked white panels; the dashboard opens with a weighted allowance overview next to quiet grey stat cards.
- Docs pages: Long Document — persistent left sidebar (search plus grouped navigation) and a reading column capped at `--docs-content`; overview carries a status overview and link-card grid, guide pages use stepped blocks, callouts and a previous/next pager. Below 1024px the sidebar collapses behind one docs menu button.
- Auth pages: single centred panel on the shared canvas with clear sign-in copy and distinct backend-unavailable, OAuth-not-configured, error and retry states. The Google action is the official standard-colour Google "G" mark (`client/public/brand/google/g-logo.png`, see its `NOTICE.md`) on a white mark tile inside a white light-mode or near-black dark-mode button with 12px `rounded-xl` corners, 44px+ target, visible focus ring and accessible name `Continue with Google`; disabled states keep the native `disabled` state with muted surfaces, readable text, 3:1+ borders, a light mark tile, a greyscale reduced-opacity logo and a separate short `Unavailable` status outside the button name in both themes; development sign-in stays a clearly separated local-only panel.

## Theme
Light mode:
- `--color-page` and `--color-paper` (full-bleed canvas) `oklch(98.58% 0.0045 78.2984)` — Exploremiam cream (`#fcfaf7`), shared by the page, app canvas, and navigation so there is no contrasting outer frame or desk
- `--color-card` (panels) `oklch(99.6% 0.002 80)` — near-white cream
- `--color-paper-2` (quiet cards, subtle surfaces) `oklch(96.83% 0.0069 247.8956)` — Exploremiam cool muted slate
- `--color-ink` `oklch(20.77% 0.0398 265.7549)` — Exploremiam deep navy (`#0f172a`)
- `--color-ink-2` `oklch(40% 0.038 257)`
- `--color-ink-3` `oklch(50% 0.035 257)`
- `--color-rule` `oklch(92.88% 0.0126 255.5078)` — Exploremiam light border
- `--color-control-border` `oklch(54% 0.035 257)` — interactive boundary for inputs, textareas, selects, theme toggles, menus, and outline buttons with at least 3:1 contrast against card and paper surfaces
- `--color-accent` `oklch(53% 0.127 163.2)` — deeper emerald so white button text clears 4.5:1; `--color-accent-bright` keeps the reference `oklch(59.6% 0.1274 163.2254)` signal emerald for graphic marks
- `--color-accent-strong` `oklch(40% 0.10 163)` — emerald ink for links and accent-soft chips
- `--color-accent-soft` `oklch(95.6% 0.032 163)`
- `--color-secondary-fill` `oklch(30% 0.04 259)` with hover `oklch(24% 0.038 259)` and `--color-secondary-ink` `oklch(98% 0.006 248)` — dark-slate filled secondary buttons/badges with near-white text
- `--color-warn` / `--color-warn-soft`, `--color-danger` / `--color-danger-soft`, and `--color-positive` / `--color-positive-soft` are toned semantic pairs that clear 4.5:1 for text.
- `--color-focus` `oklch(50% 0.125 163)`

Dark mode (`:root[data-theme='dark']`, also `.dark` on `<html>`):
- `--color-page` and `--color-paper` (full-bleed canvas) `oklch(16.63% 0.0262 269.3709)` — Exploremiam deep navy (`#0a0e1a`), naturally dark across the page, app canvas, and navigation with no contrasting outer desk or frame
- `--color-card` `oklch(20% 0.03 268)` and `--color-paper-2` `oklch(23.5% 0.033 263)` — layered navy surfaces
- `--color-ink` `oklch(96.83% 0.0069 247.8956)`, `--color-ink-2` `oklch(84% 0.018 252)`, `--color-ink-3` `oklch(71% 0.03 256)`
- `--color-rule` `oklch(29.5% 0.035 262)` and `--color-control-border` `oklch(58% 0.04 258)` for quiet 1px hairlines and 3:1+ interactive boundaries on inputs, textareas, selects, theme toggles, menus, and outline buttons
- `--color-accent` `oklch(69.59% 0.1491 162.4796)` — Exploremiam lifted emerald (`#10b981`) with deep-navy `--color-accent-ink` `oklch(16.63% 0.0262 269.3709)`, plus lifted `--color-accent-bright`, `--color-accent-strong`, and `--color-accent-soft`
- `--color-secondary-fill` `oklch(34% 0.038 260)` with hover `oklch(41% 0.04 260)` and `--color-secondary-ink` `oklch(97.5% 0.008 248)` — dark-slate filled secondary controls with near-white text on the deep-navy canvas
- Semantic warn/danger/positive surfaces are lifted for dark navy with text pairs above 4.5:1; `--color-focus` `oklch(78% 0.145 162)`.

The reference's 8px radius is not imported: Family Gateway keeps its locked 4px corner radius on surfaces, cards, inputs, fields, badges and menus, and uses Tailwind `rounded-xl` (12px) for buttons and button-styled controls. The Family Gateway mark is never redrawn or recoloured.
- Default badges and default primary actions use the emerald accent. Default badges are solid emerald with accent ink for semantically default, available, supported or positive states; gated, partial, warning, unavailable and destructive states keep their amber, outline, secondary or destructive treatments and are never recoloured emerald.
- Secondary buttons and secondary badges use the dark-slate fill (`--color-secondary-fill`) with near-white text (`--color-secondary-ink`). Outline buttons remain outlined with the 3:1 control border where an outline treatment is contextually clearer.

## Theme switching
- Preferences are `light`, `dark`, or `system`; the default is `system`, which resolves from `prefers-color-scheme` and reacts live to browser/OS scheme changes.
- The preference persists in `localStorage` under `family-gateway-theme`; the resolved theme and preference are exposed as `data-theme` and `data-theme-preference` on `<html>`, with class `dark`, CSS `color-scheme`, and a matching `<meta name="theme-color">` (`#fcfaf7` light, `#0a0e1a` dark).
- `client/public/theme-init.js` is a same-origin, parser-blocking boot script loaded before the application bundle. It applies the stored or system theme before first paint (no flash) and respects the strict `script-src 'self'` CSP; it never relies on inline scripts.
- Cross-tab changes sync through the `storage` event. If storage is unavailable, the in-memory choice still applies.
- Desktop headers use a 44×44 icon trigger (Sun/Moon/Monitor) opening a keyboard-accessible radio menu with Light, Dark, and System. Below 900px the same choices appear as 44px-high pressed buttons inside the accessible site/app menu sheet. Buttons use 12px `rounded-xl` corners, other surfaces keep 4px corners, and all controls keep visible focus.
- Light, dark, and system mode all meet WCAG contrast targets for representative text, buttons, alerts, badges, links, and control borders on public and signed-in screens.

## Typography
- Display and body: Inter, roman, weights 400–600. Page titles, landing hero and section headings, forms, docs, and app UI use Inter; the landing hero and section headings use Inter weight 600 to match the verified Exploremiam reference direction.
- Brand: the Manrope wordmark beside the real Family Gateway mark stays as-is via `--font-brand`.
- Mono: JetBrains Mono for meta, labels, scale marks, and code.
- Tracking: `-0.02em` only on the large landing hero title (40px and above). Every other heading, label and body style uses zero or positive tracking; no small text gets negative tracking.
- Short headings and page titles carry no trailing period; no personalized greeting headlines. Page titles name the context (`Overview`, `Provider connections`, `Coding tools`).
- Explanatory copy: landing section intros and cards use at most one concise, plain, memorable sentence. Essential limitations stay explicit; dense caveats and security disclosures live on the relevant app page (Providers and Coding tools).

## Spacing
- 4-point named scale in `tokens.css` (`--space-1` … `--space-32`). Panels: 20 mobile / 28–32 desktop.
- Section rhythm tokens: `--section-gap` (`clamp(40px, 4vw, 48px)`) for app page section separation (roughly doubled from the previous 20–24px), `--docs-section-gap` (`clamp(48px, 5vw, 80px)`) for docs sections, `--section-space` (`clamp(64px, 8vw, 112px)`) for vertical padding inside full-height landing sections, and `--landing-gutter` (`clamp(16px, 4vw, 64px)`) for generous landing horizontal padding.
- Distinct page sections roughly double their vertical separation on public and signed-in screens, while related controls and forms keep the tighter steps (`--space-4`/`--space-5`), so forms and action rows stay compact.
- Landing hero and each of the two distinct landing sections use `min-height: 100vh; min-height: 100svh;` with `display: flex; flex-direction: column; justify-content: center;` and `padding-block` from `--section-space` (hero uses a slightly tighter clamp). They are never fixed-height; content can grow naturally on small screens. The footer keeps its natural content height and is never forced full-viewport.
- Exceptions to literal doubling: landing sections already had generous 48–96px bands, so their padding is capped by `--section-space` (64–112px) while the full-viewport min-height supplies the distinct-section separation; this avoids 200px+ empty bands. Small-screen landing sections grow taller than the viewport when content requires it; docs mobile gaps step down to 48px. Landing horizontal gutters are 16–21px on narrow phones, 31–41px on tablets, and up to 64px on desktop.
- Docs layout uses `--docs-nav` (236px) and `--docs-content` (880px) with the same spacing scale.

## Shape and depth
- Corner radius: every shadcn `Button` variant (including `asChild` links and icon-only controls), native buttons (menu toggle, theme options, docs menu toggle), the shadcn select trigger button, navigation links and CTAs, and the skip link use Tailwind `rounded-xl` (12px). Panels, cards, inputs, textareas, badges, dropdown and select menus/options, progress meters, avatar tiles and other non-button surfaces keep the 4px radius. Intentional exceptions: the full-bleed `.app-frame` page canvas stays 0px; circular semantic status dots, signature eyebrow/status chip dots and provider logo badges stay 50%; non-button avatar tiles stay 4px and are not turned into circles.
- Depth comes from white/cream panels and 1px hairlines on a full-bleed cream canvas in light mode, and layered navy cards and hairlines on a full-bleed deep-navy canvas in dark mode; neither theme has a contrasting outer desk, border, radius, or shadow around the page. No decorative inset shadows or inset outlines. Only floating surfaces (auth panels, select menus, theme menu) use the soft neutral `--shadow-lift`.
- Logged-in pages keep white/cream panels (dark navy cards in dark mode), hairline outlines, status alerts, focus rings and meaningful corner radii (4px surfaces, 12px buttons); form fields, empty states, and disclosure notes sit directly on the canvas without extra grey boxes or dashed frames.
- Group activity is a semantic table with Time, Actor, Event and Details columns that stacks with visible field labels on narrow screens. Member rows are compact roster rows: emerald-tinted initial, name with quiet `(you)` marker, email below, and a quiet role badge above the joined date on the right, moving below the email on narrow screens.
- No gradients, glows, colored shadows, blobs or decorative left-edge borders. All borders are 1px and consistent on all sides.
- Touch targets: header controls (brand, navigation links, Sign in/Sign out, theme trigger/options, mobile menu), footer brand and links, primary/secondary landing actions, and provider documentation links are at least 44px in both width and height at every viewport.

## Illustrations
- The landing hero uses `client/public/illustrations/family-gateway-hero.svg`, an original local SVG created for Family Gateway by GPT-6.2 Sol (OpenAI) and supplied by the user; it is not unDraw art. It sits to the right of the left-aligned hero copy on desktop and right-aligned below the copy and actions on narrow screens, with alt text "Three people gather around a closed emerald gate with a small chip emblem." and no external script, font, tracker, gradient, or animation.
- Retained local unDraw SVGs are stored under `client/public/illustrations/undraw/`; sources, license policy and the single accent-colour substitution are documented in `client/public/illustrations/undraw/NOTICE.md`. unDraw allows commercial use and modification without required attribution; it forbids redistributing assets as packs or using them for AI/ML training.
- Sign-in uses the unmodified official Google "G" logo downloaded from Google's Sign in with Google branding guidelines; provenance and trademark notes are in `client/public/brand/google/NOTICE.md`. The logo keeps its standard colours on a white mark tile in both themes, while the button switches between Google's light and dark neutral surface treatments with AA text and 3:1+ border contrast; disabled buttons use muted theme surfaces and borders distinct from the enabled button in both themes.
- All six unDraw files (`invite-only`, `plug-in`, `analytics`, `private-files`, `online-community`, `security-on`) remain retained local assets. The landing page no longer references any of them; only the GPT-6.2 Sol hero illustration renders, on its fixed light plate (`--color-art-surface`) so it stays legible in both themes.
- Assets are served locally with no hotlinking, external scripts, trackers, gradients or animation. They never depict real product data or claim unverified capabilities.

## Motion
- One easing curve: `--ease-out: cubic-bezier(0.22, 1, 0.36, 1)`.
- Durations: 140ms for colour and press feedback, 200ms for menus, 320ms for larger entrances.
- Transitions name their properties (colour, border, background, transform, opacity). No looping animation.
- Reduced motion: `prefers-reduced-motion: reduce` disables smooth scrolling (`scroll-behavior: auto`) and shortens transitions/animations to near-zero; landing hash anchors remain instant and visible.

## Signature
- Small status dot inside every status chip (coloured with the chip's current text colour), plus a blue/emerald dot before allowance and overview titles. Dots mark state, never decoration for its own sake.
- The real Family Gateway mark (`client/public/brand/family-gateway-mark.png`) sits beside the Manrope wordmark. Never redraw or recolour it.
- Navigation is split into two containers: the logo anchors the left; the right container holds the remaining links immediately to the left of the Sign in / account controls, followed by the theme trigger. It is never centered. Navigation stays on the canvas with an inverse-ink active pill; never make the whole bar dark. `Provider status` is intentionally not a navbar link, but the landing section and all internal anchors remain.
- The theme switch is a quiet icon/segmented control, never a competing accent.

## Honesty and disclosures
- Landing content uses only real existing facts: current private groups, provider connections, OpenRouter usage, invitation-only joining, and planned unused-AI-usage sharing. Retained local unDraw illustrations are not rendered by the landing page; the GPT-6.2 Sol hero art is never presented as a product screenshot or invented metric.
- Gating stays explicit: sharing is off for every launch provider, OpenCode is an opt-in experimental pilot off by default and unavailable on PostgreSQL, and T3Code and Pi are unavailable.
- Detailed security and reporting disclosures live on the Providers page (key secrecy, media-neutral disconnect cleanup caveat, OpenRouter estimate/calculated/unknown labels), the Coding tools page (pilot billing, cap, revocation and scope limits), and the Group and dashboard privacy copy. The `/docs` guide repeats those limits for readers without changing the product disclosures.
- Docs navigation uses the same top bar and footer as the site; Docs is added to site, app, and footer navigation. Guides link back to the live app pages instead of duplicating controls.
- Dashboard usage window badges show only real provider data: estimated resets derived from a reported cadence are labelled estimated, weekly limits are labelled provider-reported, and missing values say `Not available` or `Unknown` rather than inventing reset times or limits. Expired estimates or snapshots show `Estimate expired · refresh to update` with the last verified time instead of presenting stale values as current, and weekly badges keep last verified context. Every surface that displays provider figures (allowance overview, dashboard allowance rows, and provider connection cards) repeats the semantic warning badge, last verified timestamp, and stale meter tone for expired snapshots; mixed daily windows with some expired and some unknown-reset connections surface both conditions, and unknown limits or unknown reset times are never mislabelled expired.
- Analytics render only from real loaded values. The allowance meter renders only when the provider reported a positive limit and spend; raw over-limit percentages stay unclamped in text while only the visual bar clamps. Missing spend and unknown limits stay labelled unknown.
- Zero limits never render a meter or produce non-finite values.

## Rules
- Every panel and primary action fits 320, 375, 414, 768 and desktop without horizontal scroll, in both light and dark themes.
- Keyboard focus stays visible on every control, link and focusable readiness card; the theme menu and mobile theme options are fully keyboard operable.
- Mobile navigation collapses into one menu button below 900px; `Sign in` stays visible in the top bar on marketing pages and Sign out stays visible for signed-in users. Docs navigation collapses into one docs menu button below 1024px, with search inside the opened panel.
- Theme direction reference: during this integration the live `https://www.shadcnblocks.com/theme/exploremiam` page was opened in Chrome (HTTP 200) and visually checked from screenshot evidence: warm cream background, navy text, emerald primary, dark-slate filled secondary controls with near-white text, solid emerald default badges, Inter 600 headings, and a deep-navy dark theme with bright emerald. The palette, typography and control treatments were adapted from that visual check plus the published Exploremiam registry tokens, but are not claimed as a pixel match; Family Gateway keeps its locked 4px surface radius, 12px button radius, own mark, semantic warning/danger colours, contrast rules and full-bleed canvas. Supply a screenshot if an exact visual match is required.
