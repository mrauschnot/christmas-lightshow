#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

python_bin="${LIGHTSHOW_PYTHON:-python3}"
if ! command -v "$python_bin" >/dev/null 2>&1; then
  echo "Python 3.11 or newer is required. Install Python, then run bash setup.sh." >&2
  exit 1
fi
if ! "$python_bin" -c 'import sys; sys.exit(sys.version_info < (3, 11))'; then
  echo "Python 3.11 or newer is required. Set LIGHTSHOW_PYTHON to a supported interpreter." >&2
  exit 1
fi
if [[ ! -x .venv/bin/python ]]; then
  echo "Creating the local Python environment…"
  "$python_bin" -m venv .venv
fi
echo "Installing lightshow dependencies…"
.venv/bin/python -m pip install -r requirements.txt
echo "Setup complete. Run ./run-live.sh to start the server."
