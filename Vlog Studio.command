#!/bin/zsh
# Double-click to open Vlog Studio.
cd "$(dirname "$0")" || exit 1
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
URL="http://127.0.0.1:8770"
up() { curl -fs -m 2 "$URL/api/projects" 2>/dev/null | grep -q '"projects"' }
if up; then
  echo "Vlog Studio is already running. Opening it."
  open "$URL"
  exit 0
fi
(for i in {1..40}; do up && { open "$URL"; exit; }; sleep 0.25; done) &
exec /usr/bin/python3 server.py
