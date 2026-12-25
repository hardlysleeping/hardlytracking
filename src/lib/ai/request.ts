/**
 * One explicit, user-triggered AI call.
 *
 * This is the only place in the feature that touches the network, and it never runs on its own:
 * the Settings panel's Test button and the actions that use AI call `askWith` (through `client.ts`)
 * when the reader presses them. No effect, no boot step and no timer calls it.
 *
 * The fetch goes through `src/api/transport.ts` so the desktop shell's CORS-free HTTP plugin is
 * used there, and plain `fetch` in a browser tab and in the Capacitor shells (whose `CapacitorHttp`
 * patch sends it through the native client). The response is read back by the provider's wire and
 * every failure is an `AiError` whose message has already been through `redact()`.
 */
import { transport, type Transport } from "../../api/transport";
import {
  AiError,
  buildRequest,
  chosenModelOf,
  httpError,
  providerOr,
  readAnswer,
  readError,
  redact,
  type AiPrompt,
  type AiProviderId,
} from "./providers";

/** The provider, model and key a call runs with. `client.ts` builds it from Settings and storage. */
export interface AiTarget {
  provider: AiProviderId;
  /** The chosen model, or "" to use the provider's default. */
  model: string;
  /** The reader's base URL; only the `custom` provider reads it. */
  baseUrl: string;
  key: string;
}

export interface AskOptions extends AiPrompt {
  signal?: AbortSignal;
}

class CancelledError extends AiError {
  constructor() {
    super("cancelled", "The request was cancelled.");
  }
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) return true;
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

/**
 * Ask a provider one question and return its text.
 *
 * Failures are typed `AiError`s: `no-key`, `not-configured`, `cancelled`, `network`, `http` (with
 * the status) or `malformed`. The key is redacted from any message built here.
 */
export async function askWith(
  target: AiTarget,
  options: AskOptions,
  fetcher: Transport = transport,
): Promise<string> {
  const provider = providerOr(target.provider);
  const model = chosenModelOf(provider, target.model);
  const { signal, ...prompt } = options;

  if (signal?.aborted === true) throw new CancelledError();

  const request = buildRequest(provider, model, target.key, prompt, target.baseUrl);
  let response: Response;
  try {
    response = await fetcher(request.url, {
      method: "POST",
      headers: request.headers,
      body: request.body,
      signal,
    });
  } catch (error) {
    if (isAbort(error, signal)) throw new CancelledError();
    const said = error instanceof Error ? error.message : String(error);
    throw new AiError(
      "network",
      `${provider.label} could not be reached. ${redact(said, target.key).slice(0, 200)}`.trim(),
    );
  }

  let raw = "";
  try {
    raw = await response.text();
  } catch (error) {
    if (isAbort(error, signal)) throw new CancelledError();
    raw = "";
  }

  let payload: unknown = undefined;
  try {
    payload = JSON.parse(raw);
  } catch {
    payload = undefined;
  }

  if (!response.ok) {
    const detail = payload === undefined ? (raw.trim() === "" ? null : raw) : readError(payload);
    throw httpError(provider, response.status, detail, target.key);
  }

  if (payload === undefined) {
    throw new AiError("malformed", `${provider.label} answered with something that was not JSON.`);
  }
  return readAnswer(provider, payload);
}

/** The small call behind Settings → AI's Test button: proof the key and model work, nothing else. */
export async function pingWith(target: AiTarget, fetcher: Transport = transport): Promise<string> {
  return askWith(
    target,
    {
      system: "You are a connection check. Reply with the single word: ok",
      prompt: "ok",
      maxTokens: 16,
      temperature: 0,
    },
    fetcher,
  );
}
