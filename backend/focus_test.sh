#!/bin/bash
# Live check that Spotify commands do not leave Spotify in front of Odak.
# Needs: Odak.app (local.odak.app) running with the backend on 127.0.0.1:8219, Spotify installed, >= 1 saved playlist.
# For each path: activate Odak, sample the frontmost app every ~100 ms during the API call, then report.
API="http://127.0.0.1:8219"
FRONT_CMD='tell application "System Events" to get name of first process whose frontmost is true'
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"; rm -f "$TMP.flag"' EXIT

post() {  # post <endpoint> <json> -> prints HTTP status
  curl -s -o /dev/null -w '%{http_code}' --max-time 150 -X POST -H 'Content-Type: application/json' \
       -H 'Origin: http://127.0.0.1:8219' --data "$2" "$API$1"
}

PL_ID="$(curl -s --max-time 10 "$API/api/playlists" | python3 -c 'import sys, json; print(json.load(sys.stdin)["items"][0]["id"])' 2>/dev/null)"
[ -n "$PL_ID" ] || { echo "no saved playlist (or backend not reachable on $API)" >&2; exit 2; }

FAILS=0
printf '%-12s %-5s %-14s %-14s %-14s %s\n' PATH HTTP FRONT-BEFORE FRONT-AFTER SPOTIFY-FRONT RESULT

run_case() {  # run_case <name> <endpoint> <json>
  local name="$1" samples="$TMP/samples" status before front n
  : > "$samples"
  osascript -e 'tell application id "local.odak.app" to activate' >/dev/null 2>&1
  sleep 1
  before="$(osascript -e "$FRONT_CMD" 2>/dev/null)"
  touch "$TMP.flag"
  ( while [ -e "$TMP.flag" ]; do
      osascript -e "$FRONT_CMD" >> "$samples" 2>/dev/null
      sleep 0.1
    done ) &
  local sampler=$!
  status="$(post "$2" "$3")"
  sleep 1.5
  rm -f "$TMP.flag"
  wait "$sampler" 2>/dev/null
  front="$(osascript -e "$FRONT_CMD" 2>/dev/null)"
  n="$(grep -c '^Spotify$' "$samples")"
  local result=PASS
  if [ "$front" = "Spotify" ]; then result=FAIL; FAILS=$((FAILS + 1)); fi
  printf '%-12s %-5s %-14s %-14s %-14s %s\n' "$name" "$status" "$before" "$front" "$n" "$result"
}

run_case playlist  /api/playlists "{\"action\":\"play\",\"id\":\"$PL_ID\",\"shuffle\":false}"
run_case random    /api/playlists '{"action":"random"}'
run_case pick      /api/playlists '{"action":"pick","mode":"normal","shuffle":true}'
run_case next      /api/spotify   '{"action":"next"}'
run_case previous  /api/spotify   '{"action":"previous"}'
run_case playpause /api/spotify   '{"action":"playpause"}'
run_case playpause /api/spotify   '{"action":"playpause"}'

[ "$FAILS" -eq 0 ] || { echo "$FAILS FAIL" >&2; exit 1; }
echo "all PASS"
