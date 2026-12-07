/**
 * Where a runner's bytes come from.
 *
 * A bundle URL is a repository's own file, so it goes through the app's repository proxy when this
 * build has a server (that is what keeps a third-party host out of the page's CSP) and is fetched
 * directly, with the app's token, when it does not. Shared by both dialects: the URL question does
 * not change with the bundle format.
 */
import { hasLocalServer, withToken } from "../../host";
import { repoProxyUrl } from "../../extensions/repository";

export function runnerSourceUrl(target: string): string {
  return hasLocalServer() ? repoProxyUrl(target) : withToken(target);
}