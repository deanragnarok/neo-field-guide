# Sourced by the Neo X verify scripts. Builds Foundry signing flags for a keystore account
# without ever reading the password: the password file path is only handed to forge/cast.
#   neox_ks <account> [password-file]   -> sets the array KS=(--account <a> [--password-file <f>])
# Password file: the 2nd argument, else $NEOX_PASSWORD_DIR/<account> (default ~/.foundry/password-files/<account>).
# If no file exists, Foundry prompts for the password on the terminal (interactive runs only).
neox_ks() {
  local a="$1" pf="${2:-}"
  [ -z "$pf" ] && pf="${NEOX_PASSWORD_DIR:-$HOME/.foundry/password-files}/$a"
  KS=(--account "$a")
  if [ -f "$pf" ]; then KS+=(--password-file "$pf"); fi
}
