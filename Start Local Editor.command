#!/bin/zsh
set -e
cd -- "${0:A:h}"
if [[ ! -x .venv/bin/python ]]; then
  python3 -m venv .venv
fi
.venv/bin/python -c 'import bs4, PIL, requests' 2>/dev/null || .venv/bin/python -m pip install -r requirements.txt
exec .venv/bin/python -B scripts/local_server.py --open
