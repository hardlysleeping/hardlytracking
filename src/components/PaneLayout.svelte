<script lang="ts">
  import type { Snippet } from "svelte";
  import type { LibraryLayout } from "../lib/layout-modes";

  let { layout, children, detail, third, disabled = false }: {
    layout: LibraryLayout;
    children: Snippet;
    detail: Snippet;
    third: Snippet;
    disabled?: boolean;
  } = $props();
  const split = $derived(!disabled && layout.mode === "split");
  const three = $derived(split && layout.thirdWidth > 0);
</script>

<div class="deck" class:split class:three class:stack={split && layout.stack}
  style:--list={`${layout.gridWidth}fr`} style:--detail={`${layout.detailWidth}fr`} style:--third={`${layout.thirdWidth}fr`}>
  <!-- Changing the scrolling parent also changes which element a virtual grid observes. -->
  <div class="list">{#key split}{@render children()}{/key}</div>
  {#if split}
    <div class="detail">{@render detail()}</div>
    {#if three}<div class="third">{@render third()}</div>{/if}
  {/if}
</div>

<style>
  .split {
    display: grid;
    grid-template-columns: minmax(0, var(--list)) minmax(0, var(--detail));
    gap: var(--s3);
    height: calc(100dvh - 2 * var(--s4) - var(--safe-b));
    grid-template-rows: minmax(0, 1fr);
  }
  .three {
    grid-template-columns: minmax(0, var(--list)) minmax(0, var(--detail)) minmax(0, var(--third));
  }
  .stack {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: repeat(2, minmax(0, 1fr));
  }
  .stack.three { grid-template-columns: minmax(0, var(--list)) minmax(0, var(--detail)); }
  .stack.three .list { grid-row: span 2; }
  .split > div { overflow: auto; min-height: 0; min-width: 0; }
  .detail, .third { border-inline-start: 1px solid var(--line); padding-inline-start: var(--s2); }
  .stack .third, .stack:not(.three) .detail { border: 0; border-top: 1px solid var(--line); padding: var(--s2) 0 0; }
</style>
