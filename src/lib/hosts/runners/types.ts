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
}

export type RunnerFetch = (request: RunnerFetchRequest) => Promise<RunnerResponse>;
