# Sidebar-Pinned Collections Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a manual category be pinned to the shell sidebar and opened directly in Library on that collection.

**Architecture:** Add an optional `sidebarPinned` mark to the existing `Category` row, expose a pure sidebar-list selector, add a third mark button in the Categories sheet rail, and render the selected collections in `AppShell`'s existing desktop sidebar/tablet rail. Clicking one updates the existing library memory/settings and routes to `/library`; all collection views, sorting, manual order and persistence stay in Library.

**Tech Stack:** Svelte 5 runes, TypeScript, Node's built-in test runner via `tests/unit/*.test.mjs`, SQLite/IDB store abstraction.

**Spec:** `docs/superpowers/specs/2026-12-24-sidebar-collections-design.md`

## Global Constraints

- Stage files by name only; never `git add -A`.
- Do not touch or stage the working tree's unrelated in-progress files (`package.json`, `package-lock.json`, `src/app.css`, `vite.config.ts`, `motion-core.json`, `src/lib/motion-core/`, `.vscode/`).
- Work on a feature branch from the current HEAD; do not rebase/merge `origin/master` during this task.
- Keep existing `Category` marks (`hidden`, `pinned`, `tabPinned`) semantics unchanged; Mihon export/import stays category-name/id only.
- No database migration; rows with no `sidebarPinned` read as false.
- No new route or Library view; use Library's existing selected-collection path.
- Phone navigation (`BottomBar`) is unchanged.
- Verification must stay minimal: targeted tests in each task, one final `npm test` and `npm run build`.

## Review Focus

1. Privacy locked (`privacy.locked`) must hide sidebar entries and refuse sidebar-mark writes; covered by `sidebarCollections(categories, true)` and the state write test.
2. A hidden collection must leave the sidebar even if `sidebarPinned` is true; covered by the pure selector test.
3. Old/partial rows and repeated toggles must not leave `sidebarPinned: false` stored; covered by `normaliseCategories` and state toggle tests.
4. Toggling the sidebar mark must not change `pinned`/`tabPinned`; covered by the state test.
5. Sidebar entries follow category `order`, not the `pinned`-first rail order; covered by the pure selector test.

---

### Task 1: Sidebar category policy and row normalisation

**Files:**
- Modify: `src/lib/categories.ts`
- Test: `tests/unit/categories.test.mjs`

**Interfaces:**
- Produces:
  - `Category.sidebarPinned?: boolean`
  - `SIDEBAR_PATH: string`
  - `sidebarCollections(categories: Category[], locked?: boolean): Category[]`
  - `normaliseCategories(raw: unknown): Category[]` preserves `sidebarPinned: true` and omits the field otherwise.

- [ ] **Step 1: Branch and create the failing tests**

Run:
```bash
cd /home/bazzite/apps/hardlytracking
git switch -c feat/sidebar-collections
```

In `tests/unit/categories.test.mjs`, import `sidebarCollections` from `../../src/lib/categories.ts` and add tests:

```js
test("sidebar collections include only sidebar-pinned, visible shelves in category order", () => {
  const list = [
    { id: "c1", name: "Reading", order: 0, hidden: false, pinned: false, sidebarPinned: true },
    { id: "c2", name: "Hidden queue", order: 1, hidden: true, pinned: false, sidebarPinned: true },
    { id: "c3", name: "Favorites", order: 2, hidden: false, pinned: true, sidebarPinned: true },
    { id: "c4", name: "Tab only", order: 3, hidden: false, pinned: true, tabPinned: true },
    { id: "c5", name: "Plain", order: 4, hidden: false, pinned: false },
  ];
  assert.deepEqual(sidebarCollections(list).map((c) => c.id), ["c1", "c3"]);
  assert.deepEqual(sidebarCollections(list, true), []);
});

test("normaliseCategories preserves the sidebar mark and drops false or broken values", () => {
  const raw = [
    { id: "a", name: "Queue", order: 0, sidebarPinned: true },
    { id: "b", name: "Not marked", order: 1, sidebarPinned: false },
    { id: "c", name: "Broken", order: 2, sidebarPinned: "yes" },
  ];
  const out = normaliseCategories(raw);
  assert.deepEqual(out.map((c) => [c.id, c.sidebarPinned]), [["a", true], ["b", undefined], ["c", undefined]]);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run:
```bash
node --experimental-strip-types --experimental-test-module-mocks --import ./tests/unit/register-ts.mjs --test tests/unit/categories.test.mjs
```
Expected: FAIL because `sidebarCollections` is not exported and `normaliseCategories` drops `sidebarPinned`.

- [ ] **Step 3: Implement the policy**

In `src/lib/categories.ts`:

1. Add `sidebarPinned?: boolean;` to `Category` with a comment that it is a local display mark independent of `pinned` and `tabPinned`.
2. Add:
```ts
/** A sidebar panel glyph, stroked like the other rail marks. */
export const SIDEBAR_PATH = "M4 5h16v14H4zM9 5v14";

/**
 * Collections that appear in the shell sidebar/rail: sidebar-pinned and visible, in the
 * reader's own category order. The privacy curtain hides all of them.
 */
export function sidebarCollections(categories: Category[], locked = false): Category[] {
  if (locked) return [];
  return categories
    .filter((category) => category.sidebarPinned === true && !category.hidden)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}
```
3. In `normaliseCategories`, beside the `tabPinned` spread, add:
```ts
...(e.sidebarPinned === true ? { sidebarPinned: true } : {}),
```

- [ ] **Step 4: Run the test to verify it passes**

Run:
```bash
node --experimental-strip-types --experimental-test-module-mocks --import ./tests/unit/register-ts.mjs --test tests/unit/categories.test.mjs
```
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/categories.ts tests/unit/categories.test.mjs
git commit -m "feat: add sidebar-pinned collection policy"
```

---

### Task 2: Persist and edit the sidebar mark in the Categories rail

**Files:**
- Modify: `src/state/categories.svelte.ts`
- Modify: `src/components/CategoryRail.svelte`
- Test: `tests/unit/library-lock.test.mjs`

**Interfaces:**
- Consumes: `Category.sidebarPinned`, `SIDEBAR_PATH` from Task 1.
- Produces:
  - `CategoriesState.setSidebarPinned(categoryId: string, pinned: boolean): Promise<void>`
  - `CategoriesState.toggleSidebarPinned(categoryId: string): Promise<void>`

- [ ] **Step 1: Add the failing state test**

In `tests/unit/library-lock.test.mjs`, add a test next to the existing category lock test:

```js
test('the sidebar pin is refused while locked, persists when open, and never stores false', async () => {
  const privacy = state('privacy', 'privacy');
  const categories = state('categories', 'categories', privacy);
  const store = new LibraryStore(memoryDatabase());
  await store.putCategory({ id: 'reading', name: 'Actively Reading', order: 0, hidden: false, pinned: true, tabPinned: true });
  await categories.load(store);

  privacy.lock();
  await categories.toggleSidebarPinned('reading');
  assert.equal((await store.listCategories())[0].sidebarPinned, undefined);

  await privacy.attemptUnlock(PIN);
  await categories.toggleSidebarPinned('reading');
  const marked = (await store.listCategories())[0];
  assert.equal(marked.sidebarPinned, true);
  assert.equal(marked.pinned, true, 'the rail pin is unchanged');
  assert.equal(marked.tabPinned, true, 'the tab pin is unchanged');
  assert.equal(categories.items.find((c) => c.id === 'reading').sidebarPinned, true);

  await categories.toggleSidebarPinned('reading');
  assert.equal('sidebarPinned' in (await store.listCategories())[0], false);
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run:
```bash
node --experimental-strip-types --experimental-test-module-mocks --import ./tests/unit/register-ts.mjs --test tests/unit/library-lock.test.mjs
```
Expected: FAIL because `toggleSidebarPinned` is not a method.

- [ ] **Step 3: Implement the state methods**

In `src/state/categories.svelte.ts`, after `toggleTabPin`, add:

```ts
/** The sidebar mark, separate from the rail pin and the tab pin. */
async setSidebarPinned(categoryId: string, pinned: boolean): Promise<void> {
  if (privacy.locked) return;
  const current = this.items.find((c) => c.id === categoryId);
  if (current === undefined || this.#store === null) return;
  if ((current.sidebarPinned === true) === pinned) return;
  const next: Category = { ...current };
  if (pinned) next.sidebarPinned = true;
  else delete next.sidebarPinned;
  await this.#store.putCategory(next);
  await this.#refreshAfterEdit();
}

async toggleSidebarPinned(categoryId: string): Promise<void> {
  const current = this.items.find((c) => c.id === categoryId);
  if (current === undefined) return;
  await this.setSidebarPinned(categoryId, current.sidebarPinned !== true);
}
```

- [ ] **Step 4: Add the rail mark button**

In `src/components/CategoryRail.svelte`:
1. Import `SIDEBAR_PATH` from `../lib/categories`.
2. After the existing pin button inside each `.row`, add:
```svelte
<button
  disabled={privacy.locked}
  class="sidebar-seat small"
  class:on={category.sidebarPinned === true}
  aria-label={category.sidebarPinned ? `Remove ${category.name} from sidebar` : `Pin ${category.name} to sidebar`}
  title={category.sidebarPinned ? `Remove ${category.name} from sidebar` : `Pin ${category.name} to sidebar`}
  aria-pressed={category.sidebarPinned === true}
  onclick={() => categories.toggleSidebarPinned(category.id)}
>
  <svg viewBox="0 0 24 24" aria-hidden="true"><path d={SIDEBAR_PATH} /></svg>
</button>
```
3. Add CSS beside the existing small mark styles:
```css
.sidebar-seat path {
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linejoin: round;
  stroke-linecap: round;
}
.sidebar-seat.on {
  color: var(--accent-text);
}
```

- [ ] **Step 5: Run the targeted tests**

Run:
```bash
node --experimental-strip-types --experimental-test-module-mocks --import ./tests/unit/register-ts.mjs --test tests/unit/categories.test.mjs tests/unit/library-lock.test.mjs
```
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/state/categories.svelte.ts src/components/CategoryRail.svelte tests/unit/library-lock.test.mjs
git commit -m "feat: let collections pin to the sidebar"
```

---

### Task 3: Render sidebar-pinned collections in the shell navigation

**Files:**
- Modify: `src/components/AppShell.svelte`
- Modify: `src/App.svelte`

**Interfaces:**
- Consumes: `sidebarCollections` from Task 1; `libraryMemory` (`src/state/libraryview.svelte.ts`), `settings` (`src/state/settings.svelte.ts`), `categories`, `privacy`.
- Produces: `AppShell` prop `routeName?: string`; App passes `routeName={route.name}`.

- [ ] **Step 1: Update AppShell imports and props**

In `src/components/AppShell.svelte`:
1. Import:
```ts
import { sidebarCollections } from "../lib/categories";
import { categories } from "../state/categories.svelte";
import { privacy } from "../state/privacy.svelte";
import { libraryMemory } from "../state/libraryview.svelte";
```
2. Change the props destructuring to:
```ts
let { active, routeName = "", routeKey = "", children }: { active: string; routeName?: string; routeKey?: string; children: Snippet } = $props();
```
3. Add below the existing `bar` / `paneSwap` deriveds:
```ts
/** Collections pinned to the sidebar/rail, already filtered for the curtain and hidden shelves. */
const collections = $derived(sidebarCollections(categories.items, privacy.locked));

function openCollection(id: string): void {
  libraryMemory.collection = id;
  settings.set("libraryCollection", id);
  go(sidebarRoute);
}
```
where `sidebarRoute` is just `"/library"`; write the call directly as `go("/library")` and drop the placeholder.

- [ ] **Step 2: Render the collection group in the existing nav**

Inside `<nav class="rail" ...>`, after the `{#each bar as destination ...}` block and before `{#if paneSwap}`, add:

```svelte
{#if collections.length > 0}
  <div class="navgroup" role="group" aria-label="Collections">
    <span class="glabel" aria-hidden="true">Collections</span>
    {#each collections as category (category.id)}
      {@const current = routeName === "library" && libraryMemory.collection === category.id}
      <button
        class="item collection-item"
        class:on={current}
        aria-current={current ? "page" : undefined}
        aria-label={category.name}
        title={category.name}
        onclick={() => openCollection(category.id)}
      >
        <span class="initial" aria-hidden="true">{category.name.trim().slice(0, 1).toUpperCase()}</span>
        <span class="name" aria-hidden="true">{category.name}</span>
      </button>
    {/each}
  </div>
{/if}
```

- [ ] **Step 3: Style the collection group for both rail presentations**

Add near the rail/sidebar styles in `AppShell.svelte`:

```css
/* Sidebar-pinned collections sit under the destinations, separated by a rule. */
.navgroup {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: var(--s2);
  padding-top: var(--s2);
  border-top: 1px solid var(--line);
}
.glabel { display: none; }
.collection-item .initial {
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  flex: none;
  font-size: var(--t-sm);
  font-weight: 650;
  color: currentColor;
}
.rail.side .collection-item .initial { display: none; }
.rail.side .glabel {
  display: block;
  padding: 0 var(--s3) var(--s1);
  font-size: var(--t-xs);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-3);
}
.collection-item .name { display: none; }
.rail.side .collection-item .name {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
```
Ensure the new selectors do not override the existing `.rail .name { display: none; }` / `.rail.side .name { display: block; }` rules for destinations.

- [ ] **Step 4: Pass the route name from App.svelte**

In `src/App.svelte`, change the shell opening tag to:
```svelte
<AppShell {active} routeName={route.name} routeKey={`${route.name}:${route.id ?? ""}:${route.chapterId ?? ""}`}>
```

- [ ] **Step 5: Check the Svelte/TypeScript build**

Run:
```bash
npm run check
npm run build
```
Expected: both pass with no new errors.

- [ ] **Step 6: Commit**

```bash
git add src/components/AppShell.svelte src/App.svelte docs/superpowers/specs/2026-12-24-sidebar-collections-design.md docs/superpowers/plans/2026-12-24-sidebar-collections.md
git commit -m "feat: show sidebar-pinned collections in shell navigation"
```

---

### Task 4: Full verification

- [ ] **Step 1: Run the project test suite once**

Run:
```bash
npm test
```
Expected: all tests pass.

- [ ] **Step 2: Confirm working tree contains only intended staged/committed files plus the pre-existing owner changes**

Run:
```bash
git status --short
```
Expected: the feature branch has no unintended changes; the pre-existing `package*.json`, `src/app.css`, `vite.config.ts`, `motion-core.json`, `src/lib/motion-core/` and `.vscode/` entries remain untouched.
