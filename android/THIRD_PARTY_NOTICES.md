# Third-party code in the Android build

The Android shell loads Mihon/Komikku extension APKs natively with ART. The extension services
(`eu.kanade.tachiyomi.*`) are an Android/JVM API that has to exist in the host app, and the loader
is Mihon's model; this directory therefore carries adapted copies of open-source code. The Apache
2.0 and MPL-2.0 obligations are met by this notice and the attribution in each file's header.

| Source | Licence | What is derived from it |
|---|---|---|
| [mihonapp/mihon](https://github.com/mihonapp/mihon) | Apache-2.0 | `app/src/main/kotlin/ing/hardlysleep/hardlytracking/extensions/MihonExtensionLoader.kt` (port of `app/src/main/java/eu/kanade/tachiyomi/extension/util/ExtensionLoader.kt`: package/feature discovery, metadata keys, lib-version gate, signing-key history and no-downgrade checks, private `.ext` install); `DelegateLastClassLoaderCompat.kt` (port of `mihon/data/dalvik/DelegateLastClassLoaderCompat.kt`); `MihonInjekt.kt` (Injekt scope, modelled on `MetroInjektRegistrar`); `app/src/main/kotlin/eu/kanade/tachiyomi/**` — the `source-api` interfaces and their host implementations (`Source`, `CatalogueSource`, `ConfigurableSource`, `SourceFactory`, `HttpSource`, models, `NetworkHelper`, `OkHttpExtensions`, `Requests`, `AppInfo`); the three interceptors in `network/Interceptors.kt` |
| [keiyoushi/extensions-lib](https://github.com/keiyoushi/extensions-lib) and [keiyoushi/extensions-source](https://github.com/keiyoushi/extensions-source) | Apache-2.0 | the extensions-lib 1.6 API signatures and stub shapes the `eu.kanade.tachiyomi.*` classes implement; the extensions' client contract those classes honour |
| [Suwayomi-Server](https://github.com/Suwayomi/Suwayomi-Server) | MPL-2.0 | host bodies for `NetworkHelper` (OkHttp client + cookie jar), the `await`/`awaitSuccess` bridges in `OkHttpExtensions`, and the `Filter` model (`Filter.kt`) |

This project's own code in `app/src/main/java/ing/hardlysleep/hardlytracking/` is the Capacitor
plumbing (`MihonRuntimePlugin`, `DalvikServer.kt` — the `/dalvik` protocol and image proxy),
`MihonHost.kt` (method dispatch, preference/header application, JSON shaping), and the image broker.

The extension APKs themselves are installed by the user from repositories the user adds. Nothing in
this directory ships an extension, a source, or a catalogue. The host carries no extension
signing-key allowlist (Mihon's trust store is not part of this app): an extension the user installs
or copies is accepted once its APK is signed, recorded by signature hash, and its update must carry
the same signing key and not lower the version code.
