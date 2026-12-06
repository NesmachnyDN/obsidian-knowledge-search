# Sourced only by the disposable Obsidian host smoke. The callers select fixed
# repository-owned phase functions; no source or phase is obtained from a Vault.
run_host_phase() {
  local duration="$1" script="$2" phase="$3" body code
  [[ "$phase" =~ ^[a-z][a-z-]*$ ]] || return 2
  body="$(cat "$repo/scripts/$script")" || return
  # Prettier normalizes a parenthesized arrow expression to `async (...) => {...};`.
  # Remove only its terminal statement separator, then explicitly invoke it.
  printf -v code '(%s\n)("%s")' "${body%;}" "$phase"
  timeout "$duration" "$cli" eval "code=$code"
}
