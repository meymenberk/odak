"use strict";
/* The shelf octopus, layered. MASTER DRAWING = design/character.png: a 16x12 pixel grid, flat #d97757, no outline:
   body 12x8 (cols 2-13, rows 0-7), two 1x2 white eye slits (cols 4 and 11, rows 2-3), 2x2 arm stubs (cols 0-1 / 14-15, rows 4-5),
   four 1x2 legs (cols 3, 5, 10, 12, rows 8-9). drawOcto() paints the base body first, then accessory layers (book, phone, jacket,
   headphones), the mug and the effects, in any combination, onto ONE small canvas that CSS scales by an integer. */
const OC = { W: 32, H: 15, X: 2, Y: 5, MX: 20 }; // canvas px; (X,Y) = octopus origin; MX = mug column; ground row = Y + 10
const OCP = {
  O: "#d97757", W: "#ffffff", k: "#3b2820", g: "#e8a184", // body, eye white, mouth, face glow
  J: "#3a3542", j: "#6a6475", z: "#c9c5d0", // jacket, lapel, zipper
  H: "#3d3d46", h: "#7a7a88", // headphones
  n: "#2c3a55", d: "#1b2438", p: "#f3e3cc", m: "#b9a78c", // book: cover, spine, page, text
  B: "#1a1a1f", s: "#8fd0ff", t: "#5aa0d8", u: "#d8f0ff", // phone: body, screen shades
  K: "#1a0f0b", w: "#f3e3cc", b: "#8a5a3c", q: "#b8bec6", // mug: outline, rim, coffee; q = steam
};
const OC_BOOK = [
  ["nnnnnnnnnn", "npmmpdpmmn", "npmpmdmppn", "nnnnnnnnnn"],
  ["nnnnnndWWn", "npmmpdWWWn", "npmpmdWWnn", "nnnnnnnnnn"], // page turning
  ["nnnnnnnnnn", "npmpmdpmmn", "nppmpdmmpn", "nnnnnnnnnn"],
];
const OC_PHONE = [["BBBB", "BsuB", "BtsB", "BBBB"], ["BBBB", "BtsB", "BsuB", "BBBB"]];
const OC_HP = ["...HHHHHHHHHH...", "..H..........H..", ".hH..........Hh.", ".hH..........Hh.", ".hH..........Hh."]; // from row -1: band + two ear cups
const OC_MUG = ["KKKKKKKKKK..", "KwwwwwwwwKKK", "KwwbbwwwwKwK", "KwwbbwwwwKwK", "KwwwwwwwwKwK", "KwwwwwwwwKKK", "KwwwwwwwwK..", ".KwwwwwwK...", "..KKKKKK...."];
const OC_STEAM = [
  ["..q..q......", "...q..q.....", "..q..q......", ".q..q......."],
  ["...q..q.....", "..q..q......", "...q..q.....", "....q..q...."],
  [".q..q.......", "..q..q......", ".q..q.......", "..q..q......"],
];

/* f: dy 0|1 body bob, sit 0|1, s 0|1 turned, eye 0 open|1 low|2 shut|3 up, ex -1..1 gaze, legs/curl: per-leg curl px, aL/aR arm raise, ext right-arm reach,
   mouth 0-3, glow 0|1|2, jk 0-4 jacket rows, bk book lift (4 = hidden), page 0-2, ph phone lift (5 = hidden), scr, hp headphone lift (4 = off),
   mug lift, steam 0-2, dots 0-3 (-1 none), q "?", ha laugh marks */
function drawOcto(c, f) {
  const { X, Y } = OC, sit = f.sit | 0, dy = (f.dy | 0) + sit, s = f.s | 0, by = Y + dy, G = Y + 10; // sitting = body 1px lower, legs folded flat under it
  const R = (col, x, y, w = 1, h = 1) => { c.fillStyle = OCP[col]; c.fillRect(x, y, w, h); };
  const put = (rows, x, y, maxY = 99) => rows.forEach((r, j) => [...r].forEach((ch, i) => { if (ch !== "." && y + j < maxY) R(ch, x + i, y + j); }));
  c.clearRect(0, 0, OC.W, OC.H);
  const my = G - 9 - (f.mug | 0); put(OC_STEAM[f.steam | 0], OC.MX, my - 4); put(OC_MUG, OC.MX, my);
  [3, 5, 10, 12].forEach((lx, i) => {
    if (sit) { R("O", X + lx - (i % 2 ? 0 : 1) + (f.curl?.[i] | 0), G - 1, 2, 1); return; } // folded leg: 2 wide, 1 tall
    const h = 2 - dy, cu = f.curl?.[i] | 0; if (h > 1) R("O", X + lx, G - h, 1, h - 1); R("O", X + lx + cu, G - 1); }); // legs stay on the ground
  R("O", X + 2 + s, by, 12 - 2 * s, 8); // body
  if (f.glow) for (let y = 1; y < 5; y++) for (let x = 4; x <= 11; x++) if ((x + y + f.glow) % 2 === 0) R("g", X + x, by + y);
  const ex = f.ex | 0, eye = f.eye | 0;
  for (const cx of [4, 11]) { const x = X + cx + ex; if (eye === 0) R("W", x, by + 2, 1, 2); else if (eye === 1) R("W", x, by + 3); else if (eye === 3) R("W", x, by + 2); }
  const jk = f.jk | 0;
  for (let r = 0; r < jk; r++) R("J", X + 2 + s, by + 4 + r, 12 - 2 * s, 1); // jacket over the lower body, filling top-down
  if (jk > 0) { R("J", X + 2 + s, by + 3, 2, 1); R("J", X + 12 - s, by + 3, 2, 1); } // shoulders stay visible above the book
  if (jk > 0) { R("j", X + 5, by + 4); R("j", X + 10, by + 4); }
  if (jk > 1) { R("j", X + 6, by + 5); R("j", X + 9, by + 5); }
  if (jk > 2) { R("j", X + 7, by + 6); R("j", X + 8, by + 6); }
  if (jk > 3) { R("z", X + 7, by + 7, 2, 1); }
  const lx = X + s, rx = X + 14 - s, ext = f.ext | 0; // arm stubs, sleeves when the jacket is on
  R("O", lx, by + 4 - (f.aL | 0), 2, 2); R("O", rx, by + 4 - (f.aR | 0), 2 + ext, 2);
  if (jk > 0) { R("J", lx + 1, by + 4 - (f.aL | 0), 1, 2); R("J", rx, by + 4 - (f.aR | 0), 1, 2); }
  const bk = f.bk ?? 4;
  if (bk < 4) { const y = by + 5 + bk; put(OC_BOOK[f.page | 0], X + 3, y, by + 8); if (bk < 2) { R("O", X + 3, y + 1); R("O", X + 12, y + 1); } } // held by two hands
  const ph = f.ph ?? 5;
  if (ph < 5) { put(OC_PHONE[(f.scr | 0) & 1], X + 6, by + 4 + ph, G); if (ph === 0) R("O", X + 9, by + 5 + ((f.scr | 0) & 1)); } // thumb scrolling
  const m = f.mouth | 0;
  if (m === 1) R("k", X + 7, by + 4, 2, 1); else if (m === 2) R("k", X + 7, by + 4, 2, 2); else if (m === 3) R("k", X + 6, by + 4, 4, 1);
  if ((f.hp ?? 4) < 4) put(OC_HP, X, by - 1 - f.hp);
  if (f.dots >= 0 && f.dots != null) { // thought bubble, dots appear one by one
    [".ppppp.", "ppppppp", "ppppppp", ".ppppp."].forEach((r, j) => [...r].forEach((ch, i) => { if (ch === "p") R("p", X + 10 + i, j, 1, 1); }));
    R("p", X + 11, 4);
    for (let d = 0; d < f.dots; d++) R("k", X + 11 + d * 2, 1);
  }
  if (f.q) put(["ppp", "..p", ".p.", "...", ".p."], X + 6, 0);
  if (f.ha) { R("p", X + 14, 3); R("p", X + 16, 2); R("p", X + 15, f.ha === 1 ? 0 : 1); }
}
