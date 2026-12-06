"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createMessageStore } = require("../src/core/store");
const { tmpDir } = require("./helpers");

test("Baileys 7.1.0 is installed, with libsignal 7 and the live version lookup", () => {
  const b = require("@whiskeysockets/baileys");
  assert.equal(require("@whiskeysockets/baileys/package.json").version, "7.1.0");
  assert.match(require("libsignal/package.json").version, /^7\./);
  assert.equal(typeof b.fetchLatestWaWebVersion, "function");
  assert.equal(typeof b.getBinaryNodeChild, "function");
  assert.ok(b.proto?.Message, "the protobuf definitions (now from protococktail)");
});

test("retries get only the bot's own messages back, never one it received (GHSA-mchp-4q3r-rw7m)", async () => {
  const store = createMessageStore();
  const chat = "201099998888@s.whatsapp.net";
  store.add({ key: { remoteJid: chat, id: "MINE", fromMe: true }, message: { conversation: "من البوت" } });
  store.add({ key: { remoteJid: chat, id: "THEIRS", fromMe: false }, message: { conversation: "من العميل" } });
  assert.deepEqual(await store.getMessage({ remoteJid: chat, id: "MINE", fromMe: true }), { conversation: "من البوت" });
  assert.equal(await store.getMessage({ remoteJid: chat, id: "THEIRS", fromMe: false }), undefined);
  assert.equal(await store.getMessage({ remoteJid: chat, id: "THEIRS", fromMe: true }), undefined, "a key claiming fromMe for a received message");
  assert.deepEqual(store.recent(chat).length, 2, ".delete still sees both");
});

test("key files written by rc14 are found by 7.1.0 under the same names (the server's session carries over)", async () => {
  const { useMultiFileAuthState, initAuthCreds, BufferJSON } = require("@whiskeysockets/baileys");
  const dir = path.join(tmpDir(), "session71");
  fs.mkdirSync(dir, { recursive: true });
  const creds = initAuthCreds();
  creds.registered = true;
  fs.writeFileSync(path.join(dir, "creds.json"), JSON.stringify(creds, BufferJSON.replacer));
  // Names as rc14 wrote them (":" → "-"), as found on the server.
  const blob = { data: Buffer.from("key material") };
  fs.writeFileSync(path.join(dir, "sender-key-120363000000000013@g.us--201011112222--0.json"), JSON.stringify(blob, BufferJSON.replacer));
  fs.writeFileSync(path.join(dir, "session-201011112222_1.0.json"), JSON.stringify(blob, BufferJSON.replacer));
  fs.writeFileSync(path.join(dir, "lid-mapping-201011112222.json"), JSON.stringify("98765432109876"));

  const { state } = await useMultiFileAuthState(dir);
  assert.equal(state.creds.registered, true);
  const sk = await state.keys.get("sender-key", ["120363000000000013@g.us::201011112222::0"]);
  assert.ok(sk["120363000000000013@g.us::201011112222::0"], "a group sender key from rc14");
  const se = await state.keys.get("session", ["201011112222_1.0"]);
  assert.ok(se["201011112222_1.0"], "a 1:1 session from rc14");
  assert.deepEqual(await state.keys.get("lid-mapping", ["201011112222"]), { 201011112222: "98765432109876" });

  // And 7.1.0 writes new ones under the same scheme.
  await state.keys.set({ "sender-key": { "120363000000000014@g.us::201033334444::0": Buffer.from("x") } });
  assert.ok(fs.existsSync(path.join(dir, "sender-key-120363000000000014@g.us--201033334444--0.json")));
});
