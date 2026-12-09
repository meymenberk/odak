"use strict";
/* All pixel art lives here as code: char-grid sprites + palette -> <canvas> -> cached PNG data URLs.
   Everything is scaled by INTEGER factors only (image-rendering: pixelated). Loaded first. */
const PAL = {
  K: "#1a0f0b", T: "#da7756", B: "#4a3328", b: "#8a5a3c", t: "#d9b48a", w: "#f3e3cc", W: "#ffffff", g: "#d4d4da", a: "#9a9aa3", h: "#2b2b30", d: "#46464e",
  P: "#b0506a", o: "#f08a3c", O: "#c8641f", y: "#ffd166", r: "#d6452b", R: "#8f1b12", Q: "#6b130d", e: "#c8261b", E: "#e2523f",
  G: "#5aa05a", H: "#2f6b3a", n: "#2c3a55", s: "#9aa3ad", p: "#7a4a7a", k: "#3b2820", m: "#7d6a5a",
};
const SPRITES = {
  calendar: [
    "................", "...K........K...", "..KK........KK..", ".KKKKKKKKKKKKKK.", ".KooooooooooooK.", ".KooooooooooooK.", ".KKKKKKKKKKKKKK.",
    ".KwwwwwwwwwwwwK.", ".KwKwKwKwKwKwwK.", ".KwwwwwwwwwwwwK.", ".KwKwKwKwKwKwwK.", ".KwwwwwwwwwwwwK.", ".KwKwKwKwKwKwwK.", ".KwwwwwwwwwwwwK.", ".KKKKKKKKKKKKKK.", "................"],
  tomato: [
    ".......GG.......", ".....GGGGGG.....", "......GGGG......", "....rrrGGrrr....", "..rrrrrrrrrrrr..", ".rrrrrrrrrrrrrr.", ".rwwrrrrrrrrrrr.", "rrrwrrrrrrrrrrrR",
    "rrrrrrrrrrrrrrrR", "rrrrrrrrrrrrrrRR", ".rrrrrrrrrrrrRR.", ".rrrrrrrrrrrRRR.", "..rrrrrrrrRRRR..", "....RRRRRRRR....", "................", "................"],
  note: [
    "................", "......oooooooo..", "......oooooooo..", "......oo....oo..", "......oo....oo..", "......oo....oo..", "......oo....oo..", "..ooooo..ooooo..",
    ".ooooooo.ooooooo", ".ooooooo.ooooooo", "..ooooo..ooooo..", "................", "................", "................", "................", "................"],
  clipboard: [
    "......KKKK......", "..KKKKKooKKKKK..", "..KbbbbbbbbbbK..", "..KbwwwwwwwwbK..", "..KbwooKKKKwbK..", "..KbwwwwwwwwbK..", "..KbwooKKKKwbK..", "..KbwwwwwwwwbK..",
    "..KbwooKKKKwbK..", "..KbwwwwwwwwbK..", "..KbbbbbbbbbbK..", "..KKKKKKKKKKKK..", "................", "................", "................", "................"],
  chip: [
    "................", "...o..o..o..o...", "..KKKKKKKKKKKK..", ".oKkkkkkkkkkkKo.", "..KkKKKKKKKKkK..", ".oKkKooooooKkKo.", "..KkKoKKKKoKkK..", ".oKkKoKkkKoKkKo.",
    "..KkKoKkkKoKkK..", ".oKkKoKKKKoKkKo.", "..KkKooooooKkK..", ".oKkKKKKKKKKkKo.", "..KkkkkkkkkkkK..", "..KKKKKKKKKKKK..", "...o..o..o..o...", "................"],
  sparkle: ["...y...", "...y...", "..yyy..", "yyyyyyy", "..yyy..", "...y...", "...y..."],
  laptop: [
    "....KKKKKKKKKKKKKK....", "....KddddddddddddK....", "....KdnnnnnnnnnndK....", "....KdnWnnnnnnnndK....", "....KdnnWnnnnnnndK....", "....KdnWnnWWnnnndK....",
    "....KdnnnnnnnnnndK....", "....KddddddddddddK....", "..KKKKKKKKKKKKKKKKKK..", ".KssssssssssssssssssK.", ".KKKKKKKKKKKKKKKKKKKK."],
  books: [
    "..KKKKKKKKKKKKK...", ".KrrRrrrrrrrrrrK..", ".KwwwwwwwwwwwwwK..", ".KKKKKKKKKKKKKKKK.", "KnnnnnnnnnnnnnnnK.", "KwwwwwwwwwwwwwwwK.", "KKKKKKKKKKKKKKKKKK",
    ".KooooooooooooooK.", ".KwwwwwwwwwwwwwwK.", ".KKKKKKKKKKKKKKKK."],
  plant: [
    "....GG....GG..", "...GHGG..GGHG.", "..GGHGGGGGGHGG", "..GHHGGGGGGHHG", "...GGGGGHGGGG.", "..GGGGHHGGGGG.", "...GGGGGGGGG..", ".....GGHGG....",
    "......GH......", "..KKKKKKKKKK..", "..KtttttttttK.", "..KtttttttttK.", "...KtttttttK..", "...KKKKKKKKK.."],
  tip: ["oo", "yo", "oo", "oO", "OO"], // filter tip standing in the pack
  puff: ["...gggg...", "..gggggg..", ".gggggggg.", "gggggggggg", ".gggggggg.", "..gggggg.."],
  flame: ["..r..", ".rr..", ".rrr.", "rrrrr", "rryrr", ".rrr."], // original emblem on the pack front
};
const SPRITE_PAL = { puff: { g: "rgba(243,227,204,.2)" } };
const SPRITE_CACHE = new Map();

function paint(rows, pal) {
  const h = rows.length, w = Math.max(...rows.map((r) => r.length));
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d");
  rows.forEach((row, j) => [...row].forEach((ch, i) => { const col = (pal && pal[ch]) || PAL[ch]; if (col && ch !== "." && ch !== " ") { x.fillStyle = col; x.fillRect(i, j, 1, 1); } }));
  return { url: c.toDataURL("image/png"), w, h, c };
}
/* cached sprite: static name, or generated (key + rows builder) */
function sprite(name, build) {
  if (!SPRITE_CACHE.has(name)) SPRITE_CACHE.set(name, paint(build ? build() : SPRITES[name], SPRITE_PAL[name]));
  return SPRITE_CACHE.get(name);
}
function spriteImg(s, k, alt = "") { // s = sprite object, k = integer scale
  const i = new Image(); i.className = "pix"; i.src = s.url; i.width = s.w * k; i.height = s.h * k; i.alt = alt; i.draggable = false; return i;
}
const fitK = (s, w, h) => Math.max(1, Math.floor(Math.min(w / s.w, h / s.h))); // integer scale that fits

/* ---------- procedural grids ---------- */
const mkGrid = (w, h) => Array.from({ length: h }, () => Array(w).fill("."));
const rowsOf = (g) => g.map((r) => r.join(""));
function lcg(seed) { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }

function sunsetRows(w, h) { // dithered stepped sky, half sun on the horizon, 2 layered stepped ridges, pines in front
  const g = mkGrid(w, h), rnd = lcg(7), bands = ["n", "n", "p", "P", "O", "o", "o", "y"], horizon = Math.floor(h * 0.66), M = [[0.125, 0.625], [0.875, 0.375]];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = Math.min(y, horizon) / horizon * (bands.length - 1), i0 = Math.floor(t);
    g[y][x] = bands[Math.min(bands.length - 1, i0 + (t - i0 > M[y % 2][x % 2] ? 1 : 0))];
  }
  for (let i = 0; i < w / 5; i++) { const x = Math.floor(rnd() * w), y = Math.floor(rnd() * horizon * 0.4); g[y][x] = "w"; }
  const cx = Math.floor(w * 0.5), r = Math.max(6, Math.round(h * 0.22));
  for (let y = 0; y <= horizon; y++) for (let x = 0; x < w; x++) { const d = (x - cx) ** 2 + (y - horizon) ** 2; if (d <= r * r) g[y][x] = d > (r - 2) ** 2 ? "o" : "y"; }
  const tri = (x, f, ph) => Math.abs(((x * f + ph) % 2 + 2) % 2 - 1);
  const ridge = (base, amp, f, ph, col) => {
    for (let x = 0; x < w; x++) {
      const gap = 0.35 + 0.65 * Math.min(1, Math.abs(x - cx) / (w * 0.3)); // lower near the sun
      const top = Math.round((base - amp * (0.25 + 0.75 * tri(x, f, ph)) * gap) / 2) * 2; // stepped peaks
      for (let y = Math.max(0, top); y < h; y++) g[y][x] = col;
    }
  };
  ridge(horizon + 3, h * 0.42, 0.045, 0.3, "p"); ridge(horizon + 8, h * 0.3, 0.09, 1.1, "k");
  for (let y = horizon + 9; y < h; y++) for (let x = 0; x < w; x++) g[y][x] = "k";
  const pines = (base, hmin, hmax, step, col) => {
    for (let x = 2; x < w - 1; x += step + Math.floor(rnd() * 3)) {
      const hh = hmin + Math.floor(rnd() * (hmax - hmin + 1));
      for (let t = 0; t < hh; t++) { const half = Math.floor(t * 0.42) + (t % 4 === 3 ? 1 : 0), y = base - hh + t + 1; for (let i = -half; i <= half; i++) if (g[y]?.[x + i] !== undefined) g[y][x + i] = col; }
      if (g[base]) g[base][x] = col;
    }
  };
  pines(h - 5, 7, 10, 4, "H"); pines(h - 1, 10, 15, 5, "K");
  return rowsOf(g);
}
function cigRows(len = 28) { // vertical cigarette: burnt tip on top, paper, orange cork filter with speckles
  const rows = [".KKKK."];
  rows.push("KkBBkK", "KkOBkK");
  for (let i = 0; i < len - 12; i++) rows.push(i === 0 ? "KwwwgK" : "KWWWgK");
  for (let i = 0; i < 9; i++) rows.push(i % 3 === 1 ? "KoyoOK" : i % 3 === 2 ? "KOoOyK" : "KooOoK");
  rows.push(".KKKK.");
  return rows;
}
function litSheetRows(frames = 3) { // horizontal lit cigarette, flickering ember + rising pixel smoke (frames side by side)
  const fw = 34, fh = 18, g = mkGrid(fw * frames, fh), smoke = [[[30, 8], [31, 5]], [[31, 7], [30, 4], [32, 2]], [[30, 6], [31, 3], [30, 1]]];
  for (let f = 0; f < frames; f++) {
    const ox = f * fw;
    for (let i = 0; i < 32; i++) for (let j = 0; j < 4; j++) {
      const edge = j === 0 || j === 3 || i === 0 || i === 31;
      g[12 + j][ox + i] = edge ? "K" : i < 11 ? (((i + j * 3) % 5 === 0) ? "y" : "o") : i > 28 ? "k" : "W";
    }
    g[13][ox + 31] = f % 2 ? "o" : "y"; g[14][ox + 31] = f === 1 ? "y" : "O"; g[13][ox + 30] = f === 2 ? "r" : "k";
    for (const [x, y] of smoke[f]) { g[y][ox + x] = "g"; g[y + 1][ox + x] = "g"; g[y][ox + x + 1] = "a"; }
  }
  return rowsOf(g);
}

/* ---------- cigarette pack: oblique projection, rasterised on an integer grid ---------- */
const PACK = { W: 22, Hb: 26, Lh: 11, D: 6, DX: 6, DY: 7, CW: 45, CH: 58, OX: 20, OY: 29 };
const PACK_STEPS = [0, 28, 58, 90, 118]; // lid angle per frame (closed -> fully open)
function packRows(step) {
  const { W, Hb, Lh, D, DX, DY, CW, CH, OX, OY } = PACK, th = (PACK_STEPS[step] * Math.PI) / 180, c = Math.cos(th), s = Math.sin(th);
  const proj = ([x, y, z]) => [OX + x - ((D - z) * DX) / D, OY - y - ((D - z) * DY) / D];
  const V = [-0.6, 1.0, 1], rot = ([x, y, z]) => [x, y * c + z * s, -y * s + z * c];
  const faces = [];
  const add = (pts, n, col, eps = 0) => faces.push({ pts, n, col, eps });
  add([[0, 0, D], [W, 0, D], [W, -Hb, D], [0, -Hb, D]], [0, 0, 1], "W");
  add([[0, 0, D], [0, 0, 0], [0, -Hb, 0], [0, -Hb, D]], [-1, 0, 0], "g");
  const b0 = step === 0 ? 0 : -5; // closed: red band right below the lid line; open: the white collar shows above it
  add([[0, b0, D], [W, b0, D], [W, b0 - 7, D], [0, b0 - 7, D]], [0, 0, 1], "e", 0.02);
  add([[0, b0, D], [0, b0, 0], [0, b0 - 7, 0], [0, b0 - 7, D]], [-1, 0, 0], "R", 0.02);
  if (step > 0) { // opening: white rim + dark inner collar
    add([[0, 0, D], [W, 0, D], [W, 0, 0], [0, 0, 0]], [0, 1, 0], "W");
    add([[2, 0, D - 1.5], [W - 2, 0, D - 1.5], [W - 2, 0, 1.5], [2, 0, 1.5]], [0, 1, 0], "h", 0.01);
    add([[4, 0, D], [W - 4, 0, D], [W - 5, -4, D], [5, -4, D]], [0, 0, 1], "h", 0.03); // notched collar in the front wall
  }
  const L = (pts, n, col) => add(pts.map(rot), rot(n), col);
  L([[0, 0, D], [W, 0, D], [W, Lh, D], [0, Lh, D]], [0, 0, 1], "e");
  L([[0, 0, 0], [W, 0, 0], [W, Lh, 0], [0, Lh, 0]], [0, 0, -1], "R");
  L([[0, 0, D], [0, 0, 0], [0, Lh, 0], [0, Lh, D]], [-1, 0, 0], "R");
  L([[W, 0, D], [W, 0, 0], [W, Lh, 0], [W, Lh, D]], [1, 0, 0], "Q");
  L([[0, Lh, D], [W, Lh, D], [W, Lh, 0], [0, Lh, 0]], [0, 1, 0], "E");
  L([[0, 0, D], [W, 0, D], [W, 0, 0], [0, 0, 0]], [0, -1, 0], "d");
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const vis = faces.filter((f) => dot(f.n, V) > 0.02).map((f) => {
    const m = f.pts.reduce((a, p) => [a[0] + p[0] / 4, a[1] + p[1] / 4, a[2] + p[2] / 4], [0, 0, 0]);
    return { ...f, key: dot(m, V) + f.eps };
  }).sort((a, b) => a.key - b.key);
  const id = new Uint8Array(CW * CH), col = Array(CW * CH).fill(".");
  vis.forEach((f, n) => {
    const P = f.pts.map(proj);
    for (let j = 0; j < CH; j++) for (let i = 0; i < CW; i++) {
      let inside = false;
      for (let a = 0, b = 3; a < 4; b = a++) {
        const [x1, y1] = P[a], [x2, y2] = P[b], px = i + 0.5, py = j + 0.5;
        if ((y1 > py) !== (y2 > py) && px < ((x2 - x1) * (py - y1)) / (y2 - y1) + x1) inside = !inside;
      }
      if (inside) { id[j * CW + i] = n + 1; col[j * CW + i] = f.col; }
    }
  });
  const at = (i, j) => (i < 0 || j < 0 || i >= CW || j >= CH ? 0 : id[j * CW + i]);
  const out = col.slice();
  for (let j = 0; j < CH; j++) for (let i = 0; i < CW; i++) {
    const f = at(i, j);
    if (f) { const r = at(i + 1, j), d = at(i, j + 1); if ((r && r !== f) || (d && d !== f)) out[j * CW + i] = "K"; }
    else if (at(i + 1, j) || at(i - 1, j) || at(i, j + 1) || at(i, j - 1)) out[j * CW + i] = "K";
  }
  SPRITES.flame.forEach((row, fy) => [...row].forEach((ch, fx) => { // emblem: stamp on the white front only
    const x = OX + Math.floor(W / 2) - 2 + fx, y = OY + 13 + fy;
    if (ch !== "." && col[y * CW + x] === "W") out[y * CW + x] = PAL[ch] ? ch : "r";
  }));
  const rows = []; for (let j = 0; j < CH; j++) rows.push(out.slice(j * CW, (j + 1) * CW).join(""));
  return rows;
}
/* nearest-neighbour rotation of a 1x sprite canvas: pixels stay square and aligned, then we integer-scale */
const PACK_TILT = -8;
function rotateNN(src, deg) {
  const a = (deg * Math.PI) / 180, ca = Math.cos(a), sa = Math.sin(a), w = src.width, h = src.height;
  const W = Math.ceil(Math.abs(w * ca) + Math.abs(h * sa)) + 2, H = Math.ceil(Math.abs(w * sa) + Math.abs(h * ca)) + 2;
  const sd = src.getContext("2d").getImageData(0, 0, w, h).data, dst = document.createElement("canvas");
  dst.width = W; dst.height = H;
  const dx = dst.getContext("2d"), out = dx.createImageData(W, H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const ux = x + 0.5 - W / 2, uy = y + 0.5 - H / 2, sx = Math.floor(ux * ca + uy * sa + w / 2), sy = Math.floor(-ux * sa + uy * ca + h / 2);
    if (sx >= 0 && sy >= 0 && sx < w && sy < h) { const i = (sy * w + sx) * 4; out.data.set(sd.subarray(i, i + 4), (y * W + x) * 4); }
  }
  dx.putImageData(out, 0, 0);
  return { c: dst, w: W, h: H, ca, sa, sw: w, sh: h };
}
const rotPt = (r, x, y) => [(x - r.sw / 2) * r.ca - (y - r.sh / 2) * r.sa + r.w / 2, (x - r.sw / 2) * r.sa + (y - r.sh / 2) * r.ca + r.h / 2]; // source px -> rotated px
function rotSprite(key, rows) {
  if (!SPRITE_CACHE.has(key)) { const r = rotateNN(paint(rows).c, PACK_TILT); SPRITE_CACHE.set(key, { url: r.c.toDataURL("image/png"), w: r.w, h: r.h, rot: r }); }
  return SPRITE_CACHE.get(key);
}
const packFrame = (n) => rotSprite("pack" + n, packRows(n));
const cigSprite = () => rotSprite("cigrot", cigRows().reverse()); // filter up (it goes into the pack burnt tip first), tilted like the pack
const tipSprite = () => sprite("tip");
const litSheet = () => sprite("litsheet", () => litSheetRows());

/* ---------- monochrome pixel UI icons (8x8, currentColor SVG; sized in multiples of 8px) ---------- */
const ICON_GRIDS = {
  play: ["#.......", "###.....", "#####...", "#######.", "#######.", "#####...", "###.....", "#......."],
  pause: [".##..##.", ".##..##.", ".##..##.", ".##..##.", ".##..##.", ".##..##.", ".##..##.", ".##..##."],
  next: ["#.....#.", "##....#.", "###...#.", "####..#.", "####..#.", "###...#.", "##....#.", "#.....#."],
  prev: [".#.....#", ".#....##", ".#...###", ".#..####", ".#..####", ".#...###", ".#....##", ".#.....#"],
  reset: [".####...", "#....#.#", "#.....##", "#.....#.", "#.......", "#......#", ".#....#.", "..####.."],
  plane: ["##......", "####....", "######..", "########", "######..", "####....", "##......", "........"],
  stop: ["........", ".######.", ".######.", ".######.", ".######.", ".######.", ".######.", "........"],
  x: ["##....##", "###..###", ".######.", "..####..", "..####..", ".######.", "###..###", "##....##"],
  plus: ["...##...", "...##...", "...##...", "########", "########", "...##...", "...##...", "...##..."],
  pencil: ["......##", ".....###", "....###.", "...###..", "..###...", ".###....", "###.....", "##......"],
  trash: ["..####..", "########", ".#.##.#.", ".#.##.#.", ".#.##.#.", ".#.##.#.", ".#.##.#.", ".######."],
  grip: ["........", ".##..##.", ".##..##.", "........", ".##..##.", ".##..##.", "........", "........"],
  fullscreen: ["###..###", "#......#", "#......#", "........", "........", "#......#", "#......#", "###..###"],
  exitfs: ["..#..#..", "..#..#..", "###..###", "........", "........", "###..###", "..#..#..", "..#..#.."],
  sidebar: ["########", "#.#....#", "#.#....#", "#.#....#", "#.#....#", "#.#....#", "#.#....#", "########"],
  list: ["........", "########", "........", "########", "........", "######..", "........", "........"],
  note: ["...#####", "...#...#", "...#...#", "...#...#", ".###.###", "####.###", ".##...#.", "........"],
};
function pxIcon(rows) {
  let d = ""; rows.forEach((r, y) => [...r].forEach((ch, x) => { if (ch === "#") d += "M" + x + " " + y + "h1v1h-1z"; }));
  return '<svg viewBox="0 0 ' + rows[0].length + " " + rows.length + '" width="1em" height="1em" aria-hidden="true" fill="currentColor" shape-rendering="crispEdges"><path d="' + d + '"/></svg>';
}

/* ---------- mounting ---------- */
function mountSprites(root = document) {
  root.querySelectorAll("[data-sprite]").forEach((e) => { e.textContent = ""; e.append(spriteImg(sprite(e.dataset.sprite), +e.dataset.k || 2, e.dataset.alt || "")); });
}
/* a background strip that is exactly as wide as its box, scaled by an integer */
function mountScene(box, key, build, kFor) {
  const draw = () => {
    const w = box.clientWidth; if (!w) return;
    const k = kFor(w), gw = Math.ceil(w / k), s = sprite(key + gw, () => build(gw));
    const im = spriteImg(s, k); box.textContent = ""; box.append(im);
    im.style.visibility = box.clientHeight < 24 ? "hidden" : "visible"; // hide only when almost nothing fits
  };
  new ResizeObserver(draw).observe(box);
}
const sunsetScene = (gw) => sunsetRows(gw, 34);
mountSprites();
