/**
 * Which AI provider a BYOK call goes to, and how its request is spelled.
 *
 * One optional feature, one seam. Everything here is pure: the provider catalogue, the request
 * each wire format needs, and how its answer is read back. `request.ts` does the fetch, and
 * `client.ts` is the only caller that reads Settings and the stored key. Nothing in this module
 * calls anything on its own — a request goes out only when the reader presses a button.
 *
 * The key never appears in a URL, a query string, a notice, or an error message: Gemini's
 * `?key=` form is deliberately not used (the `x-goog-api-key` header is), and every sentence that
 * leaves here goes through `redact()` first.
 */

/** The providers the app can talk to. `custom` is any OpenAI-compatible endpoint. */
export type AiProviderId = "openai" | "anthropic" | "gemini" | "openrouter" | "custom";

/** The request/response shape. Four providers, three wires. */
export type AiWire = "openai" | "anthropic" | "gemini";

export interface AiProvider {
  id: AiProviderId;
  label: string;
  wire: AiWire;
  /** Without a trailing slash. Empty only for `custom`, where the reader supplies it. */
  baseUrl: string;
  /** Suggested models; the first is the default. Empty for `custom` (any model name). */
  models: readonly string[];
  /** The one-line hint printed in Settings → AI under the provider chip. */
  hint: string;
}

export const AI_PROVIDERS: readonly AiProvider[] = [
  {
    id: "openai",
    label: "OpenAI",
    wire: "openai",
    baseUrl: "https://api.openai.com/v1",
    models: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1"],
    hint: "Key from platform.openai.com → API keys. Any model id your account can use also works.",
  },
  {
    id: "anthropic",
    label: "Anthropic",
    wire: "anthropic",
    baseUrl: "https://api.anthropic.com",
    models: ["claude-3-5-haiku-latest", "claude-3-7-sonnet-latest", "claude-sonnet-4-20250514"],
    hint: "Key from console.anthropic.com → API keys.",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    wire: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    models: ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"],
    hint: "Key from aistudio.google.com → API key.",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    wire: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    models: ["openai/gpt-4o-mini", "anthropic/claude-3.5-haiku", "google/gemini-2.5-flash"],
    hint: "Key from openrouter.ai → Keys. Model ids look like vendor/model.",
  },
  {
    id: "custom",
    label: "Custom (OpenAI-compatible)",
    wire: "openai",
    baseUrl: "",
    models: [],
    hint: "Any endpoint that speaks the OpenAI chat-completions API. Enter its base URL, e.g. https://host/v1.",
  },
];

/** What went wrong, in the one word a caller can branch on. */
export type AiErrorKind = "not-configured" | "no-key" | "cancelled" | "network" | "http" | "malformed";

/** A failure the Settings panel can print verbatim. It never carries the key. */
export class AiError extends Error {
  readonly kind: AiErrorKind;
  /** HTTP status, when the provider answered one. */
  readonly status?: number;

  constructor(kind: AiErrorKind, message: string, status?: number) {
    super(message);
    this.name = "AiError";
    this.kind = kind;
    this.status = status;
  }
}

const BY_ID = new Map<string, AiProvider>(AI_PROVIDERS.map((provider) => [provider.id, provider]));

export function isAiProviderId(value: unknown): value is AiProviderId {
  return typeof value === "string" && BY_ID.has(value);
}

/** A stored provider id, or OpenAI for anything this build does not know. */
export function aiProviderOf(value: unknown): AiProviderId {
  return isAiProviderId(value) ? value : "openai";
}

export function providerOr(id: AiProviderId): AiProvider {
  return BY_ID.get(id) ?? (AI_PROVIDERS[0] as AiProvider);
}

/** The provider whose id is `value`, defensively: an unknown one is OpenAI, never a crash. */
export function providerOf(value: unknown): AiProvider {
  return providerOr(aiProviderOf(value));
}

/** The model a provider uses when the reader has not named one; "" when there is no default. */
export function defaultModelOf(provider: AiProvider): string {
  return provider.models[0] ?? "";
}

/**
 * The chosen model per provider, cleaned.
 *
 * One map so switching providers keeps each one's choice, like `readerScale` keys page size per
 * title. Unknown provider ids are dropped, values are trimmed and capped at a sane length.
 */
export function aiModelsOf(value: unknown): Record<string, string> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [id, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isAiProviderId(id)) continue;
    if (typeof raw !== "string") continue;
    const model = raw.trim().slice(0, 200);
    if (model !== "") out[id] = model;
  }
  return out;
}

/** The custom provider's base URL, cleaned: https(s) only, no trailing slash, or "" for none. */
export function aiBaseUrlOf(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.trim().replace(/\/+$/, "").slice(0, 300);
  return /^https?:\/\/[^\s]+$/i.test(text) ? text : "";
}

/** The model a call uses: the stored one if any, else the provider's default. "" if it has none. */
export function chosenModelOf(provider: AiProvider, stored: unknown): string {
  const model = typeof stored === "string" ? stored.trim() : "";
  if (model !== "") return model;
  return defaultModelOf(provider);
}

/** The base URL a call uses: the provider's own, or the reader's for `custom`. */
export function baseUrlOf(provider: AiProvider, customBaseUrl: unknown): string {
  if (provider.id !== "custom") return provider.baseUrl;
  return aiBaseUrlOf(customBaseUrl);
}

/** Everything one provider call needs. Built by `client.ts`; injectable for tests. */
export interface AiPrompt {
  prompt: string;
  /** Instructions above the prompt; becomes a system message on the wires that have one. */
  system?: string;
  maxTokens?: number;
  temperature?: number;
}

export interface BuiltRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
}

const DEFAULT_MAX_TOKENS = 1024;

/** Wire formats check these themselves; the callers pass what the reader typed. */
function trimmedPrompt(prompt: AiPrompt): string {
  const text = (prompt.prompt ?? "").trim();
  if (text === "") throw new AiError("not-configured", "There is nothing to ask the AI.");
  return text;
}

/**
 * One provider call, spelled for its wire.
 *
 * Pure on purpose: a test hands in a provider, a model and a key and reads back the URL, headers
 * and body — every provider's shape is pinned without a network.
 */
export function buildRequest(
  provider: AiProvider,
  model: string,
  key: string,
  prompt: AiPrompt,
  baseUrl: string = provider.baseUrl,
): BuiltRequest {
  const text = trimmedPrompt(prompt);
  const secret = key.trim();
  if (secret === "") {
    throw new AiError("no-key", `No ${provider.label} key is saved. Add one in Settings → AI.`);
  }
  const chosen = model.trim();
  if (chosen === "") {
    throw new AiError(
      "not-configured",
      provider.id === "custom"
        ? "Enter a model name for the custom provider in Settings → AI."
        : `Choose a model for ${provider.label} in Settings → AI.`,
    );
  }
  // Only `custom` may point anywhere else: every other provider keeps its own fixed base.
  const chosenBase = provider.id === "custom" ? baseUrl : provider.baseUrl;
  const base = chosenBase.trim().replace(/\/+$/, "");
  if (base === "") {
    throw new AiError("not-configured", "The custom provider needs a base URL in Settings → AI.");
  }

  const system = typeof prompt.system === "string" && prompt.system.trim() !== "" ? prompt.system.trim() : "";
  const maxTokens =
    typeof prompt.maxTokens === "number" && Number.isFinite(prompt.maxTokens)
      ? Math.max(1, Math.floor(prompt.maxTokens))
      : DEFAULT_MAX_TOKENS;
  const temperature =
    typeof prompt.temperature === "number" && Number.isFinite(prompt.temperature) ? prompt.temperature : undefined;

  if (provider.wire === "anthropic") {
    // Anthropic requires `max_tokens`, and a browser/WebView request needs its direct-browser header.
    return {
      url: `${base}/v1/messages`,
      headers: {
        "content-type": "application/json",
        "x-api-key": secret,
        "anthropic-version": "2023-06-01",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model: chosen,
        max_tokens: maxTokens,
        messages: [{ role: "user", content: text }],
        ...(system === "" ? {} : { system }),
        ...(temperature === undefined ? {} : { temperature }),
      }),
    };
  }

  if (provider.wire === "gemini") {
    const generation: Record<string, unknown> = {};
    if (temperature !== undefined) generation.temperature = temperature;
    if (prompt.maxTokens !== undefined) generation.maxOutputTokens = maxTokens;
    return {
      url: `${base}/models/${encodeURIComponent(chosen)}:generateContent`,
      headers: { "content-type": "application/json", "x-goog-api-key": secret },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text }] }],
        ...(system === "" ? {} : { systemInstruction: { parts: [{ text: system }] } }),
        ...(Object.keys(generation).length === 0 ? {} : { generationConfig: generation }),
      }),
    };
  }

  const messages: Array<{ role: string; content: string }> = [];
  if (system !== "") messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: text });
  return {
    url: `${base}/chat/completions`,
    headers: { "content-type": "application/json", authorization: `Bearer ${secret}` },
    body: JSON.stringify({
      model: chosen,
      messages,
      max_tokens: maxTokens,
      ...(temperature === undefined ? {} : { temperature }),
    }),
  };
}

/** Any text part of an OpenAI-style `message.content` (a string, or a list of parts). */
function openaiText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) =>
        part !== null && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
          ? ((part as { text: string }).text)
          : "",
      )
      .join("");
  }
  return "";
}

/**
 * The answer text from a provider's JSON body.
 *
 * Every shape is tried by the provider's own wire, never by guessing: a reply with no text in it
 * is a malformed answer, not an empty success.
 */
export function readAnswer(provider: AiProvider, payload: unknown): string {
  const data = payload !== null && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  let text = "";

  if (provider.wire === "anthropic") {
    const content = data.content;
    if (Array.isArray(content)) {
      text = content
        .map((block) =>
          block !== null && typeof block === "object"
            ? openaiText((block as { text?: unknown }).text)
            : "",
        )
        .join("");
    }
  } else if (provider.wire === "gemini") {
    const candidates = data.candidates;
    const first = Array.isArray(candidates) ? candidates[0] : undefined;
    const parts = first !== null && typeof first === "object"
      ? ((first as { content?: { parts?: unknown } }).content?.parts)
      : undefined;
    if (Array.isArray(parts)) {
      text = parts
        .filter((part) => !(part !== null && typeof part === "object" && (part as { thought?: unknown }).thought === true))
        .map((part) =>
          part !== null && typeof part === "object" && typeof (part as { text?: unknown }).text === "string"
            ? (part as { text: string }).text
            : "",
        )
        .join("");
    }
    if (text.trim() === "" && first !== null && typeof first === "object") {
      const block = (first as { finishReason?: unknown }).finishReason;
      if (typeof block === "string" && block !== "STOP") {
        throw new AiError("malformed", `${provider.label} stopped without text (${block}).`);
      }
    }
  } else {
    const choices = data.choices;
    const first = Array.isArray(choices) ? choices[0] : undefined;
    if (first !== null && typeof first === "object") {
      const message = (first as { message?: { content?: unknown } }).message;
      text = openaiText(message?.content);
    }
  }

  const answer = text.trim();
  if (answer === "") {
    throw new AiError("malformed", `${provider.label} answered with no text this app could read.`);
  }
  return answer;
}

/** The provider's own error sentence inside a JSON error body, if there is one. */
export function readError(payload: unknown): string | null {
  if (payload === null || typeof payload !== "object") return null;
  const data = payload as Record<string, unknown>;
  const error = data.error;
  if (error !== null && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim() !== "") return message.trim();
  }
  if (typeof error === "string" && error.trim() !== "") return error.trim();
  if (typeof data.message === "string" && data.message.trim() !== "") return data.message.trim();
  return null;
}

/**
 * The key out of any sentence that leaves this module.
 *
 * Provider errors are usually about the model or the account, not the key — but a debug echo of
 * the request must never reach a notice, so a copy of the key is replaced even when it only
 * happens to appear.
 */
export function redact(text: string, key: string): string {
  const secret = key.trim();
  if (secret.length < 6) return text;
  return text.split(secret).join("[key]");
}

/** How a failed HTTP status reads to the reader. The provider's own words are kept, shortened. */
export function httpError(provider: AiProvider, status: number, detail: string | null, key: string): AiError {
  let head: string;
  if (status === 401 || status === 403) {
    head = `${provider.label} refused the key (HTTP ${status}). Check the saved key in Settings → AI.`;
  } else if (status === 429) {
    head = `${provider.label} rate-limited the request (HTTP 429). Try again later.`;
  } else if (status === 404) {
    head = `${provider.label} could not find that model (HTTP 404). Check the model name in Settings → AI.`;
  } else {
    head = `${provider.label} answered HTTP ${status}.`;
  }
  const said = detail === null ? "" : redact(detail, key).replace(/\s+/g, " ").trim().slice(0, 200);
  return new AiError("http", said === "" ? head : `${head} ${said}`, status);
}
