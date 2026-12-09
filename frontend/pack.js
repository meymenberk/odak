"use strict";
/* Cigarette pack: fixed pixel-sprite overlay (bottom-right, peeking). Click = slide up + lid frames.
   Earn / "Smoked one" animations are queued so rapid events never overlap. Count lives on the server. */
const dock = $("pack-dock"), packBtn = $("pack-btn"), stage = $("pack-stage"), packImg = $("pack-img"), tipsEl = $("pack-tips"), sprEl = $("pack-spr");
const P0 = packFrame(0), HIDE = Math.round(P0.h * 0.58), LID_LAST = PACK_STEPS.length - 1;
let pCount = 0, pShown = 0, pBusy = 0, onBreak = false, isOpen = false, want = false, frame = 0, ty = HIDE, pk = 3, packQ = Promise.resolve();
const wait = (ms) => (reduced.matches ? Promise.resolve() : new Promise((r) => setTimeout(r, ms)));
const queue = (fn) => (packQ = packQ.then(fn, fn));

function setTy(v) { ty = v; stage.style.transform = "translateY(" + v * pk + "px)"; } // v in sprite pixels -> whole screen pixels (no CSS rotation: the tilt is baked into the sprite)
function drawTips() { // filter tips standing in the open collar, 3 rows (back rows higher + darker), max 20 visible
  tipsEl.textContent = "";
  if (frame < 3) return;
  const n = Math.min(pShown, 20), t = tipSprite();
  for (let i = n - 1; i >= 0; i--) {
    const row = Math.floor(i / 7), col = i % 7, im = spriteImg(t, pk);
    const [x, y] = rotPt(P0.rot, PACK.OX + 6 + col * 2 - row * 2, PACK.OY - 3 - row * 2);
    im.className = "pix tip r" + row; im.style.left = Math.round(x) * pk + "px"; im.style.top = Math.round(y) * pk + "px";
    tipsEl.append(im);
  }
}
function setFrame(n) { frame = n; packImg.src = packFrame(n).url; drawTips(); }
function layoutPack() {
  pk = innerHeight >= 1000 ? 4 : 3; // integer scale
  packImg.width = P0.w * pk; packImg.height = P0.h * pk; stage.style.width = packImg.width + "px"; stage.style.height = packImg.height + "px";
  setTy(ty); drawTips();
  $("pack-info").style.marginBottom = Math.round(P0.h * pk * 0.22) + "px"; // label sits left of the pack, at the height of its visible part
}
function drawPack() {
  const txt = pShown + (pShown === 1 ? " cig" : " cigs");
  $("pack-count").textContent = txt; packBtn.setAttribute("aria-label", "Cigarette pack, " + txt);
  $("pack-more").hidden = pShown <= 20; $("pack-more").textContent = "+" + (pShown - 20);
  $("pack-info").hidden = !isOpen; drawTips();
  const dis = pCount <= 0 || pBusy > 0;
  $("pack-smoke").disabled = $("p-smoke").disabled = dis;
  $("pack-smoke").hidden = !(onBreak && isOpen); $("p-smoke").hidden = !onBreak;
}
function bump() { const n = $("pack-count"); n.classList.remove("bump"); void n.offsetWidth; n.classList.add("bump"); }
function packSet(c) { pCount = pShown = c; drawPack(); }
function packBreak(on) { if (on !== onBreak) { onBreak = on; drawPack(); } } // "Smoked one" only during breaks

/* ---------- stepped motion ---------- */
async function slide(to) { // ~6 steps, whole sprite pixels
  const from = ty, n = reduced.matches ? 1 : 6;
  for (let i = 1; i <= n; i++) { setTy(Math.round(from + ((to - from) * i) / n)); await wait(55); }
}
async function lid(to) { // 5-frame sprite sequence, ~70 ms per frame
  const dir = to > frame ? 1 : -1;
  while (frame !== to) { setFrame(frame + dir); await wait(70); }
}
async function openSeq() { if (isOpen) return; await slide(0); await lid(LID_LAST); isOpen = true; drawPack(); }
async function closeSeq() { if (!isOpen) return; isOpen = false; drawPack(); await lid(0); await slide(HIDE); }
const setWant = (w) => { want = w; packBtn.setAttribute("aria-expanded", String(w)); queue(() => (want ? openSeq() : closeSeq())); };

/* a cigarette (flipped: filter up) dropping into / lifting out of the open pack */
const DROP_Y = [-24, -18, -12, -6, 0, 6, 11, 15]; // top of the cigarette in unrotated sprite px
function placeSpr(y, dx = 0, dy = 0) {
  const s = cigSprite(), [cx, cy] = rotPt(P0.rot, PACK.OX + 11, y + 14), rim = rotPt(P0.rot, PACK.OX + 11, PACK.OY + 3)[1];
  const left = Math.round(cx - s.w / 2 + dx), top = Math.round(cy - s.h / 2 + dy), hide = Math.max(0, Math.min(s.h, top + s.h - rim));
  sprEl.style.left = left * pk + "px"; sprEl.style.top = top * pk + "px";
  sprEl.style.clipPath = "inset(0 0 " + hide * pk + "px 0)"; // the part below the pack's front rim is hidden while it goes in / comes out
}
function showSpr() { const s = cigSprite(); sprEl.src = s.url; sprEl.width = s.w * pk; sprEl.height = s.h * pk; sprEl.style.opacity = 1; sprEl.hidden = false; }
async function dropCig() { showSpr(); for (const y of DROP_Y) { placeSpr(y); await wait(60); } sprEl.hidden = true; }
async function liftCig() {
  showSpr();
  for (const y of [...DROP_Y].reverse()) { placeSpr(y); await wait(60); }
  for (let i = 1; i <= 4; i++) { placeSpr(DROP_Y[0], -i * 3, -i * 5); sprEl.style.opacity = 1 - i * 0.25; await wait(80); } // flies off up-left, fading in steps
  sprEl.hidden = true;
}

function packEarn(n, count) { // n cigarettes earned, server says the new total
  pCount = count;
  if (reduced.matches) { pShown = count; drawPack(); return; }
  pBusy++; drawPack();
  queue(async () => {
    const was = isOpen; if (!was) await openSeq();
    for (let i = 0; i < n; i++) { await dropCig(); pShown++; drawPack(); bump(); await wait(140); }
    pShown = count; drawPack();
    if (!was && !want) await closeSeq();
    pBusy--; drawPack();
  });
}
async function smokeOne() {
  if (pBusy || pCount <= 0) return;
  pBusy++; drawPack();
  try {
    const j = await api("/api/cigarettes", { action: "smoke" });
    $("pack-err").textContent = ""; pCount = j.count;
    if (reduced.matches) { pShown = pCount; pBusy--; drawPack(); return; }
    queue(async () => {
      const was = isOpen; if (!was) await openSeq();
      await liftCig(); pShown = pCount; drawPack(); bump(); await wait(140);
      if (!was && !want) await closeSeq();
      pBusy--; drawPack();
    });
  } catch (e) { $("pack-err").textContent = e.message; pBusy--; drawPack(); }
}

packBtn.onclick = () => setWant(!want);
document.addEventListener("click", (e) => { if (want && !dock.contains(e.target) && !e.target.closest("#p-smoke")) setWant(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && want) setWant(false); });
$("pack-smoke").onclick = $("p-smoke").onclick = smokeOne;
addEventListener("resize", layoutPack);
setFrame(0); layoutPack(); drawPack();
api("/api/cigarettes").then((j) => packSet(j.count)).catch((e) => { $("pack-err").textContent = e.message; });
