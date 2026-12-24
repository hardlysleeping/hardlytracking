# Sidebar-pinned collections — design

Date: 2026-12-24
Status: awaiting approval

## Intent

Give the reader a manual "actively reading" queue that lives in the shell navigation, without
inventing a second membership model. A collection (the app's existing manual category) can be pinned
to the sidebar; clicking it opens the Library on that collection with the existing views, per-sort
order, manual drag order and remembered state. "Actively Reading" is just a normal category the
reader creates, pins to the sidebar, and files titles into. Nothing is derived from history.

## Approaches considered

- **A. Pin any manual collection to the sidebar (chosen).** Reuses the Category model, existing
  membership editing, per-collection sort (`sortByCollection`), manual drag order (`manualOrder`) and
  saved view state. Smallest change; Mihon export/import keeps working.
- **B. Dedicated Reading queue page.** Rejected: reimplements membership outside categories, breaks
  export/import parity, duplicates the Library grid.
- **C. A plus one-tap "Add to Actively Reading".** Deferred: adding already works through the series
  Categories picker and Library bulk selection; a dedicated shortcut can come later if needed.

## Design

### Model and persistence

- Add an optional `sidebarPinned?: boolean` to `Category` (`src/lib/categories.ts`), separate from
  `pinned` (rail float-to-top) and `tabPinned` (top tab row). A category may have any combination of
  the three marks.
- `normaliseCategories()` preserves `sidebarPinned` and omits it when absent/false, same as
  `tabPinned`. Stored on the existing `categories` object-store row; no schema migration.
- `CategoriesState` gets `setSidebarPinned(categoryId, pinned)` / `toggleSidebarPinned(categoryId)`
  persisting through `putCategory` and refreshing, like `toggleTabPin`.
- Pure helper `sidebarCollections(categories, locked)` returns sidebar-pinned collections that are
  not hidden (and none while privacy is locked), in the user's category order. Export/import ignores
  this local display mark; it does not travel to Mihon.

### Marking a collection

- The Categories sheet's collection rail (`CategoryRail.svelte`) gives each row a third small mark
  beside the eye and pin: a sidebar glyph, out of state-styled, on state-styled, with explicit
  aria-label/title "Pin <name> to sidebar" / "Remove <name> from sidebar" and `aria-pressed`.
  Existing eye and pin marks keep their meaning and size.
- On a phone the mark is still visible in that sheet, but no phone chrome changes in this work.

### Shell sidebar

- `AppShell.svelte` renders `sidebarCollections(categories.items, privacy.locked)` under a labelled
  divider after the configured destinations, in the existing non-phone `nav`.
  - Desktop sidebar: bookmark/sidebar glyph plus the collection name.
  - Tablet rail: the same 44 px targets, collection's first letter (or bookmark glyph) as the visible
    mark, full name as `aria-label`/`title`; a divider separates them from destinations.
- Active state: a collection entry is current when `active === "library"` and
  `libraryMemory.collection === category.id`; clicking it sets `libraryMemory.collection`, writes
  `settings.libraryCollection` and routes to `/library`.
- Existing destinations and `bottomNav` ordering stay untouched; sidebar-pinned collections are
  additive and ordered by the user's category order.

### Behaviour of the opened collection

- No new view or route: opening uses `Library`'s existing selected-collection path. All existing
  collection behaviour therefore applies unchanged: sort sheet (`sortByCollection` per collection),
  manual reorder (`manualOrder` per collection, drag when sort is Manual), filters, density, and
  remembered view state/shape per collection.
- Membership changes use the existing Series Categories picker and Library bulk selection.
- If the pinned collection is hidden, deleted or unknown, it drops out of the sidebar; a selection
  that points at a removed category falls back to the whole library as today.

## Non-goals

- No automatic queue membership from history or progress.
- No new first-class Reading destination, no smart rule changes.
- No change to Mihon category export/import or the collection tab row.
- No phone bottom-bar or library-tab changes.
- No separate ordering controls for sidebar entries; they follow category order.

## Constraints

- Keep Svelte 5 runes idioms; pure policy in `lib/`, persistence/state in `state/`, drawing in
  components.
- `npm test`, `npm run check`, and existing UI conventions (one door per control row, state-only
  colours, 44 px targets, aria labels on icon buttons).
- Stage files by name only; preserve the working tree's unrelated in-progress changes.
- Existing design docs use the collection vocabulary; in code the manual collections are `Category`.
