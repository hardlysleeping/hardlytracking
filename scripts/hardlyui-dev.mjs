#!/usr/bin/env node
/**
 * Run the desktop app with HardlyUI's visual editor attached.
 *
 * The editor's Tauri plugin lives in a HardlyUI checkout, not in this repository. A committed
 * `path` dependency on a directory outside the repo is not a dev convenience: Cargo resolves every
 * dependency listed in the manifest, so the moment the sibling checkout is missing, *every* Cargo
 * command fails — including a plain `npm run desktop` on a machine that has never heard of HardlyUI.
 * That is why the manifest edit happens here, for the length of the run, and is put back on exit
 * (including Ctrl-C).
 *
 * Where HardlyUI is: `HARDLYUI_DIR` if set, otherwise a `hardlyui` checkout beside this repo
 * (`../hardlyui`), which is where a sibling clone of both projects puts it.
 *
 * The frontend half is the Vite source adapter (`tools/hardlyui-source-adapter.ts`), enabled here
 * with `VITE_HARDLYUI_SOURCE=1`. It is off for every other build, so an ordinary `npm run dev` is
 * byte-for-byte the app everyone else runs.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifestPath = resolve(root, "src-tauri/Cargo.toml");
const lockPath = resolve(root, "src-tauri/Cargo.lock");
const confPath = resolve(root, "src-tauri/tauri.hardlyui.conf.json");

const hardlyDir = resolve(process.env.HARDLYUI_DIR ?? resolve(root, "..", "hardlyui"));
const pluginDir = resolve(hardlyDir, "crates/plugin");

if (!existsSync(resolve(pluginDir, "Cargo.toml"))) {
  console.error(
    `HardlyUI is not where this expects it: ${pluginDir}\n` +
      `Clone HardlyUI beside this repository, or set HARDLYUI_DIR to the checkout that contains crates/plugin.`,
  );
  process.exit(1);
}
if (!existsSync(confPath)) {
  console.error(`missing ${confPath} — the dev-only Tauri config that enables the editor capability`);
  process.exit(1);
}

const DEPENDENCY_LINE =
  `# HardlyUI dev run only: inserted and removed by scripts/hardlyui-dev.mjs.\n` +
  `tauri-plugin-visual-editor = { path = ${JSON.stringify(pluginDir)}, optional = true, features = ["visual-inspector"] }\n`;
const FEATURE_LINE = `hardlyui = ["dep:tauri-plugin-visual-editor"]\n`;

const originalManifest = readFileSync(manifestPath, "utf8");
const originalLock = existsSync(lockPath) ? readFileSync(lockPath, "utf8") : null;

function patched(source) {
  let next = source;
  if (!next.includes("tauri-plugin-visual-editor")) {
    // After the `tauri = …` line, so the plugin sits with the other Tauri crates.
    const anchor = next.match(/^tauri = .*$/m);
    if (anchor === null) throw new Error("src-tauri/Cargo.toml has no `tauri = …` dependency to sit beside");
    next = next.replace(anchor[0], `${anchor[0]}\n${DEPENDENCY_LINE.trimEnd()}`);
  }
  if (!/^hardlyui = /m.test(next)) {
    if (/^\[features\]$/m.test(next)) {
      next = next.replace(/^\[features\]$/m, `[features]\n${FEATURE_LINE.trimEnd()}`);
    } else {
      next = `${next.trimEnd()}\n\n[features]\n${FEATURE_LINE}`;
    }
  }
  return next;
}

function restore() {
  writeFileSync(manifestPath, originalManifest);
  if (originalLock !== null) writeFileSync(lockPath, originalLock);
}

const nextManifest = patched(originalManifest);

// `node scripts/hardlyui-dev.mjs --dry-run` is how this gets checked on a machine without Rust:
// it shows the exact manifest edit and writes nothing.
if (process.argv.includes("--dry-run")) {
  console.log("--- src-tauri/Cargo.toml with the HardlyUI wiring (not written) ---");
  console.log(nextManifest);
  console.log(`--- plugin would come from: ${pluginDir}`);
  process.exit(0);
}

writeFileSync(manifestPath, nextManifest);

const child = spawn(
  "npx",
  ["tauri", "dev", "--features", "hardlyui", "--config", "src-tauri/tauri.hardlyui.conf.json"],
  {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, VITE_HARDLYUI_SOURCE: "1", HARDLYUI_DIR: hardlyDir },
  },
);

// Ctrl-C reaches the child through the terminal; the parent only has to put the manifest back.
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}

child.on("exit", (code, signal) => {
  restore();
  console.log(`\nCargo.toml restored (HardlyUI plugin wiring removed).`);
  process.exit(code ?? (signal === null ? 0 : 1));
});
