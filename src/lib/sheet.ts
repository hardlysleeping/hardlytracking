/**
 * Bookkeeping shared by every modal Sheet.
 *
 * A Sheet is an overlay, not a route: the screen behind it stays mounted and its shortcuts still
 * listen on the window. These helpers let the open sheet claim Escape before those bubble listeners
 * run, tell page-level shortcuts (the reader's) to stand down while it is open, and hand focus back
 * to the control that opened it.
 */

let openSheets = 0;

/** True while any Sheet dialog is open. */
export function sheetOpen(): boolean {
  return openSheets > 0;
}

/** Mark one Sheet open; call the returned release when it closes or unmounts. */
export function markSheetOpen(): () => void {
  openSheets += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    openSheets = Math.max(0, openSheets - 1);
  };
}

/**
 * Claim Escape in the capture phase, before bubble listeners on window (the reader's shortcuts)
 * see the same key. Stopping propagation also keeps that Escape from leaving the reader behind it.
 */
export function closeSheetOnEscape(
  target: Pick<Window, "addEventListener" | "removeEventListener">,
  close: () => void,
): () => void {
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  target.addEventListener("keydown", onKey, true);
  return () => target.removeEventListener("keydown", onKey, true);
}

/** Remember the focused control now and restore it when the sheet closes, if it is still mounted. */
export function rememberFocus(doc: Pick<Document, "activeElement">): () => void {
  const previous = doc.activeElement as HTMLElement | null;
  return () => {
    if (previous !== null && previous.isConnected && typeof previous.focus === "function") {
      previous.focus();
    }
  };
}
