/**
 * The app's side of the AI feature: Settings plus the stored key become one call.
 *
 * This is the module every AI-powered action imports. It is the only one that reads
 * `settings.ai*` and the key store, and it never runs anything by itself — the caller decides when
 * (Settings → AI's Test button, `suggestTags` from a title's tags action, character research from
 * its own button). No load path and no timer reaches it.
 *
 * The key name under the secret store is the provider id: one saved key per provider, so switching
 * between OpenAI and OpenRouter never overwrites the other one.
 */
import { settings } from "../../state/settings.svelte";
import { AiError, defaultModelOf, providerOr, type AiProviderId } from "./providers";
import { askWith, pingWith, type AiTarget, type AskOptions } from "./request";
import { secretGet, secretRemove, secretSet } from "./secrets";
import { parseTags, tagPrompt } from "./tags";

/** The provider and model currently chosen in Settings, without any key. */
export function aiTargetOf(providerId: AiProviderId = settings.aiProvider): Omit<AiTarget, "key"> {
  const provider = providerOr(providerId);
  const stored = settings.aiModel[providerId];
  return {
    provider: providerId,
    model: typeof stored === "string" && stored.trim() !== "" ? stored.trim() : defaultModelOf(provider),
    baseUrl: provider.id === "custom" ? settings.aiBaseUrl : "",
  };
}

/** Is a key saved for this provider on this device? */
export async function hasAiKey(providerId: AiProviderId = settings.aiProvider): Promise<boolean> {
  return (await secretGet(providerId)) !== null;
}

/**
 * The last four characters of the saved key, for the panel's "saved, ending abcd" line.
 *
 * Only the tail leaves the store's value; the whole key never enters component state. A key too
 * short to hide a tail answers null.
 */
export async function savedAiKeyTail(providerId: AiProviderId = settings.aiProvider): Promise<string | null> {
  const key = await secretGet(providerId);
  if (key === null) return null;
  return key.length > 8 ? key.slice(-4) : null;
}

/** Saves a key for the provider. False means this build has nowhere to write it. */
export async function saveAiKey(
  value: string,
  providerId: AiProviderId = settings.aiProvider,
): Promise<boolean> {
  const key = value.trim();
  if (key === "") return false;
  return secretSet(providerId, key);
}

/** Removes the saved key for the provider from every store it could be in. */
export async function forgetAiKey(providerId: AiProviderId = settings.aiProvider): Promise<void> {
  await secretRemove(providerId);
}

/** Reads the saved key and builds the full target, or throws a readable `no-key` error. */
async function resolveTarget(providerId: AiProviderId): Promise<AiTarget> {
  const provider = providerOr(providerId);
  const key = await secretGet(providerId);
  if (key === null) {
    throw new AiError("no-key", `No ${provider.label} key is saved. Add one in Settings → AI.`);
  }
  return { ...aiTargetOf(providerId), key };
}

/** One explicit call with the saved key. Throws `AiError` on every failure; never carries the key. */
export async function askAi(options: AskOptions & { provider?: AiProviderId }): Promise<string> {
  const { provider, ...ask } = options;
  const target = await resolveTarget(provider ?? settings.aiProvider);
  return askWith(target, ask);
}

/** Settings → AI's Test button: proves the saved key and model answer, with one tiny call. */
export async function testAiConnection(providerId: AiProviderId = settings.aiProvider): Promise<string> {
  const target = await resolveTarget(providerId);
  return pingWith(target);
}

/**
 * Tags suggested for a title by the saved provider.
 *
 * Tags come back only for the caller to store; nothing here writes them anywhere, and nothing here
 * is called on page load — a reader presses the tag action.
 */
export async function suggestTags(
  title: string,
  options: { existing?: readonly string[]; provider?: AiProviderId; signal?: AbortSignal } = {},
): Promise<string[]> {
  const answer = await askAi({
    system: "You tag a personal comic library. You answer with a JSON array of lowercase tag strings and nothing else.",
    prompt: tagPrompt(title, options.existing ?? []),
    maxTokens: 300,
    temperature: 0,
    provider: options.provider,
    signal: options.signal,
  });
  return parseTags(answer);
}
