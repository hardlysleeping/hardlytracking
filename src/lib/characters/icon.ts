/**
 * Turning a character record's icon into something an `<img>` can draw.
 *
 * The icon cache is the same one covers use: a remote URL goes through `imageCache.resolve`, which
 * answers from the cached bytes when the same character was drawn before (here or on another
 * title) and fetches and keeps them once when it was not. A `data:` URL, a `blob:` object URL or a
 * stored handle the cache knows still resolve; anything the cache cannot turn into a picture is a
 * miss and the strip draws its initial tile instead.
 */
import { imageCache } from "../cache/images";

const REMOTE = /^https?:\/\//i;
const LOCAL = /^(\/|data:|blob:)/i;

export async function iconSource(icon: string | undefined | null): Promise<string | undefined> {
  const value = (icon ?? "").trim();
  if (value === "") return undefined;
  if (/^(data:|blob:)/i.test(value)) return value;
  if (REMOTE.test(value) || LOCAL.test(value)) return await imageCache.resolve(value);
  // Not a URL a browser could ask for: only a stored cache handle resolves to a picture.
  const resolved = await imageCache.resolve(value);
  return resolved === value ? undefined : resolved;
}

/** A remote icon can be asked for again once, the same way a cover is, after the first attempt fails. */
export async function reacquireIcon(icon: string | undefined | null): Promise<string | undefined> {
  const value = (icon ?? "").trim();
  if (!REMOTE.test(value)) return undefined;
  const next = await imageCache.reacquire(value);
  return next === value ? undefined : next;
}
