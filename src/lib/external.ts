/**
 * Opening a link outside the app.
 *
 * In the browser this is a new tab; on a phone it must be the system browser, because the WebView
 * has no address bar and navigating it away from the app is a dead end. Capacitor's Browser plugin
 * is the seam that does it, and it is only there when the build has it — hence the duck-typing rather
 * than an import, which would drag the plugin into the web build.
 */
export async function openExternal(url: string): Promise<void> {
  const bridge = (
    globalThis as {
      Capacitor?: {
        Plugins?: { Browser?: { open?: (options: { url: string }) => Promise<unknown> } };
      };
    }
  ).Capacitor;
  const open = bridge?.Plugins?.Browser?.open;
  if (typeof open === "function") {
    await open({ url });
    return;
  }
  if (typeof globalThis.open === "function") {
    globalThis.open(url, "_blank", "noopener");
  }
}

/** `archive.org`, `192.168.1.4:25600` — the part of a URL worth putting on a button. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

import { nativePlatform, nativePlugin } from "./webview/native-bridge";

/** Only resolve web paths on the source's own site. Backup chapter IDs are untrusted. */
export function chapterWebUrl(id: string, sources: readonly {id: string; baseUrl?: string}[]): string | null {
  const match = /^(dalvik|htserver):ch:([^:]+):(.+)$/.exec(id);
  if (!match) return null;
  const [, provider, source, path] = match;
  if (!/^(?:\/(?!\/)|https?:\/\/)/i.test(path) || /[\\\x00-\x1f]/.test(path)) return null;
  const installed = sources.find(row => row.id === provider + ":src:" + source)?.baseUrl;
  const base = installed || (source === "7422099479605463706" && path.startsWith("/reader/") ? "https://batcave.biz" : "");
  try {
    const site = new URL(base);
    const url = new URL(path, site);
    if (!/^https?:$/.test(site.protocol) || url.origin !== site.origin || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

export async function openChapterSite(url: string): Promise<void> {
  if (nativePlatform() === "android") {
    const runtime = nativePlugin<{openExternal(args: {url: string}): Promise<void>}>("MihonRuntime");
    if (runtime?.openExternal) return runtime.openExternal({url});
  }
  const desktop = (globalThis as {__TAURI_INTERNALS__?: {invoke(command: string, args: {url: string}): Promise<void>}}).__TAURI_INTERNALS__;
  if (desktop) return desktop.invoke("open_external", {url});
  return openExternal(url);
}
