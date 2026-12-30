<script lang="ts">
  import Reader from "../views/Reader.svelte";
  import { readerPane } from "../state/reader-pane.svelte";
</script>

{#if readerPane.open}
  <Reader pane seriesId={readerPane.open.seriesId} chapterId={readerPane.open.chapterId}
    onclose={() => readerPane.close()} onnavigate={(id) => readerPane.replace(id)} />
{:else}
  <p class="hint">Pick a chapter to read here.</p>
{/if}
