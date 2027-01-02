#!/usr/bin/env bash
# The last job of nightly.yml: keeps at most one open issue "Nightly is red".
# A red run on main opens it or adds a comment to it, a green run on main closes it.
# Reads NEEDS (toJSON(needs)), RUN (link to the run), GITHUB_REF, GITHUB_SHA, GH_TOKEN and GH_REPO.
set -euo pipefail
title="Nightly is red"

# A job that hits its time limit counts as cancelled. Only two jobs may skip: gateway-load away from main, and webkit
# behind a webkit-plan that is red itself.
red=$(jq -r 'to_entries[] | select(.value.result | IN("success", "skipped") | not) | "- `\(.key)`: \(.value.result)"' <<< "$NEEDS")
echo "${red:-Every job passed.}"

# A shard is only a number, so its log names the test files: the test runner prints the suites that failed, and the one
# that its time limit stopped. A log that cannot be read never holds up the report. Twenty jobs fit into one issue.
if [[ -n "$red" ]]; then
  jobs=$(gh api --paginate "repos/$GH_REPO/actions/runs/${RUN##*/}/jobs?per_page=100" \
    --jq '.jobs[] | select(.conclusion == "failure" or .conclusion == "cancelled") | [.id, .html_url, .name] | @tsv') \
    || red+=$'\n\nThe list of the red jobs could not be read.'
  while IFS=$'\t' read -r id url name; do
    if [[ -z "$id" ]]; then continue; fi
    suites=$(printf 'header = "Authorization: Bearer %s"\n' "$GH_TOKEN" \
      | curl --config - --fail --silent --show-error --location --max-time 10 "${GITHUB_API_URL:-https://api.github.com}/repos/$GH_REPO/actions/jobs/$id/logs" \
      | sed -nE 's/^[^ ]+ Failed test suites \([0-9]+\): (.*[^[:space:]])\s*$/\1/p; s/^[^ ]+ ##\[error\]Time budget exhausted during (.*); stopping .*/\1 (stopped at the time limit)/p' \
      | paste --serial --delimiters=';' | sed 's/;/; /g') || suites="its log could not be read"
    if [[ -n "$suites" ]]; then files+=$(printf '\n- [%s](%s): %s' "$name" "$url" "$suites"); fi
  done < <(head --lines=20 <<< "${jobs:-}")
  if (( $(wc --lines <<< "${jobs:-}") > 20 )); then files+=$'\n- More than 20 jobs are red, the run shows the others.'; fi
  if [[ -n "${files:-}" ]]; then red+=$'\n\nFailed tests:'"${files:0:50000}"; echo "Failed tests:${files}"; fi
fi
if [[ "$GITHUB_REF" != refs/heads/main ]]; then echo "Only a run on main changes the issue."; exit 0; fi

# By author: `--app github-actions` finds nothing, because GitHub looks for a creator called `app/github-actions`.
# A failed lookup ends the job here, so that it never opens a second issue. The oldest issue comes first.
issues=$(gh issue list --state open --author 'github-actions[bot]' --json number,title --jq "map(select(.title == \"$title\").number) | sort | .[]")

if [[ -n "$red" ]]; then
  body=$(printf 'These jobs failed in the [nightly run](%s) of %s:\n\n%s\n' "$RUN" "${GITHUB_SHA:0:12}" "$red")
  if [[ -n "$issues" ]]; then
    gh issue comment "${issues%%$'\n'*}" --body "$body"
  else
    gh issue create --title "$title" --label new --label bug --body "$body"
  fi
else
  for issue in $issues; do
    gh issue close "$issue" --comment "Every job passed in the [nightly run]($RUN)."
  done
fi
