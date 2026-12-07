/**
 * The seam between a third-party runner and this app's network.
 *
 * A runner never fetches: it calls into the host, and the host makes the request through the app's
 * own proxy — the same rule the portable worker follows, so cookies, redirect policy and "which
 * origin may this source talk to" stay in one place instead of in downloaded code.
 *
 * The shape is the portable worker's, reduced to what a runner needs: text in, text out. Pages and
 * covers are not fetched through this seam (the app's `/api/img` route does that), and `suwatte`
 * runners ask for images by URL, so a body is always text here.
 */
export interface RunnerFetchRequest {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  /** A string body. Runners post JSON and form data; both are text. */
  body?: string;
}

export interface RunnerResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  /**
   * The same bytes, when the caller has them.
   *
   * Suwatte runners read text, so `body` is enough for them; a Paperback runner hands the bytes to
   * its bundled Cheerio (`Application.arrayBufferToUTF8String`), and re-encoding a decoded string is
   * lossy for a page that is not UTF-8. The worker has the bytes already, so it passes them.
   */
  bytes?: Uint8Array;
}

export type RunnerFetch = (request: RunnerFetchRequest) => Promise<RunnerResponse>;

/** What a runner bundle declares about itself, whichever ecosystem it came from. */
export interface RunnerMetadata {
  id: string;
  name: string;
  version: number | string;
  website?: string;
  languages?: string[];
  rating?: number;
  thumbnail?: string;
}

/**
 * The smallest surface a provider needs from a loaded runner.
 *
 * One shape for both formats because the provider seam is one shape: Suwatte's own method names and
 * Paperback's are different strings, but the host only ever asks "do you have it" and "call it".
 */
export interface RunnerRuntime {
  /** The runner's own identity, used for the source row. */
  id: string;
  name: string;
  lang?: string;
  website?: string;
  nsfw?: boolean;
  /** Which methods this runner defines, so an absent one is absent instead of throwing on tap. */
  supports(method: string): boolean;
  call<T>(method: string, args: readonly unknown[]): Promise<T>;
}
