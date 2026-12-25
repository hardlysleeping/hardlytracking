// The BYOK provider seam, proven without a network: request shaping per provider, answer reading,
// redaction and the tag parser. Synthetic keys and payloads only — nothing here is a real key.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AI_PROVIDERS,
  AiError,
  aiBaseUrlOf,
  aiModelsOf,
  aiProviderOf,
  baseUrlOf,
  buildRequest,
  chosenModelOf,
  defaultModelOf,
  httpError,
  providerOf,
  readAnswer,
  readError,
  redact,
} from "../../src/lib/ai/providers.ts";
import { askWith, pingWith } from "../../src/lib/ai/request.ts";
import { MAX_TAGS, parseTags, tagPrompt } from "../../src/lib/ai/tags.ts";

const KEY = "sk-test-1234567890";
const openai = providerOf("openai");
const anthropic = providerOf("anthropic");
const gemini = providerOf("gemini");
const custom = providerOf("custom");

test("a stored provider is one of the known ids, or OpenAI", () => {
  assert.equal(aiProviderOf("anthropic"), "anthropic");
  assert.equal(aiProviderOf("gemini"), "gemini");
  assert.equal(aiProviderOf("custom"), "custom");
  assert.equal(aiProviderOf("nope"), "openai");
  assert.equal(aiProviderOf(null), "openai");
  assert.equal(aiProviderOf(42), "openai");
  assert.equal(providerOf("unknown").id, "openai");
  assert.equal(AI_PROVIDERS.length, 5);
  // Every provider has a label, a wire and a hint; only custom has no default base or model.
  for (const provider of AI_PROVIDERS) {
    assert.ok(provider.label.length > 0, provider.id);
    assert.ok(["openai", "anthropic", "gemini"].includes(provider.wire), provider.id);
    assert.ok(provider.hint.length > 0, provider.id);
    if (provider.id === "custom") {
      assert.equal(provider.baseUrl, "");
      assert.equal(defaultModelOf(provider), "");
    } else {
      assert.match(provider.baseUrl, /^https:\/\//, provider.id);
      assert.ok(defaultModelOf(provider).length > 0, provider.id);
    }
  }
});

test("model choices are a clean map: known providers only, trimmed, capped", () => {
  assert.deepEqual(aiModelsOf({ openai: "  gpt-4.1 ", custom: "llama-3", bogus: "x", anthropic: 5 }), {
    openai: "gpt-4.1",
    custom: "llama-3",
  });
  assert.deepEqual(aiModelsOf(null), {});
  assert.deepEqual(aiModelsOf(["openai"]), {});
  assert.equal(aiModelsOf({ openai: "m".repeat(400) }).openai.length, 200);
});

test("a custom base URL is http(s) only, with no trailing slash", () => {
  assert.equal(aiBaseUrlOf(" https://host/v1/ "), "https://host/v1");
  assert.equal(aiBaseUrlOf("http://127.0.0.1:1234/v1"), "http://127.0.0.1:1234/v1");
  for (const bad of ["", "host/v1", "ftp://host", "javascript:alert(1)", "https://", null, 7]) {
    assert.equal(aiBaseUrlOf(bad), "", String(bad));
  }
  assert.equal(baseUrlOf(openai, "https://ignored"), openai.baseUrl, "only custom reads the stored URL");
  assert.equal(baseUrlOf(custom, "https://host/v1/"), "https://host/v1");
  assert.equal(baseUrlOf(custom, ""), "");
});

test("the chosen model falls back to the provider's default", () => {
  assert.equal(chosenModelOf(openai, ""), defaultModelOf(openai));
  assert.equal(chosenModelOf(openai, "gpt-4.1"), "gpt-4.1");
  assert.equal(chosenModelOf(custom, ""), "");
});

test("an OpenAI request is chat/completions with a bearer header and no key in the URL", () => {
  const request = buildRequest(openai, "gpt-4o-mini", KEY, {
    prompt: " hello ",
    system: "be terse",
    maxTokens: 64,
    temperature: 0.2,
  });
  assert.equal(request.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
  assert.equal(request.url.includes(KEY), false);
  assert.deepEqual(request.headers, {
    "content-type": "application/json",
    authorization: `Bearer ${KEY}`,
  });
  const body = JSON.parse(request.body);
  assert.equal(body.model, "gpt-4o-mini");
  assert.equal(body.max_tokens, 64);
  assert.equal(body.temperature, 0.2);
  assert.deepEqual(body.messages, [
    { role: "system", content: "be terse" },
    { role: "user", content: "hello" },
  ]);

  const bare = JSON.parse(buildRequest(openai, "gpt-4o", KEY, { prompt: "hi" }).body);
  assert.equal(bare.max_tokens, 1024, "a default budget is always sent");
  assert.deepEqual(bare.messages, [{ role: "user", content: "hi" }]);
  assert.equal("temperature" in bare, false);
});

test("an Anthropic request carries its required headers and max_tokens", () => {
  const request = buildRequest(anthropic, "claude-3-5-haiku-latest", KEY, { prompt: "hi" });
  assert.equal(request.url, "https://api.anthropic.com/v1/messages");
  assert.equal(request.headers["x-api-key"], KEY);
  assert.equal(request.headers["anthropic-version"], "2023-06-01");
  assert.equal(
    request.headers["anthropic-dangerous-direct-browser-access"],
    "true",
    "a browser or WebView call is refused by CORS without this header",
  );
  const body = JSON.parse(request.body);
  assert.equal(body.max_tokens, 1024, "Anthropic requires max_tokens");
  assert.deepEqual(body.messages, [{ role: "user", content: "hi" }]);
  assert.equal("system" in body, false);

  const withSystem = JSON.parse(
    buildRequest(anthropic, "claude-3-5-haiku-latest", KEY, { prompt: "hi", system: " rules " }).body,
  );
  assert.equal(withSystem.system, "rules");
});

test("a Gemini request puts the key in a header, never the query string", () => {
  const request = buildRequest(gemini, "gemini-2.5-flash", KEY, { prompt: "hi", system: "be brief" });
  assert.equal(
    request.url,
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
  );
  assert.equal(request.url.includes(KEY), false, "the ?key= form leaks into URLs and logs");
  assert.equal(request.headers["x-goog-api-key"], KEY);
  const body = JSON.parse(request.body);
  assert.deepEqual(body.contents, [{ role: "user", parts: [{ text: "hi" }] }]);
  assert.deepEqual(body.systemInstruction, { parts: [{ text: "be brief" }] });
  assert.equal("generationConfig" in body, false, "no empty generationConfig when nothing was asked");

  const tuned = JSON.parse(
    buildRequest(gemini, "gemini-2.5-pro", KEY, { prompt: "hi", maxTokens: 50, temperature: 0.1 }).body,
  );
  assert.deepEqual(tuned.generationConfig, { temperature: 0.1, maxOutputTokens: 50 });
  const encoded = buildRequest(gemini, "tuned/model", KEY, { prompt: "hi" });
  assert.ok(encoded.url.endsWith("/models/tuned%2Fmodel:generateContent"));
});

test("a missing key, model or base URL is a readable refusal before any request", () => {
  const cases = [
    () => buildRequest(openai, "gpt-4o", "   ", { prompt: "hi" }),
    () => buildRequest(openai, " ", KEY, { prompt: "hi" }),
    () => buildRequest(openai, "gpt-4o", KEY, { prompt: "  " }),
    () => buildRequest(custom, "m", KEY, { prompt: "hi" }, ""),
    () => buildRequest(custom, "", KEY, { prompt: "hi" }, "https://host/v1"),
  ];
  const kinds = cases.map((run) => {
    try {
      run();
      assert.fail("should have refused");
    } catch (error) {
      assert.ok(error instanceof AiError);
      return error.kind;
    }
  });
  assert.deepEqual(kinds, ["no-key", "not-configured", "not-configured", "not-configured", "not-configured"]);
});

test("the custom provider sends its own base URL", () => {
  const request = buildRequest(custom, "llama-3", KEY, { prompt: "hi" }, "https://host/v1");
  assert.equal(request.url, "https://host/v1/chat/completions");
  assert.equal(request.headers.authorization, `Bearer ${KEY}`);
});

test("answers are read by the provider's own wire, and an empty answer is malformed", () => {
  assert.equal(
    readAnswer(openai, { choices: [{ message: { content: "  hello  " } }] }),
    "hello",
  );
  assert.equal(
    readAnswer(openai, {
      choices: [{ message: { content: [{ type: "text", text: "a" }, { text: "b" }] } }],
    }),
    "ab",
  );
  assert.equal(
    readAnswer(anthropic, { content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] }),
    "ab",
  );
  assert.equal(
    readAnswer(gemini, {
      candidates: [{ content: { parts: [{ text: "think", thought: true }, { text: "answer" }] } }],
    }),
    "answer",
    "a thought part is not the answer",
  );

  const empty = [
    () => readAnswer(openai, { choices: [{ message: { content: "  " } }] }),
    () => readAnswer(openai, {}),
    () => readAnswer(anthropic, { content: [] }),
    () => readAnswer(gemini, { candidates: [] }),
    () => readAnswer(openai, null),
  ];
  for (const run of empty) {
    assert.throws(run, (error) => error instanceof AiError && error.kind === "malformed");
  }

  assert.throws(
    () => readAnswer(gemini, { candidates: [{ finishReason: "SAFETY" }] }),
    (error) => error instanceof AiError && error.kind === "malformed" && /SAFETY/.test(error.message),
  );
});

test("the key is redacted from every error sentence, and HTTP statuses read plainly", () => {
  assert.equal(redact(`bad key ${KEY} used`, KEY), "bad key [key] used");
  assert.equal(redact("short ab key", "ab"), "short ab key", "a two-letter value is not mangled");

  assert.equal(readError({ error: { message: " quota " } }), "quota");
  assert.equal(readError({ error: "nope" }), "nope");
  assert.equal(readError({ message: "m" }), "m");
  assert.equal(readError("text"), null);
  assert.equal(readError({}), null);

  const refused = httpError(openai, 401, `Incorrect API key provided: ${KEY}`, KEY);
  assert.equal(refused.kind, "http");
  assert.equal(refused.status, 401);
  assert.match(refused.message, /HTTP 401/);
  assert.match(refused.message, /Settings → AI/);
  assert.equal(refused.message.includes(KEY), false, "the echoed key never reaches the reader");
  assert.match(refused.message, /Incorrect API key provided: \[key\]/);

  assert.match(httpError(openai, 429, null, KEY).message, /rate-limited/);
  assert.match(httpError(openai, 404, null, KEY).message, /model/);
  assert.match(httpError(openai, 500, "boom", KEY).message, /HTTP 500\. boom/);
  assert.equal(httpError(openai, 500, "x".repeat(400), KEY).message.length < 320, true);
});

function jsonResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const target = { provider: "openai", model: "", baseUrl: "", key: KEY };

test("askWith sends one request and returns the trimmed answer", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse(200, { choices: [{ message: { content: "  hi there  " } }] });
  };
  const answer = await askWith(target, { prompt: "say hi" }, fetcher);
  assert.equal(answer, "hi there");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
  assert.equal(JSON.parse(calls[0].init.body).model, defaultModelOf(openai), "empty model uses the default");
});

test("askWith maps every failure to a typed AiError without the key", async () => {
  const run = async (fetcher, options = { prompt: "hi" }, signal) => {
    try {
      await askWith(target, { ...options, signal }, fetcher);
      assert.fail("should have failed");
    } catch (error) {
      assert.ok(error instanceof AiError, String(error));
      return error;
    }
  };

  const network = await run(async () => {
    throw new TypeError(`Failed to fetch ${KEY}`);
  });
  assert.equal(network.kind, "network");
  assert.equal(network.message.includes(KEY), false);

  const abort = await run(async () => {
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  });
  assert.equal(abort.kind, "cancelled");

  let called = 0;
  const controller = new AbortController();
  controller.abort();
  const pre = await run(
    async () => {
      called += 1;
      return jsonResponse(200, {});
    },
    { prompt: "hi" },
    controller.signal,
  );
  assert.equal(pre.kind, "cancelled");
  assert.equal(called, 0, "an already-aborted signal never reaches the network");

  const refused = await run(async () =>
    jsonResponse(401, { error: { message: `Incorrect API key provided: ${KEY}` } }),
  );
  assert.equal(refused.kind, "http");
  assert.equal(refused.status, 401);
  assert.equal(refused.message.includes(KEY), false);

  const text = await run(async () => new Response("not json", { status: 500 }));
  assert.equal(text.kind, "http");
  assert.match(text.message, /not json/);

  const notJson = await run(async () => new Response("<html>", { status: 200 }));
  assert.equal(notJson.kind, "malformed");

  const noAnswer = await run(async () => jsonResponse(200, { choices: [] }));
  assert.equal(noAnswer.kind, "malformed");

  const emptyBody = await run(async () => jsonResponse(200, {}));
  assert.equal(emptyBody.kind, "malformed", "a valid HTTP reply with no answer text is malformed");
});

test("askWith refuses a missing key before calling the fetcher", async () => {
  let called = 0;
  const fetcher = async () => {
    called += 1;
    return jsonResponse(200, { choices: [{ message: { content: "ok" } }] });
  };
  await assert.rejects(
    () => askWith({ ...target, key: "" }, { prompt: "hi" }, fetcher),
    (error) => error instanceof AiError && error.kind === "no-key",
  );
  assert.equal(called, 0);
});

test("the connection ping is a small explicit call with the default model", async () => {
  let sent = null;
  const fetcher = async (_url, init) => {
    sent = JSON.parse(init.body);
    return jsonResponse(200, { choices: [{ message: { content: "ok" } }] });
  };
  assert.equal(await pingWith({ provider: "openai", model: "", baseUrl: "", key: KEY }, fetcher), "ok");
  assert.equal(sent.model, defaultModelOf(openai));
  assert.equal(sent.max_tokens, 16);
});

test("the tag prompt names the title and asks for reuse of the existing vocabulary", () => {
  const first = tagPrompt("  Space Opera Nights ");
  assert.match(first, /Space Opera Nights/);
  assert.match(first, /JSON array/);
  assert.equal(/already used/.test(first), false);
  const next = tagPrompt("Another", ["superhero", " space opera ", ""]);
  assert.match(next, /already used/);
  assert.match(next, /superhero, space opera\./);
});

test("parseTags reads a JSON array, a fence, or a plain list — cleaned and deduped", () => {
  assert.deepEqual(parseTags('["Superhero", "space opera", "superhero"]'), ["superhero", "space opera"]);
  assert.deepEqual(parseTags('Here you go:\n```json\n["horror", " Mystery "]\n```'), ["horror", "mystery"]);
  assert.deepEqual(parseTags("1. Horror\n2. Sci-fi\n- Sci-Fi"), ["horror", "sci-fi"]);
  assert.deepEqual(parseTags("superhero, superhero,  space   opera"), ["superhero", "space opera"]);
  assert.deepEqual(parseTags(""), []);
  assert.deepEqual(parseTags("???"), []);
  assert.equal(parseTags(Array.from({ length: 40 }, (_, i) => `tag ${i}`).join(",")).length, MAX_TAGS);
  assert.equal(parseTags("x".repeat(100))[0].length, 40, "a runaway tag is cut, not stored whole");
});
