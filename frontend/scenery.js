"use strict";
/* Pixel scenery: sunset under the clock, AI card shelves (laptop + books; books + octopus/mug + plant). Integer scales only. */
mountScene($("scene"), "sunset", sunsetScene, (w) => Math.max(3, Math.floor(w / 70)));

function mountShelves() { // chat card shelf: books | octopus + mug (one canvas) | plant; the pick bubble covers the books while it speaks
  const w = $("shelf").clientWidth; if (!w) return;
  const k = Math.max(4, Math.min(8, Math.floor((w - 216) / 46))), hk = w >= 700 ? 5 : 4, box = $("shelf-items"), left = el("div", "shelf-left");
  box.textContent = ""; left.append(spriteImg(sprite("books"), k), ocBubble); ocScale(k);
  box.append(left, ocCv, spriteImg(sprite("plant"), k));
  const hs = $("hshelf"); hs.textContent = "";
  hs.append(spriteImg(sprite("laptop"), hk, "Laptop"), spriteImg(sprite("books"), hk));
}
new ResizeObserver(mountShelves).observe($("shelf"));
// a faint pixel pattern behind everything while the smoke theme is on
$("bg").style.backgroundImage = "url(" + sprite("bgtile", () => {
  const g = mkGrid(48, 48), put = (x, y, c) => { if (g[y]?.[x] !== undefined) g[y][x] = c; };
  for (let i = 0; i < 14; i++) { put(6 + i, 40, "g"); put(6 + i, 41, "g"); put(6 + i, 42, "g"); } // a resting cigarette
  [[30, 10], [31, 9], [30, 8], [31, 7], [32, 6]].forEach(([x, y]) => { put(x, y, "g"); put(x + 1, y, "g"); }); // wisp
  [[14, 20], [15, 19], [14, 18], [15, 17]].forEach(([x, y]) => put(x, y, "g"));
  return rowsOf(g);
}).url + ")";
// pixel smoke puffs rising in stepped motion (visible only while body.smoke)
for (let i = 0; i < 6; i++) {
  const p = spriteImg(sprite("puff"), 4); p.className = "pix puff"; p.style.left = 8 + i * 16 + "%";
  p.style.animationDelay = -i * 3 + "s"; p.style.animationDuration = 14 + i * 2 + "s"; document.body.append(p);
}
