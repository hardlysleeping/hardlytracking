<script lang="ts">
  /**
   * A switch whose paired symbols cross-morph when the setting flips.
   *
   * It is a button with `role="switch"` so a screen reader gets the same state and the 44 px seat
   * matches the other rows. Turning off "Animate toggle symbols" renders the original checkbox.
   */
  import { settings } from "../state/settings.svelte";
  import { TOGGLE_SYMBOLS, type ToggleSymbol } from "../lib/toggle-symbols";

  interface Props {
    symbol: ToggleSymbol;
    checked: boolean;
    /** The visible row label, also what assistive tech reads for the switch. */
    label: string;
    onchange: (checked: boolean) => void;
    disabled?: boolean;
  }
  let { symbol, checked, label, onchange, disabled = false }: Props = $props();

  const paths = $derived(TOGGLE_SYMBOLS[symbol]);
</script>

{#if settings.animateToggleSymbols}
  <button
    type="button"
    class="morph"
    class:on={checked}
    role="switch"
    aria-checked={checked}
    aria-label={label}
    title={label}
    {disabled}
    onclick={() => onchange(!checked)}
  >
    <span class="glyph" aria-hidden="true">
      <svg class="off" viewBox="0 0 24 24"><path d={paths.off} /></svg>
      <svg class="on" viewBox="0 0 24 24"><path d={paths.on} /></svg>
    </span>
  </button>
{:else}
  <input
    class="native"
    type="checkbox"
    checked={checked}
    aria-label={label}
    {disabled}
    onchange={(event) => onchange(event.currentTarget.checked)}
  />
{/if}

<style>
  .morph {
    all: unset;
    box-sizing: border-box;
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    flex: none;
    border-radius: var(--r2);
    color: var(--text-3);
    cursor: pointer;
    transition:
      color 320ms cubic-bezier(0.22, 1, 0.36, 1),
      background 160ms ease;
  }

  .morph:hover {
    color: var(--text-1);
    background: var(--surface-2);
  }

  .morph:active {
    transform: scale(0.94);
  }

  .morph:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .morph.on {
    color: var(--accent-text, var(--accent));
  }

  .morph:disabled {
    opacity: 0.35;
    cursor: default;
  }

  .glyph {
    position: relative;
    width: 24px;
    height: 24px;
    display: block;
  }

  .glyph svg {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    transform-origin: center;
    transition:
      opacity 260ms cubic-bezier(0.22, 1, 0.36, 1),
      transform 400ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  .glyph .on {
    opacity: 0;
    transform: scale(0.72) rotate(-12deg);
  }

  .morph.on .glyph .on {
    opacity: 1;
    transform: scale(1) rotate(0);
  }

  .morph.on .glyph .off {
    opacity: 0;
    transform: scale(0.72) rotate(12deg);
  }

  .native {
    width: 20px;
    height: 20px;
    flex: none;
    margin: 0;
    accent-color: var(--accent);
  }

  @media (prefers-reduced-motion: reduce) {
    .glyph svg {
      transition: opacity 180ms ease !important;
      transform: none !important;
    }
    .morph .glyph .on {
      transform: none !important;
    }
    .morph.on .glyph .off {
      transform: none !important;
    }
  }
</style>
