# Contributing to Cloud

Thanks for helping. This page covers the mechanics; the design rules for
applications live in the [`cloud-dev`](skills/cloud-dev/SKILL.md)
and [`cloud-ui`](skills/cloud-ui/SKILL.md) skills and the
maintainer rules in [`AGENTS.md`](AGENTS.md).

## Set up

```bash
bun install --frozen-lockfile
bun run dev
open http://localhost:3000
```

Bun 1.x, Docker, and Docker Compose v2 are required. See
[Monorepo development](apps/cloud/docs/docs/en/operations/monorepo-development.md)
for the per-application commands.

## What this project accepts

Small, focused bug fixes, reliability and performance improvements, and
tightly scoped maintenance that clearly improves Cloud without changing its
direction are welcome. Large drive-by features, rewrites, and pull requests
that mix unrelated changes are likely to be closed. Propose ideas in
[Discussions](https://github.com/k2b-dev/cloud/discussions/categories/ideas)
before building them; open a bug with the
[bug report form](https://github.com/k2b-dev/cloud/issues/new?template=bug.yml).

## Branch and open a pull request

`main` is protected. Work on a branch named `type/short-slug`, open a pull
request, and it is squash-merged after the `gate` check passes. Each piece of
work gets a worktree under `../cloud-wt/<slug>`:

```bash
git fetch origin
git worktree add ../cloud-wt/<slug> -b fix/<slug> origin/main
cd ../cloud-wt/<slug> && bun install --frozen-lockfile && bun run --cwd packages/ui build
```

The PR title becomes the commit and must be a Conventional Commit:
`type(scope): outcome`, for example `fix(mail): keep list subscriptions after
provider restart`.

A pull request that changes something Cloud ships adds a release entry, a new
file `.changeset/<any-name>.md`:

```markdown
---
"@k2b/cloud-product": patch
---

Mail keeps list subscriptions after a provider restart.
```

Name the published package you changed, such as `@k2b/ui`, or
`@k2b/cloud-product` for an application or the CLI. `patch` fixes, `minor` adds.
`bun scripts/check-changeset.ts` tells you what is missing. Never edit `version`
fields or a `CHANGELOG.md`; the release pull request writes them. See
[Release process](apps/cloud/docs/docs/en/contributing/release-process.md#describe-the-change).

Before opening the pull request, run the typecheck and the focused tests of
each package you changed, for example for Grids:

```bash
bun run --cwd apps/cloud/services/grids typecheck
bun run test --filter apps/cloud/services/grids
```

The focused run includes the package's browser tests.
[What CI runs](apps/cloud/docs/docs/en/contributing/testing.md#what-ci-runs) says
when to add the integration suites or run the full `bun run check` and
`bun run test`. The `gate` runs the full suite on the pull request and again in
the merge queue.

Integration tests run only with `CLOUD_TEST_*` variables set and refuse a
database whose name does not end in `_test`. See
[Testing](apps/cloud/docs/docs/en/contributing/testing.md). `dev:*` commands belong
to the main checkout, not to worktrees.

Reference the issue the pull request closes (`Closes #n`), or say in one line
why none is needed.
A fix pull request also answers "How do we prevent this next time?" with a
guard (a check, a test, or a convention) or a reason why none, and adds its
entry as a new file at
`apps/cloud/docs/docs/en/contributing/lessons/YYYY-MM-DD-<unique-slug>.md`.
Follow [Add a lesson](apps/cloud/docs/docs/en/contributing/lessons-learned.md#add-a-lesson);
the shared page is assembled by Fibel and must not receive entries directly.

## Add an application

An application touches three places:

1. its folder under `apps/cloud/services`, which the root `package.json` lists as `apps/cloud/services/*`;
2. its service in `compose.dev.yml`;
3. its service in `compose.prod.yml`.

Everything else (image name, release set, CI matrix) derives from
`scripts/workspace.ts`. The `app-set` check fails when the three disagree.

## Add a repository rule

A rule is one module under `scripts/checks/`. `bun run check` discovers it;
do not add a `package.json` script or workflow for it.

## Install the agent skills

```bash
bun scripts/install-skills.sh
```

This links the repository skills under `skills/` and the `k2b-ui` skill that
`@k2b/ui` ships (`packages/ui/skills/k2b-ui`) into the agent skill directories
on this machine.

## Update documentation

Documentation is part of the contract. When observable behavior changes, update
the owning page under `apps/cloud/docs/docs/en` in the same pull request, and run
`bun run --cwd apps/cloud/docs verify:docs`. See
[Document Cloud core changes](apps/cloud/docs/docs/en/contributing/document-cloud-core-changes.md).

## Report a vulnerability

Do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).
