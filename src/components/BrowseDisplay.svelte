<script lang="ts">
  import { settings } from "../state/settings.svelte";
  import { browseMode, MAX_COLUMNS, type GridTitle } from "../lib/browse-display";

  /**
   * One display menu, expanded in place: it never opens as a popover.
   *
   * It is a menu — a single control with a frame, a label and its options inside — but it never
   * drops down: the options are laid out in the menu itself, so seeing what Rows looks like costs
   * nothing and changing to it costs one click. The options are icons with their names under them,
   * because a shelf's shape is recognised by its picture, not by three words that all sound alike.
   */
  const mode = $derived(browseMode(settings.libraryView));

  const LAYOUTS = [
    { id: "row" as const, label: "Rows", path: "M4 7h16M4 12h16M4 17h16" },
    { id: "grid" as const, label: "Grid", path: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z" },
    { id: "card" as const, label: "Cards", path: "M6 3h12v11H6zM6 17h12M6 20h8" },
  ];


</script>

<div class="menu" role="group" aria-label="Display">
  <div class="seg" role="group" aria-label="Layout">
    {#each LAYOUTS as item (item.id)}
      <button
        class="opt"
        class:on={mode === item.id}
        aria-pressed={mode === item.id}
        title={`${item.label} layout`}
        onclick={() => settings.set("libraryView", item.id)}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d={item.path} /></svg>
        <span>{item.label}</span>
      </button>
    {/each}
  </div>

  {#if mode === "grid"}
    <span class="rule" aria-hidden="true"></span>
    <label class="placement">
      Titles
      <select value={settings.browseTitle} onchange={(event) => settings.set("browseTitle", event.currentTarget.value as GridTitle)}>
        <option value="below">Below</option>
        <option value="overlay">On cover</option>
        <option value="hidden">Hidden</option>
      </select>
    </label>
  {/if}
  {#if mode !== "row"}
    <label class="columns">
      <span>Columns <strong>{settings.browseColumns ? `≤ ${settings.browseColumns}` : "Auto"}</strong></span>
      <input
        type="range" min="0" max={MAX_COLUMNS} step="1"
        aria-label="Columns per row"
        aria-valuetext={settings.browseColumns ? `Up to ${settings.browseColumns}` : "Automatic"}
        value={settings.browseColumns}
        oninput={(event) => settings.set("browseColumns", event.currentTarget.valueAsNumber)}
      />
    </label>
  {/if}
</div>

<style>
  .placement, .columns {
    display: grid;
    font-size: var(--t-xs);
    color: var(--text-2);
    padding-inline: 4px;
  }
  .placement select {
    font: inherit;
    color: var(--text-1);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--r1);
    padding: 2px;
  }
  .columns span { display: flex; justify-content: space-between; }
  .columns strong { color: var(--accent-text, var(--text-1)); font-variant-numeric: tabular-nums; }
  .columns input { margin: 0; width: 132px; min-height: 24px; accent-color: var(--accent); }
  /* The frame is what makes it one menu rather than a scatter of buttons in the tools row. */
  .menu {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
    min-width: 0;
    /* The frame is the menu's own outline, so it stops at the last option instead of drawing a
       border across the rest of the page. */
    width: fit-content;
    max-width: 100%;
    margin: 0 0 var(--s3);
    padding: 4px;
    border: 1px solid var(--line);
    border-radius: var(--r2);
    background: var(--surface-2);
  }

  .seg {
    display: flex;
    flex-wrap: wrap;
    gap: 2px;
    min-width: 0;
  }

  .rule {
    width: 1px;
    align-self: stretch;
    min-height: 26px;
    background: var(--line);
  }

  .opt {
    display: grid;
    justify-items: center;
    gap: 1px;
    min-width: 52px;
    padding: 3px 6px;
    border: 0;
    border-radius: var(--r1);
    background: transparent;
    color: var(--text-3);
    font: inherit;
    cursor: pointer;
  }

  .opt svg {
    width: 17px;
    height: 17px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .opt span { font-size: 10px; line-height: 1.2; }

  .opt:hover, .opt:focus-visible { color: var(--text-1); background: var(--surface); }

  /* The view switcher is a segmented control: icon plus word, so it takes the text number. */
  .opt:active { transform: scale(0.985); }

  /* The chosen word is text and takes the readable accent (2.03:1 as a fill colour on dark); the
     inset ring stays the fill, which is what makes the state readable at a glance. */
  .opt.on { color: var(--accent-text, var(--accent, var(--text-1))); background: var(--surface); box-shadow: inset 0 0 0 1px var(--accent, var(--line)); }
</style>