# Mobile pinned-collections drawer — design

Date: 2026-12-24
Status: proposed

## Intent

Bring the sidebar-pinned collections to the phone. The existing non-phone rail/sidebar draws
`sidebarCollections(...)`, while the phone bottom bar only draws configurable destinations. The
phone gets one fixed, slightly emphasized center button in the bottom bar that opens the
sidebar-pinned collections as an overlay drawer, not a separate screen.

Q9 chose the picker: tapping a collection in the drawer closes it and opens the Library filtered
to that collection.

## Approaches considered

- **A. Fixed center button opening a pinned-collections picker in `Sheet` (chosen).** Keeps
  `bottomNav` untouched and reuses `sidebarCollections()`, `Library`'s selected-collection path
  and the existing `Sheet` overlay primitive. Smallest change; works from any shell screen.
- **B. Add collections as another configurable destination/pane.** Rejected: makes the button
  disappear from the center when reordered or toggled, and adds a second membership model beside
  sidebar pins.
- **C. A dedicated mobile collections screen/route.** Rejected: the request is an overlay drawer,
  and a route would duplicate the existing sidebar navigation.

## Design

### Bottom bar

- `BottomBar.svelte` always draws a fixed center button between two destination groups. The bar
  uses a symmetric three-column layout (`minmax(0, 1fr) auto minmax(0, 1fr)`): the configured
  destinations split in order around the center button, so the button sits at the bar's dead
  center regardless of the destination count or order.
- The button is independent of `settings.bottomNav`: it is not a destination id, is not listed in
  the Navigation editor rows, and cannot be reordered or toggled off. `bottomNav` storage and
  `normalizeOrder` are unchanged.
- Visual treatment: a 48 px circular seat inside the 56 px bar, slightly larger and more
  deliberate than the 19 px destination glyphs, using the existing theme tokens: `SIDEBAR_PATH`
  glyph, accent-colored stroke, a `--surface-2` seat with an accent-tinted border/ring. It stands
  out a little without becoming a floating FAB or taking more vertical space. It follows the
  shared press-state scale.
- Accessibility/label: `aria-label="Pinned collections"`, `title="Pinned collections"`,
  `aria-haspopup="dialog"`, and `aria-expanded` reflects the drawer state. The Settings preview
  draws the same component with the rest inert, so the preview remains the real bar. A short
  caption beside the preview states that the center button is fixed.
- Only the phone shell draws the bar; tablet rail and desktop sidebar are unchanged.

### Drawer

- `AppShell.svelte` owns `collectionsOpen` state and renders the existing `Sheet` with title
  `Pinned collections` on the phone, opened by the center button's callback. No new route or view.
- Content is `sidebarCollections(categories.items, privacy.locked)`, the same source and order as
  the desktop sidebar/rail, so hidden, deleted and locked collections drop out reactively.
- Each collection is a 44 px minimum row button showing its name. The row for the current
  collection (`active === "library" && libraryMemory.collection === category.id`) is marked
  current. Tapping a row calls the same collection-opening path as the desktop sidebar: set
  `libraryMemory.collection`, write `settings.libraryCollection`, close the drawer and
  `go("/library")`, reusing Library's existing sort, manual order, filters and saved view state.
- Empty state:
  - Privacy locked: say collections are hidden while Privacy lock is on; never list names.
  - No pinned collections: say none are pinned to the sidebar yet and point to Library →
    Categories…, with an `Open Library` button that closes the drawer and navigates to Library.
- The drawer is picker-only: pinning/unpinning/renaming stays in the existing Categories sheet.
  Closing via backdrop/Escape/close leaves the current screen and scroll untouched.

## Non-goals

- No change to `bottomNav` defaults, order, toggles or navigation-editor arrows.
- No change to category hiding, privacy-lock semantics, Mihon export/import, or sidebar-active
  rules.
- No new collection membership model, no queue contents grid, no dedicated route.
- No tablet/desktop chrome changes and no redesign of `Sheet`.

## Constraints

- Svelte 5 runes; pure splitting policy in `lib/` if extracted; drawing in `BottomBar.svelte` and
  `AppShell.svelte`; reuse `Sheet.svelte`.
- Test the split-around-center helper and the shell/drawer source guards; run targeted tests plus
  `npm run check`, then one final `npm test` for the change.
- Preserve unrelated owner working-tree files and stage only named files.
