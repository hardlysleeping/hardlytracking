/**
 * Installing an Aidoku package: validate its wasm, keep it on the row, boot it on demand.
 *
 * An `.aix` is a zip whose `Payload/main.wasm` is the source itself. There is no host that
 * remembers it and no install route to hand it to: the bytes on `InstalledExtension.aidoku` *are*
 * the install, and the row is what lets a later launch start the source with no network.
 *
 * Validation runs before anything is persisted: a bad zip, a wasm that does not compile, an import
 * this host does not provide, or a module missing a required export is refused by name, so the
 * user sees why instead of a source that boots and then fails on the first call.
 */
import type { InstalledExtension } from "../../api/dalvik";
import type { Source } from "../../api/source";
import { splitId } from "../../api/source";
import { hasLocalServer, withToken } from "../host";
import { repoProxyUrl } from "./repository";
import type { ExtensionEntry } from "./index";
import { unpackAidokuPackage, type AidokuPackage, type AidokuSourceInfo } from "../hosts/wasm/aidoku-package";
import { missingImports } from "../hosts/wasm/abi";
import {
  aidokuWorkerConfig,
  openAidokuWorker,
  requireAidokuTransport,
  type AidokuRuntime,
} from "./worker/aidoku-runtime";
import type { WorkerLike } from "./worker/portable-worker";

/** The largest `.aix` this app will download and keep. */
export const AIDOKU_PACKAGE_LIMIT_BYTES = 8 * 1024 * 1024;

/** The exports every Aidoku source module must provide to be runnable by this host. */
const REQUIRED_EXPORTS = ["start", "get_search_manga_list", "memory"] as const;

/** A row's id, distinct from an APK's sha256 handle and a portable/runner id. */
export function aidokuExtensionId(packageId: string): string {
  return `aidoku:${packageId}`;
}

/** Where an Aidoku package is fetched from — same proxy/token rule as repository downloads. */
export function aidokuPackageUrl(target: string): string {
  return hasLocalServer() ? repoProxyUrl(target) : withToken(target);
}

export async function downloadAidokuPackage(
  entry: Pick<ExtensionEntry, "name" | "apkUrl">,
  fetchImpl?: typeof fetch,
): Promise<Uint8Array> {
  const request = fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const response = await request(aidokuPackageUrl(entry.apkUrl), { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`could not download ${entry.name}: the repository answered ${response.status}`);
  }
  const declared = Number(response.headers?.get?.("content-length") ?? "");
  if (Number.isFinite(declared) && declared > AIDOKU_PACKAGE_LIMIT_BYTES) {
    throw new Error(
      `${entry.name}'s Aidoku package is ${declared} bytes, over the ${AIDOKU_PACKAGE_LIMIT_BYTES}-byte limit`,
    );
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength === 0) throw new Error(`${entry.name}'s Aidoku package was empty`);
  if (bytes.byteLength > AIDOKU_PACKAGE_LIMIT_BYTES) {
    throw new Error(
      `${entry.name}'s Aidoku package is ${bytes.byteLength} bytes, over the ${AIDOKU_PACKAGE_LIMIT_BYTES}-byte limit`,
    );
  }
  return bytes;
}

/**
 * Unpack and check an `.aix` before it is installed or run.
 *
 * Every refusal is prefixed `not an Aidoku package:` and names the reason — the invalid compile
 * message, the missing imports as `module:name`, or the exports the module lacks.
 */
export function validateAidokuPackage(aix: Uint8Array): AidokuPackage {
  const pkg = unpackAidokuPackage(aix);
  let module: WebAssembly.Module;
  try {
    // Copy into an own `ArrayBuffer`: `WebAssembly.Module` refuses a view over a shared buffer type.
    module = new WebAssembly.Module(new Uint8Array(pkg.wasm));
  } catch (error) {
    throw new Error(
      `not an Aidoku package: main.wasm is not valid WebAssembly: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const missing = missingImports(WebAssembly.Module.imports(module));
  if (missing.length > 0) {
    throw new Error(`not an Aidoku package: main.wasm imports unsupported functions: ${missing.join(", ")}`);
  }
  const exported = new Set(WebAssembly.Module.exports(module).map((entry) => entry.name));
  const lacking = REQUIRED_EXPORTS.filter((name) => !exported.has(name));
  if (lacking.length > 0) {
    throw new Error(`not an Aidoku package: main.wasm exports missing required exports: ${lacking.join(", ")}`);
  }
  return pkg;
}

/** The wasm bytes behind a stored array buffer, including the `Blob` a SQLite row decodes to. */
async function storedWasm(wasm: ArrayBuffer): Promise<Uint8Array> {
  const value: unknown = wasm;
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    return new Uint8Array(await value.arrayBuffer());
  }
  return new Uint8Array(wasm);
}

/** Boot an Aidoku row's worker, or `null` when the row is not an Aidoku row. */
export async function aidokuRuntimeFromRow(
  row: InstalledExtension,
  spawn?: () => WorkerLike,
): Promise<AidokuRuntime | null> {
  if (row.aidoku === undefined) return null;
  requireAidokuTransport();
  return openAidokuWorker({
    packageId: row.packageId,
    wasm: await storedWasm(row.aidoku.wasm),
    info: row.aidoku.info,
    config: aidokuWorkerConfig(),
    ...(spawn === undefined ? {} : { spawn }),
  });
}

export interface AidokuInstallInput {
  aix: Uint8Array;
  name?: string;
  iconUrl?: string;
  repoUrl?: string;
  versionName?: string;
  versionCode?: number;
  enabled?: boolean;
}

export interface AidokuRowInput {
  info: AidokuSourceInfo;
  wasm: Uint8Array;
  name?: string;
  iconUrl?: string;
  repoUrl?: string;
  versionName?: string;
  versionCode?: number;
  enabled?: boolean;
}

/** The row an Aidoku package becomes, with the sources its provider reported. */
export function aidokuRow(input: AidokuRowInput, sources: readonly Source[]): InstalledExtension {
  const row: InstalledExtension = {
    extensionId: aidokuExtensionId(input.info.id),
    packageId: input.info.id,
    name: input.name ?? input.info.name,
    sources: sources.map((source) => {
      const { native } = splitId(source.id);
      const entry: { id: string; name: string; lang?: string } = { id: native, name: source.name };
      if (source.lang !== undefined) entry.lang = source.lang;
      return entry;
    }),
    enabled: input.enabled ?? true,
    versionName: input.versionName ?? String(input.info.version),
    versionCode: input.versionCode ?? input.info.version,
    aidoku: { wasm: new Uint8Array(input.wasm).buffer as ArrayBuffer, info: input.info },
  };
  if (input.iconUrl !== undefined) row.iconUrl = input.iconUrl;
  if (input.repoUrl !== undefined) row.repoUrl = input.repoUrl;
  return row;
}
