<script lang="ts">
  /**
   * What changed in this app version, shown once after an update or from Settings.
   *
   * The rows arrive one after another; with reduced motion they fade in together. The sheet is the
   * existing overlay primitive so phone/desktop placement, focus, Escape and backdrop behave like
   * every other sheet in the app.
   */
  import { appVersion } from "../lib/app-info";
  import { whatsNewFor, type WhatsNewIcon } from "../lib/whats-new";
  import Sheet from "./Sheet.svelte";

  interface Props {
    open: boolean;
    onclose: () => void;
  }
  let { open, onclose }: Props = $props();

  const features = $derived(whatsNewFor(appVersion()));

  const ICONS: Record<WhatsNewIcon, string> = {
    panes: "M4 5h16v14H4zM12 5v14",
    alphabet: "M5 18 9 6l4 12M6.5 14h5M16 17V8m0 0 3 3m-3-3-3 3",
    backup: "M20 11a8 8 0 0 0-14.5-4.5L4 8m0-4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16m0 4v-4h-4",
    offline: "M12 4v11m0 0 4-4m-4 4-4-4M5 20h14",
  };

  let appeared = $state(false);
  $effect(() => {
    if (!open) {
      appeared = false;
      return;
    }
    appeared = false;
    const frame = requestAnimationFrame(() => {
      appeared = true;
    });
    return () => cancelAnimationFrame(frame);
  });
</script>

<Sheet {open} title="What’s New" {onclose}>
  <div class="intro">
    <p class="version">HardlyTracking {appVersion()}</p>
    <p class="lede">A few things that changed in this update.</p>
  </div>

  <div class="features" class:shown={appeared}>
    {#each features as feature, index (`${feature.title}:${index}`)}
      <div class="feature" style={`--delay:${Math.min(index * 0.12, 0.6)}s`}>
        <span class="symbol tone-{feature.tone}" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d={ICONS[feature.icon]} /></svg>
        </span>
        <div class="words">
          <h3>{feature.title}</h3>
          <p>{feature.text}</p>
        </div>
      </div>
    {/each}
  </div>

  {#snippet footer()}
    <button class="btn primary continue" onclick={onclose}>Continue</button>
  {/snippet}
</Sheet>

<style>
  .intro {
    display: grid;
    gap: 2px;
  }

  .version {
    margin: 0;
    font-size: var(--t-xl);
    font-weight: 700;
    line-height: 1.2;
  }

  .lede {
    margin: 0;
    color: var(--text-2);
    font-size: var(--t-sm);
  }

  .features {
    display: grid;
    gap: 20px;
    padding: var(--s2) 0;
  }

  .feature {
    display: grid;
    grid-template-columns: 40px minmax(0, 1fr);
    gap: var(--s3);
    align-items: start;
    opacity: 0;
  }

  .features.shown .feature {
    animation: feature-in 500ms cubic-bezier(0.22, 1, 0.36, 1) both;
    animation-delay: var(--delay);
  }

  .symbol {
    display: grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: var(--r2);
    background: color-mix(in srgb, currentColor 12%, transparent);
  }

  .symbol svg {
    width: 22px;
    height: 22px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .tone-accent { color: var(--accent); }
  .tone-success { color: var(--success); }
  .tone-warning { color: var(--warning); }
  .tone-pinned { color: var(--tone-pinned-text, var(--tone-pinned)); }

  .words h3 {
    margin: 0 0 2px;
    font-size: var(--t-md);
    font-weight: 600;
    line-height: 1.3;
  }

  .words p {
    margin: 0;
    color: var(--text-2);
    font-size: var(--t-sm);
    line-height: 1.45;
  }

  .continue {
    width: 100%;
    min-height: 44px;
    font-size: var(--t-md);
  }

  @keyframes feature-in {
    from { opacity: 0; transform: translateY(18px); }
    to { opacity: 1; transform: translateY(0); }
  }

  @keyframes feature-fade {
    from { opacity: 0; }
    to { opacity: 1; }
  }

  @media (prefers-reduced-motion: reduce) {
    .features.shown .feature {
      animation: feature-fade 250ms ease-out both;
      animation-delay: 0s;
      transform: none;
    }
  }
</style>
