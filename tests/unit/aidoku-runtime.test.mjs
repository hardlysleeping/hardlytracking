import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AIDOKU_CALL_DEADLINE_MS,
  AIDOKU_PROTOCOL,
} from "../../src/lib/extensions/worker/aidoku-protocol.ts";
import {
  aidokuWorkerConfig,
  openAidokuWorker,
} from "../../src/lib/extensions/worker/aidoku-runtime.ts";

const INFO = {
  id: "ar.aasq",
  name: "3asq",
  version: 3,
  url: "https://3asq.online/",
  contentRating: 0,
  languages: ["ar"],
  minAppVersion: "0.8.3",
};

function makeWorker({ onLoad } = {}) {
  let listener = () => undefined;
  const posted = [];
  const worker = {
    posted,
    terminated: false,
    /** Fail mode: "failed" posts failed instead of ready; "bad-protocol" posts protocol 2. */
    loadMode: onLoad ?? "ready",
    addEventListener(type, fn) {
      assert.equal(type, "message");
      listener = fn;
    },
    postMessage(message) {
      posted.push(message);
      if (message.type !== "load") return;
      if (worker.loadMode === "silent") return;
      queueMicrotask(() => {
        if (worker.loadMode === "failed") {
          listener({
            data: { type: "failed", error: { code: "threw", message: "the wasm failed to compile" } },
          });
          return;
        }
        if (worker.loadMode === "bad-protocol") {
          listener({ data: { type: "ready", protocol: 2 } });
          return;
        }
        listener({ data: { type: "ready", protocol: AIDOKU_PROTOCOL } });
      });
    },
    terminate() {
      worker.terminated = true;
    },
    emit(data) {
      listener({ data });
    },
  };
  return worker;
}

async function open(worker, extra = {}) {
  return openAidokuWorker({
    packageId: "ar.aasq",
    wasm: new Uint8Array([1, 2, 3, 4]),
    info: INFO,
    config: { proxyBase: "/api/aidoku" },
    spawn: () => worker,
    ...extra,
  });
}

test("protocol constants and worker config host helpers", () => {
  assert.equal(AIDOKU_PROTOCOL, 1);
  assert.equal(AIDOKU_CALL_DEADLINE_MS, 30_000);
  assert.deepEqual(aidokuWorkerConfig(), { proxyBase: "/api/aidoku" });
  assert.deepEqual(
    aidokuWorkerConfig({ token: "t0k", userAgent: "UA/1", settings: { adultContent: "1" } }),
    {
      proxyBase: "/api/aidoku",
      token: "t0k",
      userAgent: "UA/1",
      settings: { adultContent: "1" },
    },
  );
  assert.deepEqual(
    aidokuWorkerConfig({ proxyBase: "/custom/aidoku" }),
    { proxyBase: "/custom/aidoku" },
  );
});

test("the worker config reads the paired host token when one is present", () => {
  const previous = globalThis.localStorage;
  globalThis.localStorage = {
    getItem(key) {
      return key === "hardlytracking.token" ? "host-token" : null;
    },
    setItem() {},
    removeItem() {},
  };
  try {
    assert.deepEqual(aidokuWorkerConfig(), { proxyBase: "/api/aidoku", token: "host-token" });
    assert.equal(aidokuWorkerConfig({ token: "override" }).token, "override");
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  }
});

test("openAidokuWorker posts load, resolves on ready and posts search calls", async () => {
  const worker = makeWorker();
  const runtime = await open(worker);
  assert.equal(runtime.packageId, "ar.aasq");

  const load = worker.posted[0];
  assert.equal(load.type, "load");
  assert.equal(load.protocol, AIDOKU_PROTOCOL);
  assert.equal(load.packageId, "ar.aasq");
  assert.equal(load.wasmBase64, btoa(String.fromCharCode(1, 2, 3, 4)));
  assert.deepEqual(load.info, INFO);
  assert.deepEqual(load.config, { proxyBase: "/api/aidoku" });

  const page = { entries: [{ key: "k", title: "T" }], hasNext: false };
  let settled = false;
  const answer = runtime.search("naruto", 1).then((value) => {
    settled = true;
    return value;
  });
  await Promise.resolve();
  const calls = worker.posted.filter((message) => message.type === "call");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "search");
  assert.deepEqual(calls[0].args, ["naruto", 1]);
  assert.equal(settled, false, "the call waits for the worker result");

  worker.emit({ type: "result", id: calls[0].id, ok: true, value: page });
  assert.deepEqual(await answer, page);
  runtime.close();
  assert.equal(worker.terminated, true);
});

test("only one search call is in flight at a time and queued calls keep their order", async () => {
  const worker = makeWorker();
  const runtime = await open(worker);
  const first = runtime.search("one", 1);
  const second = runtime.search("two", 2);
  const third = runtime.search("three", 3);

  const calls = () => worker.posted.filter((message) => message.type === "call");
  assert.equal(calls().length, 1, "the second call is queued, not posted");
  assert.deepEqual(calls()[0].args, ["one", 1]);

  worker.emit({ type: "result", id: calls()[0].id, ok: true, value: { entries: [{ key: "1" }], hasNext: true } });
  assert.deepEqual(await first, { entries: [{ key: "1" }], hasNext: true });
  assert.equal(calls().length, 2);
  assert.deepEqual(calls()[1].args, ["two", 2]);

  worker.emit({ type: "result", id: calls()[1].id, ok: true, value: { entries: [{ key: "2" }], hasNext: true } });
  assert.deepEqual(await second, { entries: [{ key: "2" }], hasNext: true });
  assert.equal(calls().length, 3);
  assert.deepEqual(calls()[2].args, ["three", 3]);

  worker.emit({ type: "result", id: calls()[2].id, ok: true, value: { entries: [], hasNext: false } });
  assert.deepEqual(await third, { entries: [], hasNext: false });
  runtime.close();
});

test("a worker error result rejects that call with the worker's message", async () => {
  const worker = makeWorker();
  const runtime = await open(worker);
  const pending = assert.rejects(runtime.search("naruto", 1), /source error -5/);
  await Promise.resolve();
  const call = worker.posted.find((message) => message.type === "call");
  worker.emit({
    type: "result",
    id: call.id,
    ok: false,
    error: { code: "threw", message: "source error -5" },
  });
  await pending;
  worker.emit({
    type: "result",
    id: call.id,
    ok: true,
    value: { entries: [], hasNext: false },
  });
  runtime.close();
});

test("load failure terminates the worker and rejects openAidokuWorker", async () => {
  const failed = makeWorker({ onLoad: "failed" });
  await assert.rejects(open(failed), /the wasm failed to compile/);
  assert.equal(failed.terminated, true);

  const wrongProtocol = makeWorker({ onLoad: "bad-protocol" });
  await assert.rejects(open(wrongProtocol), /protocol/i);
  assert.equal(wrongProtocol.terminated, true);

  const silent = makeWorker({ onLoad: "silent" });
  await assert.rejects(open(silent, { deadlineMs: 30 }), /did not answer/);
  assert.equal(silent.terminated, true);
});

test("a timed-out call rejects, closes the runtime and never posts queued calls", async () => {
  const worker = makeWorker();
  const runtime = await open(worker, { deadlineMs: 30 });
  const first = assert.rejects(runtime.search("slow", 1), /did not answer/);
  const second = assert.rejects(runtime.search("queued", 2), /closed/);
  await Promise.all([first, second]);

  assert.equal(worker.terminated, true);
  const calls = worker.posted.filter((message) => message.type === "call");
  assert.equal(calls.length, 1, "the queued call was never posted");

  await assert.rejects(runtime.search("later", 3), /closed/);
  assert.equal(worker.posted.filter((message) => message.type === "call").length, 1);
  assert.equal(worker.terminated, true);
});

test("close terminates the worker and rejects in-flight and queued calls", async () => {
  const worker = makeWorker();
  const runtime = await open(worker);
  const first = runtime.search("one", 1);
  const second = runtime.search("two", 2);
  runtime.close();
  await assert.rejects(first, /closed/);
  await assert.rejects(second, /closed/);
  assert.equal(worker.terminated, true);
  assert.equal(worker.posted.some((message) => message.type === "dispose"), true);
  assert.equal(worker.posted.filter((message) => message.type === "call").length, 1);
  runtime.close();
  assert.equal(worker.terminated, true);
});

test("a synchronous load post failure terminates the worker", async () => {
  const worker = makeWorker();
  worker.postMessage = () => { throw new Error("could not clone load message"); };
  await assert.rejects(open(worker), /could not clone/);
  assert.equal(worker.terminated, true);
});
