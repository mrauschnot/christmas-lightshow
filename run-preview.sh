#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ ! -x .venv/bin/python ]]; then
  bash ./setup.sh
fi
if [[ "$(uname -s)" == Darwin ]]; then
  exec caffeinate -is env PYTHONUNBUFFERED=1 .venv/bin/python server.py --preview --port 8788
fi
exec env PYTHONUNBUFFERED=1 .venv/bin/python server.py --preview --port 8788
