# Release entries

A pull request that changes something Cloud ships adds one Markdown file to this folder, with a lowercase name such as
`mail-lists.md`. The next release turns the files into versions and changelogs.

```markdown
---
"@k2b/ui": minor
---

`Select` accepts an `emptyText` for a list without a match.
```

- `patch` fixes, `minor` adds. Below 1.0, a breaking change is `minor` and its text starts with `**Breaking:**`; it
  needs a yes from the maintainer before it is built.
- Name the published package you changed: `@k2b/cloud`, `@k2b/ui`, `@k2b/ssr`, `@k2b/stdlib` or `@k2b/editor`. Name
  `@k2b/cloud-product` for an application, a PWA, a website or the CLI, and also when people who use or operate Cloud
  notice the change of a package.
- If nothing is released, leave out the package line and write the reason as text. This also goes with a revert that
  deletes the entry of an unreleased change.

Check it with `bun scripts/check-changeset.ts`. The rules are in the
[release process](../apps/cloud/docs/docs/en/contributing/release-process.md#describe-the-change).
