# The Android shell

HardlyTracking's phone build is the same Svelte app in a Capacitor WebView — `capacitor.config.ts`
plus the generated `android/` project — published as a signed, universal APK on the release page:

```
HardlyTracking_<version>_android.apk     # package ing.hardlysleep.hardlytracking, minSdk 24, targetSdk 35
```

`android/` is a normal Capacitor Android project (`npx cap add android` created it), so it is edited
through `android/app/build.gradle`, the manifest and `res/` — not hand-maintained Java, except where
noted below.

An APK is proven by its bytes (`aapt2 dump badging`, `apksigner verify --print-certs`, the web
assets inside the zip) and, for the native code, on an Android emulator. The `ht` AVD (API 35,
x86_64) boots on this box with `-gpu guest` — the default swiftshader renderer segfaulted in its
RenderThread; install the debug APK, start `MihonRuntime` through the WebView DevTools bridge
(`adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`), then talk to the `/dalvik`
loopback through `adb forward tcp:8747 tcp:8747`. A physical phone is unproven until one runs it.

## Version, and why it comes from package.json

`android/app/build.gradle` reads `package.json` and stamps both fields:

- `versionName` = the semver in `package.json` (`0.7.3`)
- `versionCode` = `major*10000 + minor*100 + patch` (`703`)

Android refuses an update whose `versionCode` is not higher than the installed one, so this keeps the
phone build honest with the desktop installers and the IPA without a fifth file to bump. A manual
`versionCode` in gradle is how an update silently refuses to install.

## Signing

The keystore is the app's identity: an APK only installs over an existing one signed with the same
key, so losing it means every install must be uninstalled first. It lives **outside the repo** and is
never committed (`*.jks`, `*.keystore`, `keystore.properties` are in `android/.gitignore`).

| Where | What |
| --- | --- |
| `~/.android-keys/hardlytracking-release.jks` | the key (RSA 4096, alias `hardlytracking`, 10 000 days) |
| `~/.android-keys/hardlytracking.properties` | store/key password and path — the source of truth locally |
| `android/keystore.properties` | a git-ignored copy in the shape gradle reads |
| repository secrets | `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEYSTORE_ALIAS`, `ANDROID_KEYSTORE_KEY_PASSWORD` |

`build.gradle` reads the path and passwords from environment variables first
(`ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEYSTORE_ALIAS`,
`ANDROID_KEYSTORE_KEY_PASSWORD`) and falls back to `android/keystore.properties`. With neither, the
release build still compiles but comes out unsigned — installable nowhere, which is why CI refuses to
upload anything `apksigner` cannot verify.

Back the `.jks` up somewhere that is not this machine. There is no recovery.

## Build it locally

JDK **21** is required: Capacitor 7's Android plugins are compiled against a 21 toolchain and JDK 17
fails with `Cannot find a Java installation … {languageVersion=21}`. Temurin 21 lives at
`~/.local/java/jdk-21.0.13+9` (17 stays for other work).

```bash
cd ~/apps/hardlytracking
npm run build && npx cap sync android
export JAVA_HOME=$HOME/.local/java/jdk-21.0.13+9
export ANDROID_HOME=$HOME/Android/sdk
export ANDROID_KEYSTORE_PATH=$HOME/.android-keys/hardlytracking-release.jks
export ANDROID_KEYSTORE_ALIAS=hardlytracking
export ANDROID_KEYSTORE_PASSWORD=$(grep -oP '(?<=storePassword=).*' ~/.android-keys/hardlytracking.properties)
cd android && ./gradlew assembleRelease --no-daemon
```

Output: `android/app/build/outputs/apk/release/app-release.apk` (~4 MB — the APK carries the web
bundle and the native extension host, not a JVM; extension APKs are installed by the app itself, see
below).

Prove it without a device:

```bash
BT=$ANDROID_HOME/build-tools/37.0.0
$BT/aapt2 dump badging app-release.apk | head -4
$BT/apksigner verify --print-certs app-release.apk | head -3
unzip -l app-release.apk | grep assets/public/index.html
adb install -r app-release.apk      # with a device attached
```

A debug-signed APK and this release-signed one cannot replace each other: `adb uninstall
ing.hardlysleep.hardlytracking` first when switching.

## On-device extension host (native Mihon loader)

The Android shell runs Mihon/Komikku extension APKs itself, with ART — no paired PC, no JVM, no
emulation. The app carries the extensions-lib 1.6 API as real Kotlin classes, a port of Mihon's
loader, and the same `/dalvik` protocol M-Extension-Server answers, behind the `MihonRuntime`
Capacitor plugin. The web app needs no Android branch: `src/lib/mihon-runtime.ts` starts the
plugin, and `DalvikClient` talks to `http://127.0.0.1:<port>` as it does to any other host.

- `android/app/src/main/kotlin/eu/kanade/tachiyomi/**` — source-api 1.6 host implementations:
  `Source`, `CatalogueSource` (suspend defaults bridging the deprecated RxJava `fetch*` methods),
  `HttpSource` (both the deprecated `fetch*` and the 1.6 suspend fetchers), `ConfigurableSource`,
  models (`SManga`, `SChapter`, `Page`, `Filter`, `FilterList`, `MangasPage`, `SMangaUpdate`),
  `NetworkHelper`, `OkHttpExtensions` (`await`/`awaitSuccess`), `Requests`, `AppInfo`. Adapted from
  Mihon / keiyoushi extensions-lib / Suwayomi — see `android/THIRD_PARTY_NOTICES.md`.
- `.../extensions/MihonExtensionLoader.kt` — the port of Mihon's `ExtensionLoader`: discovers
  installed packages declaring feature `tachiyomi.extension` and app-private `.ext` APKs under
  `filesDir/exts/` (plus legacy `filesDir/extensions/<sha256>.apk` copies), reads
  `tachiyomix.name`, `tachiyomi.extension.class` (`.`-relative names allowed, `;`-separated) and
  `tachiyomix.extensionLib` (1.6 only), builds the delegate-last class loader and instantiates
  `Source` or `SourceFactory`. Installing an incoming APK is atomic after the feature, signature,
  no-downgrade and same-signing-key-history checks; `extensionId` is the APK's SHA-256.
- `.../extensions/DelegateLastClassLoaderCompat.kt` — `DelegateLastClassLoader` on API 37+, a
  private `PathClassLoader` subclass with the same boot → self → parent order below it.
- `.../extensions/MihonInjekt.kt` — the bounded Injekt scope extensions resolve `Application`,
  `Context`, `NetworkHelper` and `Json` from (`Injekt.get()`); read-only.
- `.../extensions/MihonHost.kt` — one `/dalvik` call: resolves the extension handle and source,
  applies `Cookie` / `User-Agent` headers and the wire `preferences` to `source_<id>` shared
  preferences, dispatches `sourcesManga`, `supportLatestManga`, `filtersManga`, `headersManga`,
  `preferencesManga`, `setPreferenceManga`, `getPopularManga`, `getLatestManga`, `getSearchManga`
  (with the client's `filterList` changes), `getDetailsManga`, `getChapterList`, `getPageList`;
  mints `/image/<uuid>` entries fetched with the source's own `imageRequest` and serves their bytes.
- `android/app/src/main/java/ing/hardlysleep/hardlytracking/DalvikServer.kt` — loopback HTTP:
  `GET /capabilities`, `POST /dalvik`, `GET /image/<uuid>`, `GET /stop`, `OPTIONS` 204 and CORS;
  `x-mangayomi-extension-id` on an install; unknown handle 409 `"…no longer loaded; resend the
  apk"`.
- the three OkHttp interceptors keiyoushi 1.6 validates by simple name on the default client
  (`UncaughtExceptionInterceptor`, `CloudflareInterceptor`, `UserAgentInterceptor`) live in
  `.../network/Interceptors.kt`; the client adds no `BrotliInterceptor`/`IgnoreGzipInterceptor`
  network interceptor (the extension adds its own compression interceptor, which is why
  `okhttp-zstd` is a dependency — it names `okhttp3.zstd.Zstd`).

Measured on the emulator with the real MangaDex 1.6.0 APK (`~/Downloads/mangadex.apk`, sha256
`12fde776…`): install answers 61 sources; a later `sourcesManga` lists them from app storage after a
process restart; headers (`Referer`, `Origin`, `User-Agent`, `Extra`), preferences schema,
`supportLatestManga`, filter dump; popular 20 with `hasNextPage`; search 20 (a changed
`Content rating` filter changed the result set); details; chapters; pages (20 `imageUrl`s minted);
an image through `/image/<uuid>` answered 200 `image/jpeg`, 1 004 073 B, 2025×2880; unknown image
404; unknown extension handle 409; a non-APK refused. MangaDex's One Piece feed has 12 English
chapters of which 11 are external (MangaPlus) links — the extension filters them out, leaving one,
and that chapter's at-home endpoint answers 404 at MangaDex itself.

Limits, stated rather than hidden: no `JavaScriptEngine` (throws), no WebView login bridge
(`webviewBridge:false`; `Cookie` headers still arrive), no repository trust-store signature
allowlist, no related-manga method, and custom `Filter` subclasses the host does not know are
dumped as labels. `minSdk` is 24 because below API 24 D8 desugars interface default methods into
the app's own dex only, and an extension class that inherits a Kotlin interface default (e.g.
`kotlinx.serialization`'s `GeneratedSerializer.typeParametersSerializers`) throws
`AbstractMethodError`. `AppInfo.getVersionName()` is an instance method on `AppInfo.INSTANCE` for
the same kind of reason: extension bytecode invokes it through `INSTANCE`.

## CI

`.github/workflows/android-apk.yml` runs on a `v*` tag (attaches the APK to the release) and on
`workflow_dispatch` (artifact only). It runs `npm ci`, `npm run build`, `npx cap sync android`, decodes
the keystore from secrets into `$RUNNER_TEMP`, builds `assembleRelease`, then refuses to proceed unless
`aapt2` reports the package and the `package.json` version, `apksigner` proves the signature, and the
APK contains `assets/public/index.html`.

To cut an APK for the current version without a new tag:

```bash
gh workflow run android-apk.yml --ref master
gh run watch $(gh run list --workflow=android-apk.yml -L1 --json databaseId -q '.[0].databaseId')
gh release upload vX.Y.Z HardlyTracking_X.Y.Z_android.apk --clobber
```

## Shell details that are not Capacitor defaults

- `android.allowMixedContent` in `capacitor.config.ts` and `android:usesCleartextTraffic="true"` in the
  manifest: a phone pairs with a PC over plain http on a LAN/tailnet address, and the WebView's own
  origin is `https://localhost`, so without both the request is refused as mixed content.
- `AppTheme.NoActionBar` sets `android:windowBackground` to black; a dark app on a light window
  flashes white on every launch.
- Launcher icons and splash screens are generated from the iOS `AppIcon-512@2x.png`
  (`res/mipmap-*/ic_launcher*.png`, `res/drawable*/splash.png`), and the adaptive-icon XMLs were
  removed so the full-bleed square artwork is used as-is.
