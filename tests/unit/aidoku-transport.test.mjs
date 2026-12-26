import assert from "node:assert/strict";
import test from "node:test";

import {
  AIDOKU_HEADERS_HEADER,
  aidokuRequest,
  encodeAidokuHeaders,
} from "../../src/lib/extensions/worker/aidoku-transport.ts";

function decodeEnvelope(value) {
  return JSON.parse(Buffer.from(value, "base64").toString("utf8"));
}

function fakeXhr({ status = 200, response = new ArrayBuffer(0), headers = {} } = {}) {
  const requests = [];
  class FakeXMLHttpRequest {
    constructor() {
      this.requestHeaders = [];
      this.method = null;
      this.url = null;
      this.async = null;
      this.sent = undefined;
      this.responseType = "";
      this.status = status;
      this.response = response;
      requests.push(this);
    }

    open(method, url, async) {
      this.method = method;
      this.url = url;
      this.async = async;
    }

    setRequestHeader(name, value) {
      this.requestHeaders.push([name, value]);
    }

    send(body) {
      this.sent = body;
    }

    getResponseHeader(name) {
      return headers[name.toLowerCase()] ?? null;
    }
  }
  const previous = globalThis.XMLHttpRequest;
  globalThis.XMLHttpRequest = FakeXMLHttpRequest;
  return {
    requests,
    restore() {
      if (previous === undefined) delete globalThis.XMLHttpRequest;
      else globalThis.XMLHttpRequest = previous;
    },
  };
}

test("encodeAidokuHeaders tunnels only allowed source headers and falls back to the configured UA", () => {
  const encoded = encodeAidokuHeaders(
    {
      Accept: "text/html",
      Referer: "https://source.test/page",
      Cookie: "session=abc",
      "Content-Type": "application/json",
      "Accept-Encoding": "gzip",
      Authorization: "Bearer secret",
      "X-Extra": "dropped",
      "User-Agent": "SourceUA/2",
    },
    "ConfigUA/1",
  );
  assert.deepEqual(decodeEnvelope(encoded), {
    accept: "text/html",
    referer: "https://source.test/page",
    cookie: "session=abc",
    "content-type": "application/json",
    "user-agent": "SourceUA/2",
  });

  assert.deepEqual(decodeEnvelope(encodeAidokuHeaders({ Accept: "text/html" }, "ConfigUA/1")), {
    accept: "text/html",
    "user-agent": "ConfigUA/1",
  });
  assert.equal(encodeAidokuHeaders({ "X-Extra": "dropped" }), undefined);
});

test("aidokuRequest proxies synchronously, tunnels allow-listed headers and reports the final URL", () => {
  const xhr = fakeXhr({
    status: 201,
    response: new Uint8Array([5, 6]).buffer,
    headers: { "x-aidoku-final-url": encodeURIComponent("https://example.test/final?a=1") },
  });
  try {
    const body = new Uint8Array([1, 2, 3]);
    const answer = aidokuRequest(
      {
        method: "POST",
        url: "https://example.test/search?a=1&b=2",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "user-agent": "SourceUA/3",
          referer: "https://example.test/",
          origin: "https://example.test",
          cookie: "session=abc",
          "accept-encoding": "gzip",
          "proxy-authorization": "Basic secret",
          "x-extra": "kept",
          "x-aidoku-headers": "spoofed",
        },
        body,
      },
      { proxyBase: "/api/aidoku", token: "t k", userAgent: "ConfigUA/1" },
    );

    assert.equal(xhr.requests.length, 1);
    const request = xhr.requests[0];
    assert.equal(request.method, "POST");
    assert.equal(
      request.url,
      `/api/aidoku?url=${encodeURIComponent("https://example.test/search?a=1&b=2")}&token=t%20k`,
    );
    assert.equal(request.async, false);
    assert.equal(request.responseType, "arraybuffer");

    const direct = Object.fromEntries(
      request.requestHeaders.filter(([name]) => name !== AIDOKU_HEADERS_HEADER),
    );
    assert.deepEqual(direct, { "x-extra": "kept" });
    assert.equal(request.requestHeaders.some(([name]) => name === AIDOKU_HEADERS_HEADER), true);
    const envelope = decodeEnvelope(
      request.requestHeaders.find(([name]) => name === AIDOKU_HEADERS_HEADER)[1],
    );
    assert.deepEqual(envelope, {
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": "SourceUA/3",
      referer: "https://example.test/",
      origin: "https://example.test",
      cookie: "session=abc",
    });
    assert.ok(request.sent instanceof Uint8Array);
    assert.deepEqual([...request.sent], [1, 2, 3]);

    assert.equal(answer.status, 201);
    assert.equal(answer.url, "https://example.test/final?a=1");
    assert.deepEqual([...answer.body], [5, 6]);

    // A request with no tunneled headers sends no envelope and no body.
    aidokuRequest(
      { method: "GET", url: "https://example.test/plain", headers: { "x-extra": "kept" } },
      { proxyBase: "/api/aidoku" },
    );
    const plain = xhr.requests[1];
    assert.equal(plain.url, `/api/aidoku?url=${encodeURIComponent("https://example.test/plain")}`);
    assert.deepEqual(plain.requestHeaders, [["x-extra", "kept"]]);
    assert.equal(plain.sent, null);
  } finally {
    xhr.restore();
  }
});

test("aidokuRequest rejects a status-0 XHR response", () => {
  const xhr = fakeXhr({ status: 0 });
  try {
    assert.throws(
      () =>
        aidokuRequest(
          { method: "GET", url: "https://example.test/", headers: {} },
          { proxyBase: "/api/aidoku" },
        ),
      /status 0/,
    );
  } finally {
    xhr.restore();
  }
});
