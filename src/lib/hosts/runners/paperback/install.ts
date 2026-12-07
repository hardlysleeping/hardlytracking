/**
 * Downloading a Paperback source.
 *
 * Same rule as a `.stt`: the bytes are text from a third-party repository, they are size-capped
 * before they are kept, and they are fetched through the app's own proxy when this build has a
 * server. A source that will not fetch is not installed.
 */
import { runnerSourceUrl } from "../source-url";

/**
 * The largest `index.js` this app will run.
 *
 * Measured: `APComics` 320 261 B, `AsuraScans` 303 621 B — a Paperback bundle carries its own UI
 * helpers *and* Cheerio, so it is an order of magnitude bigger than a Suwatte `.stt` (36 kB) before
 * any source-specific code. 8 MB leaves room for a source with an embedded dictionary and still
 * refuses anything that is not a bundle.
 */
export const PAPERBACK_SOURCE_LIMIT_BYTES = 8 * 1024 * 1024;

export async function downloadPaperbackSource(
  packageUrl: string,
  packageId: string,
  fetchImpl?: typeof fetch,
): Promise<string> {
  const request = fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const response = await request(runnerSourceUrl(packageUrl), { redirect: "follow" });
  if (!response.ok) throw new Error(`could not download ${packageId}: the repository answered ${response.status}`);
  const text = await response.text();
  if (text.trim() === "") throw new Error(`${packageId}'s source bundle was empty`);
  if (text.length > PAPERBACK_SOURCE_LIMIT_BYTES) {
    throw new Error(
      `${packageId}'s source is ${Math.round(text.length / 1024)} kB, over the ${Math.round(PAPERBACK_SOURCE_LIMIT_BYTES / 1024)} kB limit`,
    );
  }
  if (!/\bsource\s*=/.test(text)) {
    // Cheap shape check only — the real validation is that the worker boots and initialises it.
    throw new Error(`${packageId}'s bundle does not define a source — not a Paperback runner`);
  }
  return text;
}