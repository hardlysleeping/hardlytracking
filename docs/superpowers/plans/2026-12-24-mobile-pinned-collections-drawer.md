# Mobile pinned-collections drawer — implementation plan

Date: 2026-12-24
Spec: `docs/superpowers/specs/2026-12-24-mobile-pinned-collections-drawer-design.md`

## Goal

Put one fixed, slightly emphasized center button in the phone bottom bar that opens the existing
`Sheet` as a **Pinned collections** picker. Picking a pinned collection closes the sheet and opens
Library on that collection. Tablet/desktop navigation, `bottomNav` storage, category marks and
Mihon export/import stay unchanged.

## Architecture

- `src/lib/nav-order.ts`: add pure `splitAroundCenter(items)` so the bar splits the configured
  destinations around the fixed center seat in reader order.
- `src/components/BottomBar.svelte`: draw a symmetric three-column bar (left destination group,
  fixed center button, right destination group). The center button uses `SIDEBAR_PATH`, theme
  tokens, a 48 px accent seat, and stays inert in the Settings preview.
- `src/components/AppShell.svelte`: owns `collectionsOpen`; renders `Sheet` titled
  `Pinned collections` only on the phone; lists `collections` (already
  `sidebarCollections(categories.items, privacy.locked)`) and opens a row with `openCollection`.
- `src/views/Settings.svelte`: draws the same `BottomBar` preview and states in the preview caption
  that the center button is fixed.
- Tests: extend `tests/unit/nav-order.test.mjs` for the split helper; add source guards in
  `tests/unit/sidebar-shell.test.mjs` for the center button, sheet and preview parity.

## Tech stack

Svelte 5 runes, TypeScript, node:test with `--experimental-strip-types`.

## Tasks

### 1. Split helper

Files: `src/lib/nav-order.ts`, `tests/unit/nav-order.test.mjs`

- Add exported `splitAroundCenter<T>(items: readonly T[]): { left: T[]; right: T[] }`.
  Left is `items.slice(0, Math.ceil(items.length / 2))`; right is the remainder. Preserves order and
  never mutates the input.
- Test: empty → `([], [])`; 1 → `([a], [])`; 2 → `([a], [b])`; 3 → `([a, b], [c])`;
  4 → `([a, b], [c, d])`; default five destinations →
  `["library", "history", "search"]` left, `["browse", "more"]` right.
- Run targeted test: `node --experimental-strip-types --experimental-test-module-mocks --import ./tests/unit/register-ts.mjs --test tests/unit/nav-order.test.mjs`.

### 2. Bottom bar center seat

Files: `src/components/BottomBar.svelte`, `src/views/Settings.svelte`

- Add props `oncollections?: (() => void) | null` and `collectionsOpen?: boolean`.
- Import `splitAroundCenter` from `../lib/nav-order` and `SIDEBAR_PATH` from `../lib/categories`.
  Compute `const groups = $derived(splitAroundCenter(items));`.
- Change `.bar` from flex to
  `display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: center;`.
  Each side group is flex with `justify-content: space-around; min-width: 0;` and the existing
  `.item` seats inside keep their 44 px height and `flex: 1`. Keep `animate:flip` on destination
  buttons.
- Render the fixed center `<button class="center">` between the groups, always in the bar whether or
  not it is configurable:
  - `aria-label="Pinned collections"`, `title="Pinned collections"`,
    `aria-haspopup="dialog"`, `aria-expanded={live ? collectionsOpen : undefined}`.
  - `tabindex={live ? undefined : -1}`; click calls `oncollections?.()`.
  - Glyph: `<svg viewBox="0 0 24 24"><path d={SIDEBAR_PATH} /></svg>`, stroke-only 22 px.
  - 48 × 48 circular seat with `--accent` glyph, `--surface-2` mixed with 14% accent background,
    accent-tinted 1 px border and soft `0 0 0 3px` accent halo. It is larger than the 19 px
    destination glyphs and fits within the 56 px bar. Hover visible only on the live bar; preview
    cursor default; `:active { transform: scale(0.94); }`.
- Keep the Settings preview as `<BottomBar items={previewItems} />`; update the preview label to
  `Preview — the phone's bottom menu · the center button is fixed`.
- Add source guard in `tests/unit/sidebar-shell.test.mjs`:
  - `BottomBar.svelte` imports `splitAroundCenter`, uses `SIDEBAR_PATH`, includes
    `aria-label="Pinned collections"`, `aria-haspopup="dialog"`, `aria-expanded`, and the grid
    template `minmax(0, 1fr) auto minmax(0, 1fr)`.
  - `Settings.svelte` still renders `<BottomBar items={previewItems} />` and its label says the
    center button is fixed.
- Run targeted nav-order + sidebar-shell tests.

### 3. Pinned-collections sheet

Files: `src/components/AppShell.svelte`, `tests/unit/sidebar-shell.test.mjs`

- Import `Sheet` from `./Sheet.svelte`.
- Add `let collectionsOpen = $state(false);`.
- In `openCollection(id)`, set `collectionsOpen = false` before assigning `libraryMemory.collection`,
  `settings.set("libraryCollection", id)` and `go("/library")`.
- On the phone, pass `collectionsOpen` and `oncollections={() => (collectionsOpen = true)}` to
  `BottomBar`, then render:
  - `<Sheet open={collectionsOpen} title="Pinned collections" onclose={() => (collectionsOpen = false)}>`
  - If `privacy.locked`: one sentence `Collections are hidden while Privacy lock is on.` — never
    render category names.
  - Else if `collections.length === 0`: `No collections are pinned to the sidebar yet.`, a line
    pointing to `Library → Categories…` and the sidebar glyph, and an `Open Library` button that
    closes the sheet and calls `go("/library")`.
  - Else: one 44 px-minimum row button per `collections` category with the `SIDEBAR_PATH` glyph and
    name. Mark the row current when `active === "library" && libraryMemory.collection === category.id`
    with `class:on` and `aria-current="true"`; click calls `openCollection(category.id)`.
- Scoped CSS: 44 px rows with `all: unset; box-sizing: border-box;`, flex gap, line border,
  `--r2` radius, hover border change, `:active { transform: scale(0.985); }`; current row uses
  accent border / `--surface-2` background and accent glyph.
- Extend `tests/unit/sidebar-shell.test.mjs` source guards: AppShell renders `Sheet` with
  `title="Pinned collections"`, wires `oncollections`, contains the lock and empty-state sentences,
  and opens rows through `openCollection(category.id)`.
- Run targeted tests.

### 4. Verify

- `npm run check` (TypeScript).
- Targeted node tests for nav-order + sidebar-shell.
- One final `npm test` for the change; note any pre-existing failures tied to owner dirty files
  rather than treating them as regressions.

## Non-goals

No `bottomNav` defaults/order/toggles/navigation-editor changes; no new route; no queue grid; no
category hiding/privacy-lock/Mihon export changes; no tablet/desktop chrome changes or `Sheet`
redesign.
