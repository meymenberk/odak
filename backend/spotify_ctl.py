"""All Spotify control (AppleScript via osascript) lives here; everything else calls command() / read_state().

Spotify must stay in the background. Its own `play track` pulls it to the front, so every command that can start
playback remembers the frontmost app inside the SAME osascript call and puts it back right after the command.
Nothing here ever brings an app forward on purpose except that restore.
"""
import re, subprocess, threading, time

from store import ApiError

PLAYLIST_RE = re.compile(r"^spotify:playlist:[A-Za-z0-9]{22}$")
TRACK_RE = re.compile(r"^spotify:track:[A-Za-z0-9]{22}$")
COMMAND_TIMEOUT = 20  # seconds for playback commands (System Events cold start + restore loop + state read)
RESTORING = {"playpause", "next", "previous", "play_playlist", "play_track"}  # may start playback -> may steal focus

RUNNING_CHECK = 'if application "Spotify" is not running then return "OFF"\n'
SAVE_FRONT = '''set prevPid to 0
set prevIsSpotify to false
try
  tell application "System Events"
    set fp to first process whose frontmost is true
    set prevPid to unix id of fp
    set prevIsSpotify to ((name of fp) is "Spotify")
  end tell
end try
'''
RESTORE_FRONT = '''try
  if prevPid is not 0 and not prevIsSpotify then
    tell application "System Events"
      repeat 24 times
        delay 0.05
        if (name of first process whose frontmost is true) is "Spotify" then
          set frontmost of (first process whose unix id is prevPid) to true
        end if
      end repeat
    end tell
  end if
end try
'''
STATE_READ = '''set sep to character id 31
  set theState to player state as text
  set theVol to sound volume
  set theShuf to shuffling as text
  try
    set trk to current track
    set info to (name of trk) & sep & (artist of trk) & sep & (album of trk) & sep & (artwork url of trk) & sep & ((duration of trk) / 1000) & sep & (player position)
  on error
    set info to "" & sep & "" & sep & "" & sep & "" & sep & "0" & sep & "0"
  end try
  return theState & sep & theVol & sep & theShuf & sep & info'''
HIDE_SCRIPT = ('tell application "System Events"\nif visible of process "Spotify" then '
               'set visible of process "Spotify" to false\nend tell')


# ---------- osascript ----------
def osa(script: str, timeout=5):
    r = subprocess.run(["osascript", "-e", script], capture_output=True, text=True, timeout=timeout)
    if r.returncode:
        raise ApiError(500, r.stderr.strip()[:500] or "osascript error")
    return r.stdout.strip()


def parse_state(out):
    if out == "OFF":
        return None
    st, vol, shuf, track, artist, album, art, dur, pos = out.split("\x1f")
    return {"running": True, "state": st, "track": track, "artist": artist, "album": album,
            "artwork_url": art or None, "volume": int(float(vol.replace(",", "."))), "shuffle": shuf == "true",
            "position": round(float(pos.replace(",", ".")), 1), "duration": round(float(dur.replace(",", ".")), 1)}


def read_state():
    """Current state, or None if Spotify is not running. Never launches it."""
    return parse_state(osa(f'{RUNNING_CHECK}tell application "Spotify"\n  {STATE_READ}\nend tell'))


# ---------- launching (hidden) ----------
def _hide():  # a hide, never a bring-to-front; failures (e.g. no Automation permission) are ignored
    try:
        osa(HIDE_SCRIPT, timeout=3)
    except (ApiError, subprocess.TimeoutExpired):
        pass


def _rehide_loop():
    end = time.monotonic() + 8
    while time.monotonic() < end:
        time.sleep(0.4)
        _hide()


def ensure_spotify():
    """Make sure Spotify runs, starting it hidden in the background if needed."""
    if osa('application "Spotify" is running', timeout=COMMAND_TIMEOUT) == "true":  # cold start can be slow
        return
    subprocess.run(["open", "-g", "-j", "-a", "Spotify"], capture_output=True, timeout=10)
    deadline = time.monotonic() + 20
    while True:
        try:  # guarded so a poll can never launch Spotify by itself
            osa('if application "Spotify" is not running then error "not running"\n'
                'tell application "Spotify" to return player state as text', timeout=2)
            break
        except (ApiError, subprocess.TimeoutExpired):
            if time.monotonic() >= deadline:
                raise ApiError(504, "Spotify did not start")
            time.sleep(0.3)
    _hide()
    # Spotify un-hides itself about a second after launch; keep hiding it, but only because WE launched it.
    threading.Thread(target=_rehide_loop, daemon=True).start()


# ---------- commands ----------
def _spec(action, kw):
    """-> (statements before, the command, statements after) inside `tell application "Spotify"`. Validates everything."""
    def shuffle_flag():
        sh = kw.get("shuffle", True)
        if not isinstance(sh, bool):
            raise ApiError(400, "shuffle must be a boolean")
        return "true" if sh else "false"

    if action == "playpause": return "", "playpause", ""
    if action == "next": return "", "next track", ""
    if action == "previous": return "", "previous track", ""
    if action == "volume":
        v = kw.get("value")
        if not isinstance(v, int) or isinstance(v, bool) or not 0 <= v <= 100:
            raise ApiError(400, "value must be an integer 0-100")
        return "", f"set sound volume to {v}", ""
    if action == "shuffle":
        if not isinstance(kw.get("value"), bool):
            raise ApiError(400, "value must be a boolean")
        return "", f"set shuffling to {'true' if kw['value'] else 'false'}", ""
    if action in ("play_playlist", "play_track"):
        uri = kw.get("uri") if action == "play_playlist" else kw.get("context_uri")
        if not (isinstance(uri, str) and PLAYLIST_RE.fullmatch(uri)):  # the only values ever put into AppleScript
            raise ApiError(500, "Stored playlist uri is invalid")
        sh = shuffle_flag()
        if action == "play_playlist":
            return f"set shuffling to {sh}", f'play track "{uri}"', f"set shuffling to {sh}"
        track = kw.get("track_uri")
        if not (isinstance(track, str) and TRACK_RE.fullmatch(track)):
            raise ApiError(500, "Invalid track uri")
        return f"set shuffling to {sh}", f'play track "{track}" in context "{uri}"', f"set shuffling to {sh}"
    raise ApiError(400, "Unknown action")


def build_script(action, **kw):
    pre, cmd, post = _spec(action, kw)
    restore = action in RESTORING
    return (RUNNING_CHECK + (SAVE_FRONT if restore else "") +
            "set cmdError to missing value\ntry\n  tell application \"Spotify\"\n"
            f"    {pre}\n    {cmd}\n  end tell\non error errText\n  set cmdError to errText\nend try\n" +
            (RESTORE_FRONT if restore else "") +
            "if cmdError is not missing value then error cmdError\n"
            f'tell application "Spotify"\n  {post}\n  {"" if restore else "delay 0.3"}\n  {STATE_READ}\nend tell')


def command(action, **kw):
    """Run one Spotify command in a single osascript call (starting Spotify hidden if needed); returns the new state."""
    script = build_script(action, **kw)  # validate first: a bad request must not launch anything
    ensure_spotify()
    state = parse_state(osa(script, timeout=COMMAND_TIMEOUT))
    if state is None:
        raise ApiError(409, "Spotify is not running")
    return state
