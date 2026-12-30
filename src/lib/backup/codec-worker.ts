import { readBackupFile } from "./read";
import { exportDocument, type ExportKind } from "./export";
import type { SyncDocument } from "../sync/document";

export type Request =
  | { bytes: Uint8Array; device: string }
  | { doc: SyncDocument; kind: ExportKind; device: string };

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    const value = "bytes" in data
      ? await readBackupFile(data.bytes, { device: data.device })
      : await exportDocument(data.doc, data.kind, { device: data.device });
    self.postMessage({ value });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
