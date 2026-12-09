#!/bin/sh
# Odak — starts the local server on 127.0.0.1:8219 and opens it in the browser.
cd "$(dirname "$0")" || exit 1
# claude -p should use your claude.ai login; an exported API key would take precedence (and bill that key).
unset ANTHROPIC_API_KEY
(sleep 1 && open "http://127.0.0.1:8219/") &
exec python3 backend/server.py
