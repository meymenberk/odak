"use strict";
/* Electron only: tell the shell where the native claude.ai view goes (the chat card's #claude-host).
   The native view always draws above the page, so report null whenever something could sit over it. */
(() => {
  if (!window.odak) return;
  const host = $("claude-host");
  /* "Paste login link": finish an email sign-in link inside the app (main only loads claude.ai links) */
  const clBtn = $("cl-btn"), clForm = $("cl-form"), clIn = $("cl-in"), clMsg = $("cl-msg");
  clBtn.hidden = false;
  clBtn.onclick = () => { clForm.hidden = !clForm.hidden; if (!clForm.hidden) clIn.focus(); };
  clIn.onkeydown = async (e) => {
    if (e.key === "Escape") { clForm.hidden = true; return; }
    if (e.key !== "Enter" || e.isComposing) return;
    e.preventDefault();
    const url = clIn.value.trim(); if (!url) return;
    clMsg.textContent = "Opening…";
    let ok = false, supported = typeof odak.openClaudeLink === "function";
    try { ok = supported ? await odak.openClaudeLink(url) : false; } catch {}
    clMsg.textContent = ok ? "Opened" : supported ? "Only claude.ai links" : "Not supported by this app version";
    if (ok) { clIn.value = ""; setTimeout(() => { clForm.hidden = true; clMsg.textContent = ""; }, 1500); }
  };
  let raf = 0, lastSent = "";
  function report() {
    raf = 0;
    const show = chatMode() === "claude" && !hidden.has("chat") && !editing && overlays.size === 0;
    host.dataset.msg = editing ? "claude.ai is hidden while editing" : "Loading claude.ai…";
    let rect = null;
    if (show) { const r = host.getBoundingClientRect(), b = Math.min(r.bottom, $("shelf").getBoundingClientRect().top); // never cover the octopus shelf below
      if (r.width > 2 && b - r.y > 2) rect = { x: r.x, y: r.y, width: r.width, height: b - r.y }; }
    const s = JSON.stringify(rect);
    if (s !== lastSent) { lastSent = s; odak.setChatBounds(rect); }
  }
  const schedule = () => { raf = raf || requestAnimationFrame(report); };
  const settle = () => { schedule(); setTimeout(schedule, 400); }; // grid items animate for ~300 ms
  new ResizeObserver(schedule).observe(host);
  addEventListener("resize", settle);
  document.addEventListener("odak-layout", settle);
  document.addEventListener("odak-overlay", schedule);
  document.addEventListener("fullscreenchange", settle);
  document.fonts?.ready.then(schedule);
  grid.on("change dragstop resizestop added removed", settle);
  addEventListener("pagehide", () => odak.setChatBounds(null));
  report();
})();
