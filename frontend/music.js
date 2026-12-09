"use strict";
/* Spotify card + playlists panel. Uses pomoMode() from timers.js. */
const musicCard = $("card-music");
let volTimer = null, volDrag = false, shufBusy = false;
const loading = async (fn) => { musicCard.classList.add("loading"); try { return await fn(); } finally { musicCard.classList.remove("loading"); } };
/* the ONE way every Spotify command goes out: keeps Odak focused while Spotify may start hidden and AppleScript plays (no-op in a browser) */
async function spotifyCommand(path, body, { guarded = true } = {}) {
  if (!guarded) return api(path, body);
  window.odak?.guardFocus?.(120000);
  try { return await loading(() => api(path, body)); } finally { window.odak?.guardFocus?.(2500); }
}

function showSpotify(s) {
  window.octoMusic = !!(s.running && s.state === "playing"); // the shelf octopus puts its headphones on
  $("merr").textContent = "";
  musicCard.classList.toggle("dim", !s.running);
  const art = s.running && s.artwork_url;
  $("art").hidden = !art; $("art-fb").hidden = !!art; if (art) $("art").src = s.artwork_url;
  if (!s.running) { $("track").textContent = "Spotify is closed"; $("artist").textContent = ""; $("prog").style.width = 0; setIcon($("pp"), "play"); return; }
  $("track").textContent = s.track || "—"; $("artist").textContent = s.artist || "";
  setIcon($("pp"), s.state === "playing" ? "pause" : "play");
  if (!volDrag) $("vol").value = s.volume;
  if (!shufBusy) $("shuf").checked = !!s.shuffle;
  $("prog").style.width = s.duration ? Math.min(100, (s.position / s.duration) * 100) + "%" : 0;
}
async function spotify(body) {
  try {
    const quiet = !body || body.action === "volume" || body.action === "shuffle"; // volume/shuffle don't start playback
    showSpotify(body ? await spotifyCommand("/api/spotify", body, { guarded: !quiet }) : await api("/api/spotify"));
  }
  catch (e) { $("merr").textContent = e.message; }
}
$("prev").onclick = () => spotify({ action: "previous" });
$("pp").onclick = () => spotify({ action: "playpause" });
$("next").onclick = () => spotify({ action: "next" });
$("vol").oninput = () => { volDrag = true; clearTimeout(volTimer); volTimer = setTimeout(() => spotify({ action: "volume", value: +$("vol").value }).finally(() => { volDrag = false; }), 200); };
$("shuf").onchange = () => { shufBusy = true; spotify({ action: "shuffle", value: $("shuf").checked }).finally(() => { shufBusy = false; }); };
$("lists").onclick = () => window.togglePanel?.("playlists");
spotify(); setInterval(spotify, 3000);

/* ---------- playlists ---------- */
async function pl(body, errId = "pl-err") { // null on error (message shown in errId)
  try { const j = ["play", "random", "pick"].includes(body.action) ? await spotifyCommand("/api/playlists", body) : await api("/api/playlists", body); $(errId).textContent = ""; return j; }
  catch (e) { $(errId).textContent = e.message; return null; }
}
function drawPl(items) {
  const ul = $("pl-list"); ul.textContent = "";
  for (const it of items) {
    const li = el("li"), b = el("button", "pl-name", it.name);
    b.type = "button"; b.title = "Play";
    b.onclick = async () => played(await pl({ action: "play", id: it.id, shuffle: $("shuf").checked }, "merr"));
    const x = iconBtn("x", "Delete playlist: " + it.name, "mini x");
    x.onclick = async () => { const j = await pl({ action: "delete", id: it.id }); if (j) drawPl(j.items); };
    li.append(b, badge(it), x); ul.append(li);
  }
}
function badge(it) { // what the Web API knows about this playlist's tracks
  const st = it.tracks_status, t = el("span", "pl-badge");
  if (st === "ok") t.textContent = it.tracks + (it.tracks === 1 ? " song" : " songs");
  else if (st === "not_owned") { t.textContent = "not yours — playlist only"; t.title = "Spotify only shares track lists for playlists you own or collaborate on"; }
  else if (st === "pending") t.textContent = "…";
  else if (st === "error") { t.textContent = "error"; t.title = "Couldn't read this playlist's tracks"; }
  return t; // not_connected: nothing
}
function played(j) { // reason line stays until the next play/pick
  if (!j) return;
  showSpotify(j.spotify);
  $("reason").textContent = j.mode === "track" && j.track ? j.track.name + " · " + j.playlist.name : j.playlist.name; // the long "because ..." text is spoken by the octopus
}
async function busy(btn, label, body) {
  const old = btn.textContent; btn.disabled = true; btn.textContent = label;
  played(await pl(body, "merr")); btn.disabled = false; btn.textContent = old;
}
$("pl-rand").onclick = (e) => busy(e.target, "…", { action: "random" });
$("pl-pick").onclick = () => claudePick(); // octopus.js
$("pl-add").onsubmit = async (e) => {
  e.preventDefault();
  const j = await pl({ action: "add", name: $("pl-name").value.trim(), link: $("pl-link").value.trim() });
  if (j) { drawPl(j.items); e.target.reset(); }
};
api("/api/playlists").then((j) => drawPl(j.items)).catch((e) => { $("pl-err").textContent = e.message; });

/* ---------- Spotify Web API (read-only, for track lists) ---------- */
let spAuth = null, spWaitT = 0, spPlT = 0, spAsk = false; // nothing secret is kept: no tokens, no client id (it is only typed, sent, and cleared)
const spErr = (msg) => { const e = $("sp-err"); if (e) e.textContent = msg || ""; };
const relTime = (iso) => {
  if (!iso) return "never";
  const s = Math.max(0, (Date.now() - new Date(iso)) / 1000);
  return s < 60 ? "just now" : s < 3600 ? Math.floor(s / 60) + " min ago" : s < 172800 ? Math.floor(s / 3600) + " h ago" : Math.floor(s / 86400) + " d ago";
};
async function spPost(body) {
  try { spAuth = await api("/api/spotify/auth", body); spErr(""); drawAuth(); return spAuth; }
  catch (e) { spErr(e.message); return null; }
}
async function spLoad() {
  try { spAuth = await api("/api/spotify/auth"); drawAuth(); } catch (e) { $("sp-auth").textContent = ""; $("sp-auth").append(el("div", "muted", e.message)); }
}
function pollPlaylists(tries = 30) { // after a refresh the backend fills counts in the background
  clearTimeout(spPlT);
  const go = async (n) => {
    try {
      const j = await api("/api/playlists"); drawPl(j.items);
      spAuth = await api("/api/spotify/auth"); drawAuth();
      if (n > 0 && j.items.some((i) => i.tracks_status === "pending")) spPlT = setTimeout(() => go(n - 1), 2000);
    } catch {}
  };
  go(tries);
}
function waitForLogin() { // poll every 2 s for up to 3 minutes
  clearTimeout(spWaitT); const until = Date.now() + 180000;
  const tick = async () => {
    try { spAuth = await api("/api/spotify/auth"); } catch {}
    if (spAuth?.connected) { drawAuth(); pollPlaylists(); return; }
    if (Date.now() < until) spWaitT = setTimeout(tick, 2000); else { spWaitT = 0; drawAuth(); spErr("Timed out waiting for Spotify"); }
  };
  spWaitT = setTimeout(tick, 2000);
}
function drawAuth() {
  const box = $("sp-auth"), a = spAuth; box.textContent = ""; if (!a) return;
  const row = () => el("div", "sp-row"), btn = (t, cls = "pxbtn sm") => { const b = el("button", cls, t); b.type = "button"; return b; };
  box.append(el("div", "sp-h", "SPOTIFY WEB API"));
  if (!a.configured) {
    const r = row(), inp = el("input", "pxinput"), save = btn("Save");
    inp.placeholder = "Spotify Client ID"; inp.maxLength = 32; inp.spellcheck = false; inp.autocomplete = "off"; inp.setAttribute("aria-label", "Spotify Client ID");
    const doSave = async () => { const v = inp.value.trim().toLowerCase(); inp.value = ""; if (v) await spPost({ action: "set_client_id", client_id: v }); };
    save.onclick = doSave; inp.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) doSave(); };
    r.append(inp, save);
    const r2 = row(), chip = el("button", "code-chip", a.redirect_uri); chip.type = "button"; chip.title = "Click to copy"; chip.setAttribute("aria-label", "Copy redirect URI");
    chip.onclick = async () => { try { await navigator.clipboard.writeText(a.redirect_uri); chip.textContent = "Copied"; setTimeout(() => { chip.textContent = a.redirect_uri; }, 1500); } catch {} };
    r2.append(el("span", "muted small", "Redirect URI to register:"), chip);
    box.append(r, r2);
  } else if (!a.connected) {
    const r = row(), c = btn("Connect Spotify");
    c.onclick = async () => {
      c.disabled = true;
      try { const j = await api("/api/spotify/auth", { action: "login" }); window.open(j.url, "_blank"); spErr(""); drawAuth(); $("sp-auth").append(el("div", "muted small", "Waiting for Spotify…")); waitForLogin(); }
      catch (e) { spErr(e.message); c.disabled = false; }
    };
    r.append(c); box.append(r);
    if (a.last_error) box.append(el("div", "muted small", a.last_error));
    if (spWaitT) { c.disabled = true; box.append(el("div", "muted small", "Waiting for Spotify…")); }
  } else {
    box.append(el("div", "muted small", "Connected · tracks updated " + relTime(a.last_refresh)));
    const r = row();
    if (!spAsk) {
      const rf = btn("Refresh tracks", "pxbtn sm ghost"), dc = btn("Disconnect", "pxbtn sm ghost");
      rf.onclick = async () => { rf.disabled = true; if (await spPost({ action: "refresh_tracks" })) pollPlaylists(); else rf.disabled = false; };
      dc.onclick = () => { spAsk = true; drawAuth(); };
      r.append(rf, dc);
    } else {
      const yes = btn("Yes, disconnect"), no = btn("Cancel", "pxbtn sm ghost");
      yes.onclick = async () => { spAsk = false; await spPost({ action: "disconnect" }); api("/api/playlists").then((j) => drawPl(j.items)).catch(() => {}); };
      no.onclick = () => { spAsk = false; drawAuth(); };
      r.append(el("span", "small", "Disconnect Spotify?"), yes, no);
    }
    box.append(r);
  }
  box.append(el("div", "muted small", "")); box.lastChild.id = "sp-err";
}
spLoad();

/* login usually finishes in another browser: notice it by ourselves while configured but not connected */
async function spRecheck() {
  if (!spAuth || !spAuth.configured || spAuth.connected) return;
  try {
    const was = spAuth.connected; spAuth = await api("/api/spotify/auth");
    if (!was && spAuth.connected) { clearTimeout(spWaitT); spWaitT = 0; drawAuth(); pollPlaylists(); } // flipped: refresh section + song counts
    else if (spAuth.last_error !== undefined) drawAuth();
  } catch {}
}
setInterval(spRecheck, 10000);
addEventListener("focus", spRecheck);
document.addEventListener("visibilitychange", () => { if (!document.hidden) spRecheck(); });
