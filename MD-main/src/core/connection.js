"use strict";

const fs = require("node:fs");
const path = require("node:path");
const {
  makeWASocket,
  useMultiFileAuthState,
  makeCacheableSignalKeyStore,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  DisconnectReason,
  Browsers,
} = require("@whiskeysockets/baileys");
const { LRU } = require("./lru");
const waVersion = require("./waversion");
const { maskJid } = require("../logger");

const SESSION_POLL_MS = 10000;
const MAX_BACKOFF_MS = 60000;

/**
 * An extra number run by the main bot (.numbers, services/instances.js) reports to it over the
 * process channel: its pairing code and its connection state. @returns {boolean} sent
 */
function toParent(msg) {
  if (!process.env.BOT_INSTANCE || typeof process.send !== "function") return false;
  try {
    process.send(msg);
    return true;
  } catch {
    return false;
  }
}

function hasSession(dir) {
  try {
    const creds = JSON.parse(fs.readFileSync(path.join(dir, "creds.json"), "utf8"));
    return Boolean(creds.registered || creds.me);
  } catch {
    return false;
  }
}

/**
 * Owns the single WhatsApp socket:
 *  - exponential backoff with jitter between reconnects (reset after a successful open)
 *  - "restart required" (515) reconnects immediately
 *  - logged out (401): the session folder is moved aside (never deleted) and the bot waits
 *    for a new session to appear (pairing service or PAIRING_NUMBER)
 *  - with no session it waits and checks SESSION_DIR every 10 s, so a session saved by the
 *    pairing service is picked up without restarting
 */
/** onOpen(sock): optional, called (not awaited) each time the connection opens. */
function createConnection(app, dispatcher, baileysLogger, { onOpen } = {}) {
  const { config, log } = app;
  let sock = null;
  let stopped = false;
  let attempt = 0;
  let timer = null;
  let waitingLogged = false;
  let lastVersionLog = "";
  let currentVersion;

  const setState = (s) => {
    app.health.state = s;
  };

  function schedule(fn, ms) {
    clearTimeout(timer);
    timer = setTimeout(fn, ms);
  }

  function backoff() {
    const ms = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt) + Math.floor(Math.random() * 1000);
    attempt += 1;
    return ms;
  }

  function teardown() {
    if (!sock) return;
    try {
      sock.ev.removeAllListeners();
      sock.end(undefined);
    } catch {
      /* already closed */
    }
    sock = null;
    app.sock = null;
  }

  function trackSends(s) {
    const original = s.sendMessage.bind(s);
    s.sendMessage = async (...args) => {
      const sent = await original(...args);
      if (sent?.key?.id) app.sentIds.set(sent.key.id, true);
      return sent;
    };
  }

  function handleLoggedOut() {
    teardown();
    const dir = config.paths.session;
    const aside = `${dir}.loggedout-${new Date().toISOString().replace(/[:.]/g, "-")}`;
    try {
      if (fs.existsSync(dir)) fs.renameSync(dir, aside);
      log.error(
        { movedTo: aside },
        "WhatsApp logged this bot out (device removed or session revoked). The old session was moved aside. " +
          "Pair again (pairing service or PAIRING_NUMBER in .env). The bot will start automatically once a new session exists.",
      );
    } catch (err) {
      log.error({ err: err.message }, "logged out, and the session folder could not be moved; delete it manually and pair again");
    }
    setState("logged-out");
    attempt = 0;
    schedule(connect, SESSION_POLL_MS);
  }

  async function connect() {
    if (stopped) return;
    const dir = config.paths.session;
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

    if (!hasSession(dir) && !config.pairingNumber) {
      if (!waitingLogged) {
        log.warn(
          { sessionDir: dir },
          "No WhatsApp session yet. Pair with the pairing service, or set PAIRING_NUMBER in .env to get a code in this log. Waiting…",
        );
        waitingLogged = true;
      }
      setState("waiting-for-session");
      schedule(connect, SESSION_POLL_MS);
      return;
    }
    waitingLogged = false;
    setState("connecting");

    let auth;
    let saveCreds;
    let version;
    try {
      ({ state: auth, saveCreds } = await useMultiFileAuthState(dir));
      // WhatsApp refuses an outdated version with 405 on every try: see core/waversion.js.
      let source;
      ({ version, source } = await waVersion.resolveVersion({ override: config.bot.waVersion, fetchLive: fetchLatestWaWebVersion, fetchRepo: fetchLatestBaileysVersion, lastGood: waVersion.lastGood(app.state) }));
      const shown = `${version ? version.join(".") : "bundled"} (${source})`;
      if (shown !== lastVersionLog) log.info({ version: version ? version.join(".") : "bundled", source }, "WhatsApp Web version");
      lastVersionLog = shown;
      currentVersion = version;
    } catch (err) {
      log.error({ err }, "could not load the session");
      schedule(connect, backoff());
      return;
    }

    teardown();
    sock = makeWASocket({
      version,
      logger: baileysLogger,
      auth: { creds: auth.creds, keys: makeCacheableSignalKeyStore(auth.keys, baileysLogger) },
      browser: Browsers.ubuntu("Chrome"),
      markOnlineOnConnect: config.bot.markOnline,
      syncFullHistory: false,
      generateHighQualityLinkPreview: false,
      getMessage: app.store.getMessage,
      cachedGroupMetadata: app.groups.cachedGroupMetadata,
      msgRetryCounterCache: new LRU({ max: 5000, ttlMs: 10 * 60 * 1000 }),
    });
    trackSends(sock);
    app.sock = sock;
    const current = sock;
    let pairingRequested = false;

    current.ev.on("creds.update", saveCreds);
    current.ev.on("messages.upsert", (u) => dispatcher.handleUpsert(current, u));
    current.ev.on("group-participants.update", (u) => {
      app.groups.invalidate(u.id);
      // Baileys 7 sends members as { id, phoneNumber, lid } and the actor's number as authorPn:
      // learn those PN↔LID links (6.7 sent plain ids, which this skips).
      app.identity.learnFromParticipants((u.participants || []).filter((p) => p && typeof p === "object"));
      app.identity.link(u.author, u.authorPn);
      dispatcher.handleEvent("group-participants.update", current, u);
    });
    current.ev.on("groups.update", (updates) => updates.forEach((g) => app.groups.invalidate(g.id)));
    current.ev.on("call", (calls) => dispatcher.handleEvent("call", current, calls));

    current.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
      if (current !== sock) return; // stale socket

      if (qr && !auth.creds.registered && config.pairingNumber && !pairingRequested) {
        pairingRequested = true;
        try {
          const raw = await current.requestPairingCode(config.pairingNumber);
          const code = raw.match(/.{1,4}/g)?.join("-") ?? raw;
          if (toParent({ type: "pairing-code", code })) {
            // An extra number (.numbers): the code goes to the main bot, which sends it to the owner
            // in their private chat. Not printed, so it never lands in the server's log.
          } else {
            // Printed directly (not logged) so it is never shipped to log storage.
            process.stdout.write(
              `\n  Pairing code for ${maskJid(config.pairingNumber)}:  ${code}\n` +
                "  WhatsApp → Settings → Linked devices → Link a device → Link with phone number instead\n\n",
            );
          }
        } catch (err) {
          log.error({ err: err.message }, "WhatsApp refused to issue a pairing code; check PAIRING_NUMBER");
        }
      }

      if (connection === "open") {
        attempt = 0;
        setState("open");
        waVersion.remember(app.state, currentVersion);
        toParent({ type: "state", state: "open" });
        app.identity.link(current.user?.id, current.user?.lid);
        log.info({ as: maskJid(current.user?.id) }, "connected to WhatsApp");
        if (onOpen) Promise.resolve().then(() => onOpen(current)).catch((err) => log.warn({ err: err.message }, "after-connect task failed"));
        return;
      }

      if (connection !== "close" || stopped) return;
      const status = lastDisconnect?.error?.output?.statusCode;
      setState("disconnected");
      toParent({ type: "state", state: status === DisconnectReason.loggedOut ? "logged-out" : status === DisconnectReason.forbidden ? "forbidden" : "disconnected" });
      if (status === DisconnectReason.loggedOut) return handleLoggedOut();
      if (status === DisconnectReason.restartRequired) {
        log.info("restart required by WhatsApp; reconnecting");
        teardown();
        return connect();
      }
      teardown();
      let delay = backoff();
      if (status === DisconnectReason.connectionReplaced) {
        delay = Math.max(delay, MAX_BACKOFF_MS);
        log.error("Another client opened this session (connection replaced). Make sure only one bot instance runs.");
      } else if (status === DisconnectReason.forbidden) {
        delay = 5 * 60 * 1000;
        log.error("WhatsApp refused the connection (403). The account may be restricted.");
      } else if (status === 405) {
        // "Connection Failure": WhatsApp refuses the client, almost always an outdated WhatsApp Web version.
        log.warn(
          { status, version: currentVersion ? currentVersion.join(".") : "bundled", retryInMs: delay },
          "WhatsApp refused this client (405), usually because the WhatsApp Web version is outdated. The version is looked up again on the next try; if this keeps happening, update Baileys or set WA_VERSION in .env.",
        );
      } else {
        log.warn({ status, retryInMs: delay }, "connection closed; reconnecting");
      }
      schedule(connect, delay);
      return undefined;
    });
  }

  return {
    start: () => connect(),
    stop() {
      stopped = true;
      clearTimeout(timer);
      teardown();
    },
    current: () => sock,
  };
}

module.exports = { createConnection, hasSession, toParent };
