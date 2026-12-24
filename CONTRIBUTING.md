# Contributing

Thank you for helping. Small, focused bug fixes and improvements to reliability
and performance are welcome. Before you build a new feature, use the form
[Request a feature](https://github.com/k2b-dev/cloud/issues/new?template=feature.yml)
and wait for an answer. Rewrites and pull requests that mix unrelated changes
are likely to be closed.

Report a vulnerability privately as described in [SECURITY.md](SECURITY.md).
This project follows the [code of conduct](CODE_OF_CONDUCT.md).

## Where things are

| Folder | Contents |
| --- | --- |
| `packages/` | The npm libraries `cloud`, `ui`, `editor`, `ssr`, and `stdlib` |
| `apps/cloud/services/` | The Cloud apps, the gateway, and other services, one folder each |
| `apps/cloud/cli/`, `apps/cloud/pwas/` | The `cld` command and Cloud Login |
| `apps/cloud/docs/` | The website and the documentation |
| `apps/cloud/` | `Dockerfile` for the app images, and the Compose files for development |
| `apps/cloud/deploy/` | The files an operator needs to run Cloud: `compose.prod.yml`, `.env.prod.example`, and the security profiles of the Code runner |
| `apps/notes/`, `apps/speedtest/` | The standalone web apps |
| `skills/` | Skills for coding agents. `bash scripts/install-skills.sh` links them on your computer |
| `scripts/checks/` | Repository rules. `bun run check` finds every file that exports `rule` |

The skills [`cloud-dev`](skills/cloud-dev/SKILL.md) and
[`cloud-ui`](skills/cloud-ui/SKILL.md) hold the design rules for Cloud apps,
[`AGENTS.md`](AGENTS.md) the rules for maintainers and coding agents.

## Set up

You need Bun 1.4.4 or newer, Docker, and Docker Compose v2.

```bash
bun install --frozen-lockfile
bun run --cwd packages/ui build
bun run dev
```

Cloud then runs at `http://localhost:3000`. The libraries, Notes, and Speedtest do
not need `bun run dev`. See
[Monorepo development](apps/cloud/docs/docs/en/operations/monorepo-development.md)
for the sign-in and the commands for single apps.

## Make a change and check it

Work on a branch named `type/short-slug`, such as `fix/mail-subscriptions`. Run
the typecheck and the tests of every folder you changed:

```bash
bun run format
bun run --cwd apps/cloud/services/mail typecheck
bun run test --filter apps/cloud/services/mail
```

This includes browser tests. Integration tests are skipped without a test
database, see [Testing](apps/cloud/docs/docs/en/contributing/testing.md). Run the
full `bun run check` and `bun run test` only when you change the checks, the
build, or many folders.
[What CI runs](apps/cloud/docs/docs/en/contributing/testing-ci.md#what-ci-runs)
lists the checks of a pull request.

When observable behavior changes, update its page in `apps/cloud/docs/docs/en` in
the same pull request and run `bun run --cwd apps/cloud/docs verify:docs`.
[Document Cloud core changes](apps/cloud/docs/docs/en/contributing/document-cloud-core-changes.md)
says which page that is.

## Describe the change for the release

A pull request that changes something people install or use adds a file with a
lowercase name, such as `.changeset/mail-lists.md`:

```markdown
---
"@k2b/cloud-product": patch
---

Mail keeps list subscriptions after a provider restart.
```

- Name the library you changed, such as `@k2b/ui`. Name `@k2b/cloud-product` for
  everything under `apps/`, and also when Cloud users notice a library change.
- Use `patch` for a fix and `minor` for something new. A breaking change needs a
  maintainer's approval; it is `minor`, and its text starts with `**Breaking:**`.
- Write the text for the person who uses the change.

`bun scripts/check-changeset.ts` says what your commits still need. Do not edit
`version` fields or a `CHANGELOG.md`. See
[Release process](apps/cloud/docs/docs/en/contributing/release-process.md#describe-the-change)
for the remaining cases.

## Open a pull request

- The title becomes the commit on `main`. Write it as a Conventional Commit,
  `type(scope): outcome`, such as
  `fix(mail): keep list subscriptions after provider restart`.
- Name the issue it closes (`Closes #n`), or say in one line why there is none.
- For a fix, answer "How do we prevent this next time?" with a check, a test, or a
  convention, or say why there is none, and
  [add a lesson](apps/cloud/docs/docs/en/contributing/lessons-learned.md#add-a-lesson).
- Use demo data in screenshots.

The `gate` check must pass. It always fails on a draft, which runs only the light
checks. The merge queue tests the result once more and squash-merges it.

## Add an app to Cloud

Most apps live in their own repository, see
[Your first Cloud application](apps/cloud/docs/docs/en/build/getting-started.md).
A built-in app needs a folder in `apps/cloud/services/`, a service in
`scripts/templates/compose.dev.yml` and `scripts/templates/compose.prod.yml`, and
a run of `bun scripts/generate-app-deployments.ts`. See
[Add a built-in application](apps/cloud/docs/docs/en/operations/monorepo-development.md#add-a-built-in-application).
