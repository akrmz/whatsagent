# Troubleshooting

First, look at the logs. They almost always say what is wrong.

| Setup | Logs | Health |
|---|---|---|
| PM2 | `pm2 logs whatsapp-bot --lines 100` | `curl -s http://127.0.0.1:3000/healthz` |
| Docker | `docker compose logs --tail 100 bot` | same |

`/healthz` returns `"whatsapp": "open"` when connected. Other values: `waiting-for-session` (not paired), `connecting`, `disconnected` (will retry), `logged-out`.

To check the configuration without connecting to WhatsApp, run `npm run check` in `MD-main` (Docker: `docker compose run --rm bot node src/check.js`).

---

## Startup problems

### `Invalid configuration: OWNER_NUMBERS is required` (or another `Invalid configuration` message)
`.env` is missing or a value is wrong. Every problem is listed at once. Create the file with `cp .env.example .env` in `MD-main`, fix the listed values, and restart. Numbers need the country code and no leading 0: Egypt `01012345678` becomes `201012345678`.

### `Node.js 22.12 or newer is required`
Install Node 22 ([DEPLOYMENT.md §5.1](DEPLOYMENT.md#51-install-nodejs-22-ffmpeg-fonts-git-and-yt-dlp)) and check with `node --version`.

### After the update to 3.86.0 (Baileys 7.1.0)
3.86.0 moved both services from 7.0.0-rc14 to 7.1.0, mainly for security fixes (see SECURITY_AUDIT.md).
- **Your existing session keeps working.** There's no need to pair again.
- 7.1.0 keeps a `.bak` copy next to some session files when it writes them, so the session folder grows a little.
- If a session file is damaged, 7.1.0 stops with `AuthFileCorruptError` instead of carrying on with a broken session. The log shows `could not load the session` and the bot keeps retrying. Restore the session folder from a backup, or pair again.
- **If the bot doesn't connect or misbehaves after the update,** go back to rc14:
```bash
cd ~/whatsapp-bot && git fetch --tags && git checkout baileys-7.0.0-rc14-last -- MD-main/package.json MD-main/package-lock.json Bot_Pair_Code-main/package.json Bot_Pair_Code-main/package-lock.json
cd MD-main && npm ci --omit=dev && pm2 restart whatsapp-bot
```
  rc14 has known security holes, so treat this as temporary and tell the developer.

### After the update to 3.0.0 (Baileys 7)
3.0.0 moved both services from Baileys 6.7.24 to 7.0.0-rc14, the version Baileys now calls "latest" (6.7.24 is "legacy").
- **Your existing session keeps working**: 7.0 reads sessions saved by 6.7.24, so there's no need to pair again. It adds a few files to the session folder (LID mappings, device lists).
- `.update now` installs the new libraries itself, checks the bot, and rolls back automatically if that fails.
- 7.0 is still a release candidate. If after the update the bot doesn't connect, disconnects again and again, or stops answering in groups, go back to 6.7.24 on the server:
```bash
cd ~/whatsapp-bot && git fetch --tags && git checkout baileys-6.7.24-last -- MD-main/package.json MD-main/package-lock.json Bot_Pair_Code-main/package.json Bot_Pair_Code-main/package-lock.json
cd MD-main && npm ci --omit=dev && pm2 restart whatsapp-bot
```
  (Use your own folder and PM2 name.) A session used by 7.0 still works with 6.7.24. Then tell the developer, so the next version can be pinned back. Otherwise a later `.update` would install 7.0 again.

### `npm ci` fails with `git` / `Permission denied (publickey)` / `libsignal`
Only before 3.0.0: from 3.0.0 every library comes from the npm registry. With older versions, the WhatsApp encryption library is installed from GitHub. Install git and use HTTPS for GitHub:
```bash
sudo apt-get install -y git
git config --global url."https://github.com/".insteadOf ssh://git@github.com/
```
Then run `npm ci --omit=dev` again.

### `Invalid command in fun/x.js` / `already used by …` at startup
A command file has bad metadata or a name/alias that another command already uses. The message names the file and the problem. Fix it, then run `npm run check`.

### A command is missing from `.help`
It is disabled because something it needs is not configured. The startup log has a line `command disabled: requirement not configured` with `missing: [...]`. `npm run check` and the owner command `.doctor` also print the list, with what to install or set for each. Set the API key in `.env`, or install the tool (ffmpeg / yt-dlp / fonts), then restart.

## Connection and pairing

### Log says `No WhatsApp session yet … Waiting…`
The bot is not paired. Follow [DEPLOYMENT.md §7](DEPLOYMENT.md#7-first-time-pairing). Once a session appears, the bot connects within 10 seconds.

### No pairing code appears in the log
- Check that `PAIRING_NUMBER` is the **bot's** number with country code, and that the bot was restarted after setting it.
- `WhatsApp refused to issue a pairing code`: the number is wrong, or WhatsApp is rate-limiting it. Wait 10–15 minutes and try again.
- If a session folder already exists from an earlier attempt, the bot thinks it is paired. Stop the bot, move `MD-main/session` away, and start again.

### "Couldn't link device" / the code is rejected on the phone
Codes expire after about a minute. Restart the bot (or press the button again on the pairing page) and type the new code quickly. Make sure the phone's number matches the number you entered.

### Pairing page: `Missing or wrong access token`
Copy `PAIR_ACCESS_TOKEN` exactly from `Bot_Pair_Code-main/.env`. Restart the pairing service after changing it.

### Pairing page: `Too many requests`
The page allows `RATE_LIMIT_MAX` attempts (default 5) per `RATE_LIMIT_WINDOW_SECONDS` (10 minutes) per IP. Wait, or raise the limit temporarily. Behind a reverse proxy, set `TRUST_PROXY=true`, otherwise every visitor counts as the proxy's IP.

### Pairing page says the new session "was saved next to it"
A working session already existed, and the pairing service never overwrites one by default. Either keep the old one, or stop the bot, replace `session/` with the `session.new-<time>` folder the log names, and start it again. Setting `PAIR_OVERWRITE=true` backs up the old session and replaces it automatically.

### `logged-out` / `WhatsApp logged this bot out`
The linked device was removed on the phone, or WhatsApp ended the session. The old session was moved to `session.loggedout-<time>`. Pair again; the bot reconnects by itself.

### `connection replaced` (status 440) repeatedly
Two programs are using the same session: two bot processes, an old copy of the bot, or the pairing service and the bot at once. Run only one bot: check `pm2 status`, `docker ps` and any old servers or panels.

### Constant `connection closed; reconnecting`
Usually network trouble. The bot waits longer between each attempt, up to 60 s. If it never connects, check the server's internet access (`curl -I https://web.whatsapp.com`) and the time (`timedatectl`; the clock must be correct).

### `WhatsApp refused this client (405)` (or `connection closed` with `"status":405` in a loop)
WhatsApp refuses clients it considers too old, and refuses them on every retry. Restarting doesn't help. The session is still paired; you don't need to pair again.

Since 3.85.1 the bot looks up the WhatsApp Web version on every connection and logs it (`"msg":"WhatsApp Web version"`, with `source`), in this order:
1. `WA_VERSION` from `.env`;
2. the live version from `web.whatsapp.com`;
3. Baileys' published one, only if it says it is current;
4. the last version that connected;
5. the one bundled with Baileys.

Up to 3.85.0 it used only Baileys' lookup. In December 2026 Baileys moved its repository, so that lookup failed (404) and handed back its bundled version. WhatsApp started refusing that version on 2026-12-05: a 405 loop on every server.

If it still says 405:
- **Check the source.** It should be `web.whatsapp.com`. If it's `bundled` or `last working`, the server can't reach it; test with `curl -sI https://web.whatsapp.com/sw.js`.
- **Set the version yourself:** `WA_VERSION=2.3000.<number>` in `.env`, then `pm2 restart whatsapp-bot`. The current number is the `client_revision` in `https://web.whatsapp.com/sw.js`.
- **Update Baileys** when a release fixes it, then remove `WA_VERSION`.

### `WhatsApp refused the connection (403)`
The account may be restricted or banned by WhatsApp. Check the phone. The bot retries every 5 minutes.

## Commands

### The bot doesn't respond to anything
1. Is it connected? Check `/healthz`.
2. Is the prefix right? Default `.`; see `PREFIX`.
3. Private mode? Only owner/sudo can use commands then. Send `.mode public` from your own number.
4. Are you banned? `.unban` from the owner's number.
5. Cooldown: repeated use of the same command within the cooldown is ignored after one notice.

### "This command is only for the bot owner" although I am the owner
- `OWNER_NUMBERS` must be your number with the country code.
- In some groups WhatsApp shows members by an anonymous `@lid` ID. Send `.whoami` in that group: it lists your IDs. Add the digits of your `@lid` ID to `OWNER_LIDS` in `.env` and restart. Commands you send from the bot's own WhatsApp account always count as owner.
- Since 2.18.2 the bot also asks WhatsApp for the owner's `@lid` ID each time it connects, so `OWNER_LIDS` is rarely needed.

### Sudo users get no reply (private mode), or "only for the bot owner and sudo users"
- WhatsApp often sends a message with only the sender's hidden `@lid` ID, not their phone number. Before 2.18.2 the bot learned which `@lid` belongs to which number only from messages that carried both, and forgot it on every restart (including `.update now`). Until such a message arrived, a sudo user added by number counted as a stranger. In private mode (`.mode private`) that meant no reply at all.
- Now the bot asks WhatsApp for the `@lid` of every owner and sudo number each time it connects, and reads the member lists of its groups. `.sudo add` saves both forms. Check with `.sudo list`: a ✓ means the user is recognized by both.
- A user shown as "(LID only)" was added by mention and doesn't share a group with the bot. Add them again by number: `.sudo add 201012345678`.

### "Please make the bot a group admin first"
Commands that remove members, delete messages or change group settings need the bot to be an admin. Make it one in the group's settings.

### Stickers: `ffmpeg is not installed`
Picture stickers work without ffmpeg (since 2.4.0). GIFs, videos, `.igs`, the audio effects, `.toaudio` and `.tovn` need it: install ffmpeg (`sudo apt-get install -y ffmpeg`), then `.setvar FFMPEG_PATH /usr/bin/ffmpeg` or restart. Docker images include it.

### yt-dlp (or ffmpeg) is installed but its commands are missing from `.help`
The bot checks every tool once at startup and hides commands whose tool it can't run. To see exactly why:
- send `.doctor` (owner), or run `npm run check` on the server. Both print `✓`/`✗` per tool with the path that was tried and the reason, e.g. `… does not exist. Check YTDLP_PATH`, `… is not executable. Run: chmod +x …`.
- `YTDLP_PATH` may be a program name found in `PATH` (`yt-dlp`) or a full path. `~/…` works (since 2.2.0; older versions treated `~` literally, so `YTDLP_PATH=~/.local/bin/yt-dlp` was "not found").
- Under PM2 or systemd, `PATH` is often shorter than in your terminal. Use the full path (`which yt-dlp` shows it).
- Restart the bot after installing a tool. `.doctor` says "found now, restart to enable" when a tool appeared after startup.
- Without ffmpeg, `.video`, `.tiktok`, `.dl` … still work (single-file formats only); `.song`, `.spotify`, stickers, `.toaudio` and `.tovn` need ffmpeg.

### Downloads: `.song`, `.video`, `.tiktok` … fail
- `yt-dlp is not installed`: install it ([DEPLOYMENT.md §5.1](DEPLOYMENT.md#51-install-nodejs-22-ffmpeg-fonts-git-and-yt-dlp)).
- `Download failed …`: sites change often. Send `.update now` (it updates yt-dlp to the latest nightly), or on the server run `yt-dlp --update-to nightly`, then try again.
- `larger than the allowed limit` / `longer than the allowed duration`: raise `MAX_DOWNLOAD_MB` / `MAX_VIDEO_SECONDS`. WhatsApp itself limits media to about 100 MB.
- `private or needs a login`, YouTube "Sign in to confirm you're not a bot" or age-restricted videos: give the bot login cookies for that site with `.setcookie <site>` in a private chat ([USAGE.md → Cookies](USAGE.md#cookies-for-downloads-youtube-instagram-)). Instagram photo posts (not videos) cannot be downloaded.
- `.listing loc` or `.listings near` says "Reply to a location pin": the message has no coordinates the bot can read. A WhatsApp location pin always works. For a short Maps link (`maps.app.goo.gl/…`) the bot asks Google where it leads (only Google addresses are followed). If that fails, open the link in a browser and send the long address, or write the coordinates (`30.0444, 31.2357`). Short links sent by clients are opened at most 30 times an hour in all.
- Facebook `No downloadable media was found` for a link like `facebook.com/share/r/…`: before 2.18.1 the bot passed these "Share" links to yt-dlp, which doesn't support them ("Unsupported URL"). The bot now opens the share link first and downloads the real post (`facebook.com/reel/…`). If it still fails, open the link in a browser and send the address it ends up on.
- A downloaded video arrives but WhatsApp says **"the video is not available because something is wrong with the video file"**: the video is in a format many phones can't play in WhatsApp. Facebook's separate video streams, for example, are all AV1. Since 2.18.3 the bot prefers H.264 and converts anything else to H.264/AAC MP4 before sending. This needs ffmpeg on the server (`.doctor` shows it). Without ffmpeg only ready-made files are used, and nothing can be converted.

### `The external service used by this command is not responding`
Some fun and image commands use free third-party APIs that the bot does not control (listed in `.help <command>`). They can be down or change without notice. Try later. Nothing is wrong with your bot.

### AI: `The AI provider rejected the API key`
The key is wrong, revoked, or the account has no credit/quota. Send `.setai` to see which provider is used, then set a new key with `.setai <claude|gemini|openai> <key>` in a private chat (it is tested before it is saved). `The AI declined to answer that` means the provider refused the request for safety reasons.

### AI: `The AI model was not found`
The model name is wrong or not available to your key (models are retired over time). Send `.aimodel` to list the ones your key can use and `.aimodel <number>` to switch.

### AI: `The AI is busy or the quota is used up`
Free tiers (e.g. Gemini) have per-minute and per-day limits. Wait, choose a cheaper model with `.aimodel`, or switch provider with `.setai`.

### AI: answers are cut off, or "The answer did not fit"
Raise the limit: `.setvar AI_MAX_TOKENS 2048`.

### `.imagine` / `.transcribe` missing from `.help`
They need a **Gemini** or **OpenAI** key (Claude can't draw pictures or listen to audio). Add one next to Claude: `.setvar GEMINI_API_KEY <key>` in a private chat. With an OpenAI-compatible service other than api.openai.com they stay off. "No picture came back" usually means the request was refused for safety reasons: describe it differently. Image generation may need a paid Gemini plan; check your quota at aistudio.google.com.

### Automatic adhkar/tafsir/duas don't arrive, or arrive at the wrong hour
- Send `.autoazkar` or `.autotafsir`: they show the next message and its time, plus the bot's time zone and current time. If that time is not yours, set it: `.setvar TIMEZONE Africa/Cairo`.
- Before 2.10.1, a server running on UTC (most VPSs) with no `TIMEZONE` made the bot use UTC: adhkar came 2–3 hours off for Egypt/Saudi Arabia, and the repeating posts were held as "night" (quiet hours 23:00–07:00 UTC) until 10:00 Egypt time. Now the owner's country is used in that case.
- `.autoazkar on` doesn't send anything right away; it sends at the next morning or evening time shown in the reply. Use `.azkar` for the adhkar now. `.autotafsir every N` and `.autoazkar dua every N` send the first one immediately.
- Repeating posts wait during quiet hours (default 23:00–07:00). Change them with `.autotafsir quiet 00:00-06:00`, or turn them off with `.autotafsir quiet off`.
- If the verse or hadith service is down, the post is retried after 10 minutes, then less often (up to every 6 hours), until it works again. If *sending* to the chat fails 12 times in a row (about 2 days), that post is stopped; the log says `auto post stopped`. Set it again with `.autotafsir every N`.
- When the bot leaves or is removed from a group, all its automatic posts there are stopped. Adding the bot back doesn't restart them; set them again.

### `.gcschedule` didn't close or open the group
The bot must be a group admin at that moment. Times use `TIMEZONE` (`.vars TIMEZONE`). If the bot was offline at the time, it applies the change when it comes back, up to 3 hours late, once per day. A time that had already passed when you set it starts the next day.

### "You are sending commands too fast"
One person can run `COMMANDS_PER_MINUTE` commands a minute (default 15). Wait a minute, or raise it: `.setvar COMMANDS_PER_MINUTE 30`. Owner and sudo are never limited.

### "The server is busy with other downloads and conversions"
At most `MAX_PARALLEL_JOBS` yt-dlp/ffmpeg jobs run at once (default 2) and 25 more can wait; `.doctor` shows how many are running. On a strong server raise it: `.setvar MAX_PARALLEL_JOBS 4`.

### A command says "isn't available on this bot right now"
It needs a tool or key that isn't set up. The owner sees exactly what in that message and in `.doctor`.

### `.crypto`: "CoinGecko's free limit was reached"
CoinGecko's free API allows only a few requests a minute. Prices are cached for 60 seconds; try again shortly.

### `.news` shows the wrong country or language
Set the default with `.setvar NEWS_REGION EG:ar` (COUNTRY:language), or ask once with `.news sa:ar`.

### Cookies: `.setcookie` says "No login cookie found", or downloads still ask for a login
- Export while logged in, on the site itself (e.g. youtube.com, not google.com).
- YouTube replaces the cookies of an open browser session within hours. Export from a private/incognito window and close it right after.
- Check with `.cookies`. If the login has expired, export again and send `.setcookie` again.
- `.update now` (newer yt-dlp) often fixes YouTube problems too.

### A setting changed with `.setvar` doesn't seem to apply
- `.vars NAME` shows the value in use and where it comes from (chat, `.env` or default). A chat value always wins over `.env`; remove it with `.delvar NAME`.
- `MARK_ONLINE` and `LOG_LEVEL` need `.restart`.
- If the log says `settings saved from chat are invalid and were ignored`, one saved value stopped validating (e.g. after an upgrade): the bot started with `.env` only. Fix it with `.setvar`/`.delvar`, or delete `DATA_DIR/env-overrides.json`.

### `.attp` missing
It needs ffmpeg and a bold font. Install `fonts-dejavu-core`, or set `FONT_FILE` to a TTF that exists.

### Campaigns (`.blast`)

- **Nothing is being sent:** `.campaigns` shows the campaign as running, but sending only happens during the sending hours (`.blast hours`, in the bot's `TIMEZONE`) and below the daily cap (`.blast limit`). The bot must also be connected. Messages go out about one a minute, not all at once.
- **"No client to send #12 to":** no saved client matches the listing (check with `.listing match 12`), or every match already got it or sent وقف.
- **A client wants offers again:** they send اشتراك from their own WhatsApp. It can't be switched back on for them, so that "stop" stays their choice.

## Updating with `.update`

### `This installation is not a git clone`
The bot was installed from an archive or runs in Docker. For PM2, clone the repository instead ([DEPLOYMENT.md §3](DEPLOYMENT.md#3-get-the-code-onto-the-server)), copy your `MD-main/.env`, `MD-main/session/` and `MD-main/data/` into the clone, and start it from there. For Docker, update with `git pull --ff-only && docker compose up -d --build`.

### `git fetch failed`
The server can't reach your repository. A public repo needs internet access only. A private repo needs the deploy key from [DEPLOYMENT.md §3](DEPLOYMENT.md#3-get-the-code-onto-the-server). Test it on the server with `cd ~/whatsapp-bot && git fetch origin`.

### `The server has local code changes` / `commits that are not on origin/main`
Someone edited files on the server. See them with `cd ~/whatsapp-bot && git status`. Commit and push them from your computer instead, or discard them with `git checkout -- .`. Then run `.update now` again.

### `The new version failed validation and was rolled back`
The new code from GitHub didn't pass `npm run check` (for example a broken command file, or a new required setting missing from `.env`). The bot keeps running the old version. The message shows the first error. Fix it, push, and update again.

### `yt-dlp could not update itself`
yt-dlp was installed with pip, pipx or apt. Those copies can't self-update. Install the standalone nightly binary ([DEPLOYMENT.md §5.1](DEPLOYMENT.md#51-install-nodejs-22-ffmpeg-fonts-git-and-yt-dlp)) and set `YTDLP_PATH` to it.

### The bot didn't come back after `.update now`
It restarts by exiting and relies on PM2 (or Docker) to start it again. If you started it with `npm start` in a terminal, start it again by hand, or switch to PM2. Check `pm2 logs whatsapp-bot`.

## Messages, decryption and memory

### Recipients see "Waiting for this message" / the bot misses messages
Encryption keys can get out of sync after crashes. Restarting usually fixes it. If it persists for days, send `.clearsession confirm` from the owner's number and restart. That deletes cached key files but keeps your login.

### The bot uses a lot of memory
Limits are set in `.env` (`STORE_MAX_CHATS`, `ANTIDELETE_MAX_MESSAGES`, `MAX_MEDIA_MB`). PM2 restarts the bot above 700 MB (`max_memory_restart` in `ecosystem.config.js`); Docker limits it to 768 MB (`mem_limit` in `docker-compose.yml`). Video stickers and downloads are the heaviest commands.

### Disk filling up
Temporary files go to `TMP_DIR` and are deleted after each command. `.cleartmp` removes leftovers. Log rotation: Docker is configured for it. With PM2, install `pm2 install pm2-logrotate`.

## Getting more detail

Set `LOG_LEVEL=debug` (and, for WhatsApp protocol issues, `BAILEYS_LOG_LEVEL=warn`) in `.env`, restart, reproduce the problem, and read the logs. Put them back to `info`/`silent` afterwards. Secrets are redacted in logs, and phone numbers are partly masked.
