<script lang="ts">
  /**
   * Settings → AI: the optional BYOK provider, model and key.
   *
   * Three things are deliberately visible rather than implied: which provider and model a call
   * will use, whether a key is saved, and where that key actually lives on this device. The last
   * one is `aiPlacement().note` — the real answer for this build (a Keychain/Keystore on the phone
   * shells, plain local storage in a browser or the desktop webview), never a generic promise.
   *
   * Nothing here runs on mount except reading: whether a key is saved and which store it would go
   * to. The only network call is the Test button, and it happens once, on click.
   */
  import { onMount } from "svelte";
  import { settings } from "../state/settings.svelte";
  import { AI_PROVIDERS, defaultModelOf, providerOr, type AiProviderId } from "../lib/ai/providers";
  import { aiPlacement, type AiPlacement } from "../lib/ai/secrets";
  import {
    forgetAiKey,
    hasAiKey,
    saveAiKey,
    savedAiKeyTail,
    testAiConnection,
  } from "../lib/ai/client";

  const provider = $derived(providerOr(settings.aiProvider));
  /** The model name typed for this provider; empty means the provider's default placeholder is used. */
  let modelDraft = $state("");
  /** The custom provider's base URL, as typed; committed on blur because half a URL is not valid yet. */
  let baseUrlDraft = $state("");
  let keyInput = $state("");
  let hasSavedKey = $state(false);
  let savedTail = $state<string | null>(null);
  let placement = $state<AiPlacement | null>(null);
  let busy = $state<"key" | "forget" | "test" | null>(null);
  let status = $state<{ ok: boolean; text: string } | null>(null);

  async function refreshKey(): Promise<void> {
    hasSavedKey = await hasAiKey();
    savedTail = hasSavedKey ? await savedAiKeyTail() : null;
  }

  onMount(() => {
    modelDraft = settings.aiModel[settings.aiProvider] ?? "";
    baseUrlDraft = settings.aiBaseUrl;
    void (async () => {
      placement = await aiPlacement();
      await refreshKey();
    })();
  });

  async function chooseProvider(id: AiProviderId): Promise<void> {
    if (settings.aiProvider === id) return;
    settings.set("aiProvider", id);
    modelDraft = settings.aiModel[id] ?? "";
    keyInput = "";
    status = null;
    await refreshKey();
  }

  function commitModel(): void {
    const next = { ...settings.aiModel };
    const value = modelDraft.trim();
    if (value === "") delete next[settings.aiProvider];
    else next[settings.aiProvider] = value;
    settings.set("aiModel", next);
  }

  function commitBaseUrl(): void {
    settings.set("aiBaseUrl", baseUrlDraft);
    baseUrlDraft = settings.aiBaseUrl;
  }

  async function saveKey(): Promise<void> {
    if (busy !== null) return;
    if (keyInput.trim() === "") {
      status = { ok: false, text: "Paste a key first." };
      return;
    }
    busy = "key";
    try {
      const saved = await saveAiKey(keyInput);
      if (!saved) {
        status = {
          ok: false,
          text:
            placement?.store === "none"
              ? "This build has nowhere to keep a key, so it was not saved."
              : "The key could not be saved on this device.",
        };
        return;
      }
      keyInput = "";
      await refreshKey();
      status = {
        ok: true,
        text: `Key saved for ${provider.label}. Nothing is sent until you press Test connection or use an AI action.`,
      };
    } finally {
      busy = null;
    }
  }

  async function forgetKey(): Promise<void> {
    if (busy !== null) return;
    busy = "forget";
    try {
      await forgetAiKey();
      await refreshKey();
      status = { ok: true, text: `The saved ${provider.label} key was removed from this device.` };
    } finally {
      busy = null;
    }
  }

  async function testConnection(): Promise<void> {
    if (busy !== null) return;
    busy = "test";
    status = null;
    try {
      await testAiConnection();
      const model = settings.aiModel[settings.aiProvider] ?? defaultModelOf(provider) ?? "";
      status = {
        ok: true,
        text: `${provider.label} answered${model === "" ? "" : ` using ${model}`}. The key and model work.`,
      };
    } catch (error) {
      status = { ok: false, text: error instanceof Error ? error.message : String(error) };
    } finally {
      busy = null;
    }
  }
</script>

<p class="hint intro">
  Optional: bring your own provider key. Nothing is sent anywhere unless you press a button here or
  use an AI action — there are no background calls.
</p>

<div class="row">
  <span>Provider</span>
  <div class="chips">
    {#each AI_PROVIDERS as option (option.id)}
      <button
        class="chip"
        class:on={settings.aiProvider === option.id}
        aria-pressed={settings.aiProvider === option.id}
        onclick={() => chooseProvider(option.id)}
      >
        {option.label}
      </button>
    {/each}
  </div>
</div>
<p class="hint">{provider.hint}</p>

<label class="fieldrow" for="ai-model">
  <span class="flabel">
    Model
    <em class="sub">
      {#if provider.models.length > 0}
        Pick a suggestion or type any model id your account can use. Empty uses {defaultModelOf(provider)}.
      {:else}
        The model id this endpoint expects.
      {/if}
    </em>
  </span>
  <input
    id="ai-model"
    class="field"
    type="text"
    list="ai-models"
    placeholder={defaultModelOf(provider) || "model name"}
    bind:value={modelDraft}
    onchange={commitModel}
    onblur={commitModel}
    autocomplete="off"
    autocapitalize="none"
    spellcheck="false"
    disabled={busy !== null}
  />
  <datalist id="ai-models">
    {#each provider.models as suggestion (suggestion)}
      <option value={suggestion}></option>
    {/each}
  </datalist>
</label>

{#if provider.id === "custom"}
  <label class="fieldrow" for="ai-base-url">
    <span class="flabel">
      Base URL
      <em class="sub">The OpenAI-compatible endpoint, including its version path (for example https://host/v1).</em>
    </span>
    <input
      id="ai-base-url"
      class="field"
      type="url"
      inputmode="url"
      placeholder="https://host/v1"
      bind:value={baseUrlDraft}
      onchange={commitBaseUrl}
      onblur={commitBaseUrl}
      autocomplete="off"
      autocapitalize="none"
      spellcheck="false"
      disabled={busy !== null}
    />
  </label>
{/if}

<div class="fieldrow">
  <label class="flabel" for="ai-key">
    API key
    <em class="sub">
      {#if hasSavedKey}
        A key is saved for {provider.label}{savedTail === null ? "" : `, ending ${savedTail}`}. Paste a new one to
        replace it.
      {:else}
        No key saved for {provider.label} yet.
      {/if}
    </em>
  </label>
  <div class="keyline">
    <input
      id="ai-key"
      class="field"
      type="password"
      placeholder={hasSavedKey ? "Paste a new key to replace it" : `Paste your ${provider.label} key`}
      bind:value={keyInput}
      autocomplete="off"
      autocapitalize="none"
      autocorrect="off"
      spellcheck="false"
      disabled={busy !== null}
    />
    <button class="btn" onclick={saveKey} disabled={busy !== null}>
      {busy === "key" ? "Saving…" : "Save key"}
    </button>
    {#if hasSavedKey}
      <button class="btn ghost" onclick={forgetKey} disabled={busy !== null}>
        {busy === "forget" ? "Removing…" : "Forget key"}
      </button>
    {/if}
  </div>
</div>

{#if placement !== null}
  <p class="hint storage">{placement.note}</p>
{/if}

<div class="row connection">
  <span>
    Connection
    <em class="sub">Sends one tiny request to check the saved key and model. Only when you press it.</em>
  </span>
  <button class="btn" onclick={testConnection} disabled={busy !== null || !hasSavedKey}>
    {busy === "test" ? "Testing…" : "Test connection"}
  </button>
</div>

{#if status !== null}
  <p class="hint result" class:ok={status.ok} class:bad={!status.ok} role="status">{status.text}</p>
{/if}

<p class="hint">
  Used for title tags (kept on this device, per source) and character research — each only when you
  press its action. The key is never part of an export, a backup or sync.
</p>

<style>
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--s3);
    min-height: 44px;
    font-size: var(--t-md);
  }

  .connection {
    margin-top: var(--s2);
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--s2);
  }

  .fieldrow {
    display: grid;
    gap: var(--s2);
    padding: var(--s2) 0;
    font-size: var(--t-md);
  }

  .flabel {
    display: block;
  }

  .keyline {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--s2);
  }

  .field {
    box-sizing: border-box;
    flex: 1 1 14rem;
    min-width: 0;
    min-height: 40px;
    padding: 0 var(--s3);
    border: 1px solid var(--line);
    border-radius: var(--r1);
    background: var(--surface-2);
    color: var(--text-1);
    /* 16px stops iOS Safari zooming the page when a field is focused. */
    font-size: 16px;
    font-family: inherit;
  }

  .field::placeholder {
    color: var(--text-3);
  }

  .field:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  .hint {
    margin: var(--s2) 0 0;
    font-size: var(--t-xs);
    color: var(--text-3);
    line-height: 1.6;
    max-width: 62ch;
  }

  .hint.intro {
    margin-top: 0;
  }

  .storage {
    margin-top: var(--s3);
  }

  .result {
    color: var(--text-2);
  }

  .result.ok {
    color: var(--success);
  }

  .result.bad {
    color: var(--danger);
  }

  .sub {
    display: block;
    margin-top: 2px;
    font-style: normal;
    font-size: var(--t-xs);
    color: var(--text-3);
    line-height: 1.5;
    max-width: 52ch;
  }
</style>
