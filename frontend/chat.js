"use strict";
/* Chat: backend-stored chats (sidebar), streaming replies, markdown + KaTeX, images. */
const list = $("list"), input = $("input"), chatCard = $("card-chat");
const MODELS = ["opus", "sonnet", "haiku"];
let chatId = store.get("odak-chat-id"), msgs = [], chats = [], streaming = false, ctrl = null, pinned = true, pending = [], renaming = false;
let model = MODELS.includes(store.get("odak-model")) ? store.get("odak-model") : "sonnet";
store.del("odak-chat"); // old v2 transcript key

/* ---------- markdown + math ---------- */
const MATH = /\$\$([\s\S]+?)\$\$|\$(?!\s)([^$\n]+?)(?<!\s)\$/g;
if (window.DOMPurify) DOMPurify.addHook("afterSanitizeAttributes", (n) => { if (n.tagName === "A") { n.target = "_blank"; n.rel = "noopener noreferrer"; } });
function renderMd(text) {
  const stash = [];
  // odd parts of the split are code (fenced, even unterminated, or inline): leave their $ alone
  const src = text.split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((p, i) => i % 2 ? p : p.replace(MATH, (m, d, s) => {
    stash.push({ tex: d ?? s, display: d !== undefined }); return "@@MATH" + (stash.length - 1) + "@@";
  })).join("");
  const html = DOMPurify.sanitize(marked.parse(src, { gfm: true, breaks: true }), { FORBID_TAGS: ["img", "style"] });
  return html.replace(/@@MATH(\d+)@@/g, (m, i) => {
    const s = stash[i]; if (!s) return m;
    return window.katex ? katex.renderToString(s.tex, { displayMode: s.display, throwOnError: false }) : esc(s.tex);
  });
}

/* ---------- messages ---------- */
const stick = () => { if (pinned) list.scrollTop = list.scrollHeight; };
list.onscroll = () => { pinned = list.scrollHeight - list.scrollTop - list.clientHeight < 40; };
function renderMsg(m, e) {
  e.textContent = "";
  if (m.role === "user") {
    if (m.images?.length) {
      const g = el("div", "imgs");
      for (const u of m.images) { const i = el("img"); i.src = u; i.alt = "Attached image"; g.append(i); }
      e.append(g);
    }
    if (m.text) e.append(el("div", "bubble", m.text));
    return;
  }
  const b = el("div", "md");
  if (m.pending && !m.text) b.innerHTML = '<span class="dots" aria-label="typing"><i></i><i></i><i></i></span>';
  else {
    b.innerHTML = renderMd(m.text || ""); // sanitized in renderMd
    b.querySelectorAll("pre").forEach((pre) => { const c = el("button", "copy", "Copy"); c.type = "button"; pre.append(c); });
  }
  e.append(b);
  if (m.err) e.append(el("div", "err muted", m.err));
}
function addMsg(m) { const e = el("div", "msg " + m.role); list.append(e); renderMsg(m, e); return e; }
list.addEventListener("click", async (ev) => {
  const b = ev.target.closest(".copy"); if (!b) return;
  try {
    await navigator.clipboard.writeText(b.parentElement.querySelector("code")?.textContent ?? "");
    b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 1500);
  } catch {}
});

/* ---------- sidebar ---------- */
const shortDate = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleDateString("en-US", { month: "short", day: "numeric" }); };
const cerr = (m) => { $("cerr").textContent = m || ""; };
async function loadChats() {
  try { chats = (await api("/api/chats")).items; cerr(""); drawChats(); } catch (e) { cerr(e.message); }
}
function drawChats() {
  if (renaming) return;
  const ul = $("chats"); ul.textContent = "";
  for (const c of chats) {
    const li = el("li", "crow" + (c.id === chatId ? " active" : ""));
    const b = el("button", "ctitle"); b.type = "button";
    b.append(el("span", "t", c.title), el("small", "muted", shortDate(c.updated)));
    b.onclick = () => openChat(c.id);
    const ren = iconBtn("pencil", "Rename: " + c.title), del = iconBtn("trash", "Delete: " + c.title);
    ren.onclick = () => startRename(li, c); del.onclick = () => confirmDel(li, c);
    li.append(b, ren, del); ul.append(li);
  }
}
function startRename(li, c) {
  renaming = true; li.textContent = "";
  const i = el("input", "rename"); i.value = c.title; i.maxLength = 80; i.setAttribute("aria-label", "Chat name");
  let done = false;
  const finish = async (save) => {
    if (done) return; done = true; renaming = false;
    const t = i.value.trim();
    if (save && t && t !== c.title) {
      try { chats = (await api("/api/chats", { action: "rename", id: c.id, title: t })).items; cerr(""); } catch (e) { cerr(e.message); }
    }
    drawChats();
  };
  i.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) finish(true); else if (e.key === "Escape") finish(false); };
  i.onblur = () => finish(false);
  li.append(i); i.focus(); i.select();
}
function confirmDel(li, c) {
  li.textContent = "";
  const yes = el("button", "pxbtn", "Yes"), no = el("button", "pxbtn ghost", "No");
  yes.type = no.type = "button";
  yes.onclick = async () => {
    try { chats = (await api("/api/chats", { action: "delete", id: c.id })).items; cerr(""); if (c.id === chatId) newChat(); } catch (e) { cerr(e.message); }
    drawChats();
  };
  no.onclick = drawChats;
  li.append(el("span", "ask", "Delete this chat?"), yes, no); yes.focus();
}
async function openChat(id) {
  if (streaming) return;
  try {
    const j = await api("/api/chats/" + id);
    chatId = j.id; store.set("odak-chat-id", chatId); msgs = j.messages || [];
    list.textContent = ""; msgs.forEach(addMsg); pinned = true; stick();
    if (MODELS.includes(j.model)) { model = j.model; $("model").value = model; }
  } catch (e) { chatId = null; store.del("odak-chat-id"); cerr(e.message); }
  drawChats();
}
function newChat() {
  if (streaming) ctrl.abort();
  chatId = null; msgs = []; list.textContent = ""; store.del("odak-chat-id"); drawChats();
}
$("new").onclick = newChat;

/* ---------- header controls ---------- */
$("model").value = model;
$("model").onchange = () => { model = $("model").value; store.set("odak-model", model); };
const setSb = (o) => { chatCard.classList.toggle("sb-open", o); $("sb-toggle").setAttribute("aria-expanded", String(o)); store.set("odak-sb", o ? "1" : "0"); };
setSb(store.get("odak-sb") !== "0");
$("sb-toggle").onclick = () => setSb(!chatCard.classList.contains("sb-open"));
new ResizeObserver(([e]) => chatCard.classList.toggle("narrow", e.contentRect.width < 520)).observe($("chat-body")); // sidebar auto-collapses

/* ---------- sending / streaming ---------- */
const setSend = (on) => { setIcon($("send"), on ? "stop" : "plane"); $("send").setAttribute("aria-label", on ? "Stop" : "Send"); };
setSend(false);
async function send() {
  const text = input.value.trim();
  if (streaming || (!text && !pending.length)) return;
  const u = { role: "user", text, images: [] }, a = { role: "assistant", text: "", pending: true };
  const body = { chat_id: chatId, model, text, images: pending };
  msgs.push(u, a); const uel = addMsg(u), ael = addMsg(a);
  input.value = ""; fit(); pending = []; drawChips();
  pinned = true; stick(); streaming = true; setSend(true);
  ctrl = new AbortController();
  let raf = 0;
  const later = () => { raf = raf || requestAnimationFrame(() => { raf = 0; renderMsg(a, ael); stick(); }); };
  const handle = (ev) => {
    if (ev.type === "start") {
      chatId = ev.chat_id || chatId; if (chatId) store.set("odak-chat-id", chatId);
      u.images = ev.images || []; renderMsg(u, uel); loadChats();
    } else if (ev.type === "delta") { a.text += ev.text; later(); }
    else if (ev.type === "error") a.err = ev.error || "Hata";
  };
  try {
    const res = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Hata " + res.status);
    const rd = res.body.getReader(), dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { done, value } = await rd.read();
      buf += dec.decode(value, { stream: !done });
      const lines = buf.split("\n"); buf = done ? "" : lines.pop();
      for (const l of lines) if (l.trim()) { try { handle(JSON.parse(l)); } catch {} }
      if (done) break;
    }
  } catch (e) { a.err = e.name === "AbortError" ? "Stopped" : e.message || "Connection error"; }
  a.pending = false; streaming = false; setSend(false);
  cancelAnimationFrame(raf); renderMsg(a, ael); stick(); loadChats();
}
$("send").onclick = () => (streaming ? ctrl.abort() : send());
input.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } };
function fit() { input.style.height = "auto"; input.style.height = input.scrollHeight + "px"; }
input.oninput = fit;

/* ---------- images ---------- */
const fileToData = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
async function shrink(url) {
  const img = new Image(); img.src = url; await img.decode();
  const k = 2000 / Math.max(img.width, img.height);
  if (k >= 1) return url;
  const c = el("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); // JPEG has no alpha
  x.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.9);
}
async function addFiles(files) {
  if (chatCard.closest("#stash") || chatCard.classList.contains("claude")) return; // chat panel hidden / claude.ai mode
  for (const f of files) {
    if (!f.type.startsWith("image/") || pending.length >= 5) continue;
    try { pending.push(await shrink(await fileToData(f))); } catch {}
  }
  drawChips();
}
function drawChips() {
  const box = $("chips"); box.textContent = "";
  pending.forEach((d, i) => {
    const c = el("div", "chip"), im = el("img"), x = iconBtn("x", "Remove image", "chipx");
    im.src = d; im.alt = "Image to attach " + (i + 1);
    x.onclick = () => { pending.splice(i, 1); drawChips(); };
    c.append(im, x); box.append(c);
  });
}
document.addEventListener("paste", (e) => {
  const fs = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
  if (fs.length) { e.preventDefault(); addFiles(fs); }
});
document.addEventListener("dragover", (e) => { e.preventDefault(); chatCard.classList.add("over"); });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) chatCard.classList.remove("over"); });
document.addEventListener("drop", (e) => { e.preventDefault(); chatCard.classList.remove("over"); addFiles(e.dataTransfer.files); });

/* ---------- chat mode: embedded claude.ai (Electron) or this built-in chat ---------- */
let chatStarted = false;
function applyChatMode() {
  const claude = chatMode() === "claude";
  chatCard.classList.toggle("claude", claude);
  if (!claude && !chatStarted) { chatStarted = true; loadChats(); if (chatId) openChat(chatId); }
}
applyChatMode();
