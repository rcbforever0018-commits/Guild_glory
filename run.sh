#!/usr/bin/env bash
# BATTLE ROYAL — Squad Control UI
cd "$(dirname "$0")" || exit 1
exec python3 ui_server.py "$@"
