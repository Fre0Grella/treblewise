#!/bin/sh
# Collect, train, compare and leave a draft release: see "Retraining on the home server" in README.md.
set -e
cd "$(dirname "$0")"
set -a
. ~/.config/treblewise/contrib.env
set +a
PATH="$HOME/.local/bin:$PATH" exec .venv/bin/python -u -m treblewise_ml.retrain "$@"
