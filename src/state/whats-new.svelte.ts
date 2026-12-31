/**
 * The one What's New sheet, opened automatically once per version or on demand from Settings.
 */
import { appVersion } from "../lib/app-info";
import { settings } from "./settings.svelte";

class WhatsNewState {
  open = $state(false);

  show(): void {
    this.open = true;
  }

  /** Close the sheet and remember this version so the automatic sheet does not reopen. */
  dismiss(): void {
    this.open = false;
    settings.set("whatsNewSeen", appVersion());
  }
}

export const whatsNew = new WhatsNewState();
