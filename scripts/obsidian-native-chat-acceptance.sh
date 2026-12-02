#!/usr/bin/env bash
# Reproducible, targeted EN/RU and light/dark chat UX evidence.
# Run from the checked-out candidate; requires a verified package from that HEAD.
# Usage: bash scripts/obsidian-native-chat-acceptance.sh <package-dir> <new-absolute-evidence-dir>
# The existing host harness starts a fresh, no-route synthetic profile per locale.
# Screenshots are evidence for independent visual inspection, not automatic visual approval.
set -euo pipefail
umask 077
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$repo"
if [[ "$#" != 2 || "$2" != /* || -e "$2" || -L "$2" ]]; then
  echo 'CHAT_ACCEPTANCE: verified package and a fresh absolute evidence directory are required' >&2
  exit 2
fi
package="$(realpath "$1")"
evidence="$2"
node "$repo/scripts/standalone-package.mjs" verify "$package"
mkdir -m 700 "$evidence"
{
  printf 'candidate_head=%s\n' "$(git rev-parse HEAD)"
  printf 'candidate_base=%s\n' "$(git merge-base HEAD origin/develop)"
  node "$repo/scripts/standalone-package.mjs" verify "$package"
  printf '%s\n' 'Runner: scripts/obsidian-native-chat-acceptance.sh; isolated synthetic host; EN then RU; both light and dark captures.'
} > "$evidence/manifest.txt"
for spec in en:en_US ru:ru_RU; do
  locale_id="${spec%%:*}"
  host_locale="${spec#*:}"
  if ! locale -a | grep -qi "^$host_locale\.utf8$"; then
    echo "CHAT_ACCEPTANCE: required OS locale unavailable: $host_locale" >&2
    exit 2
  fi
  LANG="$host_locale.UTF-8" LANGUAGE="$host_locale:$locale_id" LC_ALL="$host_locale.UTF-8" \
    OKS_CHAT_EXPECTED_LOCALE="$locale_id" OKS_NATIVE_CHAT_TEST=1 OKS_HOST_NO_ROUTE=1 \
    OKS_NATIVE_CHAT_VISUAL_DIR="$evidence/$locale_id" OKS_STANDALONE_PACKAGE_DIR="$package" \
    bash "$repo/scripts/obsidian-host-smoke.sh" 2>&1 | tee "$evidence/$locale_id.log"
  grep -Fq "OBSIDIAN_NATIVE_CHAT_PASS: locale=$locale_id; visual captures=light/dark;" "$evidence/$locale_id.log"
  grep -Fq 'OBSIDIAN_NATIVE_CHAT_WIRE_PASS: exactly two authorized fixture requests' "$evidence/$locale_id.log"
  grep -Fq 'OBSIDIAN_HOST_CLEAN_REMOVAL_PASS' "$evidence/$locale_id.log"
  for stage in initial short-scope short-composer preview answer; do
    for theme in light dark; do test -s "$evidence/$locale_id/$stage-$theme.png"; done
  done
  printf '%s\n' "CHAT_ACCEPTANCE_LOCALE_PASS: $locale_id"
done
(cd "$evidence" && sha256sum manifest.txt en.log ru.log en/*.png ru/*.png > SHA256SUMS)
echo 'CHAT_ACCEPTANCE_MATRIX_PASS: EN/RU, light/dark, 20 captures; independent visual review required'
