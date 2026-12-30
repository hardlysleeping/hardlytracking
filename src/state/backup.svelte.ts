import type { ImportSummary } from "../lib/backup/report";
import type { ReadBackup } from "../lib/backup/read";
import type { ExportedFile } from "../lib/backup/export";
import type { Request } from "../lib/backup/codec-worker";
import type { SyncDocument } from "../lib/sync/document";

type Preview = {
  doc: SyncDocument;
  summary: ImportSummary;
  name: string;
  label: string;
  warnings: string[];
  mihon: boolean;
  folderPath?: string;
};

// Keep large immutable documents out of Svelte's deep proxy and structured-clone paths.
class BackupState {
  pending = $state.raw<Preview | null>(null);
  applied = $state.raw<(Omit<Preview, "doc"> & { message: string }) | null>(null);
  busy = $state<string | null>(null);
  counts = $state.raw<{ done: number; total: number } | null>(null);
  notice = $state<string | null>(null);
  error = $state<string | null>(null);
  addingRepos = $state(false);
  dismissed = $state(false);

  stage = (label: string, done = 0, total = 0) => {
    this.busy = label;
    this.counts = total ? { done, total } : null;
    this.dismissed = false;
  };

  async run(label: string, task: () => Promise<void>) {
    if (this.busy || this.addingRepos) return;
    this.error = this.notice = null;
    this.stage(label);
    try {
      await task();
    } catch (cause) {
      this.error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      this.busy = this.counts = null;
    }
  }
}

export const backup = new BackupState();

export function processBackup(input: Extract<Request, { bytes: Uint8Array }>): Promise<ReadBackup>;
export function processBackup(input: Extract<Request, { doc: SyncDocument }>): Promise<ExportedFile>;
export async function processBackup(input: Request): Promise<ReadBackup | ExportedFile> {
  const worker = new Worker(new URL("../lib/backup/codec-worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<ReadBackup | ExportedFile>((resolve, reject) => {
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.value);
      worker.onerror = worker.onmessageerror = () => reject(new Error("Could not process this backup. Try reopening the app and choosing the file again."));
      worker.postMessage(input, "bytes" in input ? [input.bytes.buffer] : []);
    });
  } finally {
    worker.terminate();
  }
}
