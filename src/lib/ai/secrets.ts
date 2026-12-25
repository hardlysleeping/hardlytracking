/**
 * Where the reader's own AI provider key is kept — and nowhere it could travel.
 *
 * One seam, two answers, and the seam never pretends:
 *
 * - **native** — the phone shells register a Capacitor plugin `SecretStore`. Android encrypts the
 *   value with an AES key the Android Keystore holds (`SecretStorePlugin.java`), and iOS keeps it
 *   in the Keychain, this-device-only, through `SecretStorePlugin.swift`.
 * - **device** — a browser tab (and the desktop app's webview) has no OS store to ask, so the key
 *   stays in that origin's `localStorage`. It is unencrypted there, and `aiPlacement()` says so:
 *   the Settings panel prints which of the two answered rather than implying a keychain the page
 *   does not have.
 *
 * A key is never written to the library database, so it is not in an export, not in a HardlySync
 * document, not in a backup, and not in a notice. Every function here takes injectable deps so the
 * rules can be proven in a test without a shell or a browser.
 */
import { isNativeShell, nativePlatform, nativePlugin } from "../webview/native-bridge";

/** The two Capacitor methods plus remove — what the shell's `SecretStore` plugin answers. */
export interface SecretStoreBridge {
  /** `{ value }` with the text, or `{}` when nothing is saved under `key`. */
  get(options: { key: string }): Promise<{ value?: string | null } | null | undefined>;
  set(options: { key: string; value: string }): Promise<unknown>;
  remove(options: { key: string }): Promise<unknown>;
}

/** Injected for tests; production passes nothing and the page is asked. */
export interface SecretDeps {
  /** `null` = explicitly no native bridge; omitted = ask the page whether it is a shell. */
  bridge?: SecretStoreBridge | null;
  platform?: string;
  /** `null` = explicitly no page storage; omitted = use `localStorage`. */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

/** The prefix the device branch uses, so a key is never mistaken for a setting. */
export const SECRET_PREFIX = "hardlytracking.ai.secret.";

/** The read-only name `aiPlacement()` asks the native bridge for; nothing ever stores under it. */
const PROBE_NAME = ".where";

interface Resolved {
  bridge: SecretStoreBridge | null;
  platform: string;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

function pageStorage(): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // Storage blocked by the browser (private mode with everything denied): no store, honestly.
    return null;
  }
}

function shellBridge(): SecretStoreBridge | null {
  try {
    if (!isNativeShell()) return null;
    return nativePlugin<SecretStoreBridge>("SecretStore");
  } catch {
    return null;
  }
}

function resolve(deps: SecretDeps | undefined): Resolved {
  const injected = deps === undefined ? {} : deps;
  const bridge = "bridge" in injected ? (injected.bridge ?? null) : shellBridge();
  const platform = injected.platform ?? nativePlatform();
  const storage = "storage" in injected ? (injected.storage ?? null) : pageStorage();
  return { bridge, platform, storage };
}

/**
 * The secret under `name`, or null when there is none.
 *
 * A native bridge that refuses (a shell built before the plugin existed, a plugin that answered
 * "not implemented") falls through to the device store: a reader who saved a key in the browser
 * build keeps it after installing the app, instead of seeing it silently vanish.
 */
export async function secretGet(name: string, deps?: SecretDeps): Promise<string | null> {
  const { bridge, storage } = resolve(deps);
  if (bridge !== null) {
    try {
      const answer = await bridge.get({ key: name });
      const value = answer?.value;
      if (typeof value === "string" && value !== "") return value;
    } catch {
      /* no plugin in this build — the device store below is the honest answer */
    }
  }
  if (storage === null) return null;
  try {
    const raw = storage.getItem(SECRET_PREFIX + name);
    return raw === null || raw === "" ? null : raw;
  } catch {
    return null;
  }
}

/** Writes a secret through the best store this build has. False when there was nowhere to write. */
export async function secretSet(name: string, value: string, deps?: SecretDeps): Promise<boolean> {
  const { bridge, storage } = resolve(deps);
  if (bridge !== null) {
    let saved = false;
    try {
      await bridge.set({ key: name, value });
      saved = true;
    } catch {
      saved = false;
    }
    if (saved) {
      // The key moved to the OS store; a copy left in page storage would be a second, weaker one.
      if (storage !== null) {
        try {
          storage.removeItem(SECRET_PREFIX + name);
        } catch {
          /* nothing was there */
        }
      }
      return true;
    }
  }
  if (storage === null) return false;
  try {
    storage.setItem(SECRET_PREFIX + name, value);
    return true;
  } catch {
    return false;
  }
}

/** Removes a secret from every store it could be in. Absence is not an error. */
export async function secretRemove(name: string, deps?: SecretDeps): Promise<void> {
  const { bridge, storage } = resolve(deps);
  if (bridge !== null) {
    try {
      await bridge.remove({ key: name });
    } catch {
      /* not in this build */
    }
  }
  if (storage === null) return;
  try {
    storage.removeItem(SECRET_PREFIX + name);
  } catch {
    /* nothing was there */
  }
}

/** Which store the key will actually land in. */
export type AiStore = "keychain" | "keystore" | "secure" | "device" | "none";

export interface AiPlacement {
  /** True only when an OS store answered — a keychain or a keystore, not page storage. */
  secure: boolean;
  store: AiStore;
  /** The short name for a label: "iOS Keychain", "browser local storage", … */
  label: string;
  /** The honest sentence the Settings panel prints: where it goes, and what that is worth. */
  note: string;
}

const NEVER_TRAVELS =
  "It is never written to your library, and never included in an export, backup or HardlySync.";

/**
 * Ask — without writing anything — where a key saved now would live.
 *
 * The native bridge is probed with a read of a name nothing stores: a build whose plugin is
 * present answers, and a build without it rejects, which is exactly the question "is the OS store
 * really there?". Only when the bridge is absent or refuses does the page's own storage count, and
 * then the placement says `secure: false`.
 */
export async function aiPlacement(deps?: SecretDeps): Promise<AiPlacement> {
  const { bridge, platform, storage } = resolve(deps);
  if (bridge !== null) {
    try {
      await bridge.get({ key: PROBE_NAME });
      if (platform === "ios") {
        return {
          secure: true,
          store: "keychain",
          label: "iOS Keychain",
          note: `The key is kept in the iOS Keychain on this device only — not synced to iCloud and not backed up. ${NEVER_TRAVELS}`,
        };
      }
      if (platform === "android") {
        return {
          secure: true,
          store: "keystore",
          label: "Android Keystore",
          note: `The key is encrypted with a key the Android Keystore holds and kept in this app's private data. ${NEVER_TRAVELS}`,
        };
      }
      return {
        secure: true,
        store: "secure",
        label: "device secure storage",
        note: `The key is kept in this device's own secure storage. ${NEVER_TRAVELS}`,
      };
    } catch {
      /* the plugin is not in this build — say so below */
    }
  }
  if (storage === null) {
    return {
      secure: false,
      store: "none",
      label: "no storage",
      note: "This build has nowhere to keep a key, so it cannot be saved here.",
    };
  }
  return {
    secure: false,
    store: "device",
    label: "browser local storage",
    note: `This build has no keychain to use, so the key is saved unencrypted in this app's local storage on this device (the browser profile, or the desktop app's own data). Anyone who can use this device or open that storage can read it. ${NEVER_TRAVELS} On a shared device, Forget it when you are done.`,
  };
}
