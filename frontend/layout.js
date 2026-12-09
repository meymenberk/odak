"use strict";
/* GridStack panels: fixed 24-row grid that always fills the window, edit mode, panel menu, persistence. */
const ROWS = 24, KEY = "odak-layout-v1", TOP = 40; // TOP = slim strip for Edit / fullscreen / toolbar
const DEF = { // 12 columns x 24 rows
  clock: { x: 0, y: 0, w: 3, h: 10 }, pomodoro: { x: 0, y: 10, w: 3, h: 14 },
  chat: { x: 3, y: 0, w: 6, h: 24 }, music: { x: 9, y: 0, w: 3, h: 14 }, tasks: { x: 9, y: 14, w: 3, h: 10 },
  playlists: { w: 3, h: 13 }, stopwatch: { w: 3, h: 8 },
};
const NAMES = { clock: "Time & Date", pomodoro: "Pomodoro", chat: "AI", music: "Music", tasks: "Tasks", playlists: "Playlists", stopwatch: "Stopwatch" };
const ON = ["clock", "pomodoro", "chat", "music", "tasks"];
const items = {}; // id -> .grid-stack-item (kept alive in #stash while hidden so other scripts keep working)
document.querySelectorAll("#stash .grid-stack-item").forEach((e) => { items[e.getAttribute("gs-id")] = e; });
const stash = $("stash");
let editing = false, hidden = new Set(Object.keys(DEF));
const changed = () => document.dispatchEvent(new Event("odak-layout")); // claudeview.js re-measures

const cell = () => Math.max(8, Math.floor((innerHeight - TOP - 4) / ROWS)); // rows always fill the window height
const grid = GridStack.init({
  column: 12, maxRow: ROWS, cellHeight: cell(), margin: 6, float: false, disableOneColumnMode: true, disableDrag: true, disableResize: true,
  draggable: { handle: ".gs-handle" }, resizable: { handles: "n,ne,e,se,s,sw,w,nw" },
}, "#grid");
grid.on("change dragstop resizestop", changed);

let noteT = 0;
function note(msg) { $("strip-note").textContent = msg; clearTimeout(noteT); noteT = setTimeout(() => { $("strip-note").textContent = ""; }, 2500); }
function setAttrs(e, r) {
  for (const k of ["x", "y", "w", "h"]) { if (r[k] == null) e.removeAttribute("gs-" + k); else e.setAttribute("gs-" + k, r[k]); }
  e.setAttribute("gs-min-w", "2"); e.setAttribute("gs-min-h", "3");
  if (r.x == null) e.setAttribute("gs-auto-position", "true"); else e.removeAttribute("gs-auto-position");
}
function show(id, r) { // no r = first free spot; returns false when nothing fits (never placed off-screen)
  if (!r) {
    r = { w: DEF[id].w, h: DEF[id].h };
    if (!grid.willItFit({ w: r.w, h: r.h, autoPosition: true })) { note("No room"); return false; }
  }
  hidden.delete(id); setAttrs(items[id], r); $("grid").append(items[id]); grid.makeWidget(items[id]); changed(); return true;
}
function hide(id) { grid.removeWidget(items[id], true); stash.append(items[id]); hidden.add(id); changed(); }
function reveal(id) { // short terracotta pulse on a newly added panel
  const c = items[id].querySelector(".card"); c.classList.add("flash"); setTimeout(() => c.classList.remove("flash"), 1300);
}
function apply(layout) {
  grid.batchUpdate(); grid.removeAll(true, false);
  hidden = new Set(Object.keys(DEF));
  for (const r of layout) show(r.id, r);
  grid.batchUpdate(false);
  for (const id of hidden) stash.append(items[id]);
  changed();
}
const defaults = () => ON.map((id) => ({ id, ...DEF[id] }));

function loadSaved() { // null if missing or invalid; unknown ids (removed panels such as "xp" or "pack") are ignored
  try {
    const s = JSON.parse(store.get(KEY));
    if (!s || !Array.isArray(s.layout) || !Array.isArray(s.hidden)) return null;
    const seen = new Set(), out = [];
    for (const r0 of s.layout) {
      if (!r0) return null;
      const r = r0;
      if (!DEF[r.id] || seen.has(r.id)) continue;
      if (![r.x, r.y, r.w, r.h].every(Number.isInteger) || r.x < 0 || r.y < 0 || r.w < 1 || r.h < 1 || r.x + r.w > 12 || r.y + r.h > ROWS) return null;
      seen.add(r.id); out.push({ id: r.id, x: r.x, y: r.y, w: r.w, h: r.h });
    }
    return out.length ? out : null;
  } catch { return null; }
}
function persist() {
  store.set(KEY, JSON.stringify({ layout: grid.save(false).map(({ id, x, y, w, h }) => ({ id, x, y, w, h })), hidden: [...hidden] }));
}

/* ---------- edit mode + panel menu ---------- */
function setEditing(on) {
  editing = on; document.body.classList.toggle("editing", on);
  $("toolbar").hidden = !on; $("edit-btn").hidden = on; closeMenu();
  grid.enableMove(on); grid.enableResize(on); changed();
}
function closeMenu() { $("panel-menu").hidden = true; $("tb-panels").setAttribute("aria-expanded", "false"); setOverlay("menu", false); }
function drawMenu() {
  const m = $("panel-menu"); m.textContent = "";
  for (const id of Object.keys(DEF)) {
    const lab = el("label", "mrow"), cb = el("input", "switch");
    cb.type = "checkbox"; cb.checked = !hidden.has(id); cb.setAttribute("aria-label", NAMES[id]);
    cb.onchange = () => { if (!cb.checked) hide(id); else if (show(id)) reveal(id); else cb.checked = false; };
    lab.append(el("span", "", NAMES[id]), cb); m.append(lab);
  }
  const lab = el("label", "mrow sep"), cb = el("input", "switch");
  cb.type = "checkbox"; cb.checked = chatMode() === "custom"; cb.disabled = !window.odak; // plain browser: built-in chat only
  cb.setAttribute("aria-label", "Built-in chat (legacy)");
  cb.onchange = () => { store.set("odak-chat-mode", cb.checked ? "custom" : "claude"); applyChatMode(); changed(); };
  lab.append(el("span", "", "Built-in chat (legacy)"), cb); m.append(lab);
}
$("edit-btn").onclick = () => setEditing(true);
$("tb-save").onclick = () => { persist(); setEditing(false); };
$("tb-reset").onclick = () => { apply(defaults()); drawMenu(); };
$("tb-panels").onclick = () => {
  const m = $("panel-menu"); if (!m.hidden) return closeMenu();
  drawMenu(); m.hidden = false; $("tb-panels").setAttribute("aria-expanded", "true"); setOverlay("menu", true);
};
document.addEventListener("click", (e) => { if (!$("panel-menu").hidden && !e.target.closest("#panel-menu, #tb-panels")) closeMenu(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("panel-menu").hidden) closeMenu(); });
document.querySelectorAll("[data-hide]").forEach((b) => { b.onclick = () => { hide(b.dataset.hide); if (!$("panel-menu").hidden) drawMenu(); }; });
window.togglePanel = (id) => { if (hidden.has(id)) { if (show(id)) reveal(id); } else hide(id); if (!editing) persist(); };

/* ---------- window + fullscreen ---------- */
addEventListener("resize", () => { grid.cellHeight(cell()); changed(); setTimeout(changed, 400); }); // also fires on fullscreen changes
const fsIcon = (on) => { setIcon($("fs-btn"), on ? "exitfs" : "fullscreen"); $("fs-btn").setAttribute("aria-label", on ? "Exit full screen" : "Full screen"); };
$("fs-btn").onclick = () => {
  if (window.odak) odak.toggleFullscreen();
  else if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.();
};
document.addEventListener("fullscreenchange", () => { fsIcon(!!document.fullscreenElement); changed(); });
window.odak?.onFullscreenChange?.((on) => { fsIcon(!!on); changed(); });

apply(loadSaved() || defaults());
