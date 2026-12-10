#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

if [[ ! -x .venv/bin/python || ! -f dist/index.html ]]; then
    printf '%s\n' 'İlk kurulum için README.md dosyasındaki adımları izle.' >&2
    exit 1
fi

exec .venv/bin/python -m uvicorn server:app --host 127.0.0.1 --port "${PORT:-8765}"
