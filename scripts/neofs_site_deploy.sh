#!/usr/bin/env bash
# Deploy a folder of static files to a NeoFS container and print the URL that serves it
# through the REST gateway's by_attribute route.
#
#   scripts/neofs_site_deploy.sh --cid <container> --dir <folder> --config <unlock.yml> --address <N3 address>
#        [--rpc grpcs://st1.t5.fs.neo.org:8082] [--gateway https://rest.t5.fs.neo.org]
#        [--index index.html] [--lifetime <epochs>] [--keep-old] [--dry-run]
#
# What it does:
#   1. Uploads every file under --dir (dotfiles skipped) with neofs-cli, with attributes
#      FilePath=<path relative to --dir> (forward slashes), Content-Type=<from the extension>
#      and SiteDeploy=<a new deploy id>.
#   2. Only if every upload succeeded: deletes the objects of earlier deploys, i.e. objects that
#      carry a SiteDeploy attribute other than this deploy's id, anywhere in the container. So keep
#      one site per container, or deploy several sites from one folder (G180). Objects without
#      SiteDeploy (uploaded by other tools) are never touched.
#   3. Prints the site's URL: <gateway>/v1/objects/<cid>/by_attribute/FilePath/<index>.
#
# Why it works this way (checked on NeoFS TestNet, 2026-12-09, recipes/neofs-static-site.md):
#   - Objects are immutable, so a re-deploy uploads new objects. While old and new both exist,
#     the gateway serves the one with the newest Timestamp, so the switch-over has no gap;
#     the old ones are then deleted so the container doesn't keep paying for them.
#   - The gateway sends X-Content-Type-Options: nosniff. A file without a Content-Type
#     attribute gets a guessed type, and browsers refuse a stylesheet or script served as
#     text/plain, so every file gets an explicit Content-Type here.
#   - neofs-cli takes attributes as a comma-separated list, so a path with "," or "=" can't be
#     passed; the script refuses such files instead of uploading them under a wrong path.
#
# Don't publish a dApp that connects a wallet at the printed gateway URL: every site on a gateway shares one
# origin, so the user's wallet approval would also cover other people's pages there (G177). Serve it from your
# own domain (templates/neofs-static-site/proxy.mjs).
#
# The unlock file holds the wallet path and password (neofs-cli's -c config). Pass it only by
# path; never print it. Needs neofs-cli (v0.59.0 tested) on PATH.
set -euo pipefail

CID="" DIR="" CONFIG="" ADDRESS="" RPC="grpcs://st1.t5.fs.neo.org:8082" GATEWAY="https://rest.t5.fs.neo.org"
INDEX="index.html" LIFETIME="" KEEP_OLD=0 DRY_RUN=0
usage() { sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --cid) CID="$2"; shift 2 ;;
    --dir) DIR="$2"; shift 2 ;;
    --config) CONFIG="$2"; shift 2 ;;
    --address) ADDRESS="$2"; shift 2 ;;
    --rpc) RPC="$2"; shift 2 ;;
    --gateway) GATEWAY="${2%/}"; shift 2 ;;
    --index) INDEX="$2"; shift 2 ;;
    --lifetime) LIFETIME="$2"; shift 2 ;;
    --keep-old) KEEP_OLD=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage ;;
    *) echo "unknown argument: $1" >&2; usage ;;
  esac
done
[ -n "$CID" ] && [ -n "$DIR" ] || usage
[ -d "$DIR" ] || { echo "not a folder: $DIR" >&2; exit 2; }
if [ "$DRY_RUN" = 0 ]; then
  [ -n "$CONFIG" ] && [ -n "$ADDRESS" ] || { echo "--config and --address are needed (or use --dry-run)" >&2; exit 2; }
  [ -f "$CONFIG" ] || { echo "unlock file not found: $CONFIG" >&2; exit 2; }
  command -v neofs-cli >/dev/null || { echo "neofs-cli not on PATH" >&2; exit 2; }
fi
[ -f "$DIR/$INDEX" ] || echo "warning: $DIR/$INDEX doesn't exist; the printed URL will 404" >&2

content_type() {
  local f; f="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  case "$f" in
    *.html|*.htm) echo "text/html; charset=utf-8" ;;
    *.css) echo "text/css; charset=utf-8" ;;
    *.js|*.mjs) echo "text/javascript; charset=utf-8" ;;
    *.json|*.map) echo "application/json" ;;
    *.webmanifest) echo "application/manifest+json" ;;
    *.txt) echo "text/plain; charset=utf-8" ;;
    *.xml) echo "application/xml" ;;
    *.svg) echo "image/svg+xml" ;;
    *.png) echo "image/png" ;;
    *.jpg|*.jpeg) echo "image/jpeg" ;;
    *.gif) echo "image/gif" ;;
    *.webp) echo "image/webp" ;;
    *.avif) echo "image/avif" ;;
    *.ico) echo "image/x-icon" ;;
    *.woff) echo "font/woff" ;;
    *.woff2) echo "font/woff2" ;;
    *.ttf) echo "font/ttf" ;;
    *.otf) echo "font/otf" ;;
    *.wasm) echo "application/wasm" ;;
    *.pdf) echo "application/pdf" ;;
    *.mp4) echo "video/mp4" ;;
    *.webm) echo "video/webm" ;;
    *.mp3) echo "audio/mpeg" ;;
    *) echo "application/octet-stream" ;;
  esac
}

cli() { neofs-cli -c "$CONFIG" --address "$ADDRESS" "$@"; }

# Collect files first and refuse bad paths before anything is uploaded.
FILES=()
while IFS= read -r -d '' f; do FILES+=("${f#./}"); done < <(cd "$DIR" && find . -type f ! -path '*/.*' -print0 | sort -z)
[ "${#FILES[@]}" -gt 0 ] || { echo "no files in $DIR" >&2; exit 2; }
for p in "${FILES[@]}"; do
  case "$p" in *,*|*=*) echo "refusing $p: neofs-cli can't pass ',' or '=' inside an attribute value" >&2; exit 2 ;; esac
done

DEPLOY="$(date -u +%Y%m%dT%H%M%SZ)-$RANDOM"
echo "deploy $DEPLOY: ${#FILES[@]} files from $DIR to container $CID"
for p in "${FILES[@]}"; do
  ct="$(content_type "$p")"
  if [ "$DRY_RUN" = 1 ]; then echo "  would put $p ($ct)"; continue; fi
  args=(object put -r "$RPC" --cid "$CID" --file "$DIR/$p" --no-progress -t 60s
        --attributes "FilePath=$p,Content-Type=$ct,SiteDeploy=$DEPLOY")
  [ -n "$LIFETIME" ] && args+=(--lifetime "$LIFETIME")
  out="$(cli "${args[@]}" 2>&1)" || { echo "$out" >&2; echo "upload of $p failed; old deploy left in place" >&2; exit 1; }
  oid="$(printf '%s\n' "$out" | sed -n 's/^ *OID: //p')"
  [ -n "$oid" ] || { echo "$out" >&2; echo "no object ID for $p" >&2; exit 1; }
  echo "  put $p ($ct) -> $oid"
done

if [ "$DRY_RUN" = 0 ] && [ "$KEEP_OLD" = 0 ]; then
  # Objects from earlier deploys: SiteDeploy present and different from ours (NE doesn't match
  # objects that lack the attribute, so other uploads are safe). Search pages hold up to 1000.
  OLD=() cursor=""
  while :; do
    sargs=(object search -r "$RPC" --cid "$CID" --root --count 1000 --filters "SiteDeploy NE $DEPLOY")
    [ -n "$cursor" ] && sargs+=(--cursor "$cursor")
    res="$(cli "${sargs[@]}")"
    while IFS= read -r line; do OLD+=("$line"); done < <(printf '%s\n' "$res" | grep -E '^[1-9A-HJ-NP-Za-km-z]{43,44}$' || true)
    cursor="$(printf '%s\n' "$res" | sed -n 's/^Cursor: //p')"
    [ -n "$cursor" ] || break
  done
  echo "removing ${#OLD[@]} objects from earlier deploys"
  for oid in ${OLD[@]+"${OLD[@]}"}; do
    cli object delete -r "$RPC" --cid "$CID" --oid "$oid" -t 60s >/dev/null || echo "  warning: delete of $oid failed (it stays until deleted or expired)" >&2
  done
fi

echo "URL: $GATEWAY/v1/objects/$CID/by_attribute/FilePath/$INDEX"
