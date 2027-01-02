/**
 * The notes shown once after each app version.
 *
 * Every version bump adds an entry here for the version in `package.json`. A test refuses to pass
 * when that entry is missing, so a release cannot ship without its What's New sheet.
 */
import { compareVersions } from "./semver";

export type WhatsNewIcon = "panes" | "alphabet" | "backup" | "offline";
export type WhatsNewTone = "accent" | "success" | "warning" | "pinned";

export interface WhatsNewFeature {
  icon: WhatsNewIcon;
  title: string;
  text: string;
  tone: WhatsNewTone;
}

/** One list per released version, newest at the bottom as versions are added. */
export const WHATS_NEW: Readonly<Record<string, readonly WhatsNewFeature[]>> = {
  "0.7.23": [
    {
      icon: "panes",
      tone: "accent",
      title: "Panes that fit",
      text: "Use one, two or three panes across Library, Browse, Search and History — and stack the last two on a phone.",
    },
    {
      icon: "alphabet",
      tone: "pinned",
      title: "Jump by letter",
      text: "The A–Z scrubber takes you straight to a title, and the grid can hide titles or use up to 12 columns.",
    },
    {
      icon: "backup",
      tone: "success",
      title: "Faster backup restore",
      text: "Large backups restore in the background with progress while the library stays usable.",
    },
    {
      icon: "offline",
      tone: "warning",
      title: "Offline Mihon reading",
      text: "Extensionless downloaded chapters and image pages now open directly from the Mihon downloads folder.",
    },
  ],
  "0.7.24": [
    {
      icon: "backup",
      tone: "success",
      title: "Faster desktop startup",
      text: "The desktop app now skips large inline book and cover files when loading shelves and settings, so booting and switching pages stays quick.",
    },
    {
      icon: "panes",
      tone: "accent",
      title: "Full-row visibility fold",
      text: "The visibility band folds from the whole strip, matching the reader bar instead of a small grip.",
    },
  ],
};

export function whatsNewFor(version: string): readonly WhatsNewFeature[] {
  return WHATS_NEW[version] ?? [];
}

/**
 * True when `version` is newer than the last shown version and has notes to display.
 * `seenVersion` may be empty on an existing install; semver compares that as older.
 */
export function shouldShowWhatsNew(version: string, seenVersion: string): boolean {
  return whatsNewFor(version).length > 0 && compareVersions(version, seenVersion) > 0;
}
