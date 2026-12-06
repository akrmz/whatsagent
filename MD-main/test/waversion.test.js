"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const waVersion = require("../src/core/waversion");
const { buildConfig } = require("../src/config");
const { makeApp } = require("./helpers");

const LIVE = [2, 3000, 1057578925];
const BUNDLED = [2, 3000, 1043857760]; // 7.0.0-rc14's, refused by WhatsApp since 2026-12-05
const ok = (version) => async () => ({ version, isLatest: true });

test("the live WhatsApp Web version is used first; Baileys' lookup only when it says it is current", async () => {
  let got;
  const live = async (opts) => {
    got = opts;
    return { version: LIVE, isLatest: true };
  };
  assert.deepEqual(await waVersion.resolveVersion({ fetchLive: live, fetchRepo: ok([2, 3000, 1]) }), { version: LIVE, source: "web.whatsapp.com" });
  assert.ok(got.signal instanceof AbortSignal, "with a time limit");

  // The December 2026 outage: the live lookup failing, and Baileys' lookup answering 404 with its bundled version.
  const repo404 = async () => ({ version: BUNDLED, isLatest: false, error: { output: { statusCode: 404 } } });
  const down = async () => {
    throw new Error("offline");
  };
  assert.deepEqual(await waVersion.resolveVersion({ fetchLive: down, fetchRepo: repo404 }), { version: undefined, source: "bundled" });
  assert.deepEqual(await waVersion.resolveVersion({ fetchLive: down, fetchRepo: repo404, lastGood: LIVE }), { version: LIVE, source: "last working" }, "the last version that connected beats the bundled one");
  assert.deepEqual(await waVersion.resolveVersion({ fetchLive: down, fetchRepo: ok(LIVE) }), { version: LIVE, source: "baileys" });
  assert.deepEqual(await waVersion.resolveVersion({ fetchLive: async () => ({ version: [3, "x"], isLatest: true }), fetchRepo: repo404 }), { version: undefined, source: "bundled" }, "nonsense isn't used");
});

test("WA_VERSION overrides everything; a malformed one stops the start with a clear message", async () => {
  const cfg = buildConfig({ OWNER_NUMBERS: "201011112222", WA_VERSION: "2.3000.1057578925" });
  assert.deepEqual(cfg.bot.waVersion, LIVE);
  assert.deepEqual(await waVersion.resolveVersion({ override: cfg.bot.waVersion, fetchLive: ok([2, 3000, 9]) }), { version: LIVE, source: "WA_VERSION" });
  assert.equal(buildConfig({ OWNER_NUMBERS: "201011112222" }).bot.waVersion, null, "not set: automatic");
  assert.throws(() => buildConfig({ OWNER_NUMBERS: "201011112222", WA_VERSION: "latest" }), /WA_VERSION must look like 2\.3000\.1057578925/);
  assert.equal(waVersion.parse(" 2.3000.1057578925 ").join("."), "2.3000.1057578925");
  assert.equal(waVersion.parse("2.3000"), null);
});

test("a lookup that hangs gives up after the time limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = waVersion.resolveVersion({ fetchLive: () => new Promise(() => {}), fetchRepo: ok(LIVE) });
  t.mock.timers.tick(waVersion.TIMEOUT_MS);
  assert.deepEqual(await pending, { version: LIVE, source: "baileys" });
  t.mock.timers.reset();
});

test("the version a connection opened with is remembered", () => {
  const app = makeApp({ env: { OWNER_NUMBERS: "201011112222" } });
  assert.equal(waVersion.lastGood(app.state), null);
  waVersion.remember(app.state, LIVE);
  assert.deepEqual(waVersion.lastGood(app.state), LIVE);
  waVersion.remember(app.state, undefined); // the bundled default: nothing to remember
  assert.deepEqual(waVersion.lastGood(app.state), LIVE);
});
