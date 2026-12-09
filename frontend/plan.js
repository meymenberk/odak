"use strict";
/* Session plan: sessions (optionally merged into a smoke-mode block), pomodoro timer, themes, summary. */
const pSeg = sevenSeg($("p-time"));
const LIMS = { n: [1, 12], len: [1, 180], brk: [1, 60] };
let plan = null; // { n, len, brk, items:[{st:"todo"|"done"|"ab", b:0|1|2}], cur, block, phase:"ready"|"focus"|"break"|"summary", focusMin, doneCnt, earned }
let pEnd = 0, left = 0; // pEnd != 0 means the timer is running
let fid = null, fidP = null; // server focus session: id, and the start request promise
let actx = null, dotsSig = "";
const say = (m) => { $("p-err").textContent = m || ""; };
const focusSec = () => plan.len * (plan.block ? 2 : 1) * 60; // block = 2x session length
const breakSec = () => plan.brk * (plan.block ? 2 : 1) * 60;
const remaining = () => (pEnd ? Math.max(0, Math.ceil((pEnd - Date.now()) / 1000)) : left);

/* lit cigarette (flickering ember + pixel smoke) shown during a block break */
(() => {
  const s = litSheet(), k = 3, d = $("cig");
  d.style.cssText = "width:" + (s.w / 3) * k + "px;height:" + s.h * k + "px;background-image:url(" + s.url + ");background-size:" + s.w * k + "px " + s.h * k + "px;--sw:" + s.w * k + "px";
})();

function chime() {
  try {
    const t = actx.currentTime;
    [659.25, 880].forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain(), s = t + i * 0.25;
      o.type = "sine"; o.frequency.value = f; o.connect(g); g.connect(actx.destination);
      g.gain.setValueAtTime(0, s); g.gain.linearRampToValueAtTime(0.08, s + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, s + 0.82);
      o.start(s); o.stop(s + 0.9);
    });
  } catch {}
}
const wakeAudio = () => { try { actx = actx || new AudioContext(); actx.resume(); } catch {} }; // needs a user gesture
// what the playlists "Claude's pick" button should tell the backend
const pomoMode = () => (!plan || !pEnd ? "idle" : plan.phase === "focus" ? (plan.block ? "long" : "normal") : plan.block ? "long_break" : "break");

/* ---------- setup modal ---------- */
const lastPlan = (() => { try { return JSON.parse(store.get("odak-plan")); } catch { return null; } })();
const clampV = (k, v) => Math.min(LIMS[k][1], Math.max(LIMS[k][0], Number.isFinite(v) ? v : LIMS[k][0]));
const PLAN_DEF = { n: 4, len: 40, brk: 10 };
const lastVal = (k) => (Number.isInteger(lastPlan?.[k]) ? clampV(k, lastPlan[k]) : PLAN_DEF[k]);
function openSetup() {
  for (const k of ["n", "len", "brk"]) $("su-" + k).value = lastVal(k);
  $("setup").hidden = false; setOverlay("setup", true); $("su-n").focus();
}
function closeSetup() { $("setup").hidden = true; setOverlay("setup", false); }
document.querySelectorAll("[data-su]").forEach((b) => {
  b.onclick = () => { const i = $("su-" + b.dataset.su); i.value = clampV(b.dataset.su, (parseInt(i.value, 10) || 0) + +b.dataset.d); };
});
for (const k of ["n", "len", "brk"]) $("su-" + k).onchange = () => { $("su-" + k).value = clampV(k, parseInt($("su-" + k).value, 10)); };
$("su-go").onclick = () => {
  const v = {}; for (const k of ["n", "len", "brk"]) v[k] = clampV(k, parseInt($("su-" + k).value, 10));
  store.set("odak-plan", JSON.stringify(v)); closeSetup(); startPlan(v);
};
$("su-later").onclick = closeSetup;
$("setup").addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeSetup();
  else if (e.key === "Enter" && !e.isComposing && e.target.tagName === "INPUT") $("su-go").click();
});
$("p-new").onclick = $("s-new").onclick = openSetup;

/* ---------- plan flow ---------- */
function startPlan(v) {
  cancelFocus(); pEnd = 0; say("");
  plan = { ...v, items: Array.from({ length: v.n }, () => ({ st: "todo", b: 0 })), cur: 0, block: false, phase: "ready", focusMin: 0, doneCnt: 0, earned: 0 };
  left = focusSec(); showPlan();
}
function cancelFocus() { // nothing earned; also covers a start request still in flight
  const p = fidP; fid = null; fidP = null;
  p?.then((id) => id && api("/api/focus", { action: "cancel", id }).catch(() => {}));
}
function next() { // leave the current session/block (after its break, or abandoned) -> next session READY or summary
  const p = plan; p.cur += p.block ? 2 : 1; p.block = false; pEnd = 0; left = p.len * 60;
  p.phase = p.cur >= p.n ? "summary" : "ready";
}
function startFocus() {
  plan.phase = "focus"; pEnd = Date.now() + left * 1000;
  fidP = api("/api/focus", { action: "start", kind: plan.block ? "block" : "etut", minutes: focusSec() / 60 }).then((j) => (fid = j.id))
    .catch((e) => { say(e.message + " (no cigs will be earned)"); return null; });
}
async function finishFocus(p) { // the server verifies the full length, then pays out
  const pr = fidP; fid = null; fidP = null;
  const id = await pr; if (!id) return;
  try { const j = await api("/api/focus", { action: "complete", id }); p.earned += j.earned; packEarn(j.earned, j.count); say(""); }
  catch (e) { say(e.message); }
}
function focusDone() { // natural end
  const p = plan, k = p.block ? 2 : 1;
  for (let i = 0; i < k; i++) p.items[p.cur + i].st = "done";
  p.focusMin += focusSec() / 60; p.doneCnt += k;
  finishFocus(p);
  if (!p.block && p.cur + 1 >= p.n) next(); // last normal session: no break, summary
  else { p.phase = "break"; left = breakSec(); pEnd = Date.now() + left * 1000; } // a block always gets its break
}
function setBlock(on) {
  const p = plan; p.block = on; p.items[p.cur].b = on ? 1 : 0; p.items[p.cur + 1].b = on ? 2 : 0; left = focusSec(); showPlan();
}

$("p-go").onclick = () => {
  if (!plan) return openSetup();
  wakeAudio();
  if (pEnd) { left = remaining(); pEnd = 0; } // pause: the server counts wall time
  else if (plan.phase === "ready") startFocus();
  else pEnd = Date.now() + left * 1000;
  showPlan();
};
$("p-reset").onclick = () => {
  if (!plan) return;
  if (plan.phase === "focus") { cancelFocus(); plan.phase = "ready"; left = focusSec(); }
  else if (plan.phase === "break") left = breakSec();
  pEnd = 0; say(""); showPlan();
};
$("p-skip").onclick = () => {
  if (!plan) return;
  if (plan.phase === "focus") { // leaving early: abandon, nothing earned, no break
    cancelFocus(); for (let i = 0; i < (plan.block ? 2 : 1); i++) plan.items[plan.cur + i].st = "ab";
    next();
  } else if (plan.phase === "break") next();
  say(""); showPlan();
};
$("p-sig").onchange = () => {
  if (plan && plan.phase === "ready" && (plan.n - plan.cur >= 2 || plan.block)) setBlock($("p-sig").checked);
  else showPlan();
};
addEventListener("pagehide", () => { // leaving during focus cancels it
  if (fid) fetch("/api/focus", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel", id: fid }) }).catch(() => {});
});

setInterval(() => {
  if (plan && pEnd && Date.now() >= pEnd) { chime(); if (plan.phase === "focus") focusDone(); else next(); }
  showPlan();
}, 250);

/* ---------- rendering ---------- */
const fmtDur = (m) => (m >= 60 ? Math.floor(m / 60) + " h " + (m % 60) + " min" : m + " min");
function drawDots() {
  const sig = JSON.stringify(plan ? [plan.items, plan.cur, plan.block, plan.phase] : 0);
  if (sig === dotsSig) return; dotsSig = sig;
  const box = $("p-dots"); box.textContent = "";
  if (!plan) return;
  const cur = new Set(plan.phase === "summary" ? [] : plan.block ? [plan.cur, plan.cur + 1] : [plan.cur]);
  const dot = (i) => el("span", "dot " + (cur.has(i) ? "cur" : plan.items[i].st));
  for (let i = 0; i < plan.n; i++) {
    if (plan.items[i].b === 1 && plan.items[i + 1]) { const g = el("span", "dgrp"); g.append(dot(i), dot(i + 1)); box.append(g); i++; } // block = joined pill
    else box.append(dot(i));
  }
  box.setAttribute("aria-label", plan.doneCnt + "/" + plan.n + " sessions completed");
}
function showPlan() {
  const p = plan, ph = p?.phase, sum = ph === "summary", brk = ph === "break", foc = ph === "focus", smoke = !!p && p.block && brk;
  $("p-main").hidden = sum; $("p-summary").hidden = !sum;
  document.body.classList.toggle("block", !!p && p.block && foc); // dark theme while the block focus runs
  document.body.classList.toggle("smoke", smoke); // + pixel smoke and the cigarette during its break
  packBreak(brk);
  if (sum) {
    $("s-focus").textContent = fmtDur(p.focusMin); $("s-done").textContent = p.doneCnt + "/" + p.n + " sessions"; $("s-cig").textContent = p.earned;
    drawDots(); return;
  }
  pSeg(mmss(p ? remaining() : 0), pEnd ? blink() : true);
  $("p-plan").textContent = !p ? "No session" : p.block ? "Sessions " + (p.cur + 1) + "–" + (p.cur + 2) + "/" + p.n + " · Smoke" : "Session " + (p.cur + 1) + "/" + p.n;
  $("p-phase").textContent = !p ? "" : brk ? (p.block ? "Smoke break" : "Break") : foc ? "Focus" : "Ready";
  $("cig").hidden = !smoke; $("p-body").classList.toggle("cigon", smoke);
  setIcon($("p-go"), pEnd ? "pause" : "play"); $("p-go").setAttribute("aria-label", !p ? "New session" : pEnd ? "Pause" : "Start");
  $("p-reset").disabled = !p; $("p-skip").disabled = !p || ph === "ready";
  const few = !!p && !p.block && p.n - p.cur < 2, canSig = !!p && ph === "ready" && !few;
  $("p-sig").checked = !!p && p.block; $("p-sig").disabled = !canSig;
  const hint = !p ? "" : few && ph === "ready" ? "Needs at least 2 sessions left" : ph !== "ready" ? "Smoke mode can be set while a session is ready" : "";
  $("sig-hint").textContent = hint; $("p-sig-l").title = hint;
  drawDots();
}
if (!new URLSearchParams(location.search).has("octo")) openSetup(); // the screenshot hook must not be covered by the modal
showPlan();
