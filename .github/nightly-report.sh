#!/usr/bin/env bash
# The last job of nightly.yml: keeps at most one open issue "Nightly is red".
# A red run on main opens it or adds a comment to it, a green run on main closes it.
# Reads NEEDS (toJSON(needs)), RUN (link to the run), GITHUB_REF and GITHUB_SHA; `gh` reads GH_TOKEN and GH_REPO.
set -euo pipefail
title="Nightly is red"

# A job that hits its time limit counts as cancelled, and only gateway-load may skip, away from main.
red=$(jq -r 'to_entries[] | select(.value.result | IN("success", "skipped") | not) | "- `\(.key)`: \(.value.result)"' <<< "$NEEDS")
echo "${red:-Every job passed.}"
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
