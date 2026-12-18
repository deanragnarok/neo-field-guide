#!/usr/bin/env bash
# Deploy a folder of static files to a NeoFS container as one named site, and print the URL that
# serves it through the REST gateway's by_attribute route. Several sites can share a container.
#
#   scripts/neofs_site_deploy.sh --cid <container> --site <name> --dir <folder> --config <unlock.yml> --address <N3 address>
#        [--prefix <folder in the container>] [--rpc grpcs://st1.t5.fs.neo.org:8082] [--gateway https://rest.t5.fs.neo.org]
#        [--index index.html] [--lifetime <epochs>] [--keep-old] [--adopt-legacy] [--dry-run]
#   scripts/neofs_site_deploy.sh --cid <container> --site <name> --undeploy --config <unlock.yml> --address <N3 address>
#   scripts/neofs_site_deploy.sh --cid <container> --list --config <unlock.yml> --address <N3 address>
#
# What it does:
#   1. Lists the container and refuses to start if any file it would upload has the same FilePath as
#      an object of another site (or one not made by this script): the newer object would hide the other
#      site's file. Use --prefix (FilePath=<prefix>/<path>) to give each site its own folder.
#   2. Uploads every file under --dir (dotfiles skipped) with neofs-cli, with attributes
#      FilePath=[<prefix>/]<path relative to --dir> (forward slashes), Content-Type=<from the extension>,
#      SiteName=<--site> and SiteDeploy=<a new deploy id>.
#   3. Only if every upload succeeded: deletes this site's earlier deploys, i.e. objects whose
#      SiteName is exactly --site and whose SiteDeploy differs from this deploy's id. Objects of other
#      sites, and objects without SiteName, are never deleted (G180).
#   4. Prints the site's URL: <gateway>/v1/objects/<cid>/by_attribute/FilePath/[<prefix>/]<index>.
#   --undeploy deletes every object whose SiteName is --site, and nothing else.
#   --list prints every served object: <oid> TAB <FilePath> TAB <SiteName> TAB <SiteDeploy> (empty = not set).
#   --adopt-legacy is for a site first deployed by a version of this script that set SiteDeploy but no
#   SiteName: such objects at the FilePaths this deploy uploads are treated as this site's (no conflict,
#   deleted after the upload). Untagged objects at other paths are listed, never deleted.
#
# Why it works this way (checked on NeoFS TestNet, 2026-12-09, recipes/neofs-static-site.md):
#   - Objects are immutable, so a re-deploy uploads new objects. While old and new both exist,
#     the gateway serves the one with the newest Timestamp, so the switch-over has no gap;
#     the old ones are then deleted so the container doesn't keep paying for them.
#   - The gateway sends X-Content-Type-Options: nosniff. A file without a Content-Type
#     attribute gets a guessed type, and browsers refuse a stylesheet or script served as
#     text/plain, so every file gets an explicit Content-Type here.
#   - A storage node can refuse an upload because its chain time is behind the session token's issued-at
#     (G205); that refusal is retried twice, 30 s apart (NEOFS_RETRY_DELAY), moving st1->st2->st3->st4 on TestNet.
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

CID="" SITE="" PREFIX="" DIR="" CONFIG="" ADDRESS="" RPC="grpcs://st1.t5.fs.neo.org:8082" GATEWAY="https://rest.t5.fs.neo.org"
INDEX="index.html" LIFETIME="" KEEP_OLD=0 DRY_RUN=0 ADOPT=0 UNDEPLOY=0 LIST_ONLY=0
usage() { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; exit 2; }
while [ $# -gt 0 ]; do
  case "$1" in
    --cid) CID="$2"; shift 2 ;;
    --site) SITE="$2"; shift 2 ;;
    --prefix) PREFIX="${2%/}"; shift 2 ;;
    --dir) DIR="$2"; shift 2 ;;
    --config) CONFIG="$2"; shift 2 ;;
    --address) ADDRESS="$2"; shift 2 ;;
    --rpc) RPC="$2"; shift 2 ;;
    --gateway) GATEWAY="${2%/}"; shift 2 ;;
    --index) INDEX="$2"; shift 2 ;;
    --lifetime) LIFETIME="$2"; shift 2 ;;
    --keep-old) KEEP_OLD=1; shift ;;
    --adopt-legacy) ADOPT=1; shift ;;
    --undeploy) UNDEPLOY=1; shift ;;
    --list) LIST_ONLY=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage ;;
    *) echo "unknown argument: $1" >&2; usage ;;
  esac
done
[ -n "$CID" ] || usage
[ "$LIST_ONLY" = 1 ] && SITE="${SITE:-list}" && UNDEPLOY=1
[ -n "$SITE" ] || usage
# The site name is the only thing that decides what gets deleted: keep it plain and non-empty.
printf '%s' "$SITE" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' || { echo "--site must be 1-64 of A-Z a-z 0-9 . _ - (got '$SITE')" >&2; exit 2; }
case "$PREFIX" in /*|*..*|*,*|*=*) echo "bad --prefix '$PREFIX' (relative folder, no '..', ',' or '=')" >&2; exit 2 ;; esac
if [ "$UNDEPLOY" = 0 ]; then
  [ -n "$DIR" ] || usage
  [ -d "$DIR" ] || { echo "not a folder: $DIR" >&2; exit 2; }
fi
if [ "$DRY_RUN" = 0 ]; then
  [ -n "$CONFIG" ] && [ -n "$ADDRESS" ] || { echo "--config and --address are needed (or use --dry-run)" >&2; exit 2; }
  [ -f "$CONFIG" ] || { echo "unlock file not found: $CONFIG" >&2; exit 2; }
  command -v neofs-cli >/dev/null || { echo "neofs-cli not on PATH" >&2; exit 2; }
fi
[ "$UNDEPLOY" = 1 ] || [ -f "$DIR/$INDEX" ] || echo "warning: $DIR/$INDEX doesn't exist; the printed URL will 404" >&2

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

# Every served object in the container (those with a FilePath), one per line:
#   <oid> TAB <FilePath> TAB <SiteName> TAB <SiteDeploy>   (an empty field = attribute not set)
# NE matches every object that has the attribute; search pages hold up to 1000, followed by a cursor.
list_objects() {
  local cursor="" res
  while :; do
    local sargs=(object search -r "$RPC" --cid "$CID" --root --count 1000 --filters 'FilePath NE -'
                 --attributes FilePath,SiteName,SiteDeploy)
    [ -n "$cursor" ] && sargs+=(--cursor "$cursor")
    res="$(cli "${sargs[@]}")" || { echo "search failed: $res" >&2; return 1; }
    printf '%s\n' "$res" | awk '
      /^[1-9A-HJ-NP-Za-km-z]{43,44}$/ { if (oid) print oid "\t" a["FilePath"] "\t" a["SiteName"] "\t" a["SiteDeploy"]; oid=$0; delete a; next }
      /^\t[A-Za-z]+: / { line=substr($0,2); k=substr(line,1,index(line,":")-1); v=substr(line,index(line,":")+2); a[k]=v; next }
      END { if (oid) print oid "\t" a["FilePath"] "\t" a["SiteName"] "\t" a["SiteDeploy"] }'
    cursor="$(printf '%s\n' "$res" | sed -n 's/^Cursor: //p')"
    [ -n "$cursor" ] || break
  done
}
delete_objects() {  # oids on stdin
  local n=0 oid
  while IFS= read -r oid; do
    [ -n "$oid" ] || continue
    cli object delete -r "$RPC" --cid "$CID" --oid "$oid" -t 60s >/dev/null && n=$((n+1)) \
      || echo "  warning: delete of $oid failed (it stays until deleted or expired)" >&2
  done
  echo "  deleted $n"
}

# Upload one object (arguments after `object put -r <node>`); the output is left in PUT_OUT.
# A storage node checks a session token's issued-at against its own "now", which is the timestamp of the
# last block of its FS chain, not a running clock (neofs-node v0.59.0, VerifySessionTokenMessage). neofs-cli
# already backdates issued-at by 30 s, but when that block is older still the put is refused with
# "V2 token is invalid at <node time>, token iat <later time>" (G205). Wait and try again, on the next TestNet
# storage node when one of st1-st4 is in use; later uploads stay on the node that worked. Only this refusal is
# retried: the request is rejected before anything is stored, so a retry can't leave a duplicate object.
RETRY_DELAY="${NEOFS_RETRY_DELAY:-30}"
next_node() {
  case "$1" in
    grpcs://st[1-4].t5.fs.neo.org:8082) local n="${1#grpcs://st}"; n="${n%%.*}"; echo "grpcs://st$(( n % 4 + 1 )).t5.fs.neo.org:8082" ;;
    *) echo "$1" ;;
  esac
}
PUT_OUT=""
put_object() {
  local try nxt
  for try in 1 2 3; do
    if PUT_OUT="$(cli object put -r "$RPC" "$@" 2>&1)"; then return 0; fi
    case "$PUT_OUT" in *"token is invalid at"*) ;; *) return 1 ;; esac
    [ "$try" = 3 ] && return 1
    nxt="$(next_node "$RPC")"
    echo "  $RPC refused the session token (its chain time is behind, G205); retry $try of 2 in ${RETRY_DELAY}s on $nxt" >&2
    sleep "$RETRY_DELAY"
    RPC="$nxt"
  done
}

if [ "$LIST_ONLY" = 1 ]; then list_objects; exit 0; fi
if [ "$UNDEPLOY" = 1 ]; then
  LIST="$(list_objects)"
  MINE="$(printf '%s\n' "$LIST" | awk -F'\t' -v s="$SITE" '$3 == s { print $1 }')"
  echo "undeploy site '$SITE' from container $CID: $(printf '%s' "$MINE" | grep -c . || true) objects"
  [ "$DRY_RUN" = 1 ] || printf '%s\n' "$MINE" | delete_objects
  exit 0
fi

# Collect files first and refuse bad paths before anything is uploaded.
FILES=()
while IFS= read -r -d '' f; do FILES+=("${f#./}"); done < <(cd "$DIR" && find . -type f ! -path '*/.*' -print0 | sort -z)
[ "${#FILES[@]}" -gt 0 ] || { echo "no files in $DIR" >&2; exit 2; }
for p in "${FILES[@]}"; do
  case "$p" in *,*|*=*) echo "refusing $p: neofs-cli can't pass ',' or '=' inside an attribute value" >&2; exit 2 ;; esac
done
fp() { if [ -n "$PREFIX" ]; then printf '%s/%s' "$PREFIX" "$1"; else printf '%s' "$1"; fi; }
PATHS="$(for p in "${FILES[@]}"; do fp "$p"; echo; done)"

# Refuse before uploading if another site (or a file this script didn't make) owns one of our paths.
if [ "$DRY_RUN" = 0 ]; then
  LIST="$(list_objects)"
  CONFLICTS="$(printf '%s\n' "$LIST" | awk -F'\t' -v s="$SITE" -v adopt="$ADOPT" '
    NR == FNR { mine[$0] = 1; next }
    ($2 in mine) && $3 != s && !(adopt && $3 == "" && $4 != "") {
      print "  " $2 " is " ($3 != "" ? "site \x27" $3 "\x27" : ($4 != "" ? "an untagged deploy (--adopt-legacy if it is this site)" : "a file not made by this script")) " (" $1 ")" }' \
    <(printf '%s\n' "$PATHS") -)"
  if [ -n "$CONFLICTS" ]; then
    echo "refusing to deploy site '$SITE': these paths already belong to something else in container $CID, and the" >&2
    echo "newer upload would hide it. Deploy under another --prefix, or remove them first:" >&2
    printf '%s\n' "$CONFLICTS" >&2
    exit 1
  fi
fi

DEPLOY="$(date -u +%Y%m%dT%H%M%SZ)-$RANDOM"
echo "deploy $DEPLOY of site '$SITE': ${#FILES[@]} files from $DIR to container $CID${PREFIX:+ under $PREFIX/}"
for p in "${FILES[@]}"; do
  ct="$(content_type "$p")"; path="$(fp "$p")"
  if [ "$DRY_RUN" = 1 ]; then echo "  would put $path ($ct)"; continue; fi
  args=(--cid "$CID" --file "$DIR/$p" --no-progress -t 60s
        --attributes "FilePath=$path,Content-Type=$ct,SiteName=$SITE,SiteDeploy=$DEPLOY")
  [ -n "$LIFETIME" ] && args+=(--lifetime "$LIFETIME")
  put_object "${args[@]}" || { echo "$PUT_OUT" >&2; echo "upload of $path failed; old deploy left in place" >&2; exit 1; }
  out="$PUT_OUT"
  oid="$(printf '%s\n' "$out" | sed -n 's/^ *OID: //p')"
  [ -n "$oid" ] || { echo "$out" >&2; echo "no object ID for $path" >&2; exit 1; }
  echo "  put $path ($ct) -> $oid"
done

if [ "$DRY_RUN" = 0 ] && [ "$KEEP_OLD" = 0 ]; then
  # This site's earlier deploys: SiteName exactly ours and SiteDeploy not this deploy's. With
  # --adopt-legacy also untagged deploy objects at a path this deploy just uploaded.
  LIST="$(list_objects)"
  OLD="$(printf '%s\n' "$LIST" | awk -F'\t' -v s="$SITE" -v d="$DEPLOY" -v adopt="$ADOPT" '
    NR == FNR { mine[$0] = 1; next }
    ($3 == s && $4 != d) || (adopt && $3 == "" && $4 != "" && ($2 in mine)) { print $1 }' <(printf '%s\n' "$PATHS") -)"
  echo "removing $(printf '%s' "$OLD" | grep -c . || true) objects of earlier deploys of site '$SITE'"
  printf '%s\n' "$OLD" | delete_objects
  if [ "$ADOPT" = 1 ]; then
    LEFT="$(printf '%s\n' "$LIST" | awk -F'\t' 'NR == FNR { mine[$0] = 1; next } $3 == "" && $4 != "" && !($2 in mine) { print "  " $2 " (" $1 ")" }' <(printf '%s\n' "$PATHS") -)"
    [ -z "$LEFT" ] || { echo "untagged deploy objects at paths this site no longer has (not deleted; remove them by hand if they are this site's):"; printf '%s\n' "$LEFT"; }
  fi
fi

echo "URL: $GATEWAY/v1/objects/$CID/by_attribute/FilePath/$(fp "$INDEX")"
