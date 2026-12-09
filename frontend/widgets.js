"use strict";
/* Pixel seven-segment display: sevenSeg(el) returns update(str, colonOn).
   Each digit is an 8x14 pixel grid; a segment is a chain of square pixels with stepped ends.
   Digits are built once; updates only toggle the "on" class (CSS fades only the segments that change). */
const SEG_ON = { 0: "abcdef", 1: "bc", 2: "abdeg", 3: "abcdg", 4: "bcfg", 5: "acdfg", 6: "acdefg", 7: "abc", 8: "abcdefg", 9: "abcdfg" };
const SEG_CELLS = (() => {
  const run = (y, x1, x2) => { const o = []; for (let x = x1; x <= x2; x++) o.push([x, y]); return o; };
  const col = (x, y1, y2) => { const o = []; for (let y = y1; y <= y2; y++) o.push([x, y]); return o; };
  return {
    a: [...run(0, 1, 6), ...run(1, 2, 5)], b: [...col(7, 1, 5), ...col(6, 2, 4)], c: [...col(7, 8, 12), ...col(6, 9, 11)],
    d: [...run(13, 1, 6), ...run(12, 2, 5)], e: [...col(0, 8, 12), ...col(1, 9, 11)], f: [...col(0, 1, 5), ...col(1, 2, 4)],
    g: [...run(6, 1, 6), ...run(7, 1, 6)],
  };
})();
const cellsPath = (cells) => cells.map(([x, y]) => "M" + x + " " + y + "h1v1h-1z").join("");
const SEG_GROUPS = Object.values(SEG_CELLS).map((c) => "<g><path d=\"" + cellsPath(c) + "\"/></g>").join("");
const SEG_ALL = '<path d="' + cellsPath(Object.values(SEG_CELLS).flat()) + '"/>';
const COLON_CELLS = [[[1, 3], [2, 3], [1, 4], [2, 4]], [[1, 9], [2, 9], [1, 10], [2, 10]]];
const COLON_GROUPS = COLON_CELLS.map((c) => "<g><path d=\"" + cellsPath(c) + "\"/></g>").join("");
const COLON_ALL = '<path d="' + cellsPath(COLON_CELLS.flat()) + '"/>';
const layers = (vb, all, groups) => '<svg class="ghost" viewBox="' + vb + '" shape-rendering="crispEdges">' + all + '</svg><svg class="lit" viewBox="' + vb + '" shape-rendering="crispEdges">' + groups + "</svg>";
const SEG_DIGIT = '<span class="dg">' + layers("0 0 8 14", SEG_ALL, SEG_GROUPS) + "</span>";
const SEG_COLON = '<span class="cl">' + layers("0 0 4 14", COLON_ALL, COLON_GROUPS) + "</span>";

function sevenSeg(el) {
  let shape = "", cells = [];
  return (str, colon = true) => {
    const sh = str.replace(/\d/g, "d");
    if (sh !== shape) { // rebuild only when the digit/colon layout changes
      shape = sh;
      el.innerHTML = [...sh].map((c) => (c === "d" ? SEG_DIGIT : SEG_COLON)).join("");
      cells = [...el.children].map((c) => [...c.querySelectorAll(".lit g")]);
    }
    [...str].forEach((ch, i) => {
      const on = /\d/.test(ch) ? SEG_ON[ch] : null;
      cells[i].forEach((p, j) => p.classList.toggle("on", on ? on.includes("abcdefg"[j]) : colon));
    });
    if (el.getAttribute("aria-label") !== str) el.setAttribute("aria-label", str);
  };
}
