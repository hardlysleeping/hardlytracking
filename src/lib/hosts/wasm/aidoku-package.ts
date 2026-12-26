/**
 * Parsing an Aidoku `.aix` package.
 *
 * An `.aix` is a zip with a `Payload/` directory: `main.wasm` is the source's bytecode,
 * `source.json` describes the source, and `filters.json` (optional) lists its filter controls.
 * Every failure is prefixed `not an Aidoku package:` with a reason, so callers can show the user
 * why a downloaded file was refused instead of guessing at the zip.
 */
import { unzipSync } from "fflate";

const PREFIX = "not an Aidoku package: ";

export interface AidokuSourceInfo {
  id: string;
  name: string;
  version: number;
  url: string;
  contentRating: number;
  languages: string[];
  minAppVersion: string;
}

export interface AidokuPackage {
  wasm: Uint8Array;
  info: AidokuSourceInfo;
  filters: unknown[] | null;
}

function packageError(reason: string, cause?: unknown): Error {
  const message = `${PREFIX}${reason}`;
  return cause === undefined ? new Error(message) : new Error(message, { cause });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(raw: Record<string, unknown>, field: string): string {
  const value = raw[field];
  if (typeof value !== "string" || value.trim() === "") {
    throw packageError(`source.json info.${field} must be a non-empty string`);
  }
  return value;
}

/**
 * Validate and normalize `Payload/source.json` text. Throws `not an Aidoku package: <reason>`
 * when the JSON is malformed or a required info field is missing or the wrong type.
 */
export function parseSourceInfo(text: string): AidokuSourceInfo {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw packageError("source.json is invalid JSON", error);
  }
  if (!isRecord(parsed)) throw packageError("source.json is not an object containing info");
  const info = parsed.info;
  if (!isRecord(info)) throw packageError("source.json has no info object");

  const id = nonEmptyString(info, "id");
  const name = nonEmptyString(info, "name");
  const version = info.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    throw packageError("source.json info.version must be a non-negative integer");
  }
  const url = nonEmptyString(info, "url");
  const contentRating = info.contentRating === undefined ? 0 : info.contentRating;
  if (typeof contentRating !== "number" || !Number.isInteger(contentRating) || contentRating < 0) {
    throw packageError("source.json info.contentRating must be a non-negative integer");
  }
  const languages = info.languages;
  if (!Array.isArray(languages) || !languages.every((language) => typeof language === "string")) {
    throw packageError("source.json info.languages must be an array of strings");
  }
  const minAppVersion = nonEmptyString(info, "minAppVersion");

  return {
    id,
    name,
    version,
    url,
    contentRating,
    languages: [...languages],
    minAppVersion,
  };
}

/**
 * Unpack an `.aix` archive: `Payload/main.wasm` and `Payload/source.json` are required,
 * `Payload/filters.json` is optional. Throws `not an Aidoku package: <reason>` for a bad zip,
 * missing part, empty wasm, or invalid JSON.
 */
export function unpackAidokuPackage(aix: Uint8Array): AidokuPackage {
  if (aix.length === 0) throw packageError("the archive is empty");

  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(aix);
  } catch (error) {
    throw packageError("the archive could not be read as a zip", error);
  }

  const wasm = files["Payload/main.wasm"];
  if (wasm === undefined) throw packageError("missing Payload/main.wasm");
  if (wasm.length === 0) throw packageError("Payload/main.wasm is empty");

  const sourceBytes = files["Payload/source.json"];
  if (sourceBytes === undefined) throw packageError("missing Payload/source.json");
  let sourceText: string;
  try {
    sourceText = new TextDecoder("utf-8", { fatal: true }).decode(sourceBytes);
  } catch (error) {
    throw packageError("Payload/source.json is not valid UTF-8", error);
  }
  const info = parseSourceInfo(sourceText);

  let filters: unknown[] | null = null;
  const filterBytes = files["Payload/filters.json"];
  if (filterBytes !== undefined) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(filterBytes));
    } catch (error) {
      throw packageError("Payload/filters.json is invalid JSON", error);
    }
    if (!Array.isArray(parsed)) throw packageError("Payload/filters.json is not an array");
    filters = parsed;
  }

  return { wasm, info, filters };
}
