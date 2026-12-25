# Bring-your-own-key AI (optional)

HardlyTracking can call an AI provider with **your own key**. The feature is optional and does
nothing until you set it up: a provider, a model, and a key saved on the device.

> **Calls happen only on an explicit action.** There is no background call, no timer, no boot
> step and no automatic tagging. The Settings panel sends a request only when you press **Test
> connection**; the title-tag action and character research send one only when you press them.

## Where it lives

| Piece | File |
| --- | --- |
| Provider catalogue, request shapes, answer parsing, redaction | `src/lib/ai/providers.ts` |
| The one network call (`askWith`, `pingWith`) | `src/lib/ai/request.ts` |
| Key storage seam and the honest "where is it" sentence | `src/lib/ai/secrets.ts` |
| Settings + saved key → a call (`askAi`, `testAiConnection`, `suggestTags`) | `src/lib/ai/client.ts` |
| Title-tag prompt and parser (pure) | `src/lib/ai/tags.ts` |
| Settings → AI panel | `src/components/AiPanel.svelte` |

Preferences (in the library DB, so they travel with an export): `settings.aiProvider`,
`settings.aiModel` (one model per provider id), `settings.aiBaseUrl` (custom provider only).
A key is **not** a preference — see below.

## Providers and model

Settings → **AI** offers OpenAI, Anthropic, Google Gemini, OpenRouter and **Custom**
(any OpenAI-compatible endpoint: you give its base URL, e.g. `https://host/v1`). The model field
suggests the provider's common models and accepts any model id the account can use; empty means
the provider's default (shown as the placeholder). The chosen model is remembered per provider, so
switching providers does not lose each one's choice.

Wires:

- OpenAI / OpenRouter / Custom — `POST {base}/chat/completions`, `Authorization: Bearer …`.
- Anthropic — `POST https://api.anthropic.com/v1/messages`, `x-api-key`, `anthropic-version:
  2023-06-01`, and `anthropic-dangerous-direct-browser-access: true` (without it a browser or
  WebView call is refused by CORS). `max_tokens` is always sent because the API requires it.
- Gemini — `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`,
  `x-goog-api-key` header. The `?key=` query form is deliberately not used: it would put the key
  in a URL and therefore in logs.

## Where the key is kept — and the plain limitation

One seam, two answers. The Settings panel always prints which one answered (`aiPlacement().note`).

| Platform | Store | Guarantee |
| --- | --- | --- |
| Android shell (Capacitor) | **Android Keystore** — AES/GCM with a Keystore-held key, ciphertext in a private prefs file | The key is not extractable from the device; ciphertext on its own is worth nothing. |
| iOS shell (Capacitor) | **iOS Keychain** — generic password, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` | Device-only: not synced to iCloud Keychain and not carried in a device backup. |
| Browser tab / PWA, Tauri desktop | **local storage** of that origin (the browser profile, or the app window's own webview data) | **Unencrypted** at rest. Anyone who can use that device or open that storage can read the key. This is the documented limitation when only local storage exists. |
| A native build made before the plugin existed | Native bridge refuses → falls back to local storage (a key saved earlier still works) | Same limitation, and the panel says local storage rather than claiming a keychain. |

What holds in every case:

- The key is never written to the library database: not in a backup export, not in a HardlySync
  document, not in a notice, not in a log line. The only place it is stored is the secret store above.
- The key never appears in a request URL, and every error sentence is passed through `redact()`
  before it can become a UI message.
- There is one saved key per provider (secret name = provider id). **Forget key** removes it from
  every store — native and device — and the app reads it back only when a call needs it.
- On a shared device, especially in a browser build, use **Forget key** when you are done.

### Native implementation

- Android: `android/app/src/main/java/ing/hardlysleep/hardlytracking/SecretStorePlugin.java`,
  registered in `MainActivity.onCreate` before `super.onCreate` (a plugin registered after the
  bridge exists is not in the bridge). The Gradle build compiles it; same Keystore+AES/GCM pattern
  HardlyReader's `SecureStore.kt` uses, written in Java for this shell.
- iOS: `plugins/mihon-runtime/ios/Classes/SecretStorePlugin.swift` (`@objc(SecretStorePlugin)`,
  jsName `SecretStore`). `cap sync` scans the app's one local iOS Capacitor package
  (`plugins/mihon-runtime`) for `@objc(...)` classes and writes each into `packageClassList`; the
  pod's `source_files` glob compiles every file under `ios/Classes`. **This Swift file is unbuilt on
  Linux** — no Xcode here — so the next iOS build is what proves it; until then an IPA keeps the
  honest local-storage answer.

## Using it

- **Title tags** stay local and per source: `suggestTags(title, { existing })` asks for a JSON
  array and `parseTags` cleans it; the caller stores them in this app's own database. They are not
  part of any character export pack, because the same title at two sources rarely agrees on a
  vocabulary.
- **Character research** (`src/lib/characters/researchAi.ts`) builds on
  `askAi({ system, prompt, maxTokens })` — one explicit call, the answer text back, every failure
  a typed `AiError` (`no-key`, `not-configured`, `cancelled`, `network`, `http` with status,
  `malformed`). The series page's Research characters button is its only caller.
- **Test connection** (`testAiConnection`) sends one tiny request with the saved key and the
  chosen model so a mistake shows in Settings rather than inside a feature.

## Proof

- `tests/unit/ai-byok.test.mjs` — provider defaults/normalisers, every wire's request (URL,
  headers, body), answer reading per provider, malformed/empty answers, redaction, HTTP status
  phrasing, `askWith` success and every failure kind with a fake fetcher, abort before the network,
  the ping, and the tag prompt/parser.
- `tests/unit/ai-secrets.test.mjs` — device store round-trip and prefix, storage failure, native
  bridge (Keychain/Keystore) winning and cleaning the old page copy, absent plugin falling back to
  device storage, placement probe being read-only, no-storage answer, Forget clearing both stores.
- No test contacts a real provider and no real key is used.
