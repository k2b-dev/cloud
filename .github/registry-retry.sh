#!/usr/bin/env bash
# One more attempt, after a pause, for a step that only fetches or uploads
# images, and only when the registry failed: it did not answer in time, it
# answered 5xx, or it no longer finds a layer that it had. Anything else, such
# as a broken Dockerfile, a red test inside a build, or a refused login, fails
# at the first attempt. Never a third attempt. Never wrap a test or a check.
#
# Usage:
#   .github/registry-retry.sh <command...>  run the command; after an error of
#                                           the registry, run it once more
#   .github/registry-retry.sh --build       after a failed build step: succeed
#                                           only if the build may run once more,
#                                           and write cache=skip to
#                                           $GITHUB_OUTPUT for a missing layer
#   .github/registry-retry.sh --kind        read an error from stdin and print
#                                           registry, cache, or none
set -euo pipefail
if [[ "${1:-}" == "--help" ]]; then sed -n '2,17p' "$0" | cut -c3-; exit 0; fi

registry="${REGISTRY_HOST:-ghcr.io}"
pause="${REGISTRY_RETRY_PAUSE:-60}"

kind() {
  local text
  text=$(cat)
  # A command of the Dockerfile failed, such as a test, or the registry said no.
  if grep -qiE 'did not complete successfully|unauthorized|denied|insufficient_scope|401 Unauthorized|403 Forbidden' <<<"$text"; then
    echo none
  # A layer of the build cache that the cache manifest names is gone.
  elif grep -qE 'could not fetch content descriptor sha256:[0-9a-f]+ .*from remote: not found' <<<"$text"; then
    echo cache
  # A layer that a push had just found or uploaded is gone.
  elif grep -q 'blob unknown to registry' <<<"$text"; then
    echo registry
  # `docker pull` does not name the registry when it passes on a 5xx answer.
  elif grep -qE 'received unexpected HTTP status: 5[0-9][0-9]' <<<"$text"; then
    echo registry
  # Time limits and 5xx answers count only on a line that names the registry.
  elif grep -F "$registry" <<<"$text" | grep -qE 'status: 5[0-9][0-9]|5[0-9][0-9] (Internal Server Error|Bad Gateway|Service Unavailable|Gateway Time-?[Oo]ut)|i/o timeout|TLS handshake timeout|context deadline exceeded|Client\.Timeout exceeded|timeout awaiting response headers|: unavailable: |unknown: unknown error'; then
    echo registry
  else
    echo none
  fi
}

again() {
  echo "::warning::The registry failed. Attempt 2 of 2 follows after ${pause} s; the answer of attempt 1 stands above."
  sleep "$pause"
}

case "${1:-}" in
--kind)
  kind
  ;;
--build)
  # A `uses:` step gives its error to no later step, but BuildKit records it.
  message=$(docker buildx history inspect --format json | jq -r '.Error.Message // empty')
  printf 'Answer to attempt 1:\n%s\n' "$message"
  found=$(kind <<<"$message")
  if [[ "$found" == none ]]; then
    echo "::error::This is not an error of the registry, so the build does not run again."
    exit 1
  fi
  if [[ "$found" == cache ]]; then
    echo "Attempt 2 builds without reading the build cache."
    echo "cache=skip" >>"${GITHUB_OUTPUT:?}"
  fi
  again
  ;;
"")
  echo "Nothing to run; see --help." >&2
  exit 2
  ;;
*)
  errors=$(mktemp)
  trap 'rm -f "$errors"' EXIT
  status=0
  # stdout passes through unchanged; stderr is shown and kept.
  { { "$@" 2>&1 1>&3 3>&- | tee "$errors" >&2; } 3>&1; } || status=$?
  [[ "$status" != 0 ]] || exit 0
  [[ "$(kind <"$errors")" != none ]] || exit "$status"
  again
  "$@"
  ;;
esac
