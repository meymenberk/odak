"""Spotify Web API (read-only): PKCE login, token refresh, playlist track cache.

Network: ONLY https://accounts.spotify.com and https://api.spotify.com, 10 s timeouts, no redirects.
Tokens, codes and verifiers are never logged, returned by an endpoint, put in an error message or in a prompt.
"""
import base64, hashlib, json, os, re, secrets, socket, ssl, sys, threading, time, urllib.error, urllib.parse, urllib.request
from datetime import datetime

from store import DATA, LOCK, ApiError, load_json, save_json

AUTH_FILE, CACHE_FILE = DATA / "spotify_auth.json", DATA / "track_cache.json"
REDIRECT_URI = "http://127.0.0.1:8219/api/spotify/callback"
SCOPE = "playlist-read-private playlist-read-collaborative"
AUTHORIZE_URL, TOKEN_URL, API_BASE = ("https://accounts.spotify.com/authorize", "https://accounts.spotify.com/api/token",
                                      "https://api.spotify.com")
HOSTS = ("https://accounts.spotify.com/", "https://api.spotify.com/")
CLIENT_RE = re.compile(r"[0-9a-f]{32}")
TRACK_RE = re.compile(r"^spotify:track:[A-Za-z0-9]{22}$")
MAX_PAGES, REFRESH_EVERY = 20, 24 * 3600

_PENDING = {}  # state -> {"verifier", "client_id", "exp"}; in memory, single use
_PLOCK, _RUN, _TOKEN_LOCK, _STOP = threading.Lock(), threading.Lock(), threading.Lock(), threading.Event()


class QuotaExceeded(Exception):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None  # never follow a redirect (would forward the Authorization header)


def make_ssl_context():
    """One verifying TLS context. python.org builds ship no CA bundle, so look for one; never disable verification."""
    try:
        import certifi
        return ssl.create_default_context(cafile=certifi.where())
    except ImportError:
        pass
    ctx = ssl.create_default_context()
    cafile = ssl.get_default_verify_paths().cafile
    if (cafile and os.path.exists(cafile)) or ctx.cert_store_stats().get("x509_ca", 0) > 0:
        return ctx
    if os.path.exists("/etc/ssl/cert.pem"):  # macOS system bundle
        return ssl.create_default_context(cafile="/etc/ssl/cert.pem")
    return ctx  # no CA anywhere: requests fail with a clear "certificate verification failed" message


SSL_CONTEXT = make_ssl_context()
_OPENER = urllib.request.build_opener(_NoRedirect, urllib.request.HTTPSHandler(context=SSL_CONTEXT))
_LAST_ERROR = None  # last mapped failure reason, shown by GET /api/spotify/auth; cleared on success


def _log(msg):  # reasons only (exception type + mapped text), never secrets
    print(f"[spotify] {datetime.now().isoformat(timespec='seconds')} {msg}", file=sys.stderr, flush=True)


def _fail(msg):
    global _LAST_ERROR
    _LAST_ERROR = msg
    _log(msg)
    return msg


def _ok():
    global _LAST_ERROR
    _LAST_ERROR = None


def net_reason(exc):
    """Specific, non-secret text for a network failure (no URLs, no response bodies)."""
    reason = exc.reason if isinstance(exc, urllib.error.URLError) else exc
    if isinstance(reason, ssl.SSLCertVerificationError):
        return "TLS certificate verification failed (no CA bundle for this Python)"
    if isinstance(reason, ssl.SSLError):
        return f"TLS error: {getattr(reason, 'reason', None) or 'unknown'}"
    if isinstance(reason, (TimeoutError, socket.timeout)):
        return "Timed out reaching Spotify"
    if isinstance(reason, OSError):
        return f"Network error: {reason.strerror or type(reason).__name__}"
    return "Network error"


def _scrub(text, *secrets_):
    for sec in secrets_:
        if isinstance(sec, str) and len(sec) >= 4:
            text = text.replace(sec, "[redacted]")
    return text


def oauth_reason(prefix, status, body, *secrets_):
    """'<prefix>: invalid_grant – Invalid redirect URI' from a token-endpoint error body."""
    body = body if isinstance(body, dict) else {}
    parts = [str(body[k])[:200] for k in ("error", "error_description") if isinstance(body.get(k), str)]
    return _scrub(f"{prefix}: {' – '.join(parts)}" if parts else f"{prefix} (HTTP {status})", *secrets_)


def _http(url, form=None, token=None):
    """-> (status, headers, parsed JSON or None). Bodies are never logged."""
    if not url.startswith(HOSTS):
        raise ApiError(500, "Blocked host")
    headers = {}
    data = None
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        with _OPENER.open(urllib.request.Request(url, data=data, headers=headers), timeout=10) as r:
            status, hdrs, raw = r.status, r.headers, r.read(5_000_000)
    except urllib.error.HTTPError as e:
        status, hdrs, raw = e.code, e.headers, e.read(1_000_000)
    except (urllib.error.URLError, OSError) as e:
        reason = net_reason(e)
        inner = e.reason if isinstance(e, urllib.error.URLError) and isinstance(e.reason, BaseException) else e
        _log(f"{type(inner).__name__}: {reason}")
        raise ApiError(502, reason)
    try:
        body = json.loads(raw)
    except ValueError:
        body = None
    return status, hdrs, body


# ---------- auth store ----------
def _auth():
    with LOCK:
        return load_json(AUTH_FILE, {})


def _update(**changes):  # value None removes the key
    with LOCK:
        a = load_json(AUTH_FILE, {})
        for k, v in changes.items():
            if v is None: a.pop(k, None)
            else: a[k] = v
        save_json(AUTH_FILE, a)


def cache():
    with LOCK:
        return load_json(CACHE_FILE, {})


def connected():
    return bool(_auth().get("refresh_token"))


def auth_state():
    fetched = [e.get("fetched_at") for e in cache().values() if isinstance(e, dict) and e.get("fetched_at")]
    return {"configured": bool(_auth().get("client_id")), "connected": connected(), "redirect_uri": REDIRECT_URI,
            "last_refresh": max(fetched, default=None), "last_error": _LAST_ERROR}


# ---------- PKCE login ----------
def pkce_challenge(verifier):
    return base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()


def login():
    client_id = _auth().get("client_id")
    if not client_id:
        raise ApiError(409, "Set a Spotify client id first")
    verifier, state = secrets.token_urlsafe(48), secrets.token_urlsafe(24)  # 48 bytes -> 64 URL-safe chars
    with _PLOCK:
        now = time.time()
        for s in [s for s, p in _PENDING.items() if p["exp"] < now]:
            del _PENDING[s]
        while len(_PENDING) >= 10:
            del _PENDING[next(iter(_PENDING))]
        _PENDING[state] = {"verifier": verifier, "client_id": client_id, "exp": now + 600}
    query = urllib.parse.urlencode({"response_type": "code", "client_id": client_id, "redirect_uri": REDIRECT_URI,
                                    "code_challenge_method": "S256", "code_challenge": pkce_challenge(verifier),
                                    "state": state, "scope": SCOPE})
    return {"url": f"{AUTHORIZE_URL}?{query}"}


def _take_pending(state):
    if not isinstance(state, str):
        return None
    with _PLOCK:
        p = _PENDING.pop(state, None)  # popped even if expired or later rejected: single use
    return p if p and p["exp"] >= time.time() else None


def handle_callback(params, playlists_fn=None):
    """params: {"code","state","error"} (single strings). -> (ok, message). Messages never echo the request."""
    pending = _take_pending(params.get("state"))
    if pending is None:
        return False, _fail("This login link is invalid or expired")
    code = params.get("code")
    if params.get("error") or not isinstance(code, str) or not 0 < len(code) <= 2048:
        return False, _fail("Spotify login was cancelled")
    if _auth().get("client_id") != pending["client_id"]:
        return False, _fail("The client id changed during login")
    try:  # same REDIRECT_URI constant as in the authorize URL; verifier comes from the server-side pending entry
        status, _, body = _http(TOKEN_URL, form={"grant_type": "authorization_code", "code": code, "redirect_uri": REDIRECT_URI,
                                                 "client_id": pending["client_id"], "code_verifier": pending["verifier"]})
    except ApiError as e:
        return False, _fail(str(e))
    body = body if isinstance(body, dict) else {}
    if status != 200 or not body.get("access_token") or not body.get("refresh_token"):
        return False, _fail(oauth_reason("Spotify rejected the login", status, body, code, pending["verifier"],
                                                      *[_auth().get(k) for k in ("access_token", "refresh_token")]))
    _update(access_token=body["access_token"], refresh_token=body["refresh_token"],
            expires_at=time.time() + float(body.get("expires_in") or 3600))
    _ok()
    if playlists_fn:
        refresh_async(playlists_fn)
    return True, "Connected, you can close this tab."


def access_token():
    """A valid access token, refreshed if it expires within 60 s. invalid_grant drops the tokens."""
    with _TOKEN_LOCK:
        a = _auth()
        if not a.get("refresh_token"):
            raise ApiError(409, "Spotify is not connected")
        if a.get("access_token") and a.get("expires_at", 0) - 60 > time.time():
            return a["access_token"]
        status, _, body = _http(TOKEN_URL, form={"grant_type": "refresh_token", "refresh_token": a["refresh_token"],
                                                 "client_id": a.get("client_id", "")})
        body = body if isinstance(body, dict) else {}
        if status == 400 and body.get("error") == "invalid_grant":
            _update(access_token=None, refresh_token=None, expires_at=None)
            raise ApiError(409, _fail("Spotify login expired; connect again"))
        if status != 200 or not body.get("access_token"):
            raise ApiError(502, _fail(oauth_reason("Spotify token refresh failed", status, body,
                                                  a.get("refresh_token"), a.get("access_token"))))
        _update(access_token=body["access_token"], expires_at=time.time() + float(body.get("expires_in") or 3600),
                refresh_token=body.get("refresh_token") or a["refresh_token"])  # keep the old one if none returned
        _ok()
        return body["access_token"]


def auth_post(body, playlists_fn):
    a = body.get("action")
    if a == "set_client_id":
        cid = body.get("client_id")
        if not (isinstance(cid, str) and CLIENT_RE.fullmatch(cid)):
            raise ApiError(400, "client_id must be 32 lowercase hex characters")
        if cid != _auth().get("client_id"):
            _update(client_id=cid, access_token=None, refresh_token=None, expires_at=None)
            with _PLOCK: _PENDING.clear()
            _ok()
    elif a == "login":
        return login()
    elif a == "disconnect":
        _update(access_token=None, refresh_token=None, expires_at=None)
        with LOCK: save_json(CACHE_FILE, {})
        _ok()
    elif a == "refresh_tracks":
        if not connected():
            raise ApiError(409, "Spotify is not connected")
        refresh_async(playlists_fn)
    else:
        raise ApiError(400, "Unknown action")
    return auth_state()


# ---------- playlist tracks ----------
def pid_of(uri):
    return uri.rsplit(":", 1)[1]


def parse_items(entries):
    out = []
    for e in entries:
        t = e.get("item") or e.get("track") if isinstance(e, dict) else None  # new API: "item"; accept legacy "track"
        if not isinstance(t, dict) or t.get("type") != "track":
            continue  # null, episode, ...
        uri, name = t.get("uri"), t.get("name")
        if not (isinstance(uri, str) and TRACK_RE.match(uri) and isinstance(name, str)):
            continue  # local files have spotify:local: uris
        artists = ", ".join(a["name"] for a in t.get("artists") or [] if isinstance(a, dict) and isinstance(a.get("name"), str))
        out.append({"n": name[:200], "a": artists[:200], "u": uri})
    return out


def _api_get(path, token):
    for attempt in (0, 1):
        status, hdrs, body = _http(API_BASE + path, token=token)
        if status != 429:
            return status, body
        if "QUOTA_EXCEEDED" in json.dumps(body):
            raise QuotaExceeded()
        if attempt == 0:  # honor Retry-After once, at most 10 s
            try: wait = min(float(hdrs.get("Retry-After") or 1), 10)
            except ValueError: wait = 1
            time.sleep(max(wait, 0))
    return 429, body


def fetch_playlist(pid):
    """-> cache entry {"fetched_at","status","tracks"}. Raises QuotaExceeded / ApiError (token problems)."""
    token, tracks, status_name = access_token(), [], "ok"
    for page in range(MAX_PAGES):
        status, body = _api_get(f"/v1/playlists/{pid}/items?limit=50&offset={page * 50}", token)
        if page == 0 and status in (403, 404):  # Spotify-owned/editorial playlists: items are refused under Dev Mode
            status_name = "not_owned"
            break
        if status != 200 or not isinstance(body, dict):
            status_name = "error"
            break
        if "items" not in body:  # contents are only returned for playlists the user owns or collaborates on
            status_name = "not_owned" if page == 0 else status_name
            break
        tracks += parse_items(body["items"] if isinstance(body["items"], list) else [])
        if not body.get("next"):
            break
    return {"fetched_at": datetime.now().isoformat(timespec="seconds"), "status": status_name,
            "tracks": tracks if status_name == "ok" else []}


def _fresh(entry):
    try:
        return (datetime.now() - datetime.fromisoformat(entry["fetched_at"])).total_seconds() < REFRESH_EVERY
    except (KeyError, TypeError, ValueError):
        return False


def refresh_run(playlists_fn, force=True):
    """Refresh the track cache of all saved playlists; one run at a time."""
    if not connected() or not _RUN.acquire(blocking=False):
        return
    try:
        for p in playlists_fn():
            pid = pid_of(p["uri"])
            if not force and _fresh(cache().get(pid) or {}):
                continue
            try:
                entry = fetch_playlist(pid)
            except QuotaExceeded:
                _fail("Spotify API quota exceeded")
                break
            except ApiError as e:
                _fail(str(e))  # network or token trouble: stop the whole run, keep the old cache
                break
            with LOCK:
                c = load_json(CACHE_FILE, {})
                c[pid] = entry
                save_json(CACHE_FILE, c)
    finally:
        _RUN.release()


def refresh_async(playlists_fn, force=True):
    threading.Thread(target=refresh_run, args=(playlists_fn, force), daemon=True).start()


def start_background(playlists_fn):
    """At startup and then daily: refresh stale caches (a no-op while not connected)."""
    def loop():
        while True:
            try: refresh_run(playlists_fn, force=False)
            except Exception: pass  # never let the background thread die
            if _STOP.wait(REFRESH_EVERY): return
    threading.Thread(target=loop, daemon=True).start()
