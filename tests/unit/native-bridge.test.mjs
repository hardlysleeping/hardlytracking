/**
 * The native bridge is read from the page, not imported.
 *
 * The iPhone shell injects `window.Capacitor` before any app script runs, and that object is the
 * one `@capacitor/core` wraps. The extension runtime used to reach its plugin with
 * `await import("@capacitor/core")` instead, and on that shell the import never settled: an install
 * waited out the whole ten-second load deadline and then reported "Loading the native runtime bridge
 * did not answer within 10000 ms" while the bridge — and the plugin in it — had been in the page the
 * entire time. A dynamic import that hangs has no fallback, so the fix is not a longer deadline: it
 * is asking the object that is already there.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { nativePlugin } from "../../src/lib/webview/native-bridge.ts";
import { NATIVE_RUNTIME_PORT, startNativeRuntime, startNativeRuntimeDetailed } from "../../src/lib/mihon-runtime.ts";

/** A plugin that answers status immediately, like a runtime already serving. */
function serving(port) {
  return {
    async start() {
      return { port };
    },
    async status() {
      return { running: true, port };
    },
    async pause() {},
    async stop() {},
  };
}

function withBridge(bridge, run) {
  const scope = globalThis;
  const before = Object.getOwnPropertyDescriptor(scope, "Capacitor");
  Object.defineProperty(scope, "Capacitor", { value: bridge, configurable: true, writable: true });
  try {
    return run();
  } finally {
    if (before === undefined) delete scope.Capacitor;
    else Object.defineProperty(scope, "Capacitor", before);
  }
}

test("a plugin comes out of the injected registry, with no import in the way", async () => {
  const plugin = serving(8747);
  const base = await withBridge(
    { isNativePlatform: () => true, Plugins: { MihonRuntime: plugin } },
    () => startNativeRuntime(NATIVE_RUNTIME_PORT),
  );
  assert.equal(base, "http://127.0.0.1:8747", "the runtime the page already had is the runtime used");
});

test("a bridge that only exposes registerPlugin is read the same way", async () => {
  const plugin = serving(8747);
  const asked = [];
  const base = await withBridge(
    {
      isNativePlatform: () => true,
      registerPlugin: (name) => {
        asked.push(name);
        return plugin;
      },
    },
    () => startNativeRuntime(NATIVE_RUNTIME_PORT),
  );
  assert.equal(base, "http://127.0.0.1:8747");
  assert.deepEqual(asked, ["MihonRuntime"], "the plugin is asked for by the name the shell registered");
});

test("a Capacitor proxy can cross an async loader without calling a native then method", async () => {
  let checkedStatus = false;
  const plugin = new Proxy(serving(8747), {
    get(target, property, receiver) {
      if (property === "then") return () => assert.fail("Capacitor has no native then method");
      if (property === "status") checkedStatus = true;
      return Reflect.get(target, property, receiver);
    },
  });
  const base = await withBridge({ isNativePlatform: () => true, registerPlugin: () => plugin }, () =>
    startNativeRuntime(NATIVE_RUNTIME_PORT, undefined, { status: 50, start: 50, load: 50 }),
  );
  assert.equal(base, "http://127.0.0.1:8747");
  assert.equal(checkedStatus, true);
});

test("no bridge means no native runtime, and no waiting for one", async () => {
  const base = await withBridge(undefined, () => startNativeRuntime(NATIVE_RUNTIME_PORT, undefined, { status: 50, start: 50 }));
  assert.equal(base, null);
});

test("a bridge with no such plugin answers null instead of a proxy that would hang", () => {
  assert.equal(withBridge({ isNativePlatform: () => true, Plugins: {} }, () => nativePlugin("MihonRuntime")), null);
  assert.equal(withBridge({ isNativePlatform: () => true }, () => nativePlugin("MihonRuntime")), null);
  assert.equal(withBridge(undefined, () => nativePlugin("MihonRuntime")), null);
});

test("a shell without the plugin says so at once instead of waiting out a deadline", async () => {
  const result = await withBridge({ isNativePlatform: () => true, Plugins: {} }, () =>
    startNativeRuntimeDetailed(NATIVE_RUNTIME_PORT, undefined, { status: 50, start: 50, load: 50 }),
  );
  assert.equal(result.baseUrl, null);
  assert.equal(result.error, "This build has no registered on-device extension runtime plugin.");
});

test("a Capacitor plugin proxy is not resolved as a thenable", async () => {
  // A real Capacitor plugin is a proxy that answers every property access with a native call,
  // `.then` included. Returning that proxy out of the async loader made the engine read `.then`
  // and reject with `"MihonRuntime.then()" is not implemented on android`. This plugin throws on
  // any `.then` read, which is exactly what the proxy did.
  const proxy = {
    async start({ port }) {
      return { port };
    },
    async status() {
      return { running: true, port: 8747 };
    },
    async pause() {},
    async stop() {},
  };
  Object.defineProperty(proxy, "then", {
    get() {
      throw new Error('"MihonRuntime.then()" is not implemented on android');
    },
  });
  const base = await withBridge(
    { isNativePlatform: () => true, registerPlugin: () => proxy },
    () => startNativeRuntime(NATIVE_RUNTIME_PORT),
  );
  assert.equal(base, "http://127.0.0.1:8747");
});

test("the phone login asks only for the approved host, including on a redirect", async () => {
  const { webviewDriver, loginInWebview } = await import("../../src/lib/webview/index.ts");
  const plugin = { async open(request) {
    assert.equal(request.sourceHost, "reader.test");
    return {
      cookies: ["ok=yes; Domain=reader.test", "no=foreign; Domain=login.test"],
      url: "https://login.test/",
      userAgent: "Test WebView",
    };
  }};
  const result = await withBridge(
    { Plugins: { WebviewLogin: plugin } },
    () => loginInWebview({ url: "https://reader.test/login", hosts: ["reader.test"] }, webviewDriver("capacitor")),
  );
  assert.equal(result.status, "ok");
  assert.deepEqual(result.cookies.map(c => c.name), ["ok"]);
  assert.equal(result.userAgent, "Test WebView");
});
