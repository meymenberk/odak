"""Focus sessions -> cigarettes. Earned server-side, only for a session that really ran its full length."""
import time, uuid
from datetime import datetime

from store import DATA, LOCK, ApiError, load_json, save_json

CIG_FILE = DATA / "cigarettes.json"
LIMITS = {"etut": (1, 180), "block": (2, 360)}
EARNS = {"etut": 1, "block": 2}
ACTIVE = {}  # id -> (public dict, monotonic start); memory only, a restart cancels all
MAX_AGE, MAX_ACTIVE = 6 * 3600, 20


def _count():
    c = load_json(CIG_FILE, {"count": 0}).get("count")
    return c if isinstance(c, int) and c >= 0 else 0


def cig_get():
    with LOCK:
        return {"count": _count()}


def cig_post(body):
    if body.get("action") != "smoke":
        raise ApiError(400, "Unknown action")
    with LOCK:
        n = _count()
        if n == 0:
            raise ApiError(409, "Pack is empty")
        save_json(CIG_FILE, {"count": n - 1})
        return {"count": n - 1}


def post(body):
    a, sid = body.get("action"), body.get("id")
    with LOCK:
        if a == "start":
            kind, mins = body.get("kind"), body.get("minutes")
            if kind not in LIMITS or not isinstance(mins, int) or isinstance(mins, bool) \
                    or not LIMITS[kind][0] <= mins <= LIMITS[kind][1]:
                raise ApiError(400, "Invalid kind/minutes")
            pub = {"id": uuid.uuid4().hex[:12], "kind": kind, "minutes": mins,
                   "started": datetime.now().isoformat(timespec="seconds")}
            now = time.monotonic()
            for k in [k for k, (_, t0) in ACTIVE.items() if now - t0 > MAX_AGE]:
                del ACTIVE[k]
            while len(ACTIVE) >= MAX_ACTIVE:
                del ACTIVE[next(iter(ACTIVE))]  # dicts keep insertion order: oldest first
            ACTIVE[pub["id"]] = (pub, now)
            return pub
        if a == "cancel":
            ACTIVE.pop(sid, None)
            return {"ok": True}
        if a != "complete":
            raise ApiError(400, "Unknown action")
        if sid not in ACTIVE:
            raise ApiError(404, "No such active session")
        pub, t0 = ACTIVE[sid]
        if time.monotonic() - t0 < pub["minutes"] * 60 - 5:
            raise ApiError(409, "Session not finished yet")
        earned = EARNS[pub["kind"]]
        count = _count() + earned
        save_json(CIG_FILE, {"count": count})
        del ACTIVE[sid]
        return {"earned": earned, "count": count}
