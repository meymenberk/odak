"""Odak backend: stdlib-only HTTP server (Spotify via spotify_ctl, Claude CLI bridge, static frontend)."""
import base64, html, json, os, random, re, subprocess, sys, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import chats, focus, playlists, spotify_api, spotify_ctl, tasks
from store import UPLOADS, ApiError

HOST, PORT = "127.0.0.1", 8219
HERE = Path(__file__).resolve().parent
FRONTEND = HERE.parent / "frontend"
OK_HOSTS = {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}
OK_ORIGINS = {f"http://{h}" for h in OK_HOSTS}
UPLOAD_RE = re.compile(r"^[0-9a-f]{12}\.(png|jpg|webp|gif)$")
DATA_URL_RE = re.compile(r"^data:image/[a-z0-9.+-]+;base64,(.*)$", re.S)
MAX_IMAGE, MAX_TEXT = 10 * 1024 * 1024, chats.MAX_TEXT
MAX_BODY = 5 * (MAX_IMAGE * 4 // 3 + 64) + 4 * MAX_TEXT  # 5 base64 images + text (JSON escapes)
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg",
         ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
         ".ico": "image/x-icon", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8"}
FONT_RE = re.compile(r"[A-Za-z0-9._-]+\.(woff2|css|txt)")


# ---------- images ----------
def image_ext(data: bytes):
    if data.startswith(b"\x89PNG\r\n\x1a\n"): return "png"
    if data.startswith(b"\xff\xd8\xff"): return "jpg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP": return "webp"
    if data[:6] in (b"GIF87a", b"GIF89a"): return "gif"
    return None


def decode_image(data_url: str):
    m = DATA_URL_RE.match(data_url)
    if not m or len(m.group(1)) > MAX_IMAGE * 4 // 3 + 8:
        raise ApiError(400, "Invalid or too large image")
    try:
        data = base64.b64decode(m.group(1), validate=True)
    except ValueError:
        raise ApiError(400, "Invalid base64")
    ext = image_ext(data)
    if len(data) > MAX_IMAGE or not ext:
        raise ApiError(400, "Image must be png/jpeg/webp/gif, at most 10 MB")
    return data, ext


def save_images(data_urls):
    """Validate all first so a bad image leaves no orphans; returns saved file names."""
    decoded = [decode_image(u) for u in data_urls]
    UPLOADS.mkdir(parents=True, exist_ok=True)
    names = []
    for data, ext in decoded:
        names.append(f"{uuid.uuid4().hex[:12]}.{ext}")
        (UPLOADS / names[-1]).write_bytes(data)
    return names


# ---------- Spotify ----------
def spotify_get():
    return spotify_ctl.read_state() or {"running": False}


def spotify_post(body):
    a = body.get("action")
    if a in ("playpause", "next", "previous"):
        return spotify_ctl.command(a)
    if a in ("volume", "shuffle"):
        return spotify_ctl.command(a, value=body.get("value"))
    raise ApiError(400, "Unknown action")


def playlists_post(body):
    a = body.get("action")
    if a in ("add", "delete"):
        playlists.edit(body)
        if a == "add":
            spotify_api.refresh_async(playlists.items, force=False)  # fetch tracks for the new playlist
        return {"items": playlists.items_view()}
    lst = playlists.items()
    if a not in ("play", "random", "pick"):
        raise ApiError(400, "Unknown action")
    if not lst:
        raise ApiError(400, "No saved playlists")
    shuffle, reason, track, inc = body.get("shuffle", True), None, None, None
    if not isinstance(shuffle, bool):
        raise ApiError(400, "shuffle must be a boolean")
    if a == "play":
        item = next((p for p in lst if p["id"] == body.get("id")), None)
        if item is None: raise ApiError(404, "Playlist not found")
    elif a == "random":
        item, shuffle = random.choice(lst), True
    else:
        if body.get("mode") not in playlists.MODES: raise ApiError(400, "Invalid mode")
        choice = playlists.pick_track(lst, body["mode"])
        if choice:
            item, track, reason, inc = choice
        else:  # not connected, no cached tracks, or an invalid answer: v7 playlist-only pick
            item, reason = playlists.pick(lst, body["mode"])
            inc = playlists.included(lst)
            print("pick: included " + ", ".join(f"{i['name']}=0" for i in inc) + f" -> chose {item['name']} / - (playlist)",
                  file=sys.stderr, flush=True)
    if track:
        state = spotify_ctl.command("play_track", track_uri=track["uri"], context_uri=item["uri"], shuffle=shuffle)
    else:
        state = spotify_ctl.command("play_playlist", uri=item["uri"], shuffle=shuffle)
    out = {"mode": "track" if track else "playlist", "playlist": item, "track": track, "reason": reason, "spotify": state}
    if inc is not None: out["included"] = inc
    return out


GETS = {"/api/spotify": spotify_get, "/api/tasks": tasks.get, "/api/cigarettes": focus.cig_get,
        "/api/playlists": lambda: {"items": playlists.items_view()},
        "/api/spotify/auth": spotify_api.auth_state, "/api/chats": chats.list_all}
POSTS = {"/api/spotify": spotify_post, "/api/tasks": tasks.post, "/api/focus": focus.post, "/api/cigarettes": focus.cig_post,
         "/api/playlists": playlists_post,
         "/api/spotify/auth": lambda body: spotify_api.auth_post(body, playlists.items), "/api/chats": chats.post}


# ---------- HTTP ----------
class Handler(BaseHTTPRequestHandler):
    def send_body(self, status, body: bytes, ctype):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def emit(self, ev):
        self.wfile.write((json.dumps(ev, ensure_ascii=False) + "\n").encode())
        self.wfile.flush()

    def stream_chat(self, ctx):
        acc, err = [], None
        gen = chats.run_claude(ctx["model"], ctx["sid"], chats.build_prompt(ctx["text"], ctx["names"]))
        try:
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.emit({"type": "start", "chat_id": ctx["id"], "title": ctx["title"], "images": ctx["images"]})
            for ev in gen:
                if ev["type"] == "session": chats.set_session(ctx, ev["session_id"])
                elif ev["type"] == "delta": acc.append(ev["text"])
                elif ev["type"] == "error": err = ev["error"]
                self.emit(ev)
        except (BrokenPipeError, ConnectionResetError):
            err = "Stopped"  # client went away
        except Exception as e:
            err = f"Server error: {e}"[:500]
            try: self.emit({"type": "error", "error": err})
            except OSError: pass
        finally:
            gen.close()  # kills the claude process if still running
            chats.end(ctx, "".join(acc), err)

    def send_json(self, status, obj):
        self.send_body(status, json.dumps(obj, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def send_file(self, directory: Path, name: str):
        f = directory / name
        if "/" in name or "\\" in name or name in ("", ".", "..") or not f.is_file():
            raise ApiError(404, "Not found")
        self.send_body(200, f.read_bytes(), TYPES.get(f.suffix, "application/octet-stream"))

    def guard(self):
        if self.headers.get("Host") not in OK_HOSTS:
            raise ApiError(403, "Host not allowed")
        if self.command == "POST":
            if (self.headers.get("Content-Type") or "").split(";")[0].strip().lower() != "application/json":
                raise ApiError(415, "Content-Type must be application/json")
            origin = self.headers.get("Origin")
            if origin is not None and origin not in OK_ORIGINS:
                raise ApiError(403, "Origin not allowed")

    def route(self):
        try:
            self.guard()
            path = unquote(urlsplit(self.path).path)
            if self.command == "GET":
                if path == "/api/spotify/callback":  # top-level browser redirect from Spotify
                    q = {k: v[0] for k, v in parse_qs(urlsplit(self.path).query).items()}
                    ok, msg = spotify_api.handle_callback(q, playlists.items)
                    body = ("<p>Connected, you can close this tab.</p>" if ok else
                            f"<h1>Spotify login failed</h1><p>{html.escape(msg)}</p><p>Start again from Odak.</p>")
                    page = f"<!doctype html><meta charset=utf-8><title>Odak</title><body style='font-family:sans-serif'>{body}"
                    return self.send_body(200 if ok else 400, page.encode(), "text/html; charset=utf-8")
                if path in GETS: return self.send_json(200, GETS[path]())
                if path.startswith("/uploads/"):
                    name = path[len("/uploads/"):]
                    if not UPLOAD_RE.match(name): raise ApiError(404, "Not found")
                    return self.send_file(UPLOADS, name)
                if path.startswith("/fonts/"):  # the only subfolder of frontend/ that is served
                    name = path[len("/fonts/"):]
                    if not FONT_RE.fullmatch(name): raise ApiError(404, "Not found")
                    return self.send_file(FRONTEND / "fonts", name)
                if path.startswith("/api/chats/"):
                    cid = path[len("/api/chats/"):]
                    if not chats.ID_RE.fullmatch(cid): raise ApiError(404, "Not found")
                    return self.send_json(200, chats.get(cid))
                if path.startswith("/api/"): raise ApiError(404, "Not found")
                return self.send_file(FRONTEND, "index.html" if path == "/" else path[1:])
            if path not in POSTS and path != "/api/chat": raise ApiError(404, "Not found")
            n = int(self.headers.get("Content-Length") or -1)
            if n < 0: raise ApiError(411, "Content-Length required")
            if n > MAX_BODY: raise ApiError(413, "Request too large")
            try:
                body = json.loads(self.rfile.read(n))
            except ValueError:
                raise ApiError(400, "Invalid JSON")
            if not isinstance(body, dict): raise ApiError(400, "JSON body must be an object")
            if path == "/api/chat": return self.stream_chat(chats.begin(body, save_images))
            self.send_json(200, POSTS[path](body))
        except ApiError as e:
            self.send_json(e.status, {"error": str(e)})
        except subprocess.TimeoutExpired:
            self.send_json(504, {"error": "Timed out"})
        except Exception as e:  # last resort so the client always gets JSON
            self.send_json(500, {"error": f"Server error: {e}"[:500]})

    do_GET = do_POST = route

    def do_OPTIONS(self):  # no CORS, ever
        self.send_json(405, {"error": "Method not allowed"})

    def log_message(self, format, *args):
        pass


if __name__ == "__main__":
    spotify_api.start_background(playlists.items)
    print(f"Odak http://{HOST}:{PORT}")
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
