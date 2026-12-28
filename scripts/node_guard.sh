#!/usr/bin/env bash
# Stops the local nodes a script starts, and finds forgotten ones.
#   source it:  . "$REPO/scripts/node_guard.sh"; then  stop_pids "$NODE_PID"  in the script's EXIT trap.
#   run it:     bash scripts/node_guard.sh    lists this user's node processes older than a day; exit 1 if there are any.
# Sourcing prints the same list as a warning. Nothing it lists is stopped: it may belong to another project.
#
# Why a plain `kill` isn't enough: neo-cli --background ignores SIGTERM, and neo-go can hang while shutting down. A script
# that sends SIGTERM and exits leaves such a node running for days; one that sends SIGTERM and then waits never ends.
# Why only an EXIT trap: bash runs it on Ctrl-C, SIGTERM and SIGHUP too. A separate TERM trap would make bash wait for the
# command in progress first. Nothing runs after SIGKILL of the script itself: that's what the list is for.

NODE_PATTERN='neo-cli(\.dll)?( |$)|neo-go(-[^ ]*)? node( |$)|neoxp(\.dll)? run( |$)|(^|/)anvil( |$)|(^|/)geth( |$)'

_with_children() { local p c; for p in "$@"; do echo "$p"; for c in $(pgrep -P "$p" 2>/dev/null); do _with_children "$c"; done; done; }

# stop_pids PID...: SIGTERM to each and its children, up to NODE_GRACE seconds (5) to finish, then SIGKILL.
stop_pids() {
  local all p i alive
  all="$(for p in "$@"; do [ -n "$p" ] && _with_children "$p"; done; true)"
  [ -n "$all" ] || return 0
  for p in $all; do kill "$p" 2>/dev/null || true; done
  for ((i = 0; i < ${NODE_GRACE:-5} * 5; i++)); do
    alive=""; for p in $all; do case "$(ps -o stat= -p "$p" 2>/dev/null)" in ""|Z*) ;; *) alive=1 ;; esac; done
    [ -n "$alive" ] || break; sleep 0.2
  done
  for p in $all; do kill -9 "$p" 2>/dev/null || true; done
  for p in "$@"; do wait "$p" 2>/dev/null || true; done
  return 0
}

# old_nodes: "PID age command" for each node process of this user that has run for a day or more (ps shows days as "D-").
old_nodes() {
  ps -U "$(id -u)" -o pid=,etime=,command= 2>/dev/null | grep -E "$NODE_PATTERN" | awk '$2 ~ /-/' | cut -c1-200 || true
}

_OLD="$(old_nodes)"
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  [ -n "$_OLD" ] || { echo "no node process older than a day"; exit 0; }
  echo "node processes older than a day (PID, age, command):"; echo "$_OLD"; exit 1
elif [ -n "$_OLD" ]; then
  echo "⚠️  node processes older than a day (not stopped; kill -9 <PID> if they're yours and forgotten):" >&2
  echo "$_OLD" >&2
fi
unset _OLD
