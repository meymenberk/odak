'use strict';
const { app, BrowserWindow, WebContentsView, Menu, ipcMain, session, shell, dialog } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const BASE = 'http://127.0.0.1:8219/';
const CLAUDE_PARTITION = 'persist:claude';
const CHROME_UA = `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

app.setName('Odak');

function readFile(name) {
  try { return fs.readFileSync(path.join(__dirname, name), 'utf8').trim() || null; } catch { return null; }
}
const ROOT = process.env.ODAK_ROOT || readFile('root.txt') || path.resolve(__dirname, '..');
const THEME_CSS = readFile('claude-theme.css') || '';
const PYTHON = readFile('python.txt') || 'python3';

let win = null;
let chatView = null;
let chatLoaded = false;      // a load of claude.ai has been started
let chatReady = false;       // first did-finish-load (or main-frame failure) happened
let chatWantVisible = false; // the page last asked for visible bounds
let guardUntil = 0;          // Date.now() deadline of the focus guard (0 = off)
let chatBounds = null;       // last applied bounds, reused when the view is shown after loading
let backend = null; // child process we started (never set when reusing an existing server)

// ---------- helpers ----------
const isHttp = (u) => /^https?:/i.test(u);
const hostOf = (u) => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
const inDomain = (host, domain) => host === domain || host.endsWith('.' + domain);
const openExternal = (u) => { if (isHttp(u) || /^mailto:/i.test(u)) shell.openExternal(u); };

const CLAUDE_NAV_DOMAINS = ['claude.ai', 'anthropic.com', 'google.com', 'apple.com'];
function allowedInClaudeView(u) {
  let parsed;
  try { parsed = new URL(u); } catch { return false; }
  return parsed.protocol === 'https:' && CLAUDE_NAV_DOMAINS.some((d) => inDomain(parsed.hostname.toLowerCase(), d));
}

// ---------- backend ----------
function backendAnswers() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: 8219, path: '/api/tasks', headers: { Host: '127.0.0.1:8219' }, timeout: 1000 },
      (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

// Backend stdout/stderr go to ~/Library/Logs/Odak/backend.log (private, rotated at 1 MB). Returns an fd or null.
function openBackendLog() {
  try {
    const dir = path.join(os.homedir(), 'Library', 'Logs', 'Odak');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'backend.log');
    try { if (fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, file + '.1'); } catch { /* no log yet */ }
    const fd = fs.openSync(file, 'a', 0o600);
    try { fs.fchmodSync(fd, 0o600); } catch { /* keep going */ }
    fs.writeSync(fd, `\n[odak] backend start ${new Date().toISOString()}\n`);
    return fd;
  } catch {
    return null;
  }
}

async function ensureBackend() {
  if (await backendAnswers()) return; // reuse; we never kill a server we did not start
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  // A Finder-launched .app has a minimal PATH; the backend needs `claude` and `osascript`.
  env.PYTHONUNBUFFERED = '1'; // log lines appear immediately
  env.PATH = [path.join(os.homedir(), '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin'].join(':');
  let exited = null;
  const logFd = openBackendLog();
  backend = spawn(PYTHON, [path.join(ROOT, 'backend', 'server.py')], {
    cwd: ROOT, env, stdio: logFd === null ? 'ignore' : ['ignore', logFd, logFd],
  });
  if (logFd !== null) fs.closeSync(logFd); // the child keeps its own copy
  backend.on('exit', (code, signal) => { exited = `${signal || code}`; });
  backend.on('error', (err) => { exited = err.message; });
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (exited !== null) throw new Error(`Backend başlamadı (${exited}). python: ${PYTHON}, root: ${ROOT}`);
    if (await backendAnswers()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Backend 15 sn içinde yanıt vermedi. python: ${PYTHON}, root: ${ROOT}`);
}

let quitting = false;
app.on('will-quit', (event) => {
  if (!backend || backend.exitCode !== null || backend.signalCode !== null) return;
  event.preventDefault(); // wait for the child, then quit again
  if (quitting) return;
  quitting = true;
  const child = backend;
  child.once('exit', () => app.quit());
  child.kill('SIGTERM');
  setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } }, 2000);
});

// ---------- claude.ai view ----------
function createChatView() {
  const ses = session.fromPartition(CLAUDE_PARTITION);
  ses.setUserAgent(CHROME_UA);
  // Deny everything except clipboard writes. Fullscreen is denied too so claude.ai can never go
  // HTML-fullscreen over the dashboard.
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');

  // No preload, no injected scripts, content is never read.
  const view = new WebContentsView({
    webPreferences: { partition: CLAUDE_PARTITION, contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  view.setBackgroundColor('#2a1d17'); // no white flash before claude.ai paints
  if (typeof view.setBorderRadius === 'function') view.setBorderRadius(8);
  const wc = view.webContents;
  wc.setUserAgent(CHROME_UA);
  wc.setWindowOpenHandler(({ url }) => {
    const host = hostOf(url);
    if (isHttp(url) && inDomain(host, 'claude.ai')) wc.loadURL(url);
    else openExternal(url);
    return { action: 'deny' };
  });
  const guard = (event, url) => {
    if (allowedInClaudeView(url)) return;
    event.preventDefault();
    openExternal(url);
  };
  wc.on('will-navigate', guard);
  wc.on('will-redirect', guard);
  wc.once('did-finish-load', () => debug('chat-view did-finish-load ' + hostOf(wc.getURL())));
  // CSS only: no JavaScript is ever injected and page content is never read.
  wc.on('dom-ready', () => { if (THEME_CSS) wc.insertCSS(THEME_CSS, { cssOrigin: 'user' }).catch(() => {}); });
  const markReady = () => {
    if (chatReady) return;
    chatReady = true;
    if (chatWantVisible && chatBounds && chatView) { chatView.setBounds(chatBounds); chatView.setVisible(true); }
  };
  wc.once('did-finish-load', markReady);
  wc.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => { if (isMainFrame && code !== -3) markReady(); });
  win.contentView.addChildView(view);
  view.setVisible(false);
  return view;
}

const debug = (...a) => { if (process.env.ODAK_DEBUG) console.log(...a); };
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const clamp = (n, lo, hi) => Math.min(Math.max(n, lo), hi);

function fromMainPage(event) {
  return Boolean(win && event.sender === win.webContents && event.senderFrame && event.senderFrame.url.startsWith(BASE));
}

function refocus() {
  if (!win || win.isMinimized()) return;
  app.focus({ steal: true });
  win.focus();
}

function setChatBounds(rect) {
  if (!chatView) return;
  if (rect === null) { chatWantVisible = false; debug('chat-bounds hidden'); return chatView.setVisible(false); }
  if (typeof rect !== 'object' || !['x', 'y', 'width', 'height'].every((k) => finite(rect[k]))) return;
  const z = win.webContents.getZoomFactor();
  const { width: cw, height: ch } = win.getContentBounds();
  const x = clamp(Math.round(rect.x * z), 0, cw);
  const y = clamp(Math.round(rect.y * z), 0, ch);
  const width = clamp(Math.round(rect.width * z), 0, cw - x);
  const height = clamp(Math.round(rect.height * z), 0, ch - y);
  if (width < 1 || height < 1) { chatWantVisible = false; debug('chat-bounds hidden'); return chatView.setVisible(false); }
  chatBounds = { x, y, width, height };
  chatWantVisible = true;
  chatView.setBounds(chatBounds);
  debug('chat-bounds ' + JSON.stringify({ x, y, width, height }));
  if (chatReady) chatView.setVisible(true); // before the first load finishes the view stays hidden
  if (!chatLoaded) { chatLoaded = true; chatView.webContents.loadURL('https://claude.ai/'); }
}

// ---------- window ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600,
    backgroundColor: '#1f1a17', title: 'Odak',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  const wc = win.webContents;
  const lock = (event, url) => {
    if (url.startsWith(BASE)) return;
    event.preventDefault();
    if (isHttp(url)) shell.openExternal(url);
  };
  wc.on('will-navigate', lock);
  wc.on('will-redirect', lock);
  wc.setWindowOpenHandler(({ url }) => { if (isHttp(url)) shell.openExternal(url); return { action: 'deny' }; });

  wc.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'Escape' && win.isFullScreen()) win.setFullScreen(false);
  });
  win.on('enter-full-screen', () => wc.send('odak:fullscreen-changed', true));
  win.on('leave-full-screen', () => wc.send('odak:fullscreen-changed', false));
  win.on('blur', () => {
    if (Date.now() < guardUntil && !win.isMinimized()) setImmediate(refocus);
  });
  win.on('closed', () => { win = null; chatView = null; });

  chatView = createChatView();
  wc.loadURL(BASE);
}

ipcMain.on('odak:chat-bounds', (event, rect) => { if (fromMainPage(event)) setChatBounds(rect); });
ipcMain.handle('odak:claude-link', (event, url) => {
  if (!fromMainPage(event) || !chatView || typeof url !== 'string' || url.length >= 4096) return false;
  let parsed;
  try { parsed = new URL(url); } catch { return false; }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !inDomain(host, 'claude.ai')) return false;
  chatLoaded = true;
  chatView.webContents.loadURL(parsed.href);
  return true;
});
// guardFocus(ms): for a short window, take focus back if something (e.g. Spotify starting) steals it.
// A call while a guard is already active just moves the deadline (focus may be momentarily gone because the thief
// already struck); only STARTING a new guard requires Odak to be focused and not minimized.
ipcMain.on('odak:guard-focus', (event, ms) => {
  if (!fromMainPage(event) || !Number.isFinite(ms)) return;
  const duration = clamp(Math.round(ms), 0, 10000);
  if (duration === 0) { guardUntil = 0; return; }
  const active = Date.now() < guardUntil;
  if (!active && (!win.isFocused() || win.isMinimized())) return; // never restore focus Odak did not have
  guardUntil = Date.now() + duration;
  for (const delay of [400, 1200]) {
    setTimeout(() => { if (win && Date.now() < guardUntil && !win.isFocused()) refocus(); }, delay);
  }
});
ipcMain.on('odak:fullscreen', (event) => { if (fromMainPage(event)) win.setFullScreen(!win.isFullScreen()); });

// ---------- app lifecycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.userAgentFallback = CHROME_UA; // claude.ai sees a plain Chrome UA, not "Electron/…"
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]));
    try {
      await ensureBackend();
    } catch (err) {
      dialog.showErrorBox('Odak başlatılamadı', String(err.message || err));
      app.quit();
      return;
    }
    createWindow();
  });
}
