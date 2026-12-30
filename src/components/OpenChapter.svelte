<script lang="ts">
  import { chapterWebUrl, openChapterSite } from "../lib/external";
  import { library } from "../state/library.svelte";

  let { id }: {id: string} = $props();
  const url = $derived(chapterWebUrl(id, library.sources));
  let failed = $state<string | null>(null);
</script>

{#if url}
  <button class="btn ghost" onclick={() => {
    const target = url;
    if (target) void openChapterSite(target).catch(() => { failed = target; });
  }}>Open chapter in browser</button>
  {#if failed === url}
    <p role="alert">Couldn’t open the browser. Copy this address <code>{url}</code></p>
  {/if}
{/if}

<style>
  code { overflow-wrap: anywhere; user-select: text; }
</style>
