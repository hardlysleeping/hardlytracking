import assert from "node:assert/strict";
import test from "node:test";
import { openLibraryProfile } from "../../src/api/profile.ts";
import { memoryDatabase } from "../../src/lib/db/open.ts";

for (const [kind, payload] of Object.entries({
  portable: { kind: "komga", source: "test", hostApi: 1 },
  runner: { format: "suwatte", source: "test", metadata: { languages: ["en"] } },
})) {
  test(`failed ${kind} startup releases the worker and keeps the extension disabled`, async (t) => {
    const profile = await openLibraryProfile({
      database: memoryDatabase(), localFirst: true, mihonBase: null, dalvikBase: null,
    });
    const extensionId = `${kind}:test`;
    await profile.store.putExtension({
      extensionId, packageId: "test", sources: [], enabled: false, [kind]: payload,
    });
    const previous = globalThis.Worker;
    t.after(() => {
      if (previous === undefined) delete globalThis.Worker;
      else globalThis.Worker = previous;
    });
    let terminated = false;
    globalThis.Worker = class {
      addEventListener() {}
      postMessage() { throw new Error("could not clone load message"); }
      terminate() { terminated = true; }
    };
    await assert.rejects(profile.setExtensionEnabled(extensionId, true), /could not clone/);
    assert.equal((await profile.store.getExtension(extensionId)).enabled, false);
    assert.equal(terminated, true);
  });
}
