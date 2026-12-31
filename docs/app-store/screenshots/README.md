# App Store screenshots

Captured from the running web build at `http://127.0.0.1:8460` in an emulated iPhone, so each file
is exactly a size App Store Connect accepts:

| Folder | Emulated device | CSS viewport | Pixels | App Store slot |
|---|---|---|---|---|
| `iphone-6.9/` | iPhone 16 Pro Max | 440 × 956 @3× | 1320 × 2868 | 6.9″ display |
| `iphone-6.5/` | iPhone 11 Pro Max | 414 × 896 @3× | 1242 × 2688 | 6.5″ display |

Every image is seeded with **public-domain titles only** — Golden Age books whose copyright was not
renewed — and one local public-domain Plastic Man scan. Nothing in these images comes from a real
person's library, server, folder or account.

## Captured

| File | Screen | What it is meant to show |
|---|---|---|
| `00-welcome.png` | First run | The four doors — restore a backup, files you own (files or folder), your own server, the Internet Archive — and the sentence "HardlyTracking has no comics of its own." No repository door. |
| `01-library.png` | Library | The current library header, Continue Reading row, display controls, pinned Golden Age collection and filled public-domain covers, with no loading state. |
| `02-series.png` | Series page | Cover, title, creator and source, Start reading, the Golden Age collection, tracking and characters sections, and the issue list. |
| `03-whats-new.png` | What’s New sheet | The once-per-version update sheet: versioned feature rows with their symbols and the pinned Continue button. |
| `04-settings.png` | Settings → Library | The current Library options with symbol-morph switches for Stack panes, Continue Reading and What’s New after updates. |
| `05-reader.png` | Reader, chrome shown | A page filling the screen, page counter and slider, Autoscroll and prev/next chapter controls — reading a local public-domain scan, which is the app's headline claim. |

The reader shot uses a **local title** — a public-domain Plastic Man scan — because that is the path a
reviewer can repeat with no account and no network.

## Known weaknesses in these images

- The Internet Archive series page uses the archive item's own label (`Quality Blackhawk 009`) as the
  issue name rather than a friendlier "Chapter 1". It reads as unpolished in a store image, and it is
  a wording problem in the archive provider, not a screenshot problem.
- Browse and Search are absent. With the extension runtime present the profile reports "3 adult
  packages hidden — raise Content to Adult in Settings", and the runtime's own source row renders the
  raw string `LOCALSOURCELANG` where a language belongs. Neither belongs on a store listing, and
  neither can be removed without deleting packages from the owner's live runtime.

## Still to capture

- **App Preview video** — Apple requires it recorded from a device or simulator at the device's own
  resolution; it cannot be produced from a browser capture. Blocked on the device run (T13), like the
  release matrix.
- Settings → Storage, which shows the app measuring what it uses.
- iPad set, **only if** the app is offered on iPad — leave the iPad screenshots out of App Store
  Connect rather than claim a layout nobody has run.

## How these were taken

Playwright Chromium at the emulated geometry with `deviceScaleFactor: 3`, so captures are the real
store pixel sizes (`1242 × 2688` and `1320 × 2868`), not CSS-sized images. Three gotchas, all hit:

- **A capture can hang** for a minute when the page has just been heavily scrolled or holds many 3×
  images decoded. Reloading the view and capturing straight after worked every time.
- **Image decode must be waited for.** Covers resolve lazily; a capture taken too early gives blank
  tiles. Count `naturalWidth > 0` on the tiles you care about first.
- **Sessions share nothing but the server.** Browser automation profiles are separate stores: seeding
  a library in one and capturing in another gives an empty shelf. Seed and shoot in the same session.
