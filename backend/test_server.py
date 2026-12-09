import re, http.client, io, socket, ssl, json, stat, tempfile, threading, unittest, urllib.error, urllib.parse
from datetime import datetime
from pathlib import Path
from http.server import ThreadingHTTPServer

import chats, focus, playlists, server, spotify_api, spotify_ctl, tasks
from unittest import mock


class Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def req(self, method, path, headers=None, body=None):
        c = http.client.HTTPConnection("127.0.0.1", self.srv.server_port)
        c.putrequest(method, path, skip_host=True)
        h = {"Host": "127.0.0.1:8219", **(headers or {})}
        if body is not None:
            h["Content-Length"] = str(len(body))
        for k, v in h.items():
            c.putheader(k, v)
        c.endheaders(body)
        r = c.getresponse()
        return r.status, r.read()

    def test_magic_bytes(self):
        self.assertEqual(server.image_ext(b"\x89PNG\r\n\x1a\n0000"), "png")
        self.assertEqual(server.image_ext(b"\xff\xd8\xff\xe0"), "jpg")
        self.assertEqual(server.image_ext(b"RIFF\0\0\0\0WEBPVP8 "), "webp")
        self.assertEqual(server.image_ext(b"GIF89a.."), "gif")
        self.assertIsNone(server.image_ext(b"<svg></svg>"))

    def test_upload_regex(self):
        ok = "0123456789ab.png"
        self.assertTrue(server.UPLOAD_RE.match(ok))
        for bad in ("0123456789AB.png", "0123456789ab.svg", "../0123456789ab.png", "abc.png", "0123456789ab.png/x"):
            self.assertFalse(server.UPLOAD_RE.match(bad), bad)

    def test_host_rejected(self):
        self.assertEqual(self.req("GET", "/api/tasks", {"Host": "evil.com"})[0], 403)
        self.assertEqual(self.req("GET", "/api/tasks")[0], 200)

    def test_origin_and_content_type(self):
        body = json.dumps({"mode": "hint"}).encode()
        ct = {"Content-Type": "application/json"}
        self.assertEqual(self.req("POST", "/api/chat", {**ct, "Origin": "http://evil.com"}, body)[0], 403)
        self.assertEqual(self.req("POST", "/api/chat", {"Content-Type": "text/plain"}, body)[0], 415)
        self.assertEqual(self.req("POST", "/api/chat", {**ct, "Origin": "http://localhost:8219"}, body)[0], 400)

    def test_static_traversal(self):
        for p in ("/../backend/server.py", "/%2e%2e/backend/server.py", "/..%2fbackend%2fserver.py"):
            self.assertEqual(self.req("GET", p)[0], 404, p)

    # ---- chats (v4) ----
    def chats_env(self, events):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        d = Path(tmp.name)
        calls = []

        def fake(model, sid, prompt):  # stands in for the claude process
            calls.append((model, sid, prompt))
            yield from events

        for patch in (mock.patch.object(chats, "CHATS_FILE", d / "chats.json"),
                      mock.patch.object(chats, "CHATS_DIR", d / "chats"),
                      mock.patch.object(chats, "run_claude", fake)):
            patch.start()
            self.addCleanup(patch.stop)
        chats.STREAMING.clear()
        return calls

    def chat(self, **body):
        st, raw = self.req("POST", "/api/chat", {"Content-Type": "application/json"}, json.dumps(body).encode())
        return st, [json.loads(x) for x in raw.decode().splitlines()] if st == 200 else json.loads(raw)

    def getj(self, path):
        st, raw = self.req("GET", path)
        return st, json.loads(raw)

    def postj(self, path, **body):
        st, raw = self.req("POST", path, {"Content-Type": "application/json"}, json.dumps(body).encode())
        return st, json.loads(raw)

    SID = "123e4567-e89b-12d3-a456-426614174000"

    def test_chat_create_stream_resume(self):
        calls = self.chats_env([{"type": "session", "session_id": self.SID}, {"type": "delta", "text": "Hel"},
                                {"type": "delta", "text": "lo"}, {"type": "done", "session_id": self.SID}])
        st, evs = self.chat(text="  hello   world ", model="haiku")
        self.assertEqual(st, 200)
        self.assertEqual([e["type"] for e in evs], ["start", "session", "delta", "delta", "done"])
        cid = evs[0]["chat_id"]
        self.assertEqual((evs[0]["title"], evs[0]["images"]), ("hello world", []))
        self.assertEqual(calls[0][:2], ("haiku", None))
        _, c = self.getj(f"/api/chats/{cid}")
        self.assertEqual([(m["role"], m["text"], m["err"]) for m in c["messages"]],
                         [("user", "hello   world", None), ("assistant", "Hello", None)])
        self.assertNotIn("session_id", self.getj("/api/chats")[1]["items"][0])
        self.assertEqual(chats.SESSION_RE.fullmatch(chats.load_json(chats.CHATS_FILE, [])[0]["session_id"]).group(), self.SID)
        self.chat(chat_id=cid, text="devam")  # default model, resumes stored session
        self.assertEqual(calls[1][:2], ("sonnet", self.SID))
        self.assertEqual(len(self.getj(f"/api/chats/{cid}")[1]["messages"]), 4)
        self.assertEqual(chats.STREAMING, set())

    def test_chat_error_keeps_partial_text(self):
        self.chats_env([{"type": "delta", "text": "partial"}, {"type": "error", "error": "boom"}])
        cid = self.chat(text="x")[1][0]["chat_id"]
        m = self.getj(f"/api/chats/{cid}")[1]["messages"][1]
        self.assertEqual((m["text"], m["err"]), ("partial", "boom"))
        self.assertEqual(chats.STREAMING, set())

    def test_chat_disconnect_saves_durduruldu(self):
        self.chats_env([])
        ctx = chats.begin({"text": "x"}, lambda imgs: [])
        self.assertIn(ctx["id"], chats.STREAMING)
        chats.end(ctx, "part", "Stopped")
        m = chats.get(ctx["id"])["messages"][1]
        self.assertEqual((m["text"], m["err"]), ("part", "Stopped"))
        self.assertEqual(chats.STREAMING, set())

    def test_chat_errors(self):
        self.chats_env([{"type": "done", "session_id": None}])
        self.assertEqual(self.chat(chat_id="0" * 12, text="x")[0], 404)
        self.assertEqual(self.chat(chat_id="XYZ", text="x")[0], 400)
        self.assertEqual(self.chat(model="gpt", text="x")[0], 400)
        cid = self.chat(text="x")[1][0]["chat_id"]
        chats.STREAMING.add(cid)
        st, body = self.chat(chat_id=cid, text="y")
        self.assertEqual((st, body["error"]), (409, "This chat is already waiting for a reply"))
        self.assertIn(cid, chats.STREAMING)  # the 409 must not release the other stream's mark

    def test_titles(self):
        self.assertEqual(chats.derive_title("a \n\t b   c"), "a b c")
        self.assertEqual(chats.derive_title("x" * 100), "x" * 60)
        self.assertEqual(chats.derive_title("   "), "Image")
        self.chats_env([{"type": "done", "session_id": None}])
        png = "data:image/png;base64,iVBORw0KGgo="  # png magic bytes only; enough for the validator
        with mock.patch.object(server, "UPLOADS", Path(tempfile.mkdtemp())):
            st, evs = self.chat(text="", images=[png])
        self.assertEqual((st, evs[0]["title"], len(evs[0]["images"])), (200, "Image", 1))

    def test_rename_delete(self):
        self.chats_env([{"type": "done", "session_id": None}])
        cid = self.chat(text="x")[1][0]["chat_id"]
        self.assertEqual(self.postj("/api/chats", action="rename", id=cid, title="  ")[0], 400)
        self.assertEqual(self.postj("/api/chats", action="rename", id=cid, title="x" * 81)[0], 400)
        self.assertEqual(self.postj("/api/chats", action="rename", id="0" * 12, title="a")[0], 404)
        st, body = self.postj("/api/chats", action="rename", id=cid, title=" Yeni ad ")
        self.assertEqual(body["items"][0]["title"], "Yeni ad")
        self.assertTrue((chats.CHATS_DIR / f"{cid}.json").exists())
        self.assertEqual(self.postj("/api/chats", action="delete", id=cid)[1], {"items": []})
        self.assertFalse((chats.CHATS_DIR / f"{cid}.json").exists())
        self.assertEqual(self.getj(f"/api/chats/{cid}")[0], 404)
        self.assertEqual(self.getj("/api/chats/..%2f..%2fetc")[0], 404)

    def test_fonts_subfolder(self):
        fonts = server.FRONTEND / "fonts"
        with tempfile.TemporaryDirectory() as d, mock.patch.object(server, "FRONTEND", Path(d)):
            (Path(d) / "fonts").mkdir()
            (Path(d) / "fonts" / "fonts.css").write_text("a{}")
            (Path(d) / "fonts" / "f.woff2").write_bytes(b"wOF2")
            (Path(d) / "fonts" / "x.js").write_text("1")
            (Path(d) / "server.py").write_text("secret")
            ctype = lambda p: (lambda c: (c.request("GET", p, headers={"Host": "127.0.0.1:8219"}), (lambda r: (r.status, r.getheader("Content-Type")))(c.getresponse()))[1])(
                http.client.HTTPConnection("127.0.0.1", self.srv.server_port))
            self.assertEqual(ctype("/fonts/fonts.css"), (200, "text/css; charset=utf-8"))
            self.assertEqual(ctype("/fonts/f.woff2"), (200, "font/woff2"))
            for bad in ("/fonts/../server.py", "/fonts/x.js", "/fonts/%2e%2e/server.py", "/fonts/a/b.css", "/fonts/"):
                self.assertEqual(ctype(bad)[0], 404, bad)

    def test_spotify_callback_endpoint(self):
        st, body = self.req("GET", "/api/spotify/callback?code=SECRETCODE&state=<script>")
        self.assertEqual(st, 400)
        self.assertNotIn(b"SECRETCODE", body)
        self.assertNotIn(b"<script>", body)
        self.assertIn(b"Spotify login failed", body)
        self.assertIn(b"Start again from Odak.", body)
        self.assertEqual(self.req("GET", "/api/spotify/callback?code=1&state=2", {"Host": "evil.com"})[0], 403)
        st, body = self.getj("/api/spotify/auth")
        self.assertEqual(set(body), {"configured", "connected", "redirect_uri", "last_refresh", "last_error"})

    def test_upload_validation(self):
        with self.assertRaises(server.ApiError):
            server.save_images(["data:image/png;base64,PHN2Zz48L3N2Zz4="])  # svg bytes

    def test_session_id_regex(self):
        self.assertTrue(chats.SESSION_RE.fullmatch("123e4567-e89b-12d3-a456-426614174000"))
        for bad in ("--resume", "", "123e4567-e89b-12d3-a456-426614174000\n", "x" * 36):
            self.assertFalse(chats.SESSION_RE.fullmatch(bad), bad)

    def test_chat_validation(self):
        ct = {"Content-Type": "application/json"}
        for body in ({"text": "  "}, {"text": "hi", "chat_id": "--resume"}, {"text": "hi", "model": "gpt"}, {"images": ["data:x"] * 6},
                     {"images": ["data:image/png;base64,PHN2Zz48L3N2Zz4="]}, {"text": 5}):
            self.assertEqual(self.req("POST", "/api/chat", ct, json.dumps(body).encode())[0], 400, body)

    def test_to_event(self):
        sid = "123e4567-e89b-12d3-a456-426614174000"
        j = json.dumps
        self.assertEqual(chats.to_event(j({"type": "system", "subtype": "init", "session_id": sid})),
                         {"type": "session", "session_id": sid})
        delta = {"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": "Hel"}}}
        self.assertEqual(chats.to_event(j(delta)), {"type": "delta", "text": "Hel"})
        self.assertIsNone(chats.to_event(j({"type": "stream_event", "event": {"type": "message_start"}})))
        self.assertEqual(chats.to_event(j({"type": "result", "is_error": False, "session_id": sid})),
                         {"type": "done", "session_id": sid})
        self.assertEqual(chats.to_event(j({"type": "result", "is_error": True, "result": "Credit balance is too low"})),
                         {"type": "error", "error": "Credit balance is too low"})
        self.assertIsNone(chats.to_event("not json"))


class TasksTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        tasks.TASKS_FILE = Path(self.tmp.name) / "data" / "tasks.json"

    def test_add_toggle_delete_persist(self):
        t = tasks.post({"action": "add", "text": " yaz "})["items"][0]
        self.assertEqual((t["text"], t["done"]), ("yaz", False))
        self.assertTrue(tasks.post({"action": "toggle", "id": t["id"], "done": True})["items"][0]["done"])
        self.assertEqual(tasks.get()["items"][0]["id"], t["id"])  # re-read from disk
        self.assertEqual(tasks.post({"action": "delete", "id": t["id"]})["items"], [])
        self.assertEqual(tasks.get(), {"items": []})

    def test_errors(self):
        for body, code in (({"action": "add", "text": "  "}, 400), ({"action": "add", "text": "x" * 501}, 400),
                           ({"action": "nope"}, 400), ({"action": "toggle", "id": "zzz", "done": True}, 404),
                           ({"action": "delete", "id": "zzz"}, 404)):
            with self.assertRaises(server.ApiError) as cm:
                tasks.post(body)
            self.assertEqual(cm.exception.status, code, body)

    def test_corrupt_file_kept_as_bad(self):
        tasks.TASKS_FILE.parent.mkdir()
        tasks.TASKS_FILE.write_text("{oops")
        self.assertEqual(tasks.get(), {"items": []})
        self.assertEqual(tasks.TASKS_FILE.with_name("tasks.json.bad").read_text(), "{oops")


class Resp:
    def __init__(self, body=None, status=200, headers=None):
        self.status, self.headers = status, headers or {}
        self._raw = body if isinstance(body, bytes) else json.dumps(body).encode()

    def read(self, n=-1):
        return self._raw

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def http_error(status, body, headers=None):
    return urllib.error.HTTPError("https://api.spotify.com/x", status, "err", headers or {}, io.BytesIO(json.dumps(body).encode()))


PID = "37i9dQZF1DXc8kgYqQLMfH"
TID = "4uLU6hMCjMI75M1A2tKUQC"


def track_entry(key="item", uri=f"spotify:track:{TID}", type_="track", name="Song", artists=("A", "B")):
    return {key: {"type": type_, "uri": uri, "name": name, "artists": [{"name": a} for a in artists]}}


class SpotifyApiTests(unittest.TestCase):
    CID = "0123456789abcdef0123456789abcdef"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        d = Path(self.tmp.name)
        self.calls, self.queue, self.logs = [], [], []
        spotify_api._LAST_ERROR = None

        def fake_open(req, timeout=None):
            self.calls.append(req)
            r = self.queue.pop(0)
            if isinstance(r, Exception): raise r
            return r

        for p in (mock.patch.object(spotify_api, "AUTH_FILE", d / "data" / "spotify_auth.json"),
                  mock.patch.object(spotify_api, "CACHE_FILE", d / "data" / "track_cache.json"),
                  mock.patch.object(spotify_api._OPENER, "open", fake_open),
                  mock.patch.object(spotify_api.time, "sleep"),
                  mock.patch.object(spotify_api, "_log", self.logs.append)):
            p.start()
            self.addCleanup(p.stop)
        spotify_api._PENDING.clear()

    def form(self, i=-1):
        return dict(urllib.parse.parse_qsl(self.calls[i].data.decode()))

    def connect(self, access="SECRET_ACCESS", refresh="SECRET_REFRESH", expires_in=3600):
        spotify_api._update(client_id=self.CID, access_token=access, refresh_token=refresh,
                            expires_at=spotify_api.time.time() + expires_in)

    # ---- PKCE / login ----
    def test_pkce_challenge_rfc7636_vector(self):
        self.assertEqual(spotify_api.pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
                         "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")

    def test_login_url(self):
        with self.assertRaises(server.ApiError) as cm:
            spotify_api.login()
        self.assertEqual(cm.exception.status, 409)
        spotify_api.auth_post({"action": "set_client_id", "client_id": self.CID}, lambda: [])
        url = spotify_api.login()["url"]
        self.assertTrue(url.startswith("https://accounts.spotify.com/authorize?"))
        q = dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(url).query))
        pending = spotify_api._PENDING[q["state"]]
        self.assertEqual(len(pending["verifier"]), 64)
        self.assertEqual(q["code_challenge"], spotify_api.pkce_challenge(pending["verifier"]))
        self.assertEqual((q["response_type"], q["code_challenge_method"], q["client_id"], q["redirect_uri"], q["scope"]),
                         ("code", "S256", self.CID, spotify_api.REDIRECT_URI, spotify_api.SCOPE))

    def test_client_id_validation_and_token_clearing(self):
        for bad in ("", "ABC", "g" * 32, "a" * 31, None, 5):
            with self.assertRaises(server.ApiError, msg=bad):
                spotify_api.auth_post({"action": "set_client_id", "client_id": bad}, lambda: [])
        self.connect()
        spotify_api.auth_post({"action": "set_client_id", "client_id": "f" * 32}, lambda: [])
        self.assertFalse(spotify_api.connected())  # changing the client id clears the tokens

    def start_login(self):
        spotify_api._update(client_id=self.CID)
        return dict(urllib.parse.parse_qsl(urllib.parse.urlsplit(spotify_api.login()["url"]).query))["state"]

    def test_state_single_use_and_expiry(self):
        state = self.start_login()
        self.queue.append(Resp({"access_token": "SECRET_ACCESS", "refresh_token": "SECRET_REFRESH", "expires_in": 3600}))
        ok, msg = spotify_api.handle_callback({"code": "c0de", "state": state})
        self.assertTrue(ok, msg)
        f = self.form()
        self.assertEqual((f["grant_type"], f["code"], f["client_id"], f["redirect_uri"]),
                         ("authorization_code", "c0de", self.CID, spotify_api.REDIRECT_URI))
        self.assertEqual(spotify_api.pkce_challenge(f["code_verifier"]).count("="), 0)
        self.assertTrue(spotify_api.connected())
        self.assertFalse(spotify_api.handle_callback({"code": "c0de", "state": state})[0])  # replay
        state2 = self.start_login()
        spotify_api._PENDING[state2]["exp"] = 0  # expired
        n = len(self.calls)
        self.assertFalse(spotify_api.handle_callback({"code": "c", "state": state2})[0])
        self.assertFalse(spotify_api.handle_callback({"code": "c", "state": "nope"})[0])
        self.assertFalse(spotify_api.handle_callback({"code": "c"})[0])
        self.assertEqual(len(self.calls), n)  # nothing was sent to Spotify
        self.assertEqual(spotify_api._PENDING, {})

    def test_callback_denied_or_rejected(self):
        state = self.start_login()
        self.assertFalse(spotify_api.handle_callback({"error": "access_denied", "state": state})[0])
        state = self.start_login()
        self.queue.append(http_error(400, {"error": "invalid_grant"}))
        ok, msg = spotify_api.handle_callback({"code": "x", "state": state})
        self.assertFalse(ok)
        self.assertFalse(spotify_api.connected())

    # ---- storage / secrecy ----
    def test_auth_file_mode_0600_after_write_and_rewrite(self):
        self.connect()
        mode = lambda: stat.S_IMODE(spotify_api.AUTH_FILE.stat().st_mode)
        self.assertEqual(mode(), 0o600)
        spotify_api.AUTH_FILE.chmod(0o644)
        spotify_api._update(access_token="other")
        self.assertEqual(mode(), 0o600)

    def test_tokens_never_leak(self):
        self.connect()
        outputs = [json.dumps(spotify_api.auth_state()), json.dumps(spotify_api.auth_post({"action": "set_client_id", "client_id": self.CID}, lambda: []))]
        self.connect(expires_in=-10)  # force a refresh and make it fail in various ways
        for resp in (Resp({"error": "boom", "error_description": "SECRET_REFRESH"}, 500),
                     http_error(500, {"error": "SECRET_ACCESS"}), urllib.error.URLError("SECRET_REFRESH")):
            self.queue.append(resp if not isinstance(resp, Resp) else http_error(500, {"error": "SECRET_ACCESS"}))
            with self.assertRaises(server.ApiError) as cm:
                spotify_api.access_token()
            outputs.append(str(cm.exception))
        state = self.start_login()
        self.queue.append(http_error(400, {"error_description": "SECRET_REFRESH"}))
        outputs.append(spotify_api.handle_callback({"code": "SECRET_CODE", "state": state})[1])
        outputs.append(json.dumps(playlists.items_view()))
        outputs.append(json.dumps(spotify_api.cache()))
        outputs += self.logs + [json.dumps(spotify_api.auth_state())]
        for o in outputs:
            for secret in ("SECRET_ACCESS", "SECRET_REFRESH", "SECRET_CODE", self.CID):
                self.assertNotIn(secret, o)

    # ---- token refresh ----
    def test_refresh_keeps_old_refresh_token(self):
        self.connect(expires_in=30)  # < 60 s left -> refresh
        self.queue.append(Resp({"access_token": "NEW", "expires_in": 3600}))
        self.assertEqual(spotify_api.access_token(), "NEW")
        f = self.form()
        self.assertEqual((f["grant_type"], f["refresh_token"], f["client_id"]), ("refresh_token", "SECRET_REFRESH", self.CID))
        self.assertEqual(spotify_api._auth()["refresh_token"], "SECRET_REFRESH")
        self.assertEqual(spotify_api.access_token(), "NEW")  # still valid: no further call
        self.assertEqual(len(self.calls), 1)
        spotify_api._update(expires_at=0)
        self.queue.append(Resp({"access_token": "N2", "refresh_token": "R2", "expires_in": 3600}))
        spotify_api.access_token()
        self.assertEqual(spotify_api._auth()["refresh_token"], "R2")

    def test_invalid_grant_drops_tokens(self):
        self.connect(expires_in=-5)
        self.queue.append(http_error(400, {"error": "invalid_grant"}))
        with self.assertRaises(server.ApiError):
            spotify_api.access_token()
        self.assertFalse(spotify_api.connected())
        self.assertEqual(spotify_api.auth_state()["configured"], True)

    # ---- TLS + error reasons ----
    def test_ssl_context_verifies(self):
        for ctx in (spotify_api.SSL_CONTEXT, spotify_api.make_ssl_context()):
            self.assertEqual(ctx.verify_mode, ssl.CERT_REQUIRED)
            self.assertTrue(ctx.check_hostname)
        https = [h for h in spotify_api._OPENER.handlers if isinstance(h, urllib.request.HTTPSHandler)]
        self.assertEqual(len(https), 1)
        self.assertIs(https[0]._context, spotify_api.SSL_CONTEXT)

    def test_ssl_context_falls_back_to_system_bundle(self):
        empty = mock.Mock(verify_mode=ssl.CERT_REQUIRED, check_hostname=True)
        empty.cert_store_stats.return_value = {"x509_ca": 0}
        created = []
        real = ssl.create_default_context

        def fake_create(*a, **kw):
            created.append(kw)
            return empty if not kw else real()  # only the first (default) context is "empty"

        no_cafile = ssl.DefaultVerifyPaths(None, None, "", "", "", "")
        with mock.patch.dict("sys.modules", {"certifi": None}), mock.patch.object(ssl, "create_default_context", fake_create), \
                mock.patch.object(ssl, "get_default_verify_paths", return_value=no_cafile), \
                mock.patch.object(spotify_api.os.path, "exists", lambda p: p == "/etc/ssl/cert.pem"):
            spotify_api.make_ssl_context()
        self.assertEqual(created, [{}, {"cafile": "/etc/ssl/cert.pem"}])

    def test_net_reason_mapping(self):
        uerr = urllib.error.URLError
        self.assertEqual(spotify_api.net_reason(uerr(ssl.SSLCertVerificationError(1, "x"))),
                         "TLS certificate verification failed (no CA bundle for this Python)")
        e = ssl.SSLError(1, "boom")
        e.reason = "WRONG_VERSION_NUMBER"
        self.assertEqual(spotify_api.net_reason(uerr(e)), "TLS error: WRONG_VERSION_NUMBER")
        self.assertEqual(spotify_api.net_reason(uerr(socket.timeout("t"))), "Timed out reaching Spotify")
        self.assertEqual(spotify_api.net_reason(TimeoutError()), "Timed out reaching Spotify")
        self.assertEqual(spotify_api.net_reason(uerr(socket.gaierror(8, "nodename nor servname provided"))),
                         "Network error: nodename nor servname provided")
        self.assertEqual(spotify_api.net_reason(uerr("SECRET_REFRESH")), "Network error")

    def test_http_maps_and_logs_network_errors(self):
        self.queue.append(urllib.error.URLError(ssl.SSLCertVerificationError(1, "unable to get local issuer certificate")))
        with self.assertRaises(server.ApiError) as cm:
            spotify_api._http("https://accounts.spotify.com/api/token", form={"code": "SECRET_CODE"})
        self.assertEqual(str(cm.exception), "TLS certificate verification failed (no CA bundle for this Python)")
        self.assertTrue(any("SSLCertVerificationError" in line for line in self.logs))
        self.assertFalse(any("SECRET_CODE" in line or "http" in line for line in self.logs))

    def test_callback_reports_spotify_reason_and_last_error(self):
        state = self.start_login()
        self.queue.append(http_error(400, {"error": "invalid_grant", "error_description": "Invalid redirect URI"}))
        ok, msg = spotify_api.handle_callback({"code": "SECRET_CODE", "state": state})
        self.assertEqual((ok, msg), (False, "Spotify rejected the login: invalid_grant \u2013 Invalid redirect URI"))
        self.assertEqual(spotify_api.auth_state()["last_error"], msg)
        state = self.start_login()
        self.queue.append(urllib.error.URLError(ssl.SSLCertVerificationError(1, "x")))
        self.assertIn("TLS certificate verification failed", spotify_api.handle_callback({"code": "c", "state": state})[1])
        state = self.start_login()
        self.queue.append(Resp({"access_token": "A", "refresh_token": "R", "expires_in": 3600}))
        self.assertEqual(spotify_api.handle_callback({"code": "c", "state": state}), (True, "Connected, you can close this tab."))
        self.assertIsNone(spotify_api.auth_state()["last_error"])  # cleared on success

    def test_only_spotify_hosts(self):
        with self.assertRaises(server.ApiError):
            spotify_api._http("https://evil.example/x")
        self.assertEqual(self.calls, [])

    # ---- items ----
    def test_parse_items(self):
        entries = [track_entry("item"), track_entry("track", uri="spotify:track:" + "b" * 22, name="Legacy"),
                   track_entry(type_="episode"), track_entry(uri="spotify:local:a:b:c:1"), {"item": None}, None,
                   {"item": {"type": "track", "uri": "spotify:track:short", "name": "x"}}]
        self.assertEqual(spotify_api.parse_items(entries),
                         [{"n": "Song", "a": "A, B", "u": f"spotify:track:{TID}"},
                          {"n": "Legacy", "a": "A, B", "u": "spotify:track:" + "b" * 22}])

    def test_fetch_playlist_ok_pages_and_not_owned(self):
        self.connect()
        self.queue += [Resp({"items": [track_entry()], "next": "https://api.spotify.com/..."}), Resp({"items": [track_entry("track")], "next": None})]
        e = spotify_api.fetch_playlist(PID)
        self.assertEqual((e["status"], len(e["tracks"])), ("ok", 2))
        self.assertTrue(self.calls[0].full_url.endswith(f"/v1/playlists/{PID}/items?limit=50&offset=0"))
        self.assertTrue(self.calls[1].full_url.endswith("limit=50&offset=50"))
        self.assertEqual(self.calls[0].get_header("Authorization"), "Bearer SECRET_ACCESS")
        self.queue.append(Resp({"id": PID, "name": "metadata only"}))  # no "items" field
        e = spotify_api.fetch_playlist(PID)
        self.assertEqual((e["status"], e["tracks"]), ("not_owned", []))

    def test_fetch_429_retry_after_once_then_error(self):
        self.connect()
        self.queue += [http_error(429, {}, {"Retry-After": "30"}), Resp({"items": [track_entry()]})]
        self.assertEqual(spotify_api.fetch_playlist(PID)["status"], "ok")
        spotify_api.time.sleep.assert_called_with(10)  # capped at 10 s
        self.queue += [http_error(429, {}, {"Retry-After": "1"}), http_error(429, {}, {"Retry-After": "1"})]
        self.assertEqual(spotify_api.fetch_playlist(PID)["status"], "error")

    def test_quota_exceeded_stops_run(self):
        self.connect()
        lst = [{"uri": "spotify:playlist:" + PID}, {"uri": "spotify:playlist:" + "a" * 22}]
        self.queue.append(http_error(429, {"error": {"status": 429, "reason": "QUOTA_EXCEEDED"}}))
        spotify_api.refresh_run(lambda: lst)
        self.assertEqual(len(self.calls), 1)  # second playlist never requested
        self.assertEqual(spotify_api.cache(), {})

    def test_refresh_run_writes_cache_and_skips_fresh(self):
        self.connect()
        lst = [{"uri": "spotify:playlist:" + PID}]
        self.queue.append(Resp({"items": [track_entry()]}))
        spotify_api.refresh_run(lambda: lst)
        self.assertEqual(spotify_api.cache()[PID]["status"], "ok")
        spotify_api.refresh_run(lambda: lst, force=False)  # fresh: no request
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(spotify_api.auth_state()["last_refresh"], spotify_api.cache()[PID]["fetched_at"])

    def test_items_view_status(self):
        pl = {"id": "a" * 12, "name": "Lofi", "uri": "spotify:playlist:" + PID}
        with mock.patch.object(playlists, "items", lambda: [dict(pl)]):
            self.assertEqual(playlists.items_view()[0]["tracks_status"], "not_connected")
            self.connect()
            self.assertEqual(playlists.items_view()[0]["tracks_status"], "pending")
            with spotify_api.LOCK:
                spotify_api.save_json(spotify_api.CACHE_FILE, {PID: {"status": "ok", "tracks": [1, 2, 3]}})
            v = playlists.items_view()[0]
            self.assertEqual((v["tracks"], v["tracks_status"]), (3, "ok"))

    # ---- pick v8 ----
    def sample(self):
        item = {"id": "a" * 12, "name": "Lofi", "uri": "spotify:playlist:" + PID}
        other = {"id": "b" * 12, "name": "Rock", "uri": "spotify:playlist:" + "c" * 22}
        tr = {"n": "Song", "a": "A, B", "u": f"spotify:track:{TID}"}
        return item, other, {"Lofi": item, "Rock": other}, {item["id"]: [tr]}

    def test_json_pick_validation(self):
        item, other, names, samples = self.sample()
        good = f'Sure!\n```json\n{{"playlist": "Lofi", "track_uri": "spotify:track:{TID}", "reason": "Because it is calm."}}\n```'
        i, track, reason = playlists.parse_json_pick(good, names, samples)
        self.assertEqual((i, track, reason), (item, {"name": "Song", "artist": "A, B", "uri": f"spotify:track:{TID}"}, "it is calm"))
        i, track, _ = playlists.parse_json_pick('{"playlist": "Rock", "track_uri": null, "reason": "loud"}', names, samples)
        self.assertEqual((i, track), (other, None))  # playlist without track list: null track is fine
        foreign = "spotify:track:" + "z" * 22
        for bad in (f'{{"playlist": "Lofi", "track_uri": "{foreign}", "reason": "x"}}',          # not in that playlist's sample
                    f'{{"playlist": "Rock", "track_uri": "spotify:track:{TID}", "reason": "x"}}',  # track of another playlist
                    f'{{"playlist": "Nope", "track_uri": null, "reason": "x"}}',                  # unknown playlist
                    '{"playlist": "Lofi", "track_uri": 5, "reason": "x"}', '{"playlist": "Lofi", "track_uri": null}',
                    '{"playlist": "Lofi", "track_uri": null, "reason": "."}', "no json here", "[1,2]", ""):
            with self.assertRaises(ValueError, msg=bad):
                playlists.parse_json_pick(bad, names, samples)

    def test_fair_share(self):
        self.assertEqual(playlists.share([137, 165]), [75, 75])
        self.assertEqual(playlists.share([10, 500]), [10, 140])
        self.assertEqual(playlists.share([500]), [150])

    def test_v9_all_playlists_and_cache_validation(self):
        self.connect()
        u = lambda i: f"spotify:track:{i:022d}"
        tracks = [{"n": f"T{i}", "a": "A", "u": u(i)} for i in range(300)]
        a, b, c = [{"id": x * 12, "name": n, "uri": "spotify:playlist:" + x * 22} for x, n in (("a", "Lofi"), ("b", "Rock"), ("c", "Tame"))]
        with spotify_api.LOCK:
            spotify_api.save_json(spotify_api.CACHE_FILE, {"a" * 22: {"status": "ok", "tracks": tracks},
                                  "b" * 22: {"status": "ok", "tracks": tracks[:20]}, "c" * 22: {"status": "not_owned", "tracks": []}})
        # a uri in the cache but (almost surely) outside the 130-track sample is accepted; one not in the cache is rejected
        ans = lambda uri: f'{{"playlist": "Lofi", "track_uri": "{uri}", "reason": "calm"}}'
        with mock.patch.object(playlists, "ask_claude", return_value=ans(u(299))) as ask:
            item, track, _, inc = playlists.pick_track([a, b, c], "normal")
        self.assertEqual(track["uri"], u(299))
        self.assertEqual([(i["name"], i["status"], i["sent"]) for i in inc], [("Lofi", "ok", 130), ("Rock", "ok", 20), ("Tame", "not_owned", 0)])
        self.assertIn('<playlist name="Tame" />', ask.call_args.args[0])
        with mock.patch.object(playlists, "ask_claude", return_value=ans(u(999))):
            self.assertIsNone(playlists.pick_track([a, b, c], "normal"))

    def test_prompt_block_order_is_shuffled(self):
        lst = [{"id": str(i) * 12, "name": f"P{i}", "uri": "x"} for i in range(8)]
        orders = {tuple(re.findall(r'name="(P\d)"', playlists.pick_json_prompt(lst, {}, "normal", datetime.now()))) for _ in range(30)}
        self.assertGreater(len(orders), 1)
        self.assertTrue(all(sorted(o) == [f"P{i}" for i in range(8)] for o in orders))

    def test_fetch_forbidden_first_page_is_not_owned(self):
        self.connect()
        self.queue.append(http_error(403, {}))
        self.assertEqual(spotify_api.fetch_playlist(PID)["status"], "not_owned")

    def test_pick_track_falls_back(self):
        lst = [self.sample()[0]]
        self.assertIsNone(playlists.pick_track(lst, "normal"))  # not connected
        self.connect()
        self.assertIsNone(playlists.pick_track(lst, "normal"))  # connected, no cached tracks
        with spotify_api.LOCK:
            spotify_api.save_json(spotify_api.CACHE_FILE, {PID: {"status": "ok", "tracks": [{"n": "S", "a": "A", "u": f"spotify:track:{TID}"}]}})
        lst[0]["uri"] = "spotify:playlist:" + PID
        with mock.patch.object(playlists, "ask_claude", return_value="garbage"):
            self.assertIsNone(playlists.pick_track(lst, "normal"))  # invalid JSON -> v7 fallback
        ans = f'{{"playlist": "Lofi", "track_uri": "spotify:track:{TID}", "reason": "calm"}}'
        with mock.patch.object(playlists, "ask_claude", return_value=ans) as ask:
            item, track, reason, inc = playlists.pick_track(lst, "long")
        self.assertEqual((track["uri"], reason), (f"spotify:track:{TID}", "calm"))
        self.assertEqual(inc, [{"name": "Lofi", "status": "ok", "sent": 1}])
        prompt = ask.call_args.args[0]
        self.assertIn("data", prompt)
        self.assertNotIn("SECRET", prompt)

    def test_playlists_post_pick_paths(self):
        item = self.sample()[0]
        played = []
        def command(action, **kw):
            played.append((action, kw))
            return {"running": True}

        with mock.patch.object(playlists, "items", lambda: [item]), mock.patch.object(spotify_ctl, "command", command):
            tr = {"name": "Song", "artist": "A", "uri": f"spotify:track:{TID}"}
            with mock.patch.object(playlists, "pick_track", return_value=(item, tr, "calm", [{"name": "Lofi", "status": "ok", "sent": 1}])):
                r = server.playlists_post({"action": "pick", "mode": "normal", "shuffle": False})
            self.assertEqual((r["mode"], r["track"], r["reason"]), ("track", tr, "calm"))
            self.assertEqual(r["included"][0]["sent"], 1)
            with mock.patch.object(playlists, "pick_track", return_value=None), \
                    mock.patch.object(playlists, "pick", return_value=(item, "calm")):
                r = server.playlists_post({"action": "pick", "mode": "idle"})
            self.assertEqual((r["mode"], r["track"], r["reason"]), ("playlist", None, "calm"))
            self.assertEqual([i["sent"] for i in r["included"]], [0])  # v7 fallback
        self.assertEqual(played, [("play_track", dict(track_uri=tr["uri"], context_uri=item["uri"], shuffle=False)),
                                  ("play_playlist", dict(uri=item["uri"], shuffle=True))])

class SpotifyTests(unittest.TestCase):
    def test_launch_hidden_when_not_running(self):
        osa = mock.Mock(side_effect=["false", "playing", ""])  # running? -> no, poll answers, hide
        with mock.patch.object(spotify_ctl, "osa", osa), mock.patch.object(spotify_ctl.subprocess, "run") as run, \
                mock.patch.object(spotify_ctl.threading, "Thread") as thread:
            spotify_ctl.ensure_spotify()
        run.assert_called_once()
        thread.assert_called_once_with(target=spotify_ctl._rehide_loop, daemon=True)  # re-hide only after our launch
        thread.return_value.start.assert_called_once()
        self.assertEqual(run.call_args.args[0], ["open", "-g", "-j", "-a", "Spotify"])
        self.assertNotIn("activate", " ".join(c.args[0] for c in osa.call_args_list))

    def test_no_launch_when_running(self):
        with mock.patch.object(spotify_ctl, "osa", return_value="true"), mock.patch.object(spotify_ctl.subprocess, "run") as run, \
                mock.patch.object(spotify_ctl.threading, "Thread") as thread:
            spotify_ctl.ensure_spotify()
        run.assert_not_called()
        thread.assert_not_called()  # never hide a Spotify the user already had open

    def test_rehide_loop_hides_for_8s(self):
        fake_time = mock.Mock(monotonic=mock.Mock(side_effect=[0, 0.4, 0.8, 8.1]), sleep=mock.Mock())
        with mock.patch.object(spotify_ctl, "osa") as osa, mock.patch.object(spotify_ctl, "time", fake_time):
            spotify_ctl._rehide_loop()
        self.assertEqual(osa.call_count, 2)
        self.assertTrue(all(c.args[0] == spotify_ctl.HIDE_SCRIPT for c in osa.call_args_list))
        osa.side_effect = server.ApiError(500, "denied")
        with mock.patch.object(spotify_ctl, "osa", osa):
            spotify_ctl._hide()  # errors are swallowed

    def test_start_timeout_504(self):
        fake_time = mock.Mock(monotonic=mock.Mock(side_effect=[0, 1, 5, 25]), sleep=mock.Mock())
        calls = iter(["false"])

        def osa(script, timeout=5):
            if (v := next(calls, None)) is not None: return v
            raise server.ApiError(500, "not running")

        with mock.patch.object(spotify_ctl, "osa", osa), mock.patch.object(spotify_ctl, "time", fake_time), \
                mock.patch.object(spotify_ctl.subprocess, "run"):
            with self.assertRaises(server.ApiError) as cm:
                spotify_ctl.ensure_spotify()
        self.assertEqual((cm.exception.status, str(cm.exception)), (504, "Spotify did not start"))

    def test_no_activate_and_no_osascript_outside_ctl(self):
        import ast
        here = Path(server.__file__).parent
        for name in ("server.py", "playlists.py", "spotify_ctl.py"):
            for node in ast.walk(ast.parse((here / name).read_text())):
                if isinstance(node, ast.Constant) and isinstance(node.value, str):
                    for bad in ("activate", "reopen", "open location"):
                        self.assertNotIn(bad, node.value.lower(), f"{name}: {node.value[:60]}")
        for name in ("server.py", "playlists.py", "chats.py", "focus.py", "spotify_api.py", "tasks.py"):
            self.assertNotIn("osascript", (here / name).read_text(), name)

    def test_get_never_launches(self):
        with mock.patch.object(spotify_ctl, "osa", return_value="OFF"), mock.patch.object(spotify_ctl.subprocess, "run") as run:
            self.assertEqual(server.spotify_get(), {"running": False})
        run.assert_not_called()

    def test_command_validates_before_launching(self):
        order = []
        with mock.patch.object(spotify_ctl, "ensure_spotify", lambda: order.append("ensure")), \
                mock.patch.object(spotify_ctl, "osa", lambda script, timeout=5: order.append("osa") or "OFF"):
            with self.assertRaises(server.ApiError) as cm:
                server.spotify_post({"action": "volume", "value": 500})  # invalid: must not launch
            self.assertEqual(cm.exception.status, 400)
            with self.assertRaises(server.ApiError) as cm:
                server.spotify_post({"action": "shuffle", "value": "yes"})
            with self.assertRaises(server.ApiError):
                server.spotify_post({"action": "explode"})
            self.assertEqual(order, [])
            with self.assertRaises(server.ApiError) as cm:  # valid, but Spotify vanished again -> 409
                server.spotify_post({"action": "playpause"})
            self.assertEqual((cm.exception.status, order), (409, ["ensure", "osa"]))

    def test_scripts_restore_focus_in_same_call(self):
        pl, tr = "spotify:playlist:" + PID, f"spotify:track:{TID}"
        scripts = {a: spotify_ctl.build_script(a, **kw) for a, kw in {
            "play_track": dict(track_uri=tr, context_uri=pl, shuffle=True), "play_playlist": dict(uri=pl, shuffle=False),
            "playpause": {}, "next": {}, "previous": {}}.items()}
        for name, s in scripts.items():
            self.assertEqual(s.count("osascript"), 0)
            self.assertNotIn("activate", s.lower(), name)
            for needle in ("unix id of fp", "repeat 24 times", "delay 0.05", "set frontmost of (first process whose unix id is prevPid) to true",
                           "prevIsSpotify", "if cmdError is not missing value then error cmdError", "player state as text"):
                self.assertIn(needle, s, f"{name}: {needle}")
            self.assertLess(s.index("set prevPid"), s.index("tell application \"Spotify\""))  # remembered BEFORE the command
            self.assertLess(s.index("repeat 24 times"), s.rindex("player state as text"))      # restored BEFORE the state read
        s = scripts["play_track"]
        self.assertIn(f'play track "{tr}" in context "{pl}"', s)
        self.assertEqual(s.count("set shuffling to true"), 2)
        self.assertIn(f'play track "{pl}"', scripts["play_playlist"])
        self.assertNotIn("context", scripts["play_playlist"])
        for a, kw in (("volume", dict(value=30)), ("shuffle", dict(value=True))):  # cannot start playback: no restore loop
            self.assertNotIn("repeat 24 times", spotify_ctl.build_script(a, **kw))

    def test_script_injection_rejected(self):
        pl, tr = "spotify:playlist:" + PID, f"spotify:track:{TID}"
        for kw in (dict(track_uri='spotify:track:abc" & do shell script "x', context_uri=pl), dict(track_uri=tr + '"', context_uri=pl),
                   dict(track_uri="spotify:track:" + "a" * 21, context_uri=pl),
                   dict(track_uri=tr, context_uri='spotify:playlist:abc" & do shell script "x'), dict(track_uri=tr, context_uri=pl, shuffle="x")):
            with self.assertRaises(server.ApiError, msg=kw):
                spotify_ctl.build_script("play_track", **kw)
        with self.assertRaises(server.ApiError):
            spotify_ctl.build_script("play_playlist", uri='spotify:playlist:x" & do shell script "y', shuffle=True)

    def test_reason_normalisation(self):
        c = playlists.clean_reason
        self.assertEqual(c('"Because its calm piano fits a long focus block."'), "its calm piano fits a long focus block")
        self.assertEqual(c("because, Late night..."), "late night")
        self.assertEqual(c(" ".join(["w"] * 30)), " ".join(["w"] * 20))
        self.assertEqual(c("It's fine."), "it's fine")


SID22 = "37i9dQZF1DXc8kgYqQLMfH"


class PlaylistTests(unittest.TestCase):
    def test_links(self):
        uri = "spotify:playlist:" + SID22
        for ok in (uri, f"https://open.spotify.com/intl-tr/playlist/{SID22}?si=abc&x=1",
                   f"https://open.spotify.com/playlist/{SID22}"):
            self.assertEqual(playlists.parse_link(ok), uri, ok)
        for bad in (f"https://evil.com/playlist/{SID22}", f"https://open.spotify.com.evil.com/playlist/{SID22}",
                    "spotify:playlist:" + SID22[:21], f"http://open.spotify.com/playlist/{SID22}",
                    'spotify:playlist:abc" & do shell script "x', uri + '" & do shell script "x',
                    None, 5):
            with self.assertRaises(server.ApiError, msg=bad) as cm:
                playlists.parse_link(bad)
            self.assertEqual(cm.exception.status, 400)

    def test_pick_parsing(self):
        self.assertEqual(playlists.parse_pick("Sure\n2 | Calm and slow\n", 3), (1, "calm and slow"))
        self.assertEqual(playlists.parse_pick("1|" + "x" * 300, 1)[1], "x" * 160)
        for bad in ("4|olmaz", "0|olmaz", "merhaba", ""):
            with self.assertRaises(server.ApiError, msg=bad) as cm:
                playlists.parse_pick(bad, 3)
            self.assertEqual(cm.exception.status, 502)


class FocusTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        p = mock.patch.object(focus, "CIG_FILE", Path(self.tmp.name) / "data" / "cigarettes.json")
        p.start()
        self.addCleanup(p.stop)
        focus.ACTIVE.clear()

    def run_session(self, kind, minutes, elapsed):
        with mock.patch.object(focus.time, "monotonic", return_value=0.0):
            sid = focus.post({"action": "start", "kind": kind, "minutes": minutes})["id"]
        with mock.patch.object(focus.time, "monotonic", return_value=float(elapsed)):
            return focus.post({"action": "complete", "id": sid})

    def test_earn_etut_and_block(self):
        self.assertEqual(self.run_session("etut", 25, 25 * 60), {"earned": 1, "count": 1})
        self.assertEqual(self.run_session("block", 50, 50 * 60 - 5), {"earned": 2, "count": 3})  # 5 s slack
        self.assertEqual(focus.cig_get(), {"count": 3})

    def test_too_early_409_and_unknown_404(self):
        with self.assertRaises(server.ApiError) as cm:
            self.run_session("etut", 25, 25 * 60 - 6)
        self.assertEqual(cm.exception.status, 409)
        self.assertEqual(focus.cig_get(), {"count": 0})
        with self.assertRaises(server.ApiError) as cm:
            focus.post({"action": "complete", "id": "nope"})
        self.assertEqual(cm.exception.status, 404)

    def test_cancel_earns_nothing(self):
        sid = focus.post({"action": "start", "kind": "block", "minutes": 20})["id"]
        self.assertEqual(focus.post({"action": "cancel", "id": sid}), {"ok": True})
        self.assertEqual(focus.post({"action": "cancel", "id": "unknown"}), {"ok": True})
        with self.assertRaises(server.ApiError):
            focus.post({"action": "complete", "id": sid})
        self.assertEqual(focus.cig_get(), {"count": 0})

    def test_start_validation(self):
        for body in ({"kind": "etut", "minutes": 181}, {"kind": "block", "minutes": 1}, {"kind": "block", "minutes": 361},
                     {"kind": "normal", "minutes": 5}, {"kind": "etut", "minutes": True}, {"kind": "etut", "minutes": "5"}):
            with self.assertRaises(server.ApiError, msg=body):
                focus.post({"action": "start", **body})
        focus.post({"action": "start", "kind": "block", "minutes": 360})

    def test_parallel_sessions_independent(self):
        with mock.patch.object(focus.time, "monotonic", return_value=0.0):
            a = focus.post({"action": "start", "kind": "etut", "minutes": 10})["id"]
            b = focus.post({"action": "start", "kind": "block", "minutes": 20})["id"]
            focus.post({"action": "cancel", "id": a})
        with mock.patch.object(focus.time, "monotonic", return_value=20 * 60.0):
            self.assertEqual(focus.post({"action": "complete", "id": b})["earned"], 2)
            with self.assertRaises(server.ApiError):
                focus.post({"action": "complete", "id": a})

    def test_active_cap_and_expiry(self):
        with mock.patch.object(focus.time, "monotonic", return_value=0.0):
            first = focus.post({"action": "start", "kind": "etut", "minutes": 1})["id"]
            for _ in range(25):
                focus.post({"action": "start", "kind": "etut", "minutes": 1})
        self.assertEqual(len(focus.ACTIVE), focus.MAX_ACTIVE)
        self.assertNotIn(first, focus.ACTIVE)
        with mock.patch.object(focus.time, "monotonic", return_value=7 * 3600.0):
            focus.post({"action": "start", "kind": "etut", "minutes": 1})
        self.assertEqual(len(focus.ACTIVE), 1)

    def test_smoke(self):
        self.run_session("block", 10, 600)
        self.assertEqual(focus.cig_post({"action": "smoke"}), {"count": 1})
        self.assertEqual(focus.cig_post({"action": "smoke"}), {"count": 0})
        with self.assertRaises(server.ApiError) as cm:
            focus.cig_post({"action": "smoke"})
        self.assertEqual((cm.exception.status, str(cm.exception)), (409, "Pack is empty"))
        with self.assertRaises(server.ApiError):
            focus.cig_post({"action": "nope"})

    def test_persistence_and_corrupt_file(self):
        self.run_session("etut", 5, 300)
        focus.ACTIVE.clear()  # "restart": only the file survives
        self.assertEqual(json.loads(focus.CIG_FILE.read_text()), {"count": 1})
        self.assertEqual(focus.cig_get(), {"count": 1})
        focus.CIG_FILE.write_text("{oops")
        self.assertEqual(focus.cig_get(), {"count": 0})
        self.assertEqual(focus.CIG_FILE.with_name("cigarettes.json.bad").read_text(), "{oops")


class DataDirTests(unittest.TestCase):
    def test_env_relocates_data_and_uploads(self):
        import subprocess, sys
        with tempfile.TemporaryDirectory() as d:
            env = {**__import__("os").environ, "ODAK_DATA_DIR": d}
            out = subprocess.run([sys.executable, "-c", "import store; print(store.DATA); print(store.UPLOADS)"],
                                 capture_output=True, text=True, env=env, cwd=Path(__file__).parent).stdout.split()
            real = str(Path(d).resolve())
            self.assertEqual(out, [real + "/data", real + "/uploads"])
            env.pop("ODAK_DATA_DIR")
            out = subprocess.run([sys.executable, "-c", "import store; print(store.DATA)"], capture_output=True,
                                 text=True, env=env, cwd=Path(__file__).parent).stdout.strip()
            self.assertEqual(out, str(Path(__file__).resolve().parent / "data"))


if __name__ == "__main__":
    unittest.main()
