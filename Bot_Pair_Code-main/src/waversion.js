import { fetchLatestBaileysVersion, fetchLatestWaWebVersion } from "@whiskeysockets/baileys";

/**
 * The WhatsApp Web version a pairing socket announces. WhatsApp refuses a client it considers too
 * old with 405 ("Connection Failure"), and no pairing code is ever issued. Baileys' own lookup
 * (fetchLatestBaileysVersion) has failed with 404 since Baileys moved its repository in December
 * 2026, and then hands back the version bundled with the package, which WhatsApp began refusing
 * on 2026-12-05. So: the live version from web.whatsapp.com first, Baileys' lookup only when it
 * says it is current, else Baileys' default. Each lookup gives up after 10 seconds.
 * Same order as the bot's MD-main/src/core/waversion.js (which also has WA_VERSION and the last
 * working version; a pairing socket lives a few minutes, so those don't apply here).
 */

export const TIMEOUT_MS = 10000;

const valid = (v) => Array.isArray(v) && v.length === 3 && v[0] === 2 && v.every((n) => Number.isInteger(n) && n >= 0);

async function attempt(lookup) {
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
export async function resolveWaVersion({ fetchLive = fetchLatestWaWebVersion, fetchRepo = fetchLatestBaileysVersion } = {}) {
  const live = await attempt(fetchLive);
  if (live) return { version: live, source: "web.whatsapp.com" };
  const repo = await attempt(fetchRepo);
  if (repo) return { version: repo, source: "baileys" };
  return { version: undefined, source: "bundled" };
}
