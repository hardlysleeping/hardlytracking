// Where the provider key lives: a fake native bridge for the phone shells and a fake storage for
// the browser/devices. Every value here is synthetic — no real key is saved or read.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SECRET_PREFIX,
  aiPlacement,
  secretGet,
  secretRemove,
  secretSet,
} from "../../src/lib/ai/secrets.ts";

const KEY = "sk-synthetic-0000000000";

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
  };
}

function fakeBridge() {
  const store = new Map();
  return {
    store,
    async get({ key }) {
      return store.has(key) ? { value: store.get(key) } : {};
    },
    async set({ key, value }) {
      store.set(key, value);
      return {};
    },
    async remove({ key }) {
      store.delete(key);
      return {};
    },
  };
}

/** A Capacitor proxy for a plugin this build does not implement: every call rejects. */
function absentBridge() {
  const refuse = async () => {
    throw new Error("SecretStore is not implemented on this platform");
  };
  return { get: refuse, set: refuse, remove: refuse };
}

test("the device store keeps a key under its own prefix, and removes it cleanly", async () => {
  const storage = memoryStorage();
  const deps = { bridge: null, storage };

  assert.equal(await secretGet("openai", deps), null);
  assert.equal(await secretSet("openai", KEY, deps), true);
  assert.equal(storage.map.get(`${SECRET_PREFIX}openai`), KEY, "never stored under a bare or settings key");
  assert.equal(storage.map.has(`settings.aiKey`), false);
  assert.equal(await secretGet("openai", deps), KEY);
  assert.equal(await secretGet("anthropic", deps), null, "one key per provider");

  await secretRemove("openai", deps);
  assert.equal(await secretGet("openai", deps), null);
  assert.equal(storage.map.size, 0);
});

test("a full or blocked storage refuses the write instead of claiming success", async () => {
  const failing = {
    getItem: () => null,
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: () => {},
  };
  assert.equal(await secretSet("openai", KEY, { bridge: null, storage: failing }), false);
  assert.equal(await secretGet("openai", { bridge: null, storage: failing }), null);
  await secretRemove("openai", { bridge: null, storage: failing });

  const none = { bridge: null, storage: null };
  assert.equal(await secretSet("openai", KEY, none), false);
  assert.equal(await secretGet("openai", none), null);
  const placement = await aiPlacement(none);
  assert.equal(placement.store, "none");
  assert.equal(placement.secure, false);
  assert.match(placement.note, /nowhere to keep a key/);
});

test("a working native bridge wins on iOS, and the named store is the Keychain", async () => {
  const bridge = fakeBridge();
  const storage = memoryStorage();
  const deps = { bridge, storage, platform: "ios" };

  assert.equal(await secretSet("openai", KEY, deps), true);
  assert.equal(bridge.store.get("openai"), KEY);
  assert.equal(storage.map.size, 0, "no weaker copy is left in page storage");
  assert.equal(await secretGet("openai", deps), KEY);

  const placement = await aiPlacement(deps);
  assert.equal(placement.secure, true);
  assert.equal(placement.store, "keychain");
  assert.equal(placement.label, "iOS Keychain");
  assert.match(placement.note, /iOS Keychain/);
  assert.match(placement.note, /not synced to iCloud/);
  assert.match(placement.note, /never written to your library/);
  assert.equal(placement.note.includes(KEY), false);

  await secretRemove("openai", deps);
  assert.equal(bridge.store.has("openai"), false);
  assert.equal(await secretGet("openai", deps), null);
});

test("on Android the native bridge is described as the Android Keystore", async () => {
  const bridge = fakeBridge();
  const deps = { bridge, storage: memoryStorage(), platform: "android" };
  const placement = await aiPlacement(deps);
  assert.equal(placement.secure, true);
  assert.equal(placement.store, "keystore");
  assert.equal(placement.label, "Android Keystore");
  assert.match(placement.note, /Android Keystore/);
});

test("a shell built before the plugin existed falls through to the device store", async () => {
  const storage = memoryStorage();
  const deps = { bridge: absentBridge(), storage, platform: "ios" };

  assert.equal(await secretSet("openai", KEY, deps), true);
  assert.equal(storage.map.get(`${SECRET_PREFIX}openai`), KEY, "the key still saves, by the honest route");
  assert.equal(await secretGet("openai", deps), KEY);

  const placement = await aiPlacement(deps);
  assert.equal(placement.secure, false, "no keychain answered, so none is claimed");
  assert.equal(placement.store, "device");
  assert.match(placement.note, /unencrypted/);
  assert.match(placement.note, /local storage/);
  assert.match(placement.note, /Forget it when you are done/);

  await secretRemove("openai", deps);
  assert.equal(storage.map.size, 0);
});

test("moving a key to the native store removes the old page copy, and Forget clears both", async () => {
  const bridge = fakeBridge();
  const storage = memoryStorage();
  const deps = { bridge, storage, platform: "ios" };
  // Saved during the browser build, before the shell had the plugin.
  await secretSet("openai", KEY, { bridge: null, storage });
  assert.equal(storage.map.size, 1);

  // First read still finds it through the fallback …
  assert.equal(await secretGet("openai", deps), KEY);
  // … and a fresh save lands in the Keychain and takes the plain copy away.
  assert.equal(await secretSet("openai", KEY, deps), true);
  assert.equal(bridge.store.get("openai"), KEY);
  assert.equal(storage.map.size, 0);

  // Even if a stale copy appeared later, Forget clears both stores.
  storage.setItem(`${SECRET_PREFIX}openai`, "stale");
  await secretRemove("openai", deps);
  assert.equal(bridge.store.size, 0);
  assert.equal(storage.map.size, 0);
});

test("the placement probe is a read only: it never writes a value into either store", async () => {
  const bridge = fakeBridge();
  const storage = memoryStorage();
  const placement = await aiPlacement({ bridge, storage, platform: "ios" });
  assert.equal(placement.secure, true);
  assert.equal(bridge.store.size, 0);
  assert.equal(storage.map.size, 0);

  const device = await aiPlacement({ bridge: null, storage, platform: "" });
  assert.equal(device.secure, false);
  assert.equal(device.store, "device");
  assert.equal(storage.map.size, 0);
});
