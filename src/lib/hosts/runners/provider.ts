/**
 * One factory for "turn a loaded runner into a provider", for both ecosystems.
 *
 * The registry and the profile each have three call sites that do the same thing (boot, install,
 * re-enable), and a `format` branch at every one of them is where a Suwatte bundle would eventually
 * be handed to the Paperback provider. So the branch lives here, once, keyed by the format the row
 * records.
 */
import type { SourceProvider } from "../../../api/source";
import type { RunnerRuntime } from "./types";
import type { RunnerFormat } from "./runner-worker";
import { createSuwatteProvider } from "./suwatte/provider";
import { createPaperbackProvider } from "./paperback/provider";

export function createRunnerProvider(
  format: RunnerFormat,
  packageId: string,
  runtime: RunnerRuntime,
): SourceProvider {
  return format === "paperback"
    ? createPaperbackProvider({ kind: "paperback", packageId, runtime })
    : createSuwatteProvider({ kind: "suwatte", packageId, runtime });
}

/**
 * A runtime whose language comes from the row when the bundle could not say one.
 *
 * A Suwatte bundle declares its own `languages`; a Paperback one cannot — its `langCode` is a flag
 * emoji — so the only real code is the one the repository index supplied and the install path kept
 * on the row. Without this, a Paperback source boots with no language and Browse groups it under
 * nothing.
 */
export function runtimeWithLang(runtime: RunnerRuntime, lang: string | undefined): RunnerRuntime {
  if (runtime.lang !== undefined || lang === undefined || lang === "") return runtime;
  return { ...runtime, lang };
}