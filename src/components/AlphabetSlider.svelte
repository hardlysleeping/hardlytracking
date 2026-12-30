<script lang="ts">
  import { alphabetIndex } from "../lib/library/alphabet";

  let { rows, descending, onjump }: {
    rows: readonly { title: string }[];
    descending: boolean;
    onjump: (index: number) => void;
  } = $props();

  const letters = $derived(alphabetIndex(rows, descending));
  const stops = $derived(letters.flatMap(({ index, letter }, slot) =>
    index === undefined ? [] : [{ index, letter, slot }]));
  let active = $state(0);
  let dragging = $state(false);
  const current = $derived(stops[active] ?? stops[0]);
  let height = $state(0);

  function jump(stop: number) {
    active = Math.max(0, Math.min(stops.length - 1, stop));
    onjump(stops[active].index);
  }

  function point(event: PointerEvent) {
    const slider = event.currentTarget as HTMLElement;
    if (!slider.hasPointerCapture(event.pointerId)) return;
    const box = slider.getBoundingClientRect();
    const slot = (event.clientY - box.top) / box.height * letters.length - 0.5;
    const closest = stops.reduce((best, stop, i) =>
      Math.abs(stop.slot - slot) < Math.abs(stops[best].slot - slot) ? i : best, 0);
    if (!dragging || closest !== active) jump(closest);
    dragging = true;
  }

  function key(event: KeyboardEvent) {
    const position = stops.indexOf(current);
    switch (event.key) {
      case "ArrowUp": case "ArrowLeft": jump(position - 1); break;
      case "ArrowDown": case "ArrowRight": jump(position + 1); break;
      case "Home": jump(0); break;
      case "End": jump(stops.length - 1); break;
      default: return;
    }
    event.preventDefault();
  }
</script>

{#if current}
  <div
    class="alphabet"
    bind:clientHeight={height}
    role="slider"
    aria-label="Jump to title initial"
    aria-orientation="vertical"
    aria-valuemin="1"
    aria-valuemax={stops.length}
    aria-valuenow={stops.indexOf(current) + 1}
    aria-valuetext={current.letter}
    tabindex="0"
    onkeydown={key}
    onpointerdown={(event) => {
      if (!event.isPrimary || event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      point(event);
    }}
    onpointermove={point}
    onlostpointercapture={() => dragging = false}
  >
    {#each letters as { letter, index }, i (letter)}
      <span
        aria-hidden="true"
        class:missing={index === undefined}
        class:active={current.letter === letter}
      >
        {#if i % Math.max(1, Math.ceil(letters.length * 12 / height)) === 0 || i === letters.length - 1}
          {letter}
        {/if}
      </span>
    {/each}
    {#if dragging}
      <strong aria-hidden="true" style:top={`${(current.slot + 0.5) * 100 / letters.length}%`}>{current.letter}</strong>
    {/if}
  </div>
{/if}

<style>
  .alphabet {
    position: sticky;
    top: var(--index-top);
    height: clamp(72px, calc(var(--index-space) - var(--index-top) - var(--s3)), 460px);
    width: 26px;
    display: grid;
    grid-auto-rows: 1fr;
    align-self: start;
    touch-action: none;
    user-select: none;
    cursor: pointer;
    font-size: 11px;
    line-height: 1;
    font-weight: 600;
    color: var(--text-2);
  }
  span { display: grid; place-items: center; min-height: 0; }
  .missing { opacity: .4; }
  .alphabet:is(:focus-visible, :active) .active { color: var(--accent); }
  strong {
    position: absolute;
    right: calc(100% + var(--s2));
    transform: translateY(-50%);
    background: var(--accent);
    color: var(--bg);
    padding: var(--s2);
    border-radius: var(--r2);
    font-size: var(--t-xl);
    pointer-events: none;
  }
</style>
