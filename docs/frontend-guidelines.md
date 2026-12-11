# Front-end Guidelines

How UI is built in statuslin.es. Every front-end change is checked against this doc by the automated gates (`bun run check`) and human review.

**Core principle:** the toolchain enforces the design system, not your memory. Violations fail at edit time and in CI.

## The three rules

### 1. Tokens — define once, reference everywhere

Every color is a CSS custom property in `src/styles/app.css` (`@theme`). The default Tailwind palette is wiped (`--color-*: initial`), so only our semantic tokens exist — never use raw hex/rgb/hsl literals or default palette classes (`bg-red-500`).

| Use | Class |
| --- | --- |
| Page background | `bg-background` |
| Card / panel | `bg-card` |
| Subtle / hover / muted surface | `bg-muted`, `bg-secondary` |
| Code / preview box (near-black) | `bg-sunken` |
| Coral accent (text, lines, rings) | `text-primary` / `border-primary` |
| Solid coral fill under text (buttons, selected states) | `bg-primary-fill` (never `bg-primary` — fails WCAG AA) |
| Coral pill hover | `hover:bg-primary-fill-deep` |
| Picked choice on a card | `bg-primary/12` + filled radio dot |
| Text on a coral fill | `text-primary-foreground` |
| Primary / secondary / dimmed text | `text-foreground` · `text-muted-foreground` · `text-dim` |
| Home terminal text, muted, rules, turn | `text-terminal-foreground`, `text-terminal-muted`, `border-terminal-rule`, `bg-terminal-turn` |
| Borders | `border-border` |
| Destructive | `bg-destructive` / `text-destructive` |
| Caution (cost or risk) | `bg-warning/10` / `text-warning` |
| Monospace (status line output, code) | `font-mono` (allowlisted `src/ui/` files only) |

Coral is `primary` — **not** `accent` (`accent` is a subtle hover surface). Spacing, default radii (`rounded-md` / `rounded-lg`), and default text sizes use Tailwind's scale.

Redesigned `src/ui/` components also share viewport-scaled text tokens (`text-small`, `text-body`, `text-lead`, `text-heading`, `text-display`), motion (`ease-settle`, `animate-flash`, `animate-blink`), radii (`rounded-frame`, `rounded-screen`, `rounded-tile`, `rounded-panel`), and `mt-section`. `PAGE_COLUMN` (`src/ui/page-column.ts`, `px-gutter` + `max-w-page` = 1280px) is the single site-wide column width for header, page content, and footer.

Three token rules are enforced on `src/styles/app.css`: **define-once** (no duplicate hex literal), **theme-alias** (`--color-*` must be `initial` or `var(…)`), and **token-echo** (no file in `src/` or `test/` may restate a token's hex literal).

### 2. `src/ui/` components are closed — no `className` prop, no `...rest` spreads

Primitives in `src/ui/` expose only the props the app uses. Express visual differences as named `cva` variants; Tailwind classes stay inside `src/ui/`. Close newly vendored shadcn components before committing.

### 3. Zero `className=` outside `src/ui/`

Routes and feature modules compose `src/ui/` primitives with zero `className=` props.

**Sole escape hatch:** `UNSAFE_className` on `Box`, with a `// REASON:` comment on the immediately preceding line. Treat each use as a design-system gap to close later.

```tsx
// REASON: vendor widget requires a positioned ancestor; no layout primitive covers this
<Box UNSAFE_className="relative">
  <VendorWidget />
</Box>
```

## Primitive catalog (`src/ui/`)

Import primitives by name; never write raw styled `<div>`s outside `src/ui/`.

### Layout & shells

| Export | File | Purpose |
| --- | --- | --- |
| `<Stack gap={n}>` | `layout.tsx` | `flex-col` (`gap`: `1 \| 1.5 \| 2 \| 3 \| 4 \| 6 \| 7 \| 9`); parent owns vertical rhythm (no margin props) |
| `<Row gap={n} align justify wrap>` | `layout.tsx` | `flex-row` on the same gap scale |
| `<Box UNSAFE_className="…">` | `layout.tsx` | Escape hatch only (requires preceding `// REASON:`) |
| `<ColumnGrid>`, `<TileGrid>`, `<WideTileGrid>` | `layout.tsx` | Responsive grids (`2→4` cols; `WideTileGrid` `2` or `columns={3}` from `lg`) |
| `<PageShell user fullBleed?>` | `shell.tsx` | `min-h-screen` + `AppHeader` + main + `SiteFooter` on `PAGE_COLUMN` |
| `<CenteredShell user>` | `shell.tsx` | Centered shell for sign-in / signed-out views |

### Typography (`src/ui/text.tsx`)

- `<Heading level={1\|2\|3} size?>` — sans-only headings (`compact`, `display`, `page`, `subsection`).
- `<Text size="base\|sm\|xs" muted? mono? inline?>` — body text; always fills its container (no line-length caps).
- `<TextLink to="…" tone="default\|plain\|muted\|underlined">` — styled router `Link`.

### Cards, sections & interactive surfaces

| Export | File | Purpose |
| --- | --- | --- |
| `<Card interactive?>` + subcomponents | `card.tsx` | Borderless `bg-card rounded-panel` surface; `interactive` adds hover lift + focus ring |
| `<StretchedLink to="…">` | `stretched-link.tsx` | Full-card clickable overlay inside `<Card interactive>` |
| `<GalleryRow>`, `<RowFacts>`, `<GalleryList>` | `gallery-row.tsx` | Full-width gallery row (title, byline, facts, preview, 2-line clamped description) and stacked list (`animateChanges` for home view transitions) |
| `<SessionStage>` | `session-stage.tsx` | Hero demo stage (`cli` via `terminal.tsx`, `desktop` via `desktop-screen.tsx`, bottom-anchored via `bottom-anchored.tsx`) |
| `<ChoiceGroup look="list\|tray\|cards">` | `choice-group.tsx` | Arrow-key radio group for hero/submit choices |
| `<HeroLayout>`, `<HeroActions>` | `hero-layout.tsx` | 12-col home hero grid (stacks `<900px`, actions above picker visually on phones) |
| `<HomeSection first? id? labelledBy? band?>` | `home-section.tsx` | Home page section (`band` renders full-width `bg-sunken`) |
| `<PageHeader title lead>` | `page-header.tsx` | Non-hero page opening (`text-heading` + full-width lead) |
| `<PageSection title id? step?>`, `<SectionAnchor id>` | `page-section.tsx` | Borderless public page section (`SectionCard` in `section-card.tsx` is admin-only) |
| `<Panel size>`, `<RuledSections>`, `<AsideLayout>`, `<FormLayout>`, `<DocLayout>`, `<SideBySide>` | `panel.tsx`, `ruled-sections.tsx`, `aside-layout.tsx`, `form-layout.tsx`, `doc-layout.tsx`, `side-by-side.tsx` | Page layout surfaces and multi-column splits |
| `<DirectorySection>`, `<LinkCard>` | `directory-section.tsx`, `link-card.tsx` | `/resources` sections and compact external-link cards |
| `<LiveMessage>` | `visually-hidden.tsx` | Screen-reader `role="status"` announcer |

### Buttons (`src/ui/button.tsx`)

Exports `Button` and `buttonVariants`:
- **variant:** `default` (coral fill) · `outline` · `secondary` · `ghost` · `destructive` · `link` · `quiet` · `plain`
- **size:** `default` · `xs` · `sm` · `lg` · `nav` · `bar` · `bar-pill` · `menu` · `icon` · `icon-xs` · `icon-sm` · `icon-lg` · `pill` (requires `trailingIcon`) · `round` (44px icon-only, requires `aria-label`)
- **active:** `true` / `false` (pair with `variant="outline"`)

### Other primitives

| Export | File | Purpose |
| --- | --- | --- |
| `<CopyButton>`, `<Copyable>`, `useCopied`, `<SwapLabel>` | `copy-button.tsx`, `swap-label.tsx` | Clipboard button/overlay with fixed-width label swap |
| `<InstallPrompt>`, `<InstallCount>`, `installsLabel` | `install-prompt.tsx`, `install-count.tsx` | "Copy install prompt" pill + install count ("1 install", "223 installs") |
| `<InstallFacts>`, `<FactSentence>`, `<FactTiles>`, `<IconList>` | `install-facts.tsx`, `fact-sentence.tsx`, `fact-tiles.tsx`, `icon-list.tsx` | Pre-install safety/capability facts, tiles, and icon lists (`caution` uses warning tint) |
| `<CodeBlock>`, `<HighlightedCode peek?>`, `<LineDiff>`, `<InlineCommand>` | `code-block.tsx`, `highlighted-code.tsx`, `line-diff.tsx`, `inline-command.tsx` | Source code, Shiki highlighting (`peek` folds scripts >20 lines), unified diffs, inline shell snippets |
| `<StatuslinePreview look="well\|strip\|terminal">` | `statusline-preview.tsx` | ANSI-rendered status line preview |
| `<ThemePreview segments window label>` | `theme-preview.tsx` | Terminal theme full-screen preview (`light` / `dark`) |
| `<PromptPanel>`, `<StepList>`, `<ShowAllList>`, `<ScenarioRow>` | `prompt-panel.tsx`, `step-list.tsx`, `show-all-list.tsx`, `scenario-row.tsx` | Copyable prompt panel, numbered steps, expandable lists, scenario rows |
| `<Notice tone="info\|error" live?>`, `<Details>`, `<SelectField>`, `<SegmentedControl>`, `<Badge>`, `<BulletList>`, `<NumberedList>` | respective files in `src/ui/` | Notices, disclosures, selects, segmented controls, badges, and lists |
| `<AppHeader>`, `<SiteMenu>`, `<UserMenu>`, `<SignInButton>`, `<AuthorChip>` | respective files in `src/ui/` | Navigation chrome, GitHub auth triggers, and author chips |

## Vendoring new shadcn components

1. Install with `bunx shadcn@latest add <name>` and pin any added dependency (no `^`).
2. Close props immediately: remove `className` and replace `...HTMLAttributes` spreads with explicit props or `cva` variants.
3. Never commit an open `className` prop into `src/ui/`.

### Product fragments (`data-ui`)

Elements in `src/ui/` depicting the product itself (status line render, hero terminal, Claude Desktop shot) carry `data-ui=""` so typography/surface checks treat them as media. Never place `data-ui` on page copy or headings.

## Structure rules

- `src/ui/` — primitives only; imports only `src/ui` and `src/lib` (type-only imports elsewhere allowed).
- `src/<feature>/` — colocated feature code (`gallery`, `submit`, `review`, `adopt`, `submissions`, `themes`, `content`, …). No cross-feature value imports; share via `src/lib` or `src/ui`.
- `src/mods/` may import `src/gallery` (shared ranking/listing), never the reverse.
- `src/home/` composes features like a route; no feature imports `src/home`.
- `src/routes/` — thin loaders + `src/ui/` composition; no `@/db` or `@tanstack/react-start/server` imports.
- One responsibility per file. Named exports (default exports only in `src/routes/`). Components `PascalCase`, files `kebab-case.tsx`.

## Enforcement layers

All checks run in `bun run check` and in hooks (PostToolUse `frontend-gate.sh` on `src/*.{ts,tsx}`, Stop `agent-gate.sh`, pre-commit lint + typecheck).

| # | Rule | What it catches | Enforced by |
| --- | --- | --- | --- |
| 1 | Closed props | `className=` or unknown prop passed to a closed `src/ui/` component | `tsc` |
| 2 | No `className=` outside `src/ui/` | Any `className=` in `src/routes/` or `src/<feature>/` (except `UNSAFE_className`) | `check-frontend.ts` |
| 3 | `UNSAFE_className` requires `// REASON:` | `UNSAFE_className=` in `.tsx` without a `// REASON:` comment on the preceding line | `check-frontend.ts` |
| 4 | Tokens: define-once | Duplicate hex literal in `src/styles/app.css` | `check-frontend.ts` |
| 5 | Tokens: theme-alias `var()`-only | `--color-*` with a literal instead of `var(…)` or `initial` | `check-frontend.ts` |
| 6 | Tokens: token-echo | Hex literal in `src/` or `test/` matching a token value | `check-frontend.ts` |
| 7 | No inline styles | `style={` in `.tsx` (allowlist: `statusline-preview.tsx`, `terminal.tsx`, `sonner.tsx`) | `check-frontend.ts` |
| 8 | No raw colors | Bare hex / `rgb()` / `hsl()` with literal digits in `src/` | `check-frontend.ts` |
| 9 | No dead-palette classes | Wiped Tailwind palette classes (`bg-red-500`, etc.) | `check-frontend.ts` |
| 10 | No arbitrary Tailwind values | `w-[200px]` in app code (allowed in `src/ui/`) | `check-frontend.ts` |
| 11 | No server-only imports in routes | `@tanstack/react-start/server` in `src/routes/` (breaks client hydration) | `check-frontend.ts` |
| 12 | Centralized font family | `font-<family>` outside `src/ui/text.tsx` + code/wordmark allowlist | `check-frontend.ts` |
| 13 | No line-length caps | Text classes paired with `max-w-*`, `col-span-1..11`, `ch`/`em` widths, or `max-w-prose` (only `tooltip.tsx` exempt) | `check-frontend.ts` (`text-width-caps.ts`) |
| 14 | Import boundaries | routes ↛ db; `src/ui` ↛ features; `src/gallery` ↛ `src/mods`; no cross-feature value imports | `check:boundaries` (dependency-cruiser) |
| 15 | Biome lint + format | Style, complexity, naming, import order, `noConsole` | `bun run lint` |
| 16 | WCAG AA coral fills & focus rings | Solid fills using `bg-primary`/`bg-ring` instead of `bg-primary-fill`; translucent focus rings (`/50`) | `test/styles/coral-fill.test.ts` |

## Correct vs. wrong

**Correct** — primitives + tokens, thin route:

```tsx
import { Button } from '@/ui/button'
import { Card, CardContent } from '@/ui/card'
import { Stack } from '@/ui/layout'
import { Heading, Text, TextLink } from '@/ui/text'

function ConfigCard({ slug, title, description }: { slug: string; title: string; description: string }) {
  return (
    <Card interactive>
      <CardContent>
        <Stack gap={2}>
          <Heading level={3}>{title}</Heading>
          <Text muted size="sm">{description}</Text>
        </Stack>
        <Button asChild>
          <TextLink to="/c/$slug" params={{ slug }}>Use this</TextLink>
        </Button>
      </CardContent>
    </Card>
  )
}
```

**Wrong** — every line is blocked by a gate:

```tsx
// inline style, raw hex, arbitrary value, className outside src/ui, bg-primary fill
function ConfigCard({ title }: { title: string }) {
  return (
    <div style={{ background: '#1c1b18', padding: 16 }}>
      <h2 className="text-[19px]" style={{ color: '#faf9f5' }}>{title}</h2>
      <button className="bg-primary">Use this</button>
    </div>
  )
}
```
