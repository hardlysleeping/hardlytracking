<script lang="ts">
  /**
   * The CSS 3D leaf for the optional magazine page turn.
   *
   * The leaf is a single element with front and back faces; the browser interpolates only its
   * transform. Underlying page images are positioned from the rectangles captured by the reader so
   * the handoff back to the real scrolling surface has no jump.
   */
  import type { PageTurn, PageTurnRect } from "../lib/reader-motion";

  interface Props {
    turn: PageTurn | null;
    active: boolean;
    ondone: () => void;
  }
  let { turn, active, ondone }: Props = $props();

  function box(rect: PageTurnRect): string {
    return `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`;
  }

  function finished(event: TransitionEvent): void {
    if (event.target === event.currentTarget) ondone();
  }
</script>

{#if turn}
  <div class="page-turn" aria-hidden="true">
    {#each turn.under as piece, index (index)}
      <img class="turn-under" src={piece.src} alt="" draggable="false" style={box(piece.rect)} />
    {/each}
    <div
      class="turn-leaf {turn.kind} {turn.direction}"
      class:active
      style={box(turn.front.rect)}
      ontransitionend={finished}
    >
      <div class="turn-face front">
        <img src={turn.front.src} alt="" draggable="false" />
      </div>
      {#if turn.back}
        <div class="turn-face back">
          <img src={turn.back.src} alt="" draggable="false" />
        </div>
      {/if}
    </div>
  </div>
{/if}

<style>
  .page-turn {
    position: absolute;
    top: var(--safe-t);
    bottom: 0;
    left: var(--safe-l);
    right: var(--safe-r);
    z-index: 5;
    overflow: hidden;
    pointer-events: none;
    background: #07070a;
    perspective: 1200px;
    perspective-origin: 50% 50%;
  }

  .turn-under {
    position: absolute;
    display: block;
    max-width: none;
    object-fit: fill;
    user-select: none;
    -webkit-user-select: none;
    -webkit-user-drag: none;
  }

  .turn-leaf {
    position: absolute;
    transform-style: preserve-3d;
    transition: transform 900ms cubic-bezier(0.645, 0.045, 0.355, 1);
    will-change: transform;
  }

  .turn-leaf.single.forward {
    transform-origin: left center;
    transform: rotateY(0deg);
  }
  .turn-leaf.single.forward.active {
    transform: rotateY(-180deg);
  }
  .turn-leaf.single.backward {
    transform-origin: right center;
    transform: rotateY(0deg);
  }
  .turn-leaf.single.backward.active {
    transform: rotateY(180deg);
  }

  .turn-leaf.duo.forward {
    transform-origin: left center;
    transform: rotateY(0deg);
  }
  .turn-leaf.duo.forward.active {
    transform: rotateY(-180deg);
  }
  .turn-leaf.duo.backward {
    transform-origin: left center;
    transform: rotateY(-180deg);
  }
  .turn-leaf.duo.backward.active {
    transform: rotateY(0deg);
  }

  .turn-face {
    position: absolute;
    inset: 0;
    overflow: hidden;
    background: #0b0b0f;
    backface-visibility: hidden;
    -webkit-backface-visibility: hidden;
  }

  .turn-face.back {
    transform: rotateY(180deg);
  }

  .turn-face img {
    display: block;
    width: 100%;
    height: 100%;
    max-width: none;
    object-fit: fill;
    user-select: none;
    -webkit-user-select: none;
    -webkit-user-drag: none;
  }

  .turn-face::after {
    content: "";
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: linear-gradient(
      90deg,
      rgb(0 0 0 / 28%) 0%,
      rgb(0 0 0 / 0%) 12%,
      rgb(255 255 255 / 4%) 55%,
      rgb(0 0 0 / 22%) 100%
    );
    opacity: 0.55;
  }

  @media (prefers-reduced-motion: reduce) {
    .turn-leaf {
      transition-duration: 1ms;
    }
  }
</style>
