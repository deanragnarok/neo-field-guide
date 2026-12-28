#!/usr/bin/env bash
# node_guard.sh: a node that ignores SIGTERM is gone after stop_pids, also when the script is ended by a signal,
# and forgotten nodes are listed. Uses stand-in processes, no real node.  Usage: bash scripts/tests/test_node_guard.sh
set -uo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT; F=0
ok() { if eval "$2"; then echo "  ✅ $1"; else echo "  ❌ $1"; F=1; fi; }
gone() { case "$(ps -o stat= -p "$1" 2>/dev/null)" in ""|Z*) return 0 ;; *) return 1 ;; esac; }
printf '#!/bin/bash\ntrap "" TERM INT HUP\nsleep 60 & echo $! >"%s/child"\nwhile :; do sleep 0.2; done\n' "$T" >"$T/stub.sh"
cat >"$T/s.sh" <<EOF
#!/usr/bin/env bash
set -uo pipefail
export NODE_GRACE=1
. "$HERE/node_guard.sh"
bash "$T/stub.sh" & P=\$!; echo \$P >"$T/pid"; trap 'stop_pids "\$P"' EXIT
[ "\${1:-}" = wait ] && sleep 20
sleep 1; exit 3
EOF
bash "$T/s.sh"; RC=$?
ok "normal exit: stubborn node and its child gone, exit code kept ($RC)" '[ $RC = 3 ] && gone "$(cat "$T/pid")" && gone "$(cat "$T/child")"'
for S in TERM HUP; do
  bash "$T/s.sh" wait & W=$!; sleep 1; kill -$S $W; wait $W 2>/dev/null
  ok "SIG$S to the script: node gone" 'gone "$(cat "$T/pid")" && gone "$(cat "$T/child")"'
done
. "$HERE/node_guard.sh" 2>/dev/null
stop_pids "" && ok "no PID: nothing to do" true
ok "stop_pids on a finished PID returns at once" 'S=$SECONDS; stop_pids "$(cat "$T/pid")"; [ $((SECONDS-S)) -le 1 ]'
m() { echo "$1" | grep -qE "$NODE_PATTERN"; }
ok "pattern: neo-go, neo-cli, neoxp, anvil" 'm "neo-go node --config-file x" && m "/x/neo-go-0.124.0 node --config-file" && m "dotnet neo-cli.dll --background" && m "./neo-cli --background" && m "/x/neoxp run -i c" && m "/x/bin/anvil --port 1"'
ok "pattern: not neo-go wallet, not an editor" '! m "neo-go wallet nep17 balance" && ! m "vim neo-cli-notes.md" && ! m "bash verify_anvil.sh"'
ps() { printf '101 16-02:03:04 dotnet neo-cli.dll --background\n102 23:59:00 neo-go node --config-file c\n103 10-00:00:01 python3 x\n'; }
ok "old_nodes: only the node past a day" '[ "$(old_nodes | awk "{print \$1}")" = 101 ]'
unset -f ps
exit $F
