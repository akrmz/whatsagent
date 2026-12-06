import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveWaVersion, TIMEOUT_MS } from "../src/waversion.js";

const LIVE = [2, 3000, 1057578925];
const BUNDLED = [2, 3000, 1043857760]; // refused by WhatsApp since 2026-12-05

test("pairing announces the live WhatsApp Web version; Baileys' 404 fallback is never used as current", async () => {
  assert.deepEqual(await resolveWaVersion({ fetchLive: async () => ({ version: LIVE, isLatest: true }) }), { version: LIVE, source: "web.whatsapp.com" });
  const repo404 = async () => ({ version: BUNDLED, isLatest: false });
  const down = async () => {
    throw new Error("offline");
  };
  assert.deepEqual(await resolveWaVersion({ fetchLive: down, fetchRepo: repo404 }), { version: undefined, source: "bundled" });
  assert.deepEqual(await resolveWaVersion({ fetchLive: down, fetchRepo: async () => ({ version: LIVE, isLatest: true }) }), { version: LIVE, source: "baileys" });
});

test("a lookup that hangs gives up after the time limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = resolveWaVersion({ fetchLive: () => new Promise(() => {}), fetchRepo: async () => ({ version: LIVE, isLatest: true }) });
  t.mock.timers.tick(TIMEOUT_MS);
  assert.deepEqual(await pending, { version: LIVE, source: "baileys" });
  t.mock.timers.reset();
});
