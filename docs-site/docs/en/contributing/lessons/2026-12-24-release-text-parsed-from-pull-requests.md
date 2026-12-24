### Releases lost changes that were described only in commit and pull request text

- **What happened:** Release after release needed manual repair: a Cloud release was skipped ([#1298](https://github.com/k2b-dev/cloud/issues/1298)), at least five merged changes missed the changelog ([#1592](https://github.com/k2b-dev/cloud/issues/1592)), and security advisory merges had to be listed again by hand.
- **Root cause:** Versions and changelogs came from parsing squash-commit messages and the body of the release pull request. Markup, wrapped lines, long bodies, and commits without a pull request each broke the parser in another way. Every guard checked one more form of that text.
- **Error class:** Release content derived from free text that other tools rewrite.
- **Guard:** Check: `scripts/check-changeset.ts` requires a `.changeset/` entry for shipped code and compares every generated file of a release pull request with what its entries give. This replaces the `release-body` job, `check-release-pr-body`, the `release-please-version` rule, and the override blocks that earlier lessons name.
