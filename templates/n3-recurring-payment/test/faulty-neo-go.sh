#!/usr/bin/env bash
# Stands in for neo-go in the end-to-end test and breaks at a chosen moment ($FAULT_FILE holds the mode, used once).
# Everything else goes to the real neo-go.
MODE="$(cat "$FAULT_FILE" 2>/dev/null)"
case "$MODE:$1 $2" in
  die-before-sign:"wallet sign")  rm -f "$FAULT_FILE"; kill -9 "$PPID"; exit 1 ;;
  die-after-sign:"wallet sign")   rm -f "$FAULT_FILE"; neo-go "$@"; kill -9 "$PPID"; exit 1 ;;
  die-after-send:"util sendtx")   rm -f "$FAULT_FILE"; neo-go "$@"; kill -9 "$PPID"; exit 1 ;;
  lost-answer:"util sendtx")      rm -f "$FAULT_FILE"; neo-go "$@" >/dev/null 2>&1; echo "connection reset by peer" >&2; exit 1 ;;
  never-sent:"util sendtx")       echo "connection refused" >&2; exit 1 ;;            # stays until the test removes the file
  slow-sign:"wallet sign")        rm -f "$FAULT_FILE"; sleep 4; exec neo-go "$@" ;;
  *) exec neo-go "$@" ;;
esac
