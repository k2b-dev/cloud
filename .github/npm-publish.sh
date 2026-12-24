#!/usr/bin/env bash
# Publish a workspace package to npm with provenance, unless npm already has this version.
# Usage: .github/npm-publish.sh <package directory>
set -euo pipefail
if [[ "${1:-}" == "--help" ]]; then sed -n '2,3p' "$0" | cut -c3-; exit 0; fi
if [[ $# -ne 1 ]]; then echo "usage: $0 <package directory>" >&2; exit 2; fi

cd "$1"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

# Prints a registry field, or nothing when npm does not know the package or version. Any other failure ends the job.
lookup() {
  npm view "$@" --prefer-online 2>"$work/error" && return
  grep -q E404 "$work/error" || { cat "$work/error" >&2; return 1; }
}

name=$(jq -r .name package.json)
version=$(jq -r .version package.json)
published=$(lookup "$name@$version" version)
if [[ "$published" == "$version" ]]; then
  echo "$name@$version is already published."
  exit 0
fi

# npm moves a dist-tag to whatever is published last. A release that finishes after a newer one must not take
# `latest` back, so it gets a tag of its own.
tag=latest
if [[ "$version" == *-* ]]; then
  tag=next
else
  latest=$(lookup "$name" dist-tags.latest)
  [[ "$(printf '%s\n' "$version" "$latest" | sort -V | tail -n 1)" == "$version" ]] || tag=older
fi

# npm publishes the specifiers of a workspace unchanged; Bun writes the real versions into its archive.
bun pm pack --destination "$work"
archive=("$work"/*.tgz)
if tar -xOf "${archive[0]}" package/package.json | grep -E '"(workspace|catalog):'; then
  echo "The archive still names a workspace version." >&2
  exit 1
fi
npm publish "${archive[0]}" --provenance --access public --tag "$tag"
