<script lang="ts">
  /**
   * The cover grid, in three densities, and the one place a series tile is drawn.
   *
   * Auto uses the minimum cover width. An explicit preference follows the available pane width.
   */
  import { tick, type Snippet } from "svelte";
  import type { Series } from "../api/source";
  import type { Badge } from "../lib/library/badges";
  import Cover from "./Cover.svelte";
  import { browseMode, fittedColumns, knownSize, rowStyleOf, type GridTitle, type RowStyle } from "../lib/browse-display";
  import { go, pathTo } from "../lib/nav";
  import { startReading } from "../state/reader-pane.svelte";
  import { clampText } from "../lib/clamp-text";
  import { columnCount, rowStart } from "../lib/grid-row";
  import { itemWindow, scrollRoot } from "../lib/window";

  /** A screenful and a bit; the rest arrives while the reader is still looking at the first row. */
  const FIRST_DRAW = 120;
  const GROW_BY = 250;

  /** `requestIdleCallback` where it exists, a macrotask where it does not — a missing one must not
   *  mean a library that never finishes drawing. */
  function schedule(run: () => void): number {
    if (typeof requestIdleCallback === "function") {
      return requestIdleCallback(run, { timeout: 200 }) as unknown as number;
    }
    return setTimeout(run, 16) as unknown as number;
  }

  function cancelSchedule(handle: number): void {
    if (typeof cancelIdleCallback === "function") cancelIdleCallback(handle);
    else clearTimeout(handle);
  }

  interface Props {
    series: Series[];
    view?: "grid" | "compact" | "list" | "row" | "card";
    sizes?: Map<string, number>;
    totals?: Map<string, number>;
    /** Minimum cover width in px; the column count follows from it. */
    cover?: number;
    empty?: string;
    /** Highlighted in a split view without being "selected" for a bulk action. */
    current?: string | null;
    /** Non-null turns clicks into selection toggles. */
    selection?: Set<string> | null;
    unread?: Map<string, number>;
    /** Override the default "open the series page" click. */
    onpick?: (series: Series) => void;
    onselect?: (series: Series) => void;
    onlongpress?: (series: Series) => void;
    /** Sort = Manual: a hold arms a drag, and releasing in place still selects. */
    reorderable?: boolean;
    /** A drag that ended on another tile, by id. */
    onmove?: (fromId: string, toId: string) => void;
    /** The pills a card may draw, per series. Absent means the plain unread count. */
    badges?: Map<string, Badge[]>;
    /** Where a resume would go, per series: a `▶` is drawn only when this has a chapter. */
    resume?: Map<string, string>;
    /**
     * Titles already in the library.
     *
     * A search result and a shelf tile look identical otherwise, so the only way to tell "I have
     * this" at a glance is a mark on the tile. Not a badge: badges are a preference the user turns
     * on and off, and membership of your own library is not an opinion.
     */
    saved?: Set<string> | null;
    /**
     * A card that opens *in the grid*, after the tile with this id.
     *
     * Replace the clicked tile with a full-row expansion at the start of its existing row.
     * Opening below the tile forces a second scroll to find the result of the tap.
     */
    expandAfter?: string | null;
    /** What to draw in that row. Ignored unless `expandAfter` matches a tile in this grid. */
    expanded?: Snippet | null;
    /**
     * Where a grid tile's title goes: under the artwork, or laid over it.
     *
     * Only the grid reads this. A row or a card has room for its words and always shows them beside
     * or below the cover — moving a title onto a 42 px list thumbnail would make it unreadable.
     */
    titlePlacement?: GridTitle;
    preferredColumns?: number;
    /**
     * The shape of a `row`. Three candidates are shipped so the owner can use each of them and keep
     * one; `lib/browse-display` holds the list, the menu is in `BrowseDisplay`.
     */
    rowStyle?: RowStyle;
  }
  let {
    series,
    view = "grid",
    sizes = new Map(),
    totals = new Map(),
    cover = 132,
    empty = "Nothing here yet.",
    current = null,
    selection = null,
    unread = new Map(),
    onpick,
    onselect,
    onlongpress,
    reorderable = false,
    onmove,
    badges = new Map(),
    resume = new Map(),
    saved = null,
    expandAfter = null,
    expanded = null,
    titlePlacement = "below",
    preferredColumns = 0,
    rowStyle = "line",
  }: Props = $props();

  /** Normalised once, so a stored value this build does not know cannot draw half a layout. */
  const row = $derived(rowStyleOf(rowStyle));

  /**
   * How many tiles are in the DOM right now.
   *
   * A 5 000-title library is 5 000 covers to *create*, and creating them is the first paint: 412 ms
   * on this box before the reader sees anything, even though all but a dozen are off screen.
   * `content-visibility` skips their rendering but not their creation. Below `WINDOW_MIN` the grid
   * still draws the first screenful and grows in idle steps; above it the window below decides which
   * rows exist at all, and two spacers hold the shelf's height.
   */
  let drawnCount = $state(FIRST_DRAW);

  /**
   * Above this many titles, the shelf is windowed rather than grown.
   *
   * A short shelf of 200 is not worth the bookkeeping, and windowing it would make a tab or a drag
   * behave differently for no gain. A 5 000-title library is where creation cost is the problem.
   */
  const WINDOW_MIN = 400;

  /** The scroll container the shelf sits in (the shell's `main`, or a library column). */
  let host = $state<HTMLElement | null>(null);
  let scrollTop = $state(0);
  let viewportHeight = $state(0);
  let gridWidth = $state(0);
  let columns = $state(1);
  let rowHeight = $state(0);

  /**
   * One row's height, measured rather than assumed.
   *
   * The tile reserves its own height (`contain-intrinsic-size`), and every mode has one uniform row
   * — a cover plus a title clamped to a fixed number of lines, or a fixed list row. Measuring the
   * first tile keeps the spacers exact for the mode, the cover size and the theme's spacing without
   * repeating any of those numbers here.
   */
  function measureRows(el: HTMLElement): void {
    const style = getComputedStyle(el);
    columns = Math.max(1, columnCount(style.gridTemplateColumns));
    const tile = el.querySelector<HTMLElement>(".tile");
    if (tile === null) return;
    const gap = Number.parseFloat(style.rowGap === "normal" ? "0" : style.rowGap) || 0;
    const box = tile.getBoundingClientRect().height;
    if (box > 0) rowHeight = box + gap;
  }

  $effect(() => {
    const el = host;
    if (el === null) return;
    const root = scrollRoot(el);
    if (root === null) return;
    const documentScrolled = root === document.documentElement;
    let frame: number | null = null;
    const read = (): void => {
      frame = null;
      // The grid starts below the header, Continue and filters. Count only its own scrolled rows.
      const top = documentScrolled ? 0 : root.getBoundingClientRect().top;
      scrollTop = Math.max(0, top - el.getBoundingClientRect().top);
      viewportHeight = documentScrolled ? globalThis.innerHeight ?? 0 : root.clientHeight;
    };
    const onScroll = (): void => {
      if (frame !== null) return;
      frame = requestAnimationFrame(read);
    };
    read();
    measureRows(el);
    root.addEventListener("scroll", onScroll, { passive: true });
    const resize = new ResizeObserver(() => {
      read();
      measureRows(el);
    });
    resize.observe(root);
    resize.observe(el);
    return () => {
      root.removeEventListener("scroll", onScroll);
      resize.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  });

  // A new layout, cover size or theme spacing is a new row height; nothing about the scroll moved.
  $effect(() => {
    void view;
    void cover;
    void titlePlacement;
    void fitted;
    const el = host;
    if (el === null) return;
    void Promise.resolve().then(() => {
      if (el.isConnected) measureRows(el);
    });
  });

  const mode = $derived(browseMode(view));
  const fitted = $derived(fittedColumns(mode, preferredColumns, gridWidth));

  /** Windowing is for shelves where creating every tile is the cost; a card's height is not uniform. */
  const windowed = $derived(series.length > WINDOW_MIN && mode !== "card" && rowHeight > 0);

  const win = $derived(
    windowed
      ? itemWindow({
          count: series.length,
          columns,
          rowHeight,
          scrollTop,
          viewportHeight,
        })
      : { start: 0, end: series.length, padTop: 0, padBottom: 0 },
  );

  const drawn = $derived(windowed ? series.slice(win.start, win.end) : series.slice(0, drawnCount));

  let jumpRequest = 0;

  /** Jump directly to a virtual row, or measure a real tile for variable-height cards. */
  export async function jumpTo(index: number, inset: number): Promise<void> {
    const request = ++jumpRequest;
    const el = host;
    const root = scrollRoot(el);
    if (!el || !root || index < 0 || index >= series.length) return;
    if (!windowed && index >= drawnCount) {
      drawnCount = Math.min(series.length, index + FIRST_DRAW);
      await tick();
      if (el !== host || request !== jumpRequest) return;
    }
    const top = root === document.documentElement ? 0 : root.getBoundingClientRect().top;
    const target = windowed
      ? el.getBoundingClientRect().top + Math.floor(index / columns) * rowHeight
      : el.children[index]?.getBoundingClientRect().top;
    if (target === undefined) return;
    root.scrollBy({ top: target - top - inset, behavior: "instant" });
    if (windowed) return;

    // Cards entering view replace their intrinsic placeholder heights with real ones.
    // Align again after layout, unless another letter has already taken over.
    for (let frame = 0; frame < 4; frame++) {
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      if (request !== jumpRequest || el !== host || !el.children[index]) break;
      const delta = el.children[index].getBoundingClientRect().top - top - inset;
      if (Math.abs(delta) > 1) root.scrollBy({ top: delta, behavior: "instant" });
    }
  }

  $effect(() => {
    if (windowed) return;
    if (series.length <= drawnCount) return;
    let cancelled = false;
    let handle = 0;
    const grow = (): void => {
      if (cancelled) return;
      drawnCount = Math.min(series.length, drawnCount + GROW_BY);
      if (drawnCount < series.length) handle = schedule(grow);
    };
    handle = schedule(grow);
    return () => {
      cancelled = true;
      cancelSchedule(handle);
    };
  });

  const overlaid = $derived(titlePlacement === "overlay" && mode === "grid");
  const hiddenTitle = $derived(titlePlacement === "hidden" && mode === "grid");

  let pressTimer: ReturnType<typeof setTimeout> | null = null;
  /** The tile under a held finger, and whether that hold has turned into a drag. */
  let heldId = $state<string | null>(null);
  let dragId = $state<string | null>(null);
  let startX = 0;
  let startY = 0;

  /**
   * Two gestures share one press (§22).
   *
   * With `reorderable` on (sort = Manual) a hold only *arms* the tile: moving more than 8px makes it
   * a drag, releasing without moving still means selection. Everywhere else a hold is selection
   * immediately, exactly as before — a long press must never do nothing because the sort key changed.
   */
  function down(event: PointerEvent, item: Series) {
    if (event.pointerType === "mouse") return; // long-press is a touch gesture
    startX = event.clientX;
    startY = event.clientY;
    if (!reorderable) {
      pressTimer = setTimeout(() => {
        pressTimer = null;
        onlongpress?.(item);
      }, 450);
      return;
    }
    pressTimer = setTimeout(() => {
      pressTimer = null;
      heldId = item.id;
    }, 450);
  }

  function moved(event: PointerEvent) {
    if (heldId === null || dragId !== null) return;
    if (Math.hypot(event.clientX - startX, event.clientY - startY) > 8) dragId = heldId;
  }

  /** The id of the tile under a point, so a drop lands on what the finger is over. */
  function tileAt(x: number, y: number): string | null {
    const hit = document.elementFromPoint(x, y)?.closest("[data-series-id]");
    return hit instanceof HTMLElement ? hit.dataset.seriesId ?? null : null;
  }

  function up(event: PointerEvent, item: Series) {
    if (pressTimer !== null) {
      clearTimeout(pressTimer);
      pressTimer = null;
    }
    const wasHeld = heldId !== null;
    const from = dragId;
    heldId = null;
    dragId = null;
    if (from !== null) {
      const to = tileAt(event.clientX, event.clientY);
      if (to !== null && to !== from) onmove?.(from, to);
      return;
    }
    // Held and released in place: that is the selection gesture, not a reorder.
    if (wasHeld) onlongpress?.(item);
  }

  let expansionAnchor = $state<string | null>(null);

  /**
   * How many tiles share a row.
   *
   * Read from the grid's own resolved columns rather than from the tiles: the expansion panel used
   * to find its row by measuring every sibling's `getBoundingClientRect().top` on each selection,
   * which on a 5 000-title shelf is 5 000 layouts to answer a question one computed style settles.
   * A list view has no columns, so it is one — the panel opens under the row itself.
   */
  function columnsOf(tile: HTMLElement): number {
    const host = tile.parentElement;
    if (host === null) return 1;
    return columnCount(getComputedStyle(host).gridTemplateColumns);
  }

  function pick(item: Series, index: number, event: MouseEvent) {
    // The handler lives on the card's button, so the card is its parent — the element the grid
    // laid out, and the one whose row the panel has to open above.
    const tile = (event.currentTarget as HTMLElement).closest<HTMLElement>(".tile");
    const columns = tile === null ? 1 : columnsOf(tile);
    // The first tile of this one's row is the anchor: the panel opens above the whole row, not
    // above the tile that happens to be under the finger.
    //
    // The index is a position in `series`, not in `drawn`: a windowed shelf draws a slice, and a
    // slice-relative index would anchor the panel to whichever row happened to be at the top of
    // the window instead of the row the tapped tile is in.
    expansionAnchor = series[rowStart(index, columns)]?.id ?? item.id;
    if (selection !== null) {
      onselect?.(item);
      return;
    }
    if (onpick !== undefined) onpick(item);
    else go(pathTo("series", item.id));
  }

  function badgeFor(id: string): number {
    return unread.get(id) ?? 0;
  }

  /** The pills for one card: the badge map when the view built one, else today's unread count. */
  function pillsFor(item: Series): Badge[] {
    const built = badges.get(item.id);
    if (built !== undefined) return built;
    const count = badgeFor(item.id);
    return count > 0 ? [{ kind: "unread", label: String(count), count }] : [];
  }

  /** One tap into the book, without opening the details page first (§15). */
  function resumeAt(event: MouseEvent, item: Series): void {
    event.stopPropagation();
    const chapterId = resume.get(item.id);
    if (chapterId !== undefined) startReading(item.id, chapterId);
  }
</script>

{#if series.length === 0}
  <p class="empty">{empty}</p>
{:else}
  <div class="browse-rail">
  <div class="set {mode}" bind:this={host} bind:clientWidth={gridWidth}
    class:explicit={fitted > 0}
    class:windowed
    style:--columns={fitted}
    class:overtitle={overlaid || hiddenTitle}
    class:compact={view === "compact"} class:row-line={mode === "row" && row === "line"} class:row-preview={mode === "row" && row === "preview"} class:row-table={mode === "row" && row === "table"} style:--cover="{cover}px">
    <!-- The rows above the window are missing, not gone: this spacer holds their height so the
         scrollbar, the scroll offset and a drag are the same as a shelf that drew every tile. -->
    {#if win.padTop > 0}
      <div class="pad" style:height={`${win.padTop}px`} aria-hidden="true"></div>
    {/if}
    <!-- Keyed by layout as well as id: `contain-intrinsic-size: auto` remembers the height a tile
         last measured, so a row's 68 px would be reused as the grid's reserved height and the
         covers would be cut off. A new key gives the new layout fresh elements to measure. -->
    {#each drawn as item, index (`${mode}:${item.id}`)}
      {#if expanded !== null && expandAfter !== null && item.id === (expansionAnchor ?? expandAfter)}
        <div class="expand" data-expanded="true">
          {@render expanded()}
        </div>
      {/if}
      {#if expanded === null || expandAfter !== item.id}
      <!--
        The tile is a plain container, not a button.

        It used to be the `<button>` itself, with the Resume control nested inside it — a button
        inside a button, which is not a control that exists: browsers pick one of the two, screen
        readers announce one, and a keyboard cannot reach the other. The card is a plain container;
        every interaction — click, long press, drag, context menu — belongs to `.open`, the invisible
        button that covers it, and Resume is that button's sibling.
      -->
      <div
        class="tile"
        class:unread={mode === "row" && badgeFor(item.id) > 0}
        class:current={current === item.id}
        class:marked={selection?.has(item.id) === true}
        class:held={heldId === item.id}
        class:dragging={dragId === item.id}
        data-series-id={item.id}
      >
          <div class="art">
            <Cover series={item} hideFallbackTitle={hiddenTitle} />
            <!-- A row states its unread count at the trailing edge, where it lines up down the
                 column; a pill over a 42 px thumbnail covered the artwork to say the same thing. -->
            {#if mode !== "row" && pillsFor(item).length > 0}
              <span class="pills">
                {#each pillsFor(item) as pill (pill.kind)}
                  <span class="pill {pill.kind}">{pill.label}</span>
                {/each}
              </span>
            {/if}
            {#if resume.has(item.id)}
              <!-- Resume is the card's second control. It lives inside the artwork so it stays
                   where a thumb reaches (bottom-right of the cover), and it is a sibling of the
                   card's invisible open button rather than a child of it. -->
              <button
                class="resume"
                aria-label={`Resume ${item.title}`}
                onclick={(event) => resumeAt(event, item)}
              >▶</button>
            {/if}
            {#if saved?.has(item.id) === true}
              <span class="saved" title="In your library" aria-label="In your library">✓</span>
            {/if}
            {#if selection !== null}
              <span class="tick" aria-hidden="true">{selection.has(item.id) ? "✓" : ""}</span>
            {/if}
            {#if overlaid}
              <!--
                The title is cut to two lines here, with an ellipsis, rather than left to
                `-webkit-line-clamp`: Chromium resolves `display: -webkit-box` to `flow-root`, so the
                clamp does nothing there and the box simply chops the second line in half.
              -->
              <span class="over-title" use:clampText={{ lines: 2, text: item.title }}></span>
            {/if}
          </div>
        {#if !overlaid && !hiddenTitle}
        <span class="meta">
          <!--
            Same reason as the cover title above: the CSS clamp is dead under Chromium, so the line
            count is enforced here — two lines in a grid or a card, one in a row.
          -->
          <span class="title" use:clampText={{ lines: mode === "row" ? 1 : 2, text: item.title }}></span>
          {#if mode === "row"}
            <!--
              A row says four things and no more: who made it, what it is, how much of it is here,
              and a sentence of what it is about. The sentence goes above the numbers because it is
              the one line that varies in length, and a column of rows reads as a column only when
              the varying line is not the one at the bottom.
            -->
            {#if row === "preview"}
              <!-- HardlyReader's row: the sentence is the second line whether or not this title has
                   one, so a column of rows keeps one rhythm instead of shrinking to a header. -->
              <span class="sub preview">{item.description || [item.author, item.status].filter(Boolean).join(" · ")}</span>
              <span class="sub">{[item.provider, item.status].filter(Boolean).join(" · ")}</span>
            {:else if row === "table"}
              <!-- A table line is one line: the title, then who made it. Everything else is a
                   column with its own edge to line up against. -->
              <span class="sub">{[item.author, item.provider].filter(Boolean).join(" · ")}</span>
            {:else}
              {#if item.description}<span class="sub preview">{item.description}</span>{/if}
              <span class="sub">
                {[item.author, item.status, item.provider].filter(Boolean).join(" · ")}
              </span>
            {/if}
          {:else if mode === "card"}
            <span class="sub">
              {[item.author, item.provider, item.status].filter(Boolean).join(" · ")}
            </span>
            <span class="sub">{[totals.has(item.id) ? `${totals.get(item.id)} chapters` : "", unread.has(item.id) ? `${badgeFor(item.id)} unread` : "", knownSize(sizes.get(item.id)) !== null ? `${knownSize(sizes.get(item.id))} on device` : "Size unknown"].filter(Boolean).join(" · ")}</span>
            {#if mode === "card" && item.description}<span class="description">{item.description}</span>{/if}
          {/if}
        </span>
        {/if}
        {#if mode === "row" && row !== "table"}
          <!-- The numbers come out to the trailing edge, where a list puts its duration: they line
               up down the column instead of ragging with the length of each blurb. -->
          <span class="end">
            {#if badgeFor(item.id) > 0}<span class="count">{badgeFor(item.id)}</span>{/if}
            {#if row === "preview" && totals.has(item.id)}<span class="ch">{totals.get(item.id)}</span>{/if}
          </span>
        {:else if mode === "row" && row === "table"}
          <span class="cell author">{[item.author].filter(Boolean).join("")}</span>
          <span class="cell status">{item.status ?? ""}</span>
          <span class="cell unread">{badgeFor(item.id) > 0 ? badgeFor(item.id) : ""}</span>
          <span class="cell size">{knownSize(sizes.get(item.id)) ?? ""}</span>
        {/if}
        <!--
          The card's one keyboard control, drawn as nothing.

          It covers the tile so the whole card opens on a click or Enter, exactly as the button did
          when the tile was itself a button — but it is a child of the container rather than the
          container, so Resume can sit beside it instead of inside it. The ring is drawn on the
          card's own edge, since the button's box is the whole card.
        -->
        <button
          class="open"
          title={hiddenTitle ? item.title : undefined}
          aria-label={selection === null ? item.title : `${selection.has(item.id) ? "Deselect" : "Select"} ${item.title}`}
          aria-pressed={selection === null ? undefined : selection.has(item.id)}
          onclick={(event) => pick(item, win.start + index, event)}
          onpointerdown={(event) => down(event, item)}
          onpointermove={moved}
          onpointerup={(event) => up(event, item)}
          onpointercancel={(event) => up(event, item)}
          onpointerleave={(event) => up(event, item)}
          oncontextmenu={(event) => {
            if (selection !== null) return;
            event.preventDefault();
            onlongpress?.(item);
          }}
        ></button>
      </div>
      {/if}
    {/each}
    {#if win.padBottom > 0}
      <div class="pad" style:height={`${win.padBottom}px`} aria-hidden="true"></div>
    {/if}
  </div>
  </div>
{/if}

<style>
  .browse-rail { min-width:0; max-width:100%; }
  .set.card {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 240px), 1fr));
    gap: 8px;
  }
  .set.card .tile { padding:8px; border:1px solid var(--line); background:var(--surface); align-content:start; }
  .set.card .art { width:100%; justify-self:stretch; }
  .set.card .meta { gap:0; }
  .set.card .description { -webkit-line-clamp:2; line-clamp:2; font-size:var(--t-xs); }
  .set.row .art { width:clamp(68px,18vw,calc(var(--cover) * 0.76)); flex:none; }
  .set.row .meta { flex:1; }
  .set.row .sub, .set.card .sub { white-space:normal; overflow-wrap:anywhere; }
  .description { font-size:var(--t-sm); color:var(--text-2); display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
  /* One grid density. There used to be a Compact/Larger pair; both were the same grid with a
     different gap, so the chips read as dead controls. The tighter one is the only one that was
     ever chosen, so it is the grid, and the chips are gone. */
  .set.grid .title { font-size:var(--t-xs); }
  /* Without a title row the reserved height is the cover plus a hair, so rows stop leaving a gap
     where the title used to be. */
  .set.overtitle .tile { contain-intrinsic-size: auto calc(var(--cover) * 1.5 + 6px); }
  .set {
    /* Replacing the tapped row must not make the browser anchor to a later tile and jump. */
    overflow-anchor: none;
  }
  /* Tight rows: a shelf of covers is read as one picture, and 16 px of row gap plus 8 px under each
     cover turned a phone's search results into a mostly-empty column. The gap is between tiles, not
     inside them. */
  .set.grid,
  .set.compact {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(var(--cover), 1fr));
    gap: var(--s3) var(--s2);
  }
  .set.compact {
    grid-template-columns: repeat(auto-fill, minmax(calc(var(--cover) * 0.72), 1fr));
    gap: var(--s2) var(--s1);
  }
  .set.explicit {
    grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
    column-gap: 8px;
  }
  /* Virtual rows already omit distant tiles. Measure real covers when the column count changes. */
  .set.grid.windowed .tile { content-visibility: visible; }
  .set.grid .title { min-height: 2.6em; }
  /* Rows butt against each other and are separated by a hairline, the way a list is: a gap between
     rounded rows turns a list of fifty into fifty cards. */
  .set.row {
    display: flex;
    flex-direction: column;
    gap: 0;
  }

  /* The opened card spans the grid it opened in. In a list it is one more row, which is already
     full width. */
  /* A spacer standing in for the rows outside the window: it spans the whole grid so it costs one
     row's box and not one column's, and it holds no content to focus or read. */
  .pad {
    grid-column: 1 / -1;
    min-height: 0;
    pointer-events: none;
  }

  .expand {
    grid-column: 1 / -1;
    min-width: 0;
  }

  .tile {
    /* A container, not a button: the keyboard control is `.open` inside it. */
    display: grid;
    cursor: pointer;
    /* The invisible control and the Resume button are positioned against the card. */
    position: relative;
    /* The title starts right under the artwork, not a gap below it. */
    gap: 3px;
    min-width: 0;
    border-radius: var(--r2);
    /* 5 000 rows is a real library, and every tile pays for its cover, its badges and its pill row
       whether or not it is on screen. `content-visibility: auto` skips that work for rows outside
       the viewport while keeping them in the DOM (so find-in-page, focus and the drag still work),
       and `contain-intrinsic-size` gives the skipped rows a height to reserve, so the scrollbar
       and the scroll offset do not jump as they come in. The size is the cover's aspect at the
       default width; `auto` in the second value keeps a row's real height once it has been seen. */
    content-visibility: auto;
    /* The reserved height is the cover's real height at this width (2:3) plus the title block,
       derived from `--cover` rather than a guessed constant: a wrong number is not just a gap, it
       makes every row that scrolls in re-lay-out the grid, which is where the frames went. */
    contain-intrinsic-size: auto calc(var(--cover) * 1.5 + 64px);
  }
  .set.row .tile {
    contain-intrinsic-size: auto 68px;
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--s3);
    padding: 8px var(--s2);
    border-radius: 0;
  }
  .set.row .tile + .tile {
    border-top: 1px solid var(--line);
  }
  .set.row .tile:hover {
    background: var(--surface-2);
  }
  /* An unread title says so with a rim on the leading edge: the same accent that means "new" in the
     Library, sized like a tab index rather than a badge. */
  .set.row .tile.unread::before {
    content: "";
    position: absolute;
    left: 0;
    top: 22%;
    bottom: 22%;
    width: 3px;
    border-radius: 0 2px 2px 0;
    background: var(--accent);
  }
  .set.row .art {
    width: clamp(34px, 10vw, 42px);
    flex: none;
  }
  .set.row .title {
    font-size: var(--t-sm);
    font-weight: 600;
    line-height: 1.25;
  }
  /* One line of what it is about, muted, so the three lines of a row have a clear hierarchy:
     name, substance, numbers. Clamped to one line because a row is a list line: two lines of blurb
     would triple the height of some rows and leave the column ragged. */
  .set.row .preview,
  .set.row .sub {
    color: var(--text-2);
    line-height: 1.25;
    display: -webkit-box;
    -webkit-line-clamp: 1;
    line-clamp: 1;
    -webkit-box-orient: vertical;
    overflow: hidden;
    white-space: normal;
  }
  .set.row .sub {
    color: var(--text-3);
  }
  .set.row .meta {
    gap: 0;
    flex: 1;
  }

  /* ---- the three row shapes ----------------------------------------------------------------
   *
   * `line` is the row above and needs nothing extra. The other two are the candidates the owner is
   * comparing, so each keeps the same anatomy — artwork, words, numbers — and changes only its
   * proportions and where the numbers sit.
   */

  /* Preview (HardlyReader's row): a wider thumbnail and a real sentence, with the counts pulled out
     to a fixed trailing column so they line up down the list. */
  .set.row-preview .tile {
    gap: var(--s3);
    padding: 9px var(--s2);
    align-items: flex-start;
  }
  .set.row-preview .art {
    width: clamp(38px, 11vw, 46px);
  }
  .set.row-preview .title {
    font-size: var(--t-md);
  }
  .set.row-preview .preview {
    color: var(--text-2);
  }
  .set.row-preview .end,
  .set.row-line .end {
    flex: none;
    display: grid;
    justify-items: end;
    gap: 1px;
    padding-top: 1px;
    line-height: 1.2;
  }
  .end .count {
    font-size: var(--t-sm);
    font-weight: 600;
    color: var(--accent);
    font-variant-numeric: tabular-nums;
  }
  .end .ch {
    font-size: var(--t-xs);
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }

  /* Table (HardlyListening's list): one line per title in columns, zebra rows between the
     hairlines, and every column with its own edge. Narrow screens drop the secondary columns into
     the title block rather than shrinking each cell to an ellipsis. */
  .set.row-table .tile {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) minmax(0, 0.8fr) 74px 54px 68px;
    align-items: center;
    gap: var(--s3);
    padding: 7px var(--s2);
  }
  .set.row-table .tile:nth-child(even) {
    background: color-mix(in srgb, var(--surface-2) 50%, transparent);
  }
  .set.row-table .art {
    width: 38px;
  }
  .set.row-table .meta {
    gap: 0;
  }
  .set.row-table .cell {
    min-width: 0;
    overflow: hidden;
    font-size: var(--t-xs);
    color: var(--text-3);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .set.row-table .cell.unread {
    color: var(--accent);
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .set.row-table .cell.size {
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
    text-align: right;
  }

  @media (max-width: 700px) {
    /* A phone cannot hold six columns: the numbers keep the edge and the prose moves under the
       title, which is where it was in the plain row. */
    .set.row-table .tile {
      grid-template-columns: auto minmax(0, 1fr) 54px;
    }
    .set.row-table .cell.author,
    .set.row-table .cell.status,
    .set.row-table .cell.size {
      display: none;
    }
  }

  .art {
    position: relative;
  }
  /* The card's whole surface, as one keyboard control. Nothing is painted: the artwork and the
     title under it are the card, and a button drawn on top of them would be a second card. */
  .open {
    position: absolute;
    inset: 0;
    z-index: 1;
    margin: 0;
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
    border-radius: inherit;
    color: transparent;
    font-size: 0;
  }
  /* The ring lands on the card's edge, where the tile's own state rings are drawn. */
  .open:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  /* Rings are drawn *inside* what they mark. An outline outside the artwork lands on the tile beside
     it in a tight grid — two selected neighbours read as one bordered box, and a row's ring is cut by
     its own hairline — so every state ring uses a negative offset and the row draws its ring on the
     row, not on the thumbnail inside it. */
  .tile:hover :global(.cover) {
    outline: 1px solid var(--line-strong);
    outline-offset: -1px;
  }
  .tile.current :global(.cover) {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .tile.marked :global(.cover) {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  /* A row is the unit that gets selected, so the row carries the mark and the thumbnail goes quiet. */
  .set.row .tile.current :global(.cover),
  .set.row .tile.marked :global(.cover) {
    outline: none;
  }
  .set.row .tile.current,
  .set.row .tile.marked {
    box-shadow: inset 0 0 0 2px var(--accent);
  }
  /* A held tile says so, because a hold now waits to learn whether it is a drag or a selection. */
  .tile.held {
    transform: scale(1.03);
    filter: drop-shadow(0 6px 14px rgb(0 0 0 / 35%));
    transition: transform 120ms ease;
  }
  .tile.dragging {
    opacity: 0.55;
  }
  @media (prefers-reduced-motion: reduce) {
    .tile.held {
      transform: none;
      transition: none;
    }
  }

  .pills {
    position: absolute;
    top: var(--s1);
    right: var(--s1);
    left: var(--s1);
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    justify-content: flex-end;
  }
  .pill {
    min-width: 20px;
    height: 20px;
    padding: 0 5px;
    border-radius: var(--r-pill);
    background: color-mix(in srgb, var(--bg) 78%, transparent);
    color: var(--text-1);
    font-size: var(--t-xs);
    font-weight: 600;
    display: grid;
    place-items: center;
    backdrop-filter: blur(2px);
  }
  .pill.downloaded {
    color: var(--accent);
  }
  .pill.new {
    background: var(--accent);
    color: var(--bg);
  }
  /* The resume button sits where a thumb reaches on a phone, not in the corner a badge owns. */
  .resume {
    position: absolute;
    /* Above `.open`, which covers the whole card and would otherwise swallow this press. */
    z-index: 2;
    right: var(--s1);
    bottom: var(--s1);
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: 0;
    background: color-mix(in srgb, var(--accent) 88%, transparent);
    color: var(--bg);
    font-size: var(--t-sm);
    display: grid;
    place-items: center;
  }
  .resume:hover {
    background: var(--accent);
  }
  .badge {
    position: absolute;
    top: var(--s1);
    right: var(--s1);
    min-width: 20px;
    height: 20px;
    padding: 0 5px;
    border-radius: var(--r-pill);
    background: color-mix(in srgb, var(--bg) 78%, transparent);
    color: var(--text-1);
    font-size: var(--t-xs);
    font-weight: 600;
    display: grid;
    place-items: center;
    backdrop-filter: blur(4px);
  }

  /* Membership of the library, drawn where the eye already goes for state: the corner of the
     artwork, opposite the badges. Small enough to ignore when it is not what you are looking for. */
  .saved {
    position: absolute;
    left: var(--s1);
    bottom: var(--s1);
    width: 20px;
    height: 20px;
    border-radius: 50%;
    display: grid;
    place-items: center;
    font-size: 11px;
    line-height: 1;
    background: color-mix(in srgb, var(--bg) 72%, transparent);
    color: var(--text-1);
    border: 1px solid color-mix(in srgb, var(--text-3) 45%, transparent);
    pointer-events: none;
  }

  .tick {
    position: absolute;
    inset: 0;
    border-radius: var(--r2);
    background: color-mix(in srgb, var(--bg) 45%, transparent);
    color: var(--text-1);
    font-size: var(--t-xl);
    display: grid;
    place-items: center;
    opacity: 0;
    transition: opacity var(--dur);
  }
  .tick.marked .tick {
    opacity: 1;
  }

  /* The title laid over the bottom of the cover: a scrim so it reads on any artwork, two lines at
     most so the tile cannot grow, and no separate row underneath. */
  .over-title {
    position: absolute;
    inset: auto 0 0 0;
    padding: 18px 4px 4px;
    font-size: var(--t-xs);
    line-height: 1.2;
    color: #fff;
    text-align: center;
    text-shadow: 0 1px 2px rgb(0 0 0 / 80%);
    background: linear-gradient(to top, rgb(0 0 0 / 78%), rgb(0 0 0 / 0%));
    border-radius: 0 0 var(--r2) var(--r2);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    pointer-events: none;
  }

  .meta {
    display: grid;
    gap: 1px;
    min-width: 0;
  }
  .title {
    font-size: var(--t-sm);
    line-height: 1.3;
    color: var(--text-1);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .set.row .title {
    -webkit-line-clamp: 1;
  }
  .sub {
    font-size: var(--t-xs);
    color: var(--text-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
