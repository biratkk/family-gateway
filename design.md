# Design — Family Gateway

A locked design system for this app. Every page reads this file before changing UI. Extend it when the system needs to grow; do not restyle one page differently.

## Genre
modern-minimal (gateway console) with an editorial travel palette adapted from the shadcnblocks Exploremiam theme direction: warm cream full-bleed canvas, navy ink, emerald primary and solid emerald default badges, dark-slate filled secondary controls with near-white text, Inter 600 headings, and a deep-navy full-bleed dark canvas with no contrasting outer frame.

## Macrostructure family
- Marketing landing: positive, concise centered editorial format on a full-bleed cream canvas with no outer desk or frame. The hero and each of the three distinct landing sections use full-viewport `min-height: 100svh` with `100vh` fallback, flex vertical centering and even padding so each reads as one composed scene; content grows naturally and is never clipped by a fixed height. The hero is horizontally centered with an oversized Inter 600 display title, a positive one-sentence lede about private groups, provider keys and OpenRouter usage, 12px `rounded-xl` emerald primary CTA, dark-slate filled secondary button with near-white text and arrow linking to the features section, one quiet availability line ("Private groups and OpenRouter usage today; allowance sharing is planned") placed directly above the primary CTA and visible in the first viewport at narrow and short viewports, only two very small circular provider logos (Anthropic and OpenAI) using unmodified local official assets that switch to the official dark-surface variants in dark mode, and a local unDraw "Online Community" illustration on a fixed light art plate with meaningful alt text and no invented figures or metrics. Then three sections separated by centered 1px hairlines, each with a centered heading and a meaningful local unDraw illustration or functional product visual sitting directly on the canvas: the planned sharing flow headed "A request is a promise, not a transfer" with a discreet "Planned" badge, "How sharing could work" copy and a Docs link (semantic `ol` steps with lucide icons, decorative `aria-hidden` arrows, no request or approval controls), a positive "What works today" feature list with check icons only for available features (private groups and invitations, private visibility with group content visible to current members and owner-managed invitations/members, provider connections, OpenRouter usage), each paired with a small decorative local unDraw illustration (`invite-only`, `private-files`, `plug-in`, `analytics`) on a fixed light art plate, plus Docs availability and underlined provider docs links, and a local unDraw "Security On" illustration above bordered house rule cards with lucide icons (full provider key never returned to the browser, logged, or shown to other members; only a short hint and label are visible) and no closing sign-in/compare panel, without redundant grey outer frames. Illustrations are authentic local unDraw SVG assets documented in `client/public/illustrations/undraw/NOTICE.md`, recoloured only by substituting unDraw's accent with the Family Gateway light accent; they are not code-built art, hotlinked, tracked, animated, or presented as product UI. The flow heading stays on one line at desktop widths and wraps safely without clipping on mobile. Negative provider availability cards, caution lists and repeated notices stay off marketing; the footer ends with its link columns and sharing disclosure note and has no colophon claims. Essential sharing and privacy disclosures remain in the app, docs and provider pages.
- App pages: Workbench — short page title on the canvas, then stacked white panels; the dashboard opens with a weighted allowance overview next to quiet grey stat cards.
- Docs pages: Long Document — persistent left sidebar (search plus grouped navigation) and a reading column capped at `--docs-content`; overview carries a status overview and link-card grid, guide pages use stepped blocks, callouts and a previous/next pager. Below 1024px the sidebar collapses behind one docs menu button.
- Auth pages: single centred panel on the shared canvas with header and footer.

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
- Landing hero and each of the four distinct landing sections use `min-height: 100vh; min-height: 100svh;` with `display: flex; flex-direction: column; justify-content: center;` and `padding-block` from `--section-space` (hero uses a slightly tighter clamp). They are never fixed-height; content can grow naturally on small screens. The footer keeps its natural content height and is never forced full-viewport.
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
- Landing illustrations are authentic local unDraw SVGs stored under `client/public/illustrations/undraw/`; sources, license policy and the single accent-colour substitution are documented in `client/public/illustrations/undraw/NOTICE.md`. unDraw allows commercial use and modification without required attribution; it forbids redistributing assets as packs or using them for AI/ML training.
- The hero (`online-community`) and house rules (`security-on`) illustrations carry meaningful alt text; the four feature illustrations (`invite-only`, `private-files`, `plug-in`, `analytics`) are decorative (`alt=""`, `aria-hidden="true"`) beside their text. All sit on fixed light art plates (`--color-art-surface`) so the art stays legible in both themes.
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
- Landing content uses only real existing statuses (provider readiness, request flow, capability availability, OpenCode pilot availability). Local unDraw illustrations are generic explanatory art, never fake screenshots, metrics or invented features.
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
