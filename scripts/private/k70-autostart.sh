#!/bin/sh
set -eu
root="$HOME/alook-dev-1222"
case "${1:-}" in
  install|enable|disable|uninstall|status|run) action=$1; shift ;;
  *) printf '%s\n' 'Usage: k70-autostart.sh install|enable|disable|uninstall|status|run [--id machineId]' >&2; exit 2 ;;
esac
export ALOOK_CODEX_INHERIT_INSTRUCTIONS=1
export ALOOK_DAEMON_AUTOSTART_LAUNCHER="$(python3 - "$root/private-run" <<'PY'
import json, sys
print(json.dumps({"file": sys.argv[1], "args": ["daemon"]}))
PY
)"
exec "$root/private-run" daemon autostart "$action" --base-dir "$root/private" "$@"
