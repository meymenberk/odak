"use strict";
/* Shared helpers: DOM, storage, api, icons. Loaded first. */
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: (k) => { try { localStorage.removeItem(k); } catch {} },
};
const esc = (s) => s.replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");
async function api(url, body) {
  const r = await fetch(url, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Hata " + r.status);
  return j;
}
const pad = (n) => String(n).padStart(2, "0");
const mmss = (s) => pad(Math.floor(s / 60)) + ":" + pad(s % 60);
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const blink = () => reduced.matches || Date.now() % 1000 < 500; // colon: 500 ms on / 500 ms off

/* pixel icons (from sprites.js grids), currentColor */
const ICON = Object.fromEntries(Object.entries(ICON_GRIDS).map(([k, v]) => [k, pxIcon(v)]));
const ic = (n) => ICON[n];
function setIcon(e, name) { if (e.dataset.i !== name) { e.dataset.i = name; e.innerHTML = ICON[name]; } }
const iconBtn = (name, label, cls = "mini") => { const b = el("button", cls); b.type = "button"; b.setAttribute("aria-label", label); b.innerHTML = ICON[name]; return b; };
document.querySelectorAll("[data-i]").forEach((e) => { e.innerHTML = ICON[e.dataset.i]; });

/* overlays that could sit above the native claude.ai view (see claudeview.js) */
const overlays = new Set();
function setOverlay(name, on) { if (on) overlays.add(name); else overlays.delete(name); document.dispatchEvent(new Event("odak-overlay")); }
/* chat: "claude" (embedded claude.ai, Electron only) or "custom" (built-in chat) */
const chatMode = () => (window.odak && store.get("odak-chat-mode") !== "custom" ? "claude" : "custom");
