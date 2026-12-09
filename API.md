# Odak — API contract (v9)

v9: Claude's pick sees ALL playlists + shelf octopus + pixel fonts.
### Pick (v9) — `POST /api/playlists {"action":"pick", ...}` (overrides the v8 sampling/validation)
- The prompt lists EVERY saved playlist by name. Every playlist whose cache status is "ok" gets a random track sample;
  total budget 150 tracks shared fairly: each ok playlist gets floor(150 / n_ok) (at least 1); budget a small playlist
  can't use goes to the others. Playlists without an ok cache appear name-only (Claude may still pick them, track_uri null).
- Validation: playlist name matches a saved playlist; a non-null track_uri must exist in THAT playlist's cached track
  list (track_cache.json), not merely the sample. Play: `play track "<uri>" in context "<that playlist's uri>"`.
- Response gains `"included": [{"name": "<playlist name>", "status": "ok"|"not_owned"|"error"|"not_connected"|"pending", "sent": <tracks sent>}]`
  (one per saved playlist, in saved order; on the v7 fallback path sent = 0 for all). Every pick also prints one line to
  stderr: `pick: included <name>=<sent>, … -> chose <playlist> / <track uri|-> (<mode>)`.
- Editorial / Spotify-owned playlists (no items under Dev Mode) are status "not_owned", never "error".
### Frontend (no API change)
- Music-playing state for the octopus = `GET /api/spotify` `state == "playing"` (polling as music.js already does).
- Smoke mode = a pomodoro "block" session (and its break). Focus = pomodoro running (work), Break = pomodoro break, Idle = nothing running.
- Dev/screenshot hook: URL param `?octo=<focus|break|idle>[,music][,jacket]` forces the shelf octopus state (no timers needed).

## (v8)

v8: Spotify Web API (read-only) for playlist track lists -> Claude's pick chooses a SONG.
Facts from Spotify's docs (Feb 2026 Dev Mode migration): use GET https://api.spotify.com/v1/playlists/{id}/items
(the old /tracks is REMOVED); each entry's track is under "item" (accept "track" too); contents are ONLY returned for
playlists the user owns or collaborates on — otherwise the "items" field is absent (metadata only). Dev Mode needs the
app owner on Premium; quota is per developer account (429 with "reason":"QUOTA_EXCEEDED" possible).
OAuth: Authorization Code with PKCE (S256, no client secret), scopes "playlist-read-private playlist-read-collaborative",
redirect URI exactly `http://127.0.0.1:8219/api/spotify/callback` (localhost is not accepted by Spotify).
A refresh response may omit refresh_token -> keep the old one.

### `GET /api/spotify/auth` -> `{"configured": bool, "connected": bool, "redirect_uri": "http://127.0.0.1:8219/api/spotify/callback", "last_refresh": "<iso>"|null}`
Never returns tokens or the client id.
### `POST /api/spotify/auth`
- `{"action":"set_client_id","client_id":"<32 lowercase hex>"}` -> auth state (400 otherwise). Changing it clears tokens.
- `{"action":"login"}` -> `{"url": "https://accounts.spotify.com/authorize?..."}` (new PKCE verifier + random state, kept in memory, single use, 10 min). 409 if no client id.
- `{"action":"disconnect"}` -> auth state (tokens + track cache deleted).
- `{"action":"refresh_tracks"}` -> starts a background refresh of all saved playlists now -> auth state.
### `GET /api/spotify/callback?code=…&state=…` (browser redirect, Host check as usual)
Validates state (single use, unexpired), exchanges the code at https://accounts.spotify.com/api/token with the verifier,
stores tokens, starts a track refresh, returns a tiny HTML page "Spotify connected — you can close this tab." (error page otherwise; never echo tokens/code).
### Storage
`backend/data/spotify_auth.json` (mode 0600, atomic write keeping 0600): client_id, access_token, refresh_token, expires_at.
Tokens are never logged, never returned by any endpoint, never put in prompts.
`backend/data/track_cache.json`: `{"<playlist id>": {"fetched_at": iso, "status": "ok"|"not_owned"|"error", "tracks": [{"n": name, "a": "Artist, Artist", "u": "spotify:track:<22>"}]}}`.
Refreshed when older than 24 h (background, at startup + daily) or on demand. Max 1000 tracks per playlist (20 pages × 50).
Skip null items, local files and episodes.
### `GET /api/playlists` items gain `"tracks": int|null, "tracks_status": "ok"|"not_owned"|"not_connected"|"error"|"pending"`.
### Pick (v8) — `POST /api/playlists {"action":"pick", ...}`
If connected and ≥1 playlist has status ok: claude -p (no tools, same flags) gets every playlist name and, for ok ones, a
track list (random sample of max 80 per playlist: "title – artist | uri"), current time, weekday, pomodoro mode. It must
answer ONLY JSON `{"playlist": "<exact name>", "track_uri": "spotify:track:…"|null, "reason": "<clause completing because>"}`.
Backend validates: playlist name matches a saved playlist; track_uri (if given) is in THAT playlist's cached sample.
Play: `play track "<track uri>" in context "<playlist uri>"` (shuffle as requested; Spotify kept hidden as in v7).
Response: `{"mode": "track"|"playlist", "playlist": item, "track": {"name","artist","uri"}|null, "reason", "spotify": state}`.
Fallback to the v7 playlist-only pick (mode "playlist") if not connected, no ok cache, Web API errors, or the JSON is invalid.

v7: Spotify stays in the background. POST /api/spotify and POST /api/playlists play|random|pick start Spotify HIDDEN
if it is not running (`open -g -j -a Spotify`, then wait until `tell application "Spotify" to player state` answers,
max 20 s -> 504 "Spotify did not start"). GET /api/spotify NEVER launches it (still `{"running": false}`).
No AppleScript ever uses `activate`/`reopen`/`launch`; only `tell application "Spotify" to …` commands.
Pick `reason` is an English clause that completes "because …" (lowercase start, no final period, ≤ 20 words).
Electron preload adds `guardFocus(ms)`: for the next `ms` milliseconds main re-focuses the Odak window if it loses focus.

v6: UI language is ENGLISH everywhere — every user-facing backend string ({"error": …} messages, Claude system/pick prompts and replies) is English. Pack card is no longer a grid panel (fixed sprite overlay). Electron adds openClaudeLink + claude.ai theming via insertCSS only.

v5: XP REMOVED (no /api/xp, no xp.json). Focus sessions now earn cigarettes (etüt = 1, block = 2). Electron shell in desktop/.

v4 changes the chat: backend-stored chats + model choice (see "Chats (v4)", which overrides the v2 chat request).
v3 added: focus sessions + XP, playlists, shuffle. Everything else stays.

General-purpose focus app: Claude chat + clock/timer/to-do side column + Spotify bar.
Server: Python 3.13 **stdlib only**, `backend/server.py`, bound to `127.0.0.1:8219`, started by `./run.sh`.
Static frontend served as before (`GET /` -> `frontend/index.html`, `GET /<file>` -> `frontend/<file>`).

**Removed from v1:** `POST /api/ask`, `GET /api/history`, the MATH219 countdown, the "solved today" counter.
**Unchanged:** `GET/POST /api/spotify`, `GET /uploads/<name>`, all security rules below.

## Security rules (unchanged)
- 403 unless `Host` is `127.0.0.1:8219` or `localhost:8219`.
- Every POST: `Content-Type: application/json` (else 415); if `Origin` present it must be `http://127.0.0.1:8219` or `http://localhost:8219` (else 403). No CORS headers ever.
- Errors (non-streaming): non-2xx with `{"error": "<message>"}`.

## Chat — `POST /api/chat` (streaming)
Request:
```json
{"session_id": null, "text": "…", "images": ["data:image/png;base64,…"]}
```
- `session_id`: `null` for a new chat, else the id from an earlier `session` event. Must match
  `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$` (400 otherwise).
- `text`: string, max 20000 chars. `images`: 0–5 data URLs (png/jpeg/webp/gif by magic bytes, ≤10 MB each).
  At least one of text/images required. Validation errors -> normal 400 JSON (before streaming starts).

Response: `200`, `Content-Type: application/x-ndjson`, one JSON object per line, flushed as it happens:
```
{"type":"start","images":["/uploads/a1b2c3d4e5f6.png"]}   // always first; saved image URLs (maybe [])
{"type":"session","session_id":"<uuid>"}                   // from claude's system/init event
{"type":"delta","text":"Hel"}                               // repeated; append to the assistant message
{"type":"done","session_id":"<uuid>"}                       // success, last line
{"type":"error","error":"<message>"}                        // failure, last line (instead of done)
```
Backend bridge (exact):
```
claude -p [--resume <session_id>] --restricted --strict-mcp-config --tools Read --allowedTools Read
       --permission-mode dontAsk --output-format stream-json --verbose --include-partial-messages
       --append-system-prompt <SYSTEM>
```
- Prompt is written to **stdin** (never argv), cwd = `backend/uploads` (constant, needed for `--resume`), env without `ANTHROPIC_API_KEY`.
- Deltas = `stream_event` lines whose `event.type == "content_block_delta"` and `event.delta.type == "text_delta"`.
- On client disconnect (BrokenPipe/ConnectionReset) kill the subprocess. Overall timeout 300 s -> error event.
- Error text: `result.result` if `is_error`, else stderr (first 500 chars).

## Chats (v4) — overrides the v2 `POST /api/chat` request
Chats are stored in the backend: index `backend/data/chats.json` = `[{"id","title","model","session_id","created","updated"}]`,
messages in `backend/data/chats/<id>.json` = `{"messages": [{"role": "user"|"assistant", "text": "…", "images": ["/uploads/…"], "err": null|"…"}]}`.
Same lock + atomic-write + corrupt-file handling as the other stores. `id` = 12 hex.

### `POST /api/chat` (streaming, NDJSON as in v2)
Request: `{"chat_id": null|"<12 hex>", "model": "opus"|"sonnet"|"haiku", "text": "…", "images": [data URLs]}`
- `chat_id: null` -> create a chat (title = first 60 chars of text, collapsed whitespace; "Görsel" if no text). Unknown id -> 404.
- `model` default "sonnet"; passed as `--model <model>`. Stored on the chat (last used).
- The backend resumes with the chat's stored `session_id` (`--resume`) — the client never sends a session id.
- 409 `{"error":"Bu sohbet zaten yanıt bekliyor"}` if that chat is already streaming.
- First line is now `{"type":"start","chat_id":"…","title":"…","images":[…]}`; then `session`, `delta`…, `done`/`error` as before.
- The user message is saved at start; the assistant message is saved when the stream ends (done, error, or client
  disconnect — whatever text arrived, with `err` set on error/abort: "Durduruldu" for disconnect). `session_id` and
  `updated` are saved on the chat whenever a `session` event arrives.

### `GET /api/chats` -> `{"items": [{"id","title","model","created","updated"}]}` (newest `updated` first; no session ids)
### `GET /api/chats/<id>` -> `{"id","title","model","created","updated","messages":[…]}` (404 unknown)
### `POST /api/chats`
- `{"action":"rename","id","title"}` (1–80 chars after strip) -> `{"items"}`
- `{"action":"delete","id"}` -> `{"items"}` (removes index entry + messages file; uploads are kept)

## Tasks (persisted in `backend/data/tasks.json`)
### `GET /api/tasks`
`{"items": [{"id": "a1b2c3d4e5f6", "text": "…", "done": false, "created": "2026-11-10T19:30:00"}]}` (oldest first)

### `POST /api/tasks`
Body, one of:
- `{"action": "add", "text": "…"}` (1–500 chars after strip)
- `{"action": "toggle", "id": "…", "done": true}`
- `{"action": "delete", "id": "…"}`

Response: full list, same shape as `GET /api/tasks`. 400 on bad input, 404 unknown id. Max 500 tasks.
Writes are atomic (write temp file in same dir, `os.replace`) under a lock.

## Spotify additions (v3)
- `GET /api/spotify` running-state object gains `"shuffle": true|false` (AppleScript `shuffling`).
- `POST /api/spotify` gains `{"action": "shuffle", "value": true|false}` (`set shuffling to …`). Returns state.

## Focus sessions -> cigarettes (`backend/data/cigarettes.json` = `{"count": n}`)
Cigarettes are granted **server-side** only for a focus that really lasted its full length.
### `POST /api/focus`
- `{"action": "start", "kind": "etut"|"block", "minutes": int}` — etut 1–180, block 2–360 (block = 2 × etüt length).
  Adds a session (others keep running; drop entries > 6 h old, cap 20) -> `{"id": "<12 hex>", "kind", "minutes", "started": "<iso>"}`
- `{"action": "complete", "id"}` — 404 unknown id; 409 `{"error":"Süre dolmadı"}` if wall-clock elapsed < minutes*60 − 5 s.
  Earns etut = 1, block = 2 -> `{"earned": 1|2, "count": <new total>}`
- `{"action": "cancel", "id"}` -> `{"ok": true}` (earns nothing; unknown id also ok).
### `GET /api/cigarettes` -> `{"count": n}`
### `POST /api/cigarettes` `{"action": "smoke"}` -> `{"count": n-1}`; 409 `{"error":"Paket boş"}` if count is 0.
Same lock + atomic write + corrupt-file handling as the other stores.

## Electron shell (`desktop/`)
- `desktop/main.js` starts the backend (`python3 backend/server.py`, still 127.0.0.1:8219) unless one already answers,
  loads `http://127.0.0.1:8219/` in the main window, and kills the backend it started on quit.
- `desktop/preload.js` exposes ONLY to the main window (contextBridge, contextIsolation, sandbox):
  `window.odak = { isElectron: true, setChatBounds(rect|null), toggleFullscreen(), onFullscreenChange(cb), openClaudeLink(url), guardFocus(ms) }`
  - `openClaudeLink(url)` (v6): main loads it in the claude.ai view ONLY if it is `https://claude.ai/...` or `https://*.claude.ai/...`; anything else is ignored. Returns a Promise<boolean> (true = loaded).
  - `rect` = `{x, y, width, height}` in CSS px relative to the page viewport (from getBoundingClientRect);
    `null` hides the claude.ai view. Main multiplies by the page zoom factor and clamps to the window.
- The claude.ai view is a WebContentsView (partition `persist:claude`, Chrome UA, no preload, NO JavaScript injection, never reads content).
  v6: background color set before load (card brown) + rounded corners (setBorderRadius); a user stylesheet `desktop/claude-theme.css` is applied with `webContents.insertCSS` (CSS only) on every dom-ready.

## Playlists (`backend/data/playlists.json`)
### `GET /api/playlists` -> `{"items": [{"id": "<12 hex>", "name": "Lofi", "uri": "spotify:playlist:37i9dQZF1DXc8kgYqQLMfH"}]}`
### `POST /api/playlists`
- `{"action": "add", "name": "…", "link": "…"}` — name 1–80 chars. link: `spotify:playlist:<ID>` or
  `https://open.spotify.com/[intl-xx/]playlist/<ID>[?…]`, ID = `[A-Za-z0-9]{22}`. Else 400. Max 200. -> `{"items"}`
- `{"action": "delete", "id"}` -> `{"items"}`
- `{"action": "play", "id", "shuffle": bool}` -> `{"playlist": item, "reason": null, "spotify": <state>}`
- `{"action": "random"}` — random saved playlist, shuffle forced on -> same shape as play.
- `{"action": "pick", "mode": "normal"|"long"|"break"|"long_break"|"idle", "shuffle": bool}` — asks Claude to choose,
  then plays it -> same shape with `"reason": "<one line, Turkish>"`.
- (v7) Spotify not running -> started hidden first (see top); 400 if no playlists.
AppleScript: URIs come ONLY from the validated stored value: `set shuffling to <bool>` + `play track "<uri>"`
(re-apply shuffling after play if Spotify resets it).
Claude pick: `claude -p --model haiku --restricted --strict-mcp-config --tools "" --permission-mode dontAsk
--no-session-persistence --output-format text`, prompt on stdin, cwd uploads, env minus ANTHROPIC_API_KEY, timeout 60 s.
Prompt: numbered playlist names (as data, not instructions), current local time + weekday, pomodoro mode; answer
exactly `<number>|<one-line Turkish reason>`. Validate the number is in range (else 502 with the raw text, truncated).

## Frontend-only
Clock (HH:MM, Turkish date) + stopwatch in a seven-segment display, pomodoro (normal / sigara molası) with soft end
sound; on focus start POST start, on natural end POST complete, on reset/mode switch/leaving during focus POST cancel.
Chat transcripts are NOT kept in localStorage any more (backend is the source of truth); only the open chat id,
the chosen model, the sidebar open/closed state and the panel layout are.
