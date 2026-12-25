# App Store listing copy

The words that go into App Store Connect, and the reason each one is phrased the way it is. Kept in
the repo so a reviewer's copy, the README and the in-app first-run screen cannot drift apart.

Source of truth for the strategy: `~/.hermes/plans/2026-10-31_appstore-release.md` §0.

---

## Name and subtitle

| Field | Value | Notes |
|---|---|---|
| Name | `HardlyTracking` | 30-char limit; already the bundle display name. |
| Subtitle | `Your own comics, your servers` | 27 chars, under the 30 limit. Names both halves of the product without naming a site. |

## Description

> HardlyTracking does not include, host, stream or recommend any comics. It is a client: you point it
> at a server you run yourself (Komga or Suwayomi) with your own login, at DRM-free files you own on
> this device, or at the Internet Archive's public-domain and openly licensed scans. Nothing is
> preloaded, and there is no built-in catalogue of sites.
>
> **Read the comics you already own.** A CBZ, CBR or PDF you bought and downloaded opens straight from
> your phone's files — no server, no account, no network. Point it at a folder on your own cloud and
> it reads from there too.
>
> **Your own server, your own login.** Komga and Suwayomi are built in as sources: add the address you
> already use and sign in with the login you already have. Reading progress syncs both ways.
>
> **A real reader.** Vertical, paged, left-to-right and right-to-left; page fit, tap zones, keep-awake,
> margins; a library with categories, badges, filters and a continue-reading row that follows you.
>
> **Optional, and removable.** Third-party sources arrive only as repositories *you* add, and each one
> can be disabled or uninstalled. HardlyTracking ships none.
>
> No ads, no analytics, no account required to read.

## Keywords (100 chars)

```
comic reader,cbz,cbr,pdf,komga,suwayomi,local files,library,self hosted,offline
```

## Age rating

Complete the current App Store Connect questionnaire against the shipping build. Include
user-added sources, unrestricted web access where applicable, the default content level and
the declared-age gate. Verify the resulting rating against the actual available software.

## Review notes

> HardlyTracking reads user-provided files and can connect to user-configured servers.
> It includes a first-party HardlyTracking Extensions index. Users can also add third-party
> repository URLs, inspect the repository and separately choose which packages to install.
>
> On iPhone, a Mihon source package is an Android APK. The bundled M-Extension-Server
> converts its DEX bytecode to JVM classes and runs them with an embedded OpenJDK Zero
> interpreter in the app process. The source supplies catalogue, search, chapter and page
> data to the reader. The app does not launch Android or install native APK libraries.
> The optional paired HT-Server can run sources on the user's own computer.
>
> For a source requesting sign-in, the reader asks before sharing cookies with that source.
> Sign-in uses a separate, temporary web view. Disabling or removing the extension revokes
> the grant. Local reading requires no account. This iOS build does not sell subscriptions.

Before submitting, supply a working, authorized test source and review steps including sign-in,
reporting and the source's universal link. Verify the source index and age gate on the submitted
build. Check the reporting inbox and response process. A clipboard draft alone cannot deliver a report.

## What must never appear on the listing

- Any screenshot showing a real server address, hostname, tailnet name, file path, username, feed or
  category name of a real person, or a cover that carries a third party's site name.
- The words "manga" or "anime" as a *promise of a catalogue*: the app has no catalogue. "Comics" is
  the word, and every claim is about what the user brings.
- Any link to a repository, a wiki that lists them, or a QR code. §2.2 of the plan.

## Screenshots

`docs/app-store/screenshots/` — see the README there for what is captured, at which sizes, and what
is still blocked.
