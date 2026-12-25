<script lang="ts">
  /**
   * A character's icon tile, or what stands in for it.
   *
   * The character database keeps the icon as bytes on the record, so the same character on another
   * title draws the same picture with no download; a remote URL still goes through the same image
   * cache as covers. Until a picture arrives — and for a character who has none, or whose picture
   * will not load — the tile shows its initials, so the row never has a hole in it.
   */
  import { iconSource, reacquireIcon } from "../lib/characters/icon";

  interface Props {
    icon?: string | Blob;
    initials: string;
  }
  let { icon, initials }: Props = $props();

  let src = $state<string | undefined>(undefined);
  let generation = 0;
  let retried = false;

  $effect(() => {
    const wanted = icon;
    const mine = ++generation;
    retried = false;
    src = undefined;
    if (wanted === undefined) return;
    if (typeof wanted !== "string") {
      // Bytes the record already holds: an object URL and no network.
      const url = URL.createObjectURL(wanted);
      src = url;
      return () => URL.revokeObjectURL(url);
    }
    if (wanted.trim() === "") return;
    void iconSource(wanted)
      .then((resolved) => {
        if (mine === generation && resolved !== undefined) src = resolved;
      })
      .catch(() => {
        /* the initials stay */
      });
  });

  /** A picture that refused one URL gets one more attempt from the cache, then the initials stay. */
  function failed(): void {
    if (retried || typeof icon !== "string") {
      src = undefined;
      return;
    }
    retried = true;
    void reacquireIcon(icon)
      .then((next) => {
        src = next;
      })
      .catch(() => {
        src = undefined;
      });
  }
</script>

<span class="icon">
  {#if src !== undefined}
    <img {src} alt="" loading="lazy" decoding="async" onerror={failed} />
  {:else}
    <span class="glyph" aria-hidden="true">{initials}</span>
  {/if}
</span>

<style>
  .icon {
    flex: none;
    width: 44px;
    height: 44px;
    border-radius: var(--r1);
    overflow: hidden;
    display: grid;
    place-items: center;
    background: var(--surface);
    border: 1px solid var(--line);
  }

  .icon img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }

  .glyph {
    font-size: var(--t-sm);
    font-weight: 700;
    letter-spacing: 0.06em;
    color: var(--text-2);
    line-height: 1;
  }
</style>
