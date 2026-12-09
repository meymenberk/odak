"use strict";
/* The shelf octopus (art in octoart.js). State -> targets; accessories and the turn tween one step per frame (so states never swap
   instantly); small ambient motions fire on independent random timers. ONE rAF loop at ~8 fps, idle while the page is hidden.
   Dev hook: ?octo=<focus|break|idle>[,music][,jacket] forces the state without timers. Claude's pick (claudePick) drives it via `ocPk`. */
const ocCv = el("canvas", "pix octo-cv"), ocCtx = ocCv.getContext("2d"), ocBubble = el("div", "octo-bubble"), ocText = el("span"), ocLive = el("div", "vh");
ocCv.width = OC.W; ocCv.height = OC.H; ocCv.setAttribute("role", "img"); ocCv.setAttribute("aria-label", "Pixel octopus on its shelf");
ocLive.setAttribute("aria-live", "polite"); ocBubble.hidden = true; ocBubble.append(ocText); document.body.append(ocLive);
const ocScale = (k) => { ocCv.style.width = OC.W * k + "px"; ocCv.style.height = OC.H * k + "px"; }; // integer k, called by mountShelves

const ocForce = (new URLSearchParams(location.search).get("octo") || "").split(",").filter(Boolean);
function ocWant() { // pomodoro running = focus / break; block session + its break = jacket; Spotify playing = headphones (music.js sets octoMusic)
  if (ocForce.length) return { st: ["focus", "break"].find((s) => ocForce.includes(s)) || "idle", music: ocForce.includes("music"), jacket: ocForce.includes("jacket") };
  const ph = plan?.phase, run = !!pEnd;
  return { st: run && ph === "focus" ? "focus" : run && ph === "break" ? "break" : "idle", music: !!window.octoMusic, jacket: !!plan?.block && (ph === "focus" || ph === "break") };
}

const tw = { bk: 4, ph: 5, jk: 0, hp: 4, s: 0, ex: 0, sit: 0 }; // tweened layer values (see drawOcto)
const toward = (v, t) => (v < t ? v + 1 : v > t ? v - 1 : v);
const rnd = (a, b) => a + Math.random() * (b - a);
/* ambient events: [name, allowed(state), min gap ms, max gap ms, frames, solo]; each has its own random timer */
const EVS = [
  ["blink", () => true, 2500, 6500, 3], ["tap", (s) => s === "focus", 3000, 8000, 8], ["page", (s) => s === "focus", 9000, 22000, 5],
  ["sip", (s) => s === "focus", 12000, 28000, 16, 1], ["look", (s) => s === "idle", 1800, 4500, 6], ["wave", (s) => s === "idle", 10000, 25000, 12, 1],
  ["laugh", (s) => s === "break", 7000, 18000, 9, 1], ["yawn", (s) => s === "break", 12000, 30000, 10, 1],
];
const ev = {};
let ocTick = 0, ocPk = null, side = 0, ocSig = ""; // ocPk: Claude's pick mode (think|talk|still|wave|shrug)
const solo = () => EVS.some(([n, , , , , s]) => s && ev[n]?.n > 0);

function ocStep(now) {
  const w = ocWant(), calm = reduced.matches, tg = { bk: w.st === "focus" && !ocPk ? 0 : 4, ph: w.st === "break" && !ocPk ? 0 : 5, jk: w.jacket ? 4 : 0, hp: w.music ? 0 : 4 };
  for (const k in tg) tw[k] = calm ? tg[k] : toward(tw[k], tg[k]);
  tw.sit = w.st === "idle" || ocPk ? 0 : 1; // sits (legs folded) while reading or on the phone
  const tex = ocPk === "think" ? 1 : 0; // turn: eyes glance away first, then the body narrows (and back)
  tw.ex = calm ? tex : toward(tw.ex, tex); tw.s = calm ? tex : tw.ex === tex ? toward(tw.s, tex) : tw.s;
  for (const [name, ok, a, b, len, sl] of EVS) {
    const e = (ev[name] ||= { at: now + rnd(a, b), n: 0, dir: 1 });
    if (calm || !ok(w.st) || (ocPk && name !== "blink")) { e.n = 0; continue; }
    if (e.n > 0) e.n--;
    else if (now >= e.at && !(sl && solo())) { e.n = len; e.dir = Math.random() < 0.5 ? -1 : 1; e.at = now + rnd(a, b); if (name === "page") side = side ? 0 : 2; }
  }
}
function ocBuild() {
  const w = ocWant(), calm = reduced.matches, n = (k) => ev[k]?.n | 0;
  const f = { sit: tw.sit, bk: tw.bk, ph: tw.ph, jk: tw.jk, hp: tw.hp, s: tw.s, ex: tw.ex, curl: [0, 0, 0, 0], steam: calm ? 0 : (ocTick >> 2) % 3, dots: -1, eye: tw.bk < 2 || tw.ph < 2 ? 1 : 0 };
  f.dy = calm ? 0 : w.music ? (ocTick >> 1) & 1 : ((ocTick / 6) | 0) & 1; // head bob to the music (~120 bpm), else a slow breathing bob
  f.page = n("page") >= 4 ? 1 : side;
  if (tw.hp > 0 && tw.hp < 4) f.aL = f.aR = 2; // both hands up while the headphones go on / off
  if (tw.ph < 2) { f.scr = ocTick >> 2; f.glow = 1 + ((ocTick >> 1) & 1); } // scrolling thumb, screen glow flickering on the face
  if (n("blink")) f.eye = n("blink") === 2 ? 2 : 1;
  if (n("look")) f.ex = (n("look") > 1 ? ev.look.dir : 0) + tw.ex;
  if (n("tap")) f.curl[ev.tap.dir < 0 ? 0 : 3] = n("tap") % 2 ? ev.tap.dir : 0;
  if (n("sip")) { // reach for the mug, lift it, sip, put it back
    const p = 16 - n("sip"), up = p >= 5 && p <= 10 ? 2 : p === 4 || p === 11 ? 1 : 0;
    f.ext = p < 3 ? [1, 2, 4][p] : p < 13 ? 4 : p < 15 ? 2 : 1; f.mug = f.aR = up; if (up === 2) f.eye = 1;
  }
  if (n("wave")) f.aR = n("wave") & 1 ? 2 : 1;
  if (n("laugh")) { f.mouth = n("laugh") & 1 ? 3 : 2; f.eye = 1; f.dy = n("laugh") & 1; f.ha = 1 + (n("laugh") & 1); }
  if (n("yawn")) { f.eye = 2; f.mouth = n("yawn") >= 3 && n("yawn") <= 8 ? 2 : 1; f.aL = n("yawn") >= 4 && n("yawn") <= 8 ? 1 : 0; }
  if (ocPk === "think") { f.eye = 3; f.dots = calm ? 3 : (ocTick >> 1) & 3; f.curl[(ocTick >> 1) & 1 ? 1 : 2] = (ocTick >> 1) & 1 ? 1 : -1; }
  if (ocPk === "talk") f.mouth = 1 + (ocTick & 1);
  if (ocPk === "wave") f.aR = ocTick & 1 ? 2 : 1;
  if (ocPk === "shrug") { f.aL = f.aR = 1 + ((ocTick >> 1) & 1); f.q = 1; }
  if (ocPk) f.eye = f.eye === 1 ? 0 : f.eye; // looking up from the page
  return f;
}
let last = 0;
function ocLoop(t) {
  requestAnimationFrame(ocLoop);
  if (document.hidden || t - last < 120) return;
  last = t; ocTick++; ocStep(Date.now());
  const f = ocBuild(), s = JSON.stringify(f);
  if (s !== ocSig) { ocSig = s; drawOcto(ocCtx, f); }
}
requestAnimationFrame(ocLoop);

/* ---------- Claude's pick: the shelf octopus turns, thinks, and speaks in a bubble beside it ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // real time, even under reduced motion
let ocSkip = null, ocBusy = false, ocEarly = false;
const ocHold = (ms) => new Promise((res) => { const t = setTimeout(res, ms); ocSkip = () => { clearTimeout(t); res(); }; });
async function ocSay(text, mode = "talk") { // typewriter (~30 ms/char) while the octopus talks
  ocBubble.hidden = false; ocBubble.style.opacity = 1; ocLive.textContent = text; ocPk = mode;
  if (reduced.matches) ocText.textContent = text; else {
    ocText.textContent = "";
    for (let i = 1; i <= text.length && !ocEarly; i++) { ocText.textContent = text.slice(0, i); await sleep(30); }
    ocText.textContent = text;
  }
  ocPk = "still";
}
async function ocLeave() {
  ocSkip = null;
  if (!reduced.matches && !ocBubble.hidden) {
    for (const o of [0.75, 0.5, 0.25, 0]) { ocBubble.style.opacity = o; await sleep(60); } // stepped fade
    ocPk = "wave"; await sleep(750);
  }
  ocPk = null; ocBubble.hidden = true; ocLive.textContent = "";
}
ocCv.onclick = ocBubble.onclick = () => ocSkip?.();
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && ocBusy) { ocEarly = true; ocSkip?.(); } });

async function claudePick() {
  if (ocBusy) return; // only one pick at a time
  ocBusy = true; ocEarly = false; $("pl-pick").disabled = true; ocBubble.hidden = true; ocPk = "think";
  try {
    let j = null, err = null;
    try { [j] = await Promise.all([spotifyCommand("/api/playlists", { action: "pick", mode: pomoMode(), shuffle: $("shuf").checked }), sleep(reduced.matches ? 0 : 600)]); } catch (e) { err = e; }
    if (j) {
      played(j);
      const why = String(j.reason || "it fits the moment").replace(/[.\s]+$/, "");
      await ocSay(j.mode === "track" && j.track ? "I picked " + j.track.name + " by " + j.track.artist + " from " + j.playlist.name + " because " + why + "." : "I picked " + j.playlist.name + " for you because " + why + ".");
    } else {
      await ocSay("Couldn't decide, playing something random", "shrug");
      try { j = await spotifyCommand("/api/playlists", { action: "random" }); played(j); }
      catch (e2) { await ocSay(e2.message, "shrug"); }
    }
    if (!ocEarly) await ocHold(6000);
  } finally { await ocLeave(); ocBusy = false; $("pl-pick").disabled = false; }
}
