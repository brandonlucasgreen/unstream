# Unstream design system

**Read this before you build or change any UI in `apps/web/`.** It is the rulebook for how Unstream looks and behaves, written so an agent can design a new screen without asking. The tokens and primitives live in `src/index.css`; `tests/unit/design-system.test.ts` and `tests/unit/color-contrast.test.ts` enforce the parts a machine can check. Everything else here is judgement that has already been made. Don't relitigate it in a PR; if a rule is wrong, change it here first, with the reason.

Most of the existing code predates this file. **New code follows it. When you touch an old component, move what you touch onto the primitives** (see "Migrating old code"). Don't copy a class string from an older file just because it's nearby.

## What Unstream should feel like

A record-shop counter run by people who love music: warm, direct, a little scrappy, never corporate. Dark by default, like a venue. Colour comes from the three accents and from the platforms' own brand colours, never from decoration.

The principles below are decisions Brandon has made on real screens. Each one has lost an argument at least once.

1. **The content is the product; chrome stays quiet.** Results, artists and releases get the colour and the weight. Navigation, headers and frames stay neutral. The "Unstream 🤘🏻" header link is `text-text-primary`, not orange.
2. **Hide the pitch once the person is doing the thing.** Marketing blocks (hero, byline, download buttons) disappear once there are results to show. Anything that sits between a person and their results has to justify itself.
3. **One treatment per action.** The same action looks the same everywhere. When two treatments compete, the quieter one usually wins.
4. **The accent orange is for actions.** It goes on primary buttons, links and the focus ring. It doesn't go on headings, nav, borders or decoration. The one exception is `.marker-word`, a single highlighted word in a marketing headline.
5. **Centre the column, not the text.** Pages are a centred `max-w-* mx-auto` column with everything inside it left-aligned. A hero block (artist photo, name, location, Save/Share row) may be centred. Body text, pill rows and lists never are.
6. **No ambient decoration.** No background glows, gradients behind the hero, animated blobs or glassmorphism. A glow and audio-reactive bars were both tried on the hero and both removed. The feature tiles' `--color-fill-*` blocks and the three-colour `.heading-accent` rule are the approved ways to add colour.
7. **Calls to action go above lists that grow.** The order is page title → ask (signup, subscribe, create) → list. An ask at the bottom of a growing list drifts further from the reader every week.
8. **Choices that define a thing belong on its create step**, not in the editor afterwards.
9. **Taste decisions are made from renders.** When a choice is visual (a font, a colour, a layout), render each option on the real page, at real size, in both themes, and screenshot it. Don't describe options in prose.

## Colour

Every colour is a token in `@theme` in `src/index.css`. The light theme redefines the same tokens under `@media (prefers-color-scheme: light)`; there is no in-app toggle. **Use the token classes (`bg-bg-card`, `text-text-muted`, `bg-error/10`) and never a raw Tailwind palette colour (`bg-red-500`, `text-gray-300`) or a hex literal (`bg-[#ff6611]`).** Raw colours don't switch themes and drift from the tokens. The design-system test counts them and fails if the count rises, and it also fails on a class naming a token that doesn't exist (`bg-bg-tertiary` compiles to nothing).

### Surfaces, back to front

| Token | Use for |
|---|---|
| `bg-bg-primary` | The page. |
| `bg-bg-secondary` | Recessed or grouped areas on the page: `.panel`, inputs, segmented controls, menus. |
| `bg-bg-card` | Cards that sit on the page: result cards, release cards, list items that link somewhere. |
| `bg-bg-hover` | Hover fill for rows, menu items and secondary buttons. |
| `border-border` / `border-border-hover` | Every 1px divider and outline, at rest and on hover. |

`bg-surface` and `bg-surface-secondary` are older near-duplicates (`#111` / `#161616`). Don't use them in new code; when you touch a component that uses them, switch it to the table above.

### Text

`text-text-primary` for content, `text-text-secondary` for supporting copy (bios, descriptions), `text-text-muted` for metadata (dates, counts, hints, captions). All three clear WCAG AA on every surface in both themes.

### Accents

| Token | Role |
|---|---|
| `accent-primary` (orange) | Actions: primary buttons, focus rings, selected states. As text it fails AA in the light theme, so use `text-link` for orange text. |
| `accent-foreground` | Text and icons on an `accent-primary` fill. Never white: white on the orange is 2.8:1. |
| `link` | Inline text links. |
| `accent-secondary` (teal) | Secondary highlight: verified/claimed marks, "new" chips, the second accent stripe. |
| `accent-tertiary` (yellow) | Third accent stripe. Rarely used on its own; it's too pale to carry text in light mode. |
| `fill-primary/secondary/tertiary` | Decorative blocks with no text on them, like the homepage feature tiles. They stay bright in the light theme, where the accents darken. |

The three accents together (orange, teal, yellow) are the Unstream mark. They appear as a set in `.heading-accent`, `.eq-bars` and the skeleton sheen. Don't invent new pairings.

### Status

`text-success`, `text-warning`, `text-error` for status text, and the same tokens with opacity for tints: `bg-error/10 border-error/30`. Prefer the `.notice-*` primitives below to assembling these by hand.

### An artist's own colour

An artist on the plan can pick a background and an accent for their page and release pages on their own domain, never on unstream.stream. The choice replaces the colour tokens inside `.artist-style` only (`api/shared/page-style.ts`, added by the custom-domain Worker), so Unstream's header and footer never change. Use the tokens on those pages and the choice follows; anything that computes its own colour there (badges, icons) takes its theme and surface from `usePageSurface()`, not `usePrefersLightTheme()`. `page-style-contrast.test.ts` checks every accent on every background.

### Platform colours

A platform's brand colour comes from the registry (`PLATFORMS[id].color`) at runtime. Never hard-code one in a class. Brand colours assume a white page, and several vanish in one theme (Ampwall and Discogs in dark; Subvert, TikTok and Threads in light), so always pass them through `badgeColors()` for badge text, `fitTextColor()` for text on a custom tint, and `iconColor()` for a mark drawn on its own — which keeps the brand colour where it clears the 3:1 graphic minimum on the row and falls back to white (dark) or black (light) where it doesn't. `color-contrast.test.ts` checks all three for every platform in both themes.

## Typography

| Family | Token | Use |
|---|---|---|
| Darker Grotesque (300–900) | `font-display` | Page and section headings, big numbers, the hero. |
| Stack Sans Headline (400–700) | `font-body` (default) | Everything else. |

**Darker Grotesque renders about 20% smaller than its font size** (cap height 56 vs 70 for Stack Sans), so display headings sit a step up the scale from where you'd expect. At small sizes it reads as thin; don't use it below `text-lg`.

**The type scale is bumped.** `text-xs` is 14px, `text-sm` 16px (the default body size) and `text-base` 18px (UNS-224). Never use `text-[10px]`-style arbitrary sizes; `text-xs` is the floor.

| Role | Class | Recipe |
|---|---|---|
| Page title (one per page, the `<h1>`) | `page-title` | display, `text-3xl md:text-4xl`, extrabold |
| Section heading | `section-title` | display, `text-2xl`, bold |
| Card or panel heading | `card-title` | body, `text-lg`, semibold |
| Small label above a group | `eyebrow` | `text-xs`, uppercase, tracking-wider, muted |
| Body | (none) | `text-sm text-text-primary` or `text-text-secondary` |
| Metadata | (none) | `text-xs text-text-muted` |

The homepage hero is the one larger heading: `font-display text-4xl md:text-6xl font-extrabold`. Mobile stays at `text-4xl` so the first call to action stays above the fold.

Weights: `font-medium` for buttons and labels, `font-semibold` for card headings, `font-bold`/`font-extrabold` only on display headings. Page titles at semibold were tried and read as too light.

## Layout and spacing

- **Page column:** `max-w-4xl mx-auto px-4` for content pages, artist pages and results. `max-w-2xl` for focused flows (forms, settings, claim, sign-in). `max-w-6xl` only for grids that need it (the directory, collections).
- **Vertical rhythm:** sections inside a page are separated by `space-y-10` to `mb-14`; items inside a panel by `space-y-4`; fields inside a form by `space-y-3`. Use Tailwind's 4px scale and nothing arbitrary.
- **Tap targets are at least 44px** (`min-h-11`) for anything a thumb presses on a phone: pills, icon buttons, menu rows.
- **Pill rows** use `.platform-pill-row`: a grid on phones (no ragged staircase), wrapped flex from `sm` up.
- Check every screen at 375px. Nothing scrolls sideways; long artist names and URLs wrap or truncate (`min-w-0` on flex children, `break-words` on user text).

## Shape and depth

| Radius | Use |
|---|---|
| `rounded-lg` | The default: buttons, inputs, notices, panels, cards, pills. |
| `rounded-xl` | Large or featured blocks: dialogs, hero cards, image frames, `.btn-lg`. |
| `rounded-full` | Avatars, icon-only buttons, count badges, toggles. |

Depth comes from the surface steps and 1px borders, not shadows. Shadows (`shadow-lg`) belong only to things that float over the page: menus, dialogs, tooltips, toasts. Cards don't get shadows; on hover their border lightens (`hover:border-border-hover`).

## Primitives

Plain classes in `src/index.css` (`@layer components`), so one recipe works on `<button>`, `<a>` and `<Link>`. A utility on the same element wins over them (`btn btn-primary w-full`, `notice notice-error p-4`), so adjust with utilities rather than writing a new class string.

### Buttons

`btn` plus exactly one tone, plus at most one size.

| Class | Use |
|---|---|
| `btn btn-primary` | The one main action in a view: Save, Claim, Search, Continue. **At most one per panel or dialog.** |
| `btn btn-secondary` | Every other action beside it: Cancel, Back, Edit, Copy. |
| `btn btn-danger` | Destructive actions: Delete, Remove, Disconnect. Pair with a confirmation. |
| `btn-sm` | Compact rows, toolbars, table actions. |
| `btn-lg` | A page's single hero action (homepage, `/for-artists`, the claim start). |

`.btn` brings the focus ring, the disabled state (`disabled:opacity-50`, not-allowed cursor) and the 150ms colour transition. Labels are verbs ("Save changes", "Claim this page"), not "OK" or "Submit". A button that starts work shows its progress in the label ("Saving…") and is disabled until it finishes. Icon-only buttons need an `aria-label`.

**A set of equal choices** (the homepage download grid in `DownloadGrid.tsx`): every option is `btn btn-lg btn-secondary` on `bg-bg-card`, and only the option that fits this visitor is `btn-primary` (their browser's extension, the Mac app on another Mac browser, the first option on a phone). If nothing fits, none is primary. A brand colour goes on the logo only, never the button fill, and the primary button's logo takes its text colour. Four brand-coloured buttons compete with each other and with the headline, which is why this replaced them.

Inline text links are not buttons: `text-link hover:underline`.

### Fields

`field` on every `<input>`, `<textarea>` and `<select>` that takes text. A visible `<label>` sits above each one (`text-sm font-medium text-text-primary mb-1 block`), with hints and errors below in `text-xs` (`text-text-muted`, or `text-error` with `aria-describedby` pointing at it). Placeholders are examples, never the label.

### Notices

`notice` plus one of `notice-error`, `notice-success`, `notice-warning`, `notice-info`, for inline messages: a failed save, a confirmation, a caution. Put an error notice beside the thing that failed, not at the top of the page. Give live results `role="status"`, or `role="alert"` for errors. Error copy names the requirement and whose rule it is ("This image does not meet Instagram's aspect ratio requirements"), not a paraphrase ("wrong shape").

Page-level failures use the existing components: `LoadErrorCard` (couldn't load, with retry) and `NotFoundCard`.

### Panels and cards

- `panel`: a boxed section of a page (a settings group, a form, an empty state). Use `panel space-y-4` for stacked contents, and give its heading `card-title`.
- `.result-card` / `.source-card`: the search-result and platform cards. Reuse them for anything that looks like one.

### Headings

`page-title`, `section-title`, `card-title` and `eyebrow`, as in "Typography". Add `.heading-accent` under a marketing section heading for the three-colour rule. `.marker-word` picks out one word of a marketing headline. It's used once per page at most, and never in app pages.

## Components to reuse before you build

| Need | Use |
|---|---|
| Modal or drawer | `Dialog` (native `<dialog>`: the page behind goes inert, focus returns to the trigger; `drawer` variant) |
| Dropdown menu | `NavDropdown` |
| Platform icon or pill | `PlatformIcon`, `SourceBadge` |
| Drag to reorder | `SortableList` (`@dnd-kit`; lazy-load it) |
| Loading placeholder | `LoadingSkeletons` / `.skeleton` with `.skeleton-fade-in` |
| "Working on it" indicator | `.eq-bars` (four spans) |
| Tabs between pages | `PromoteTabs` pattern; tabs are links with `aria-current` |
| Step-by-step flow | `ClaimStepIndicator` |
| Load failure / 404 | `LoadErrorCard`, `NotFoundCard` |

A component file exports only components; helpers go in a `<Component>Utils.ts` beside it.

## States

Every screen that loads, saves or lists has to handle all of these. Design them, don't leave them to defaults.

- **Loading:** skeletons shaped like the content, fading in after 120ms so quick loads never flash. Spinners only inside a button.
- **Empty:** a `panel` with one sentence on why it's empty and the action that fills it. Never a blank area.
- **Error:** a `notice-error` beside the failed thing, or `LoadErrorCard` for a page that couldn't load. Say what happened and what to do.
- **Disabled:** `disabled` attribute plus `btn`'s styling. If the reason isn't obvious, say it in text nearby.
- **Focus:** every interactive element has a visible `focus-visible` style (`btn` and `field` include one). Never `outline-none` without a replacement.
- **Hover:** a border or fill shift, never movement or scale.

## Motion

Quick and functional: 150ms for colour changes (`transition-colors`), 250ms for things entering (dialogs, drawers), `ease-out`. Motion confirms something happened; it isn't decoration. Every animation has a `prefers-reduced-motion: reduce` fallback in `index.css`, which keeps the state change and drops the movement.

## Accessibility floor

- WCAG AA contrast for all text in both themes (4.5:1, or 3:1 for large text and UI outlines). Tokens are tested; anything you compose yourself (text over an image, a tinted chip) you check yourself.
- One `<h1>` per page, and headings in order. `RouteOrientation` focuses the `<h1>` after navigation.
- Real `<button>` for actions and real `<a>`/`<Link>` for navigation. A `<span role="link">` needs full keyboard parity.
- 44px tap targets, labels on fields, `aria-label` on icon-only controls, `alt` on images (empty `alt=""` when decorative).

## Writing in the interface

Plain and warm, from people who care about music, addressed to "you". Sentence case for everything: buttons, headings, labels. No exclamation marks in errors. Payouts are stated as facts with their source, never as hype. Name the platform when it matters ("Open on Bandcamp", not "Open").

## Copies outside the SPA

These render without the SPA's CSS and carry their own hand-kept copy of the tokens. **A token change in `index.css` has to be made in each of them too**, then checked in both themes:

| Where | What |
|---|---|
| `api/shared/site-chrome.ts` | Header and footer for the release page (`--sc-*`) |
| `api/edge/release-page.ts`, `api/edge/artist-page-static.ts`, `api/edge/u-handle.ts`, `api/edge/noscript-search.ts` | Edge-rendered pages (`--bg`, `--accent`, ...). Their `--muted: #999` predates the `#8a8a8a` text-muted token. |
| `api/shared/page-style.ts` | The backgrounds and accents an artist can pick for their own domain, which override the tokens (`page-style-contrast.test.ts` reads the surfaces from `index.css`) |
| `apps/web/index.html` | The no-JS fallback (`--ns-*`) |
| `apps/web/public/widget.js` | The embeddable widget's shadow-root styles |
| `scripts/social-card-render.ts`, `api/shared/social-card.ts` | Social post images |
| `apps/extension/popup/popup.css` | The browser extension |
| `apps/mac/` | The Apple app (SwiftUI colours) |

## Migrating old code

When you edit a component, bring what you touch onto the system in the same change:

- A primary button's class string becomes `btn btn-primary` plus any layout utilities it needs.
- A `bg-red-500/10 border-red-500/30 text-error` block becomes `notice notice-error`.
- A hand-styled input becomes `field`.
- A `p-6 rounded-lg bg-bg-secondary border border-border` box becomes `panel`.
- An `<h1>` becomes `page-title`.
- Raw palette and hex colours become tokens. Then **lower the baseline in `design-system.test.ts`** to the new count, so it can't creep back.

Keep a migration a visual no-op unless the change is the point, and say so in the PR when it isn't.

## Before you call UI work done

1. It uses the primitives and tokens above, and `npm run verify` passes (it runs the design-system and contrast tests).
2. You looked at it in the browser at 375px and at desktop width, **in both the dark and light themes**, and attached screenshots to the PR.
3. Loading, empty and error states exist and you've seen each one.
4. You tabbed through it with the keyboard and every focus was visible.
