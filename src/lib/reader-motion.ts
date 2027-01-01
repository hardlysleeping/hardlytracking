/**
 * Reader motion: the optional page-turn flip and the hold-to-flip acceleration curve.
 *
 * Pure calculations live here so the Reader only owns DOM state and the gesture wiring.
 */

/** How long a finger rests on an edge before it starts flipping through pages. */
export const HOLD_FLIP_DELAY_MS = 250;
/** The first page of a hold arrives slowly; the pace eases up from here. */
export const HOLD_FLIP_START_PAGES_PER_SECOND = 0.5;
/** The cap after the ramp, so a long hold keeps moving without becoming a blur. */
export const HOLD_FLIP_MAX_PAGES_PER_SECOND = 6;
/** How long the ease-in ramp takes to reach the cap. */
export const HOLD_FLIP_RAMP_MS = 2400;

/** Pages per second for a hold that has lasted `elapsedMs`. Zero before the delay. */
export function holdFlipSpeed(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs) || elapsedMs < HOLD_FLIP_DELAY_MS) return 0;
  const ramp = Math.min(1, (elapsedMs - HOLD_FLIP_DELAY_MS) / HOLD_FLIP_RAMP_MS);
  return HOLD_FLIP_START_PAGES_PER_SECOND
    + (HOLD_FLIP_MAX_PAGES_PER_SECOND - HOLD_FLIP_START_PAGES_PER_SECOND) * ramp * ramp;
}

/** The optional flip works in Vertical and in the Two pages spread only. */
export function pageTurnEnabled(
  mode: string,
  duo: boolean,
  enabled: boolean,
  reducedMotion: boolean,
): boolean {
  return enabled && !reducedMotion && (mode === "vertical" || duo);
}

export interface PageTurnRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PageTurnPiece {
  src: string;
  rect: PageTurnRect;
}

/**
 * What the CSS 3D leaf shows for one page change.
 *
 * Single pages flip the old page away over the next one. A spread flips the current right page
 * around the gutter (its back face is the next left page) and reveals the next right page under it.
 */
export interface PageTurn {
  kind: "single" | "duo";
  direction: "forward" | "backward";
  /** Pages that stay still underneath the moving leaf. */
  under: PageTurnPiece[];
  /** The front face; its rectangle is where the leaf is hinged and sized. */
  front: PageTurnPiece;
  /** The back face, for a spread leaf (and optional on a single page). */
  back?: PageTurnPiece;
}
