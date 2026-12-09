"""Backend-stored chats (index + one messages file per chat) and the claude stream-json bridge."""
import json, os, re, subprocess, threading, uuid
from datetime import datetime

from store import DATA, LOCK, UPLOADS, ApiError, load_json, save_json

CHATS_FILE, CHATS_DIR = DATA / "chats.json", DATA / "chats"
ID_RE = re.compile(r"[0-9a-f]{12}")
SESSION_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
MODELS = ("opus", "sonnet", "haiku")
MAX_TEXT = 20000
STREAMING = set()  # chat ids with a claude process running (guarded by LOCK)
SYSTEM = ("You are a general-purpose assistant. Reply in the user's language (default English); be short and clear. "
          "Write math as $...$ (inline) and $$...$$ (display), and code in ``` blocks with a language tag. "
          "Open attached images with the Read tool. You cannot edit files, run commands or access the internet — do not offer to.")


# ---------- claude bridge ----------
def to_event(line: str):
    """Map one claude stream-json line to an NDJSON event for the client, or None."""
    try:
        o = json.loads(line)
    except ValueError:
        return None
    if not isinstance(o, dict):
        return None
    t = o.get("type")
    if t == "system" and o.get("subtype") == "init" and o.get("session_id"):
        return {"type": "session", "session_id": o["session_id"]}
    if t == "stream_event":
        e = o.get("event") if isinstance(o.get("event"), dict) else {}
        d = e.get("delta") if isinstance(e.get("delta"), dict) else {}
        if e.get("type") == "content_block_delta" and d.get("type") == "text_delta":
            return {"type": "delta", "text": d.get("text", "")}
    if t == "result":
        if o.get("is_error"):
            return {"type": "error", "error": str(o.get("result") or "claude failed")[:500]}
        return {"type": "done", "session_id": o.get("session_id")}
    return None


def chat_cmd(model, sid):
    return (["claude", "-p"] + (["--resume", sid] if sid else []) + ["--model", model] +
            ["--restricted", "--strict-mcp-config", "--tools", "Read", "--allowedTools", "Read",
             "--permission-mode", "dontAsk", "--output-format", "stream-json", "--verbose",
             "--include-partial-messages", "--append-system-prompt", SYSTEM])


def build_prompt(text, names):
    if names:
        text += "\n\nAttached images (open with the Read tool):\n" + "\n".join(str(UPLOADS / n) for n in names)
    return text


def run_claude(model, sid, prompt):
    """Generator of client events (session/delta/done/error). Closing it kills the process."""
    proc, timer, timed_out, err = None, None, threading.Event(), []
    try:
        UPLOADS.mkdir(parents=True, exist_ok=True)
        env = {k: v for k, v in os.environ.items() if k != "ANTHROPIC_API_KEY"}
        try:
            proc = subprocess.Popen(chat_cmd(model, sid), cwd=UPLOADS, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                    stderr=subprocess.PIPE, text=True, env=env)
        except OSError:
            yield {"type": "error", "error": "Could not run the claude command"}
            return
        timer = threading.Timer(300, lambda: (timed_out.set(), proc.kill()))
        timer.start()
        reader = threading.Thread(target=lambda: err.append(proc.stderr.read()), daemon=True)
        reader.start()
        try:
            proc.stdin.write(prompt)
            proc.stdin.close()
        except OSError:
            pass  # process died early; the exit handling below reports it
        finished = False
        for line in proc.stdout:
            ev = to_event(line)
            if ev:
                finished = finished or ev["type"] in ("done", "error")
                yield ev
        proc.wait()
        reader.join(2)
        if not finished:
            msg = "Timed out (300 s)" if timed_out.is_set() else "".join(err).strip() or "claude failed"
            yield {"type": "error", "error": msg[:500]}
    finally:
        if timer: timer.cancel()
        if proc:
            if proc.poll() is None: proc.kill()
            proc.wait()


# ---------- store ----------
def now():
    return datetime.now().isoformat(timespec="seconds")


def derive_title(text):
    return " ".join(text.split())[:60].strip() or "Image"


def _find(lst, cid):
    return next((c for c in lst if c["id"] == cid), None)


def _add_msg(cid, role, text, images, err):
    path = CHATS_DIR / f"{cid}.json"
    data = load_json(path, {"messages": []})
    data.setdefault("messages", []).append({"role": role, "text": text, "images": images, "err": err})
    save_json(path, data)


def begin(body, save_images):
    """Validate a chat request, save images + user message, mark the chat streaming. Raises ApiError before any streaming."""
    cid, model = body.get("chat_id"), body.get("model") or "sonnet"
    text, images = body.get("text") or "", body.get("images") or []
    if cid is not None and not (isinstance(cid, str) and ID_RE.fullmatch(cid)):
        raise ApiError(400, "Invalid chat_id")
    if model not in MODELS:
        raise ApiError(400, "model must be opus, sonnet or haiku")
    if not isinstance(text, str) or len(text) > MAX_TEXT:
        raise ApiError(400, "text is invalid or longer than 20000 characters")
    if not isinstance(images, list) or len(images) > 5 or not all(isinstance(i, str) for i in images):
        raise ApiError(400, "images must be at most 5 data URLs")
    text = text.strip()
    if not text and not images:
        raise ApiError(400, "text or images required")
    held = None
    try:
        with LOCK:
            if cid is None:
                chat = {"id": uuid.uuid4().hex[:12], "title": derive_title(text), "model": model, "session_id": None,
                        "created": now(), "updated": now()}
            else:
                chat = _find(load_json(CHATS_FILE, []), cid)
                if chat is None: raise ApiError(404, "Chat not found")
                if cid in STREAMING: raise ApiError(409, "This chat is already waiting for a reply")
            held = chat["id"]
            STREAMING.add(held)
        names = save_images(images)
        urls = [f"/uploads/{n}" for n in names]
        with LOCK:
            lst = load_json(CHATS_FILE, [])
            if cid is not None:
                chat = _find(lst, cid)
                if chat is None: raise ApiError(404, "Chat not found")
            else:
                lst.append(chat)
            chat.update(model=model, updated=now())
            _add_msg(chat["id"], "user", text, urls, None)
            save_json(CHATS_FILE, lst)
    except BaseException:
        if held:
            with LOCK: STREAMING.discard(held)
        raise
    sid = chat["session_id"] if SESSION_RE.fullmatch(str(chat["session_id"])) else None
    return {"id": chat["id"], "title": chat["title"], "model": model, "sid": sid, "text": text,
            "names": names, "images": urls}


def set_session(ctx, sid):
    if not SESSION_RE.fullmatch(str(sid)):
        return
    with LOCK:
        lst = load_json(CHATS_FILE, [])
        chat = _find(lst, ctx["id"])
        if chat:
            chat.update(session_id=sid, updated=now())
            save_json(CHATS_FILE, lst)


def end(ctx, text, err):
    """Save the assistant message (whatever arrived) and release the streaming mark."""
    with LOCK:
        try:
            lst = load_json(CHATS_FILE, [])
            chat = _find(lst, ctx["id"])
            if chat:  # may have been deleted meanwhile
                chat.update(model=ctx["model"], updated=now())
                _add_msg(ctx["id"], "assistant", text, [], err)
                save_json(CHATS_FILE, lst)
        finally:
            STREAMING.discard(ctx["id"])


def _public(c):
    return {k: c[k] for k in ("id", "title", "model", "created", "updated")}


def list_all():
    with LOCK:
        lst = load_json(CHATS_FILE, [])
    return {"items": [_public(c) for c in sorted(lst, key=lambda c: c["updated"], reverse=True)]}


def get(cid):
    with LOCK:
        chat = _find(load_json(CHATS_FILE, []), cid)
        if chat is None: raise ApiError(404, "Chat not found")
        return {**_public(chat), "messages": load_json(CHATS_DIR / f"{cid}.json", {"messages": []}).get("messages", [])}


def post(body):
    a, cid = body.get("action"), body.get("id")
    if a not in ("rename", "delete"):
        raise ApiError(400, "Unknown action")
    if not (isinstance(cid, str) and ID_RE.fullmatch(cid)):
        raise ApiError(400, "Invalid id")
    title = body.get("title")
    title = title.strip() if isinstance(title, str) else ""
    if a == "rename" and not 1 <= len(title) <= 80:
        raise ApiError(400, "title must be 1-80 characters")
    with LOCK:
        lst = load_json(CHATS_FILE, [])
        chat = _find(lst, cid)
        if chat is None: raise ApiError(404, "Chat not found")
        if a == "rename":
            chat["title"] = title
        else:
            lst.remove(chat)
            (CHATS_DIR / f"{cid}.json").unlink(missing_ok=True)
        save_json(CHATS_FILE, lst)
    return list_all()
