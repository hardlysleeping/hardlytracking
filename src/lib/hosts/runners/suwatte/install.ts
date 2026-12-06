/**
 * Downloading a Suwatte runner.
 *
 * Same rule as a portable package's `provider.js`: the bytes are text from a third-party repository,
 * they are size-capped before they are kept, and they are fetched through the app's own proxy when
 * this build has a server. A runner that will not fetch is not installed.
 */
import { hasLocalServer, withToken } from "../../../host";
import { repoProxyUrl } from "../../../extensions/repository";

/**
 * The largest `.stt` this app will run.
 *
 * The measured bundle is 36 kB; 4 MB is a ceiling for a bundle with an embedded dictionary, not a
 * target. Refused with the size in the message, so a publisher sees what happened.
 */
export const RUNNER_SOURCE_LIMIT_BYTES = 4 * 1024 * 1024;

export function runnerSourceUrl(target: string): string {
  return hasLocalServer() ? repoProxyUrl(target) : withToken(target);
}

export async function downloadRunnerSource(
  packageUrl: string,
  packageId: string,
  fetchImpl?: typeof fetch,
): Promise<string> {
  const request = fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const response = await request(runnerSourceUrl(packageUrl), { redirect: "follow" });
  if (!response.ok) throw new Error(`could not download ${packageId}: the repository answered ${response.status}`);
  const text = await response.text();
  if (text.trim() === "") throw new Error(`${packageId}'s runner bundle was empty`);
  if (text.length > RUNNER_SOURCE_LIMIT_BYTES) {
    throw new Error(
      `${packageId}'s runner is ${Math.round(text.length / 1024)} kB, over the ${Math.round(RUNNER_SOURCE_LIMIT_BYTES / 1024)} kB limit`,
    );
  }
  if (!/\bSourcePackage\b/.test(text)) {
    // Cheap shape check only — the real validation is that the worker bootstraps it.
    throw new Error(`${packageId}'s bundle does not define SourcePackage — not a Suwatte runner`);
  }
  return text;
}
