/**
 * The one door downloaded text goes through to become runnable code.
 *
 * Two things in this app run code that arrived as text from a repository: a portable package
 * (`provider.js`) and a Suwatte runner (`.stt`). Both are turned into an ES module **here, and only
 * here** — `tests/unit/runtime-boundary.test.mjs` asserts that no other file in `src` builds a
 * `data:text/javascript` URL, so this comment is the boundary review that test asks for:
 *
 * 1. **No string-to-code call.** There is no `eval` and no `new Function` anywhere in `src`. The text
 *    becomes a module URL and is imported — the same door every other script the platform loads comes
 *    through.
 * 2. **It happens inside the worker.** Both callers run in `provider-worker.ts`: no `window`, no
 *    `document`, no plugins, and no network of its own — every request is a message the host answers.
 * 3. **The caller checks the package first.** A module that throws on import is caught by the caller
 *    and reported as a named failure, never as an empty page.
 *
 * Each import is given its own module. A `data:` URL is content-addressed, so importing identical
 * text twice hands back the *first* module — with whatever `const` bindings and other module-scope
 * state that first import captured. For a reloaded source that means stale host bridges (preferences
 * changed but not re-read); a unique comment line per import keeps each load its own module.
 */
let sequence = 0;

export async function importModule(source: string): Promise<Record<string, unknown>> {
  sequence += 1;
  const text = `${source}\n/* module load ${sequence} ${Date.now()} */\n`;
  const url = `data:text/javascript;base64,${btoa(unescape(encodeURIComponent(text)))}`;
  return (await import(/* @vite-ignore */ url)) as Record<string, unknown>;
}
