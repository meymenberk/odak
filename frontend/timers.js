"use strict";
/* Clock (HH:MM + short English date) and stopwatch, both seven-segment. */
const clockSeg = sevenSeg($("clock")), swSeg = sevenSeg($("s-time"));
let sAcc = 0, sStart = 0; // stopwatch: accumulated ms, start timestamp (0 = paused)

function showClock() {
  const d = new Date();
  clockSeg(pad(d.getHours()) + ":" + pad(d.getMinutes()), blink());
  $("date").textContent = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}
function showStopwatch() {
  const s = Math.floor((sAcc + (sStart ? Date.now() - sStart : 0)) / 1000);
  swSeg(s >= 3600 ? Math.floor(s / 3600) + ":" + mmss(s % 3600) : mmss(s), sStart ? blink() : true);
  setIcon($("s-go"), sStart ? "pause" : "play"); $("s-go").setAttribute("aria-label", sStart ? "Pause" : "Start");
}
$("s-go").onclick = () => { if (sStart) { sAcc += Date.now() - sStart; sStart = 0; } else sStart = Date.now(); showStopwatch(); };
$("s-reset").onclick = () => { sAcc = 0; sStart = 0; showStopwatch(); };
setInterval(() => { showClock(); showStopwatch(); }, 250);
showClock(); showStopwatch();
