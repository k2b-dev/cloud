# Contributing

Thank you for helping. Small, focused bug fixes and improvements to reliability
and performance are welcome without asking first. Before you build a new
feature, use the form
[Request a feature](https://github.com/k2b-dev/cloud/issues/new?template=feature.yml)
and wait until the issue has the label `ready`. It then says what to build.
Rewrites and pull requests that mix unrelated changes are likely to be closed.

Report a vulnerability privately as described in [SECURITY.md](SECURITY.md).
This project follows the [code of conduct](CODE_OF_CONDUCT.md).

## Where things are

| Folder | Contents |
| --- | --- |
| `packages/` | The npm libraries `cloud`, `ui`, `editor`, `ssr`, and `stdlib` |
| `packages/luma/` | The photo editor and what it calculates. It is private and not released yet |
| `apps/` | Cloud in `apps/cloud/`, the standalone web apps, and the tools website |
| `apps/cloud/services/` | The Cloud apps, the gateway, and other services, one folder each |
| `apps/cloud/cli/`, `apps/cloud/pwas/` | The `cld` command and Cloud Login |
| `apps/cloud/docs/` | The website and the documentation |
| `apps/cloud/` | `Dockerfile` for the app images, and the Compose files for development |
| `apps/cloud/deploy/` | The files an operator needs to run Cloud: `compose.prod.yml`, `.env.prod.example`, and the security profiles of the Code runner |
| `apps/notes/`, `apps/speedtest/` | The standalone web apps |
| `apps/tools/` | The tools website. It needs no Cloud and is not released yet |
| `skills/` | Skills for coding agents. `bash scripts/install-skills.sh` links them on your computer, except `verify-cloud`, which is only for work on this repository |
| `scripts/` | Commands for development, tests, and the release |
| `scripts/checks/` | Repository rules, one file each. `bun scripts/check.ts --help` lists them |
| `tests/` | Tests that span several packages. The tests of one package are in its own folder |
| `patches/` | Our changes to npm packages, applied by `bun install` |
| `.changeset/` | What the next release says about each change, see [below](#describe-the-change-for-the-release) |
| `.github/` | The issue forms, and the actions and scripts that the workflows share |
| `.github/workflows/` | The checks of a pull request (`ci.yml`), the nightly run (`nightly.yml`), and the release (`main.yml`, `release.yml`) |

Nothing else belongs at the top of the repository. The rule `root-entries` lists what may be
there and why, and fails for anything else that Git tracks.

The skills [`cloud-dev`](skills/cloud-dev/SKILL.md) and
[`cloud-ui`](skills/cloud-ui/SKILL.md) hold the design rules for Cloud apps,
[`AGENTS.md`](AGENTS.md) the rules for maintainers and coding agents. In
`packages/ssr`, also read its own [`AGENTS.md`](packages/ssr/AGENTS.md).
Maintainers work with the
[software factory](https://github.com/k2b-dev/software-factory): it defines how
an issue becomes `ready`, and how a change is reviewed and reaches `main`.

## Set up

You need Bun 1.4.4 or newer, Docker, and Docker Compose v2.

```bash
bun install --frozen-lockfile
bun run --cwd packages/ui build
bun run dev
```

Cloud then runs at `http://localhost:3000`. The libraries, Notes, Speedtest, and
the tools website do not need `bun run dev`. Run the first two commands in every
new worktree, and the first one again whenever `bun.lock` changed. See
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

Before you add or change a test, read
[Testing](apps/cloud/docs/docs/en/contributing/testing.md). It has the rules for
clocks, waiting, mocks, and processes that a test starts.

The test command includes browser tests. Integration tests are skipped without a test
database. When you change server code, also run
`bun run test --integration --filter <folder>`, see
[Integration testing](apps/cloud/docs/docs/en/contributing/testing-integration.md).
Build the image with `docker build` when you change what goes into it. Run the
full `bun run check` and `bun run test` only when you change the checks, the
build, or many folders.
[What CI runs](apps/cloud/docs/docs/en/contributing/testing-ci.md#what-ci-runs)
lists the checks of a pull request.

When observable behavior changes, update its page in `apps/cloud/docs/docs/en` in
the same pull request and run `bun run --cwd apps/cloud/docs verify:docs`.
[Document Cloud core changes](apps/cloud/docs/docs/en/contributing/document-cloud-core-changes.md)
says which page that is.

A new script in `scripts/` explains itself with `--help`. It gets an entry under
`scripts` in `package.json` only when CI or the documentation uses it.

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
  yes from the maintainer before you build it; it is `minor`, and its text starts with
  `**Breaking:**`.
- Write the text for the person who uses the change.

`bun scripts/check-changeset.ts` says what your commits still need. Do not edit
`version` fields or a `CHANGELOG.md`. See
[Release process](apps/cloud/docs/docs/en/contributing/release-process.md#describe-the-change)
for the remaining cases. That page also says
[who decides on a release](apps/cloud/docs/docs/en/contributing/release-process.md#decide-on-a-release).

## Open a pull request

- The title becomes the commit on `main`. Write it as a Conventional Commit,
  `type(scope): outcome`, such as
  `fix(mail): keep list subscriptions after provider restart`.
- Name the issue it closes with `Closes #n`. Write `Refs #n` when a part of the
  issue stays open. Without an issue, say in one line why there is none.
- Read your whole diff once as a stranger would, and run
  `git diff --check origin/main...HEAD`, which finds stray spaces and conflict markers.
- Say what you saw that shows the change works, and what you could not check. For a
  visible change, add pictures in light mode.
- For a fix, name the kind of mistake, so that the next person finds it in other places
  too. Add a test that fails without the fix; if no test is possible, say why. Then
  answer "How do we prevent this next time?" with that test, a check, or a convention
  that reviews apply, or say why nothing can.
- Everything here is public. Use demo data in pictures and examples, and leave out
  names of people and customers, host names, local paths, and passwords.

A change reaches `main` through a pull request:

1. The `gate` check must pass. It always fails on a draft, which runs only the light
   checks.
2. An independent review looks at exactly the commit that will land. New changes
   need a new review.
3. A change to a path in [`factory.json`](factory.json), such as sign-in,
   permissions, or a migration, also needs a second, separate approval of that
   commit. The maintainers take care of it.
4. The maintainers put the pull request into the merge queue. The queue tests
   the result once more, also with unit, WebKit, and integration tests that the
   pull request [did not run](apps/cloud/docs/docs/en/contributing/testing-ci.md#which-tests-run-when),
   and squash-merges it. Nobody pushes to `main` or merges by hand.

The one exception is a fix for a vulnerability that is not public yet. It is
reviewed in its private advisory, and the maintainer merges it there, see
[Release a fix merged from a security advisory](apps/cloud/docs/docs/en/contributing/release-process.md#release-a-fix-merged-from-a-security-advisory).

## Add an app to Cloud

Most apps live in their own repository, see
[Your first Cloud application](apps/cloud/docs/docs/en/build/getting-started.md).
A built-in app needs a folder in `apps/cloud/services/`, a service in
`scripts/templates/compose.dev.yml` and `scripts/templates/compose.prod.yml`, and
a run of `bun scripts/generate-app-deployments.ts`. See
[Add a built-in application](apps/cloud/docs/docs/en/operations/monorepo-development.md#add-a-built-in-application).
