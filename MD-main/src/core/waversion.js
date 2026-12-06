"use strict";

/**
 * Which WhatsApp Web version the bot announces when it connects. WhatsApp refuses a client it
 * considers too old with 405 ("Connection Failure"), and keeps refusing it however often it
 * reconnects. So on every connection the version is looked up, the first good one winning:
 *   1. WA_VERSION in .env, if set: a manual override for an emergency;
 *   2. the live version from web.whatsapp.com (Baileys' fetchLatestWaWebVersion);
 *   3. Baileys' published version, only when it says it is current. Since Baileys moved its
 *      repository (December 2026) this lookup fails and hands back the version bundled with the
 *      package, which WhatsApp began refusing on 2026-12-05: every reconnect sent it again;
 *   4. the last version that connected (saved when a connection opens);
 *   5. Baileys' bundled default.
 */

const TIMEOUT_MS = 10000;
const STORE = "wa-version";

const valid = (v) => Array.isArray(v) && v.length === 3 && v[0] === 2 && v.every((n) => Number.isInteger(n) && n >= 0);

/** One lookup, with a time limit (Baileys' own requests have none): its version if it says it is current. */
async function attempt(lookup) {
  if (typeof lookup !== "function") return null;
  let timer;
  try {
    const r = await Promise.race([
      lookup({ signal: AbortSignal.timeout(TIMEOUT_MS) }),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
    return r?.isLatest && valid(r.version) ? r.version : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** @returns {Promise<{ version: number[] | undefined, source: string }>} undefined: Baileys' default */
async function resolveVersion({ override, fetchLive, fetchRepo, lastGood } = {}) {
  if (valid(override)) return { version: override, source: "WA_VERSION" };
  const live = await attempt(fetchLive);
  if (live) return { version: live, source: "web.whatsapp.com" };
  const repo = await attempt(fetchRepo);
  if (repo) return { version: repo, source: "baileys" };
  if (valid(lastGood)) return { version: lastGood, source: "last working" };
  return { version: undefined, source: "bundled" };
}

const lastGood = (state) => state.store(STORE, {}).data.version || null;

/** The version a connection opened with, for when the lookups fail later. */
function remember(state, version, now = Date.now()) {
  if (!valid(version)) return;
  const s = state.store(STORE, {});
  if (s.data.version?.join(".") !== version.join(".")) s.update((d) => Object.assign(d, { version, at: now }));
}

/** "2.3000.1057578925" → [2, 3000, 1057578925], or null. */
const parse = (text) => {
  const m = String(text || "")
    .trim()
    .match(/^2\.(\d{1,5})\.(\d{1,12})$/);
  return m ? [2, Number(m[1]), Number(m[2])] : null;
};

module.exports = { resolveVersion, lastGood, remember, parse, valid, TIMEOUT_MS };
