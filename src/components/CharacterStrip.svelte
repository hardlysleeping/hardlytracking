<script lang="ts">
  /**
   * Characters, as a compact side-scrolling row on the series page.
   *
   * One small tile per character: the icon on the left, then the hero's name small, the person
   * behind the mask as the headline, and where they come from under it. The row scrolls sideways
   * and never wraps, so twenty characters cost one line of the page. Every state the title can be
   * in has its own words — nothing looked up yet, looking, an answer with nobody in it, or a
   * failure — because an empty strip that says nothing reads as a broken strip.
   */
  import CharacterIcon from "./CharacterIcon.svelte";
  import { stripState, type CharacterEntry } from "../lib/characters/strip";

  interface Props {
    /** The records stored for this title. */
    characters?: readonly CharacterEntry[] | null;
    loading?: boolean;
    error?: string | null;
    /** True once this title has been looked up and answered — that is what makes "none" an answer. */
    searched?: boolean;
    /** Runs the AI research for this title. The button is only drawn when a caller passes it. */
    onresearch?: () => void;
    /** A research request is in flight: the button is disabled and says so. */
    researching?: boolean;
  }
  let { characters = [], loading = false, error = null, searched = false, onresearch, researching = false }: Props = $props();

  const state = $derived(stripState({ characters, loading, error, searched }));
  /** A failure can arrive while an earlier answer is still on screen: say so under the row, never instead of it. */
  const stale = $derived(state.kind === "ready" && (error ?? "").trim() !== "" ? (error ?? "").trim() : "");
</script>

<section class="characters" aria-label="Characters" data-character-strip data-state={state.kind}>
  <header>
    <h2>Characters</h2>
    {#if state.kind === "ready"}<span class="count">{state.cards.length}</span>{/if}
    {#if onresearch}
      <button class="act btn ghost small" disabled={researching} onclick={onresearch}>
        {researching ? "Researching…" : state.kind === "ready" ? "Refresh characters" : "Research characters"}
      </button>
    {/if}
  </header>

  {#if state.kind === "loading"}
    <p class="line" role="status">Looking up characters…</p>
  {:else if state.kind === "error"}
    <p class="line bad" role="alert">{state.message}</p>
  {:else if state.kind === "none"}
    <p class="line">No characters were found for this title.</p>
  {:else if state.kind === "empty"}
    <p class="line">No characters for this title yet.</p>
  {:else}
    <ul class="strip" aria-label="Characters in this title">
      {#each state.cards as card (card.key)}
        <li class="card" data-character={card.key}>
          <CharacterIcon icon={card.icon} initials={card.initials} />
          <span class="text">
            {#if card.eyebrow !== ""}<span class="hero">{card.eyebrow}</span>{/if}
            <span class="name">{card.name}</span>
            {#if card.where !== ""}<span class="where">{card.where}</span>{/if}
          </span>
        </li>
      {/each}
    </ul>
    {#if stale !== ""}<p class="line bad" role="status">{stale}</p>{/if}
  {/if}
</section>

<style>
  .characters {
    margin: 0 0 var(--s3);
    padding: var(--s3) var(--s4);
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: var(--r3);
    min-width: 0;
  }

  header {
    display: flex;
    align-items: baseline;
    gap: var(--s2);
    margin-bottom: var(--s2);
  }

  h2 {
    margin: 0;
    font-size: var(--t-xs);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: var(--text-3);
  }

  .count {
    font-size: var(--t-xs);
    color: var(--text-3);
  }

  .act {
    margin-left: auto;
    flex: 0 0 auto;
  }

  .line {
    margin: 0;
    font-size: var(--t-sm);
    color: var(--text-2);
    line-height: 1.5;
  }

  .line.bad {
    color: var(--danger);
  }

  .strip {
    list-style: none;
    margin: 0;
    padding: 0 0 var(--s1);
    display: flex;
    gap: var(--s2);
    overflow-x: auto;
    overflow-y: hidden;
    overscroll-behavior-x: contain;
    -webkit-overflow-scrolling: touch;
    scroll-snap-type: x proximity;
    scrollbar-width: thin;
    scrollbar-color: var(--base-line-strong) transparent;
  }

  .card {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: var(--s2);
    min-width: 0;
    max-width: 232px;
    padding: var(--s2);
    background: var(--surface-2);
    border: 1px solid var(--line);
    border-radius: var(--r2);
    scroll-snap-align: start;
  }

  .text {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }

  .hero {
    font-size: var(--t-xs);
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-3);
    line-height: 1.3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .name {
    font-size: var(--t-md);
    font-weight: 600;
    color: var(--text-1);
    line-height: 1.25;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .where {
    font-size: var(--t-xs);
    color: var(--text-3);
    line-height: 1.3;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
