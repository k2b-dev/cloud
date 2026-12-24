# Cloud

Cloud is an open-source application platform built around independently
deployed applications and designed to run on infrastructure controlled by its
operator. The platform supplies identity, access, UI, data foundations,
automation, observability, discovery, and operations. Each application owns
its domain, routes, durable data, image, and release cycle.

The global agent defaults still apply. This file adds the context needed when
working on Cloud itself.

## Work as a Cloud maintainer

Always read the `cloud-dev` skill, and the `cloud-ui` skill for pages and
browser code. They are the portable, public guide for people building
applications on Cloud, so their contracts apply to built-in apps too.
Inside this monorepo, also use the current checkout and the maintainer rules
below. Repository internals, local Fibel setup, and workspace commands belong
here or in maintainer documentation, not in the public skills.

Use `cloud-cli` instead when the task only operates an existing Cloud
installation and does not change its code.

Give each change one owner. Built-in and third-party applications must use
the same public platform contract.

## Know the roles and owners

Use these words consistently:

- **maintainer** means the person directing or reviewing work in this
  repository;
- **application author** means someone building a built-in or third-party
  Cloud application;
- **Cloud user** means an end user of a running Cloud installation;
- **operator** means the person or organization running that installation and
  its infrastructure;
- **agent** means the coding agent reading this file and changing Cloud;
- **platform** means the public application contracts and shared mechanisms in
  `packages/cloud`;
- **Core** means the global Cloud product surfaces in `apps/cloud/services/core`;
- **gateway** means registry-driven request routing in `apps/cloud/services/gateway`;
- **application** means one independently deployed domain service under
  `apps/cloud/services/*`;
- **`@k2b/ui`** means the standalone SolidJS component library in
  `packages/ui`;
- **`@k2b/ssr`** means the standalone SolidJS islands SSR framework in
  `packages/ssr`;
- **`@k2b/editor`** means the standalone SolidJS Markdown editor package in
  `packages/editor`;
- **`@k2b/stdlib`** means the standalone headless utility library (crypto,
  dates, i18n, finance, browser and SolidJS primitives) in `packages/stdlib`;
- **documentation** means the canonical Fibel sources under `apps/cloud/docs`;
- **deployment** means placement, networking, configuration, and runtime
  infrastructure.

Put shared behavior in the lowest layer that owns it.

Cloud and every Cloud application are consumers of `@k2b/ui`. The component
library is independently usable by other SolidJS projects and must not depend
on Cloud packages, routes, permissions, or domain state.

## Start from the live checkout

1. Inspect `git status`. Never format, stage, discard or rewrite others' work.
2. Read public exports and types, their implementation and focused tests, then
   the current documentation. Real applications are examples, not contracts.
3. Name the owning layer and observable behavior before choosing files.
4. Search every real caller of the affected contract before changing or
   deleting it.

Use the checkout's loopback HTTP origin on port `${FIBEL_PORT:-4187}`. Search
`/api/search?q=WORDS` and read the returned path at `/api/pages/PATH` with
`Accept: text/markdown`.
Use `list_collections`, `search_docs` and `read_doc`
only on an MCP connection to this checkout's `/_fibel/mcp`.

If the site does not answer, start it with
`docker compose -f apps/cloud/docs/compose.yml up --build -d --wait --renew-anon-volumes`. If that
is not possible, say so clearly and read `apps/cloud/docs/docs/en`, public exports,
types, and focused tests. Do not silently rely on an older checkout or rendered
HTML.

## Work in Git

`main` is protected. Every change reaches it through a pull request that
passes the `gate` check and is squash-merged. Agents never push to `main`,
never create or move tags, and never trigger a release.

Create a branch and worktree for each task without asking for approval.
Use the current branch if the maintainer explicitly requests it.

- Branch names are `type/short-slug` (`fix/recovery-401`, `feat/grids-export`).
- From the main checkout, set `slug` and `type` for the task. For example,

  ```bash
  slug=recovery-401
  type=fix
  git fetch origin
  git worktree add -b "$type/$slug" "../cloud-wt/$slug" origin/main
  cd "../cloud-wt/$slug" && bun install --frozen-lockfile && bun run --cwd packages/ui build
  ```

- Run `dev:*` only from the checkout mounted by the development stack.
  In a worktree, run the local checks below,
  browser and integration tests included, and `docker build` when the image
  changed. Verify the running stack in its checkout or in CI.
- Commit as you go without separate approval. One approval covers pushing
  the branch, opening the PR and enabling auto-merge. Run `gh pr create --fill` after pushing.
  Wait for the ready PR's full `gate` to pass before `gh pr merge --auto`.
  The queue checks the merge result again. After merge, remove the clean
  worktree with `git worktree remove "../cloud-wt/$slug"` from the main checkout.

The PR title becomes the squash commit and must be a Conventional Commit of
the form `type(scope): outcome`. Follow [Branch and merge](apps/cloud/docs/docs/en/contributing/release-process.md#branch-and-merge).
Use demo data for screenshots. Use light mode unless reviewing dark rendering.

A change to shipped code adds a release entry, a new file `.changeset/NAME.md`:

```markdown
---
"@k2b/cloud-product": patch
---

Mail keeps list subscriptions after a provider restart.
```

Name the published package you changed (`@k2b/cloud`, `ui`, `ssr`, `stdlib`,
`editor`); everything else ships as `@k2b/cloud-product`. Name both when Cloud
users or operators notice a package change. Use `patch` for a fix
and `minor` for a new feature. A breaking change is `minor` below 1.0, starts
its text with `**Breaking:**` and requires explicit maintainer approval. Write
the text for the person who uses the change. Tests, scripts, workflows and
contributor pages need no entry. If something else ships nothing, leave out the
package line and give the reason. Check your commits with
`bun scripts/check-changeset.ts`; see
[Describe the change](apps/cloud/docs/docs/en/contributing/release-process.md#describe-the-change).

Never edit `version` fields or a `CHANGELOG.md`; the release pull request owns
them.

## Track work

Use GitHub Issues as the only task tracker. Keep the scope and acceptance
criteria in the issue. For work in progress, use an issue checklist or a
comment with the remaining steps and links to the relevant pull requests.
A pull request closes its issue with `Closes #n` when it resolves the whole
issue.

- An issue describes one problem in at most four short sections: what is
  wrong, how to reproduce it (a command), the suspected cause with
  `file:line`, and a proposal. Keep private operational details out of GitHub.
- Use the "Agent report" issue form for issues an agent files; the "Bug
  report" form is for people.
- Ideas and feature requests go to Discussions, not Issues.
- A one-commit fix needs only a pull request.

## Keep the model small

- Declare infrastructure variables in `packages/cloud/src/config/env.ts`
  or the application's `src/env.ts`. Run `bun scripts/generate-config-docs.ts`.
  Keep direct environment reads there. Leave generated files to the generators.
- For a new application, add its folder under `apps/cloud/services` and update both
  `scripts/templates/compose.dev.yml` and `scripts/templates/compose.prod.yml`.
  Run `bun scripts/generate-app-deployments.ts` before generating configuration docs.
- Add a repository rule in `scripts/checks/<name>.ts`. Export `rule` with that
  name. Find applicable rules with `bun scripts/check.ts --help`.
- Give new scripts `--help`. Add a package script only if CI or docs use it.

## Hit every affected boundary

Before calling a change complete, decide which of these apply:

- **Application routing:** declared prefixes, mounted Hono routes, gateway
  registration, and OpenAPI metadata agree. A running process alone does not
  prove route readiness.
- **Identity and access:** route policy controls entry; every API, SSR path,
  background action, and CLI reaches the same permission-aware service. Use
  `actor` for request identity and audit context, and `accessSubject` for
  grants. After locking, recheck access in the same transaction. Test all
  callers of shared policy, including workspace tests. Visibility grants nothing.
- **Public application contract:** use documented exports. Keep feature code
  independent of other applications. Discover providers through the platform.
  Keep conversions at transport boundaries and domain rules in the owning app.
- **Server and browser:** SSR owns initial data and permissions. Solid islands
  own only the interaction that needs a browser. Reload, navigation, and URL
  state preserve the same result.
- **Internationalization:** resolve one request-scoped locale. Applications own
  their message catalogs and final human-facing strings; stable codes, logs,
  and message keys do not become translated transport contracts. Use the
  inherited `@k2b/ui` locale for rendering and forward locale metadata across
  capabilities and widgets. Never introduce process-global locale state,
  per-component locale plumbing, or a language picker as incidental scope.
  Localized setting presentation inherits the application's base locale;
  notification senders pass locale metadata to both renderers rather than
  adding locale to application payload schemas.
- **Data and effects:** applications own durable domain data in Postgres;
  NATS JetStream coordinates distributed work; Valkey owns caches and rate limits. Commit domain state before
  retryable notifications or external effects. Bound work that can grow or
  repeat: input sizes, pagination, batches, queues and buffers, concurrency,
  retries, and tool or agent loops. Define cancellation and overload behavior
  explicitly. Derive limits from a public contract or operational budget; do
  not invent arbitrary caps. Keep the database out of per-message, per-keystroke
  and per-delivery paths (DATA-13), and pin each hot path's statement count
  with `scripts/fixtures/sql-meter.ts`.
- **Shared UI:** use public `@k2b/ui` components for controls, feedback,
  surfaces, and layout whenever they can express the requirement. Application
  components compose domain behavior; they do not recreate generic UI
  contracts. If no shared primitive fits, explain the gap and agree with the
  maintainer whether to extend `@k2b/ui` or create app-owned UI. Custom UI must
  follow the same tokens, semantics, interaction, accessibility, responsive,
  and theme principles. Use the shared access dialog with `target: { type, id }`
  for resource grants. Keep it mounted during refetches. Use human names
  for principals. Use `Lightbox` for file previews.
- **Application set:** the application list is derived from the workspace
  through `scripts/workspace.ts`; the `app-set` check fails on drift between
  the workspace, Compose files, and CI.
- **Release surface:** a runtime-contract change needs a `minor` release entry
  for `@k2b/cloud-product` and an operations documentation note, because it
  lands in the next `cloud-vX.Y.Z` automatically.
- **Knowledge:** observable public behavior, examples, tests, Fibel pages, and
  the published skill tell one story.

## Where things live

- `packages/cloud` — public platform library and shared server/browser
  mechanisms;
- `apps/cloud/services/core` — authentication, profile, settings, legal, and other global
  Cloud surfaces;
- `apps/cloud/services/gateway` and `apps/cloud/services/gateway-ops` — routing, discovery, and
  operational visibility;
- `packages/ui` — standalone `@k2b/ui` package with no Cloud or
  application-domain dependencies;
- `packages/ssr` — standalone `@k2b/ssr` framework with no Cloud
  dependencies; its `AGENTS.md` covers framework internals;
- `packages/editor` — standalone `@k2b/editor` package (editor, toolbar,
  bubble menu, slash menu) on `@k2b/ui`, with no Cloud dependencies;
- `packages/stdlib` — standalone `@k2b/stdlib` library with no Cloud or UI
  dependencies, also used by projects outside Cloud;
- `apps/cloud/cli` — the `cld` host. `apps/speedtest` is a separate tool.
  See `appIds()` in `scripts/workspace.ts` for deployable applications.
  `runner` consumes leases without an HTTP entry point.
- `apps/cloud/docs/docs/en` — canonical developer and operations documentation;
- `apps/cloud/docs/src/ui/context` and `apps/cloud/docs/src/ui/demo-sections` — canonical
  UI guidance and representative live states;
- `skills/cloud-dev` — portable server contract for Cloud
  applications, with the shared terms and documentation sources;
- `skills/cloud-ui` — the one UI skill for Cloud
  applications: screens, pages, and browser code;
- `packages/ui/skills/k2b-ui` — UI references, recipes, pictures, and the
  mockup and port tools that ship in `@k2b/ui`, with a short entry for
  SolidJS projects without Cloud;
- `skills/cloud-cli` — operating an installed Cloud through `cld`;
- `skills/ssr` — building applications with `@k2b/ssr`;
- `skills/stdlib` — using `@k2b/stdlib`;
- `.github/workflows` — `ci.yml` (PR gate), `nightly.yml`, `main.yml`
  (sha images, release PR and tags), `release.yml`, `build-images.yml`,
  `codeql.yml` (main and weekly; outside `gate`);
- `scripts/checks` — repository rules;
- `scripts/workspace.ts` — the application list.

## Develop without collateral damage

After a fresh clone or lockfile change, run `bun install --frozen-lockfile`.

- `bun run dev` starts the infrastructure and core stack; use `dev:full` only
  when every optional application is needed.
- Containers do not watch source files. Restart the owner of changed app
  source with `bun run dev:restart ID`. For `apps/cloud/services/gateway/src`, run
  `bun run dev:restart gateway gateway-ops`. For `packages/cloud/src`,
  `packages/cloud/scripts` or root `styles.css`, run `bun run dev:restart --running`.
- Use `dev:rebuild` for affected consumers of UI, SSR, stdlib, dependency,
  manifest or Dockerfile changes. Check readiness with `dev:status`.
- `dev:down` removes the app stack but keeps its infrastructure available.
- The documentation service runs from `apps/cloud/docs/compose.yml`; see
  [Monorepo development](apps/cloud/docs/docs/en/operations/monorepo-development.md).
- Run `bun run dev:help` for the complete current command catalog.

Integration files must import the gate through a path containing
`scripts/fixtures/test-infra`. Never list files manually. Set only the
`CLOUD_TEST_*` targets each suite needs. Use a dedicated database ending in
`_test` and a test bucket ending in `-test`. Never use development data.
`bun run test` reports skipped integration files without those targets.
`bun run test --integration` selects integration files and requires a target.
See [Integration testing](apps/cloud/docs/docs/en/contributing/testing-integration.md)
for credentials, `connectTestNats()`, `testSyncNamespace()` and isolated fixtures.

Reuse a healthy existing stack when possible. Start only what the task needs,
and stop only processes or containers you started and can identify exactly.

When testing the current checkout against the development server, use
`bun run dev:cld -- --profile NAME <args>`. It runs the workspace CLI source against
the loopback development server on port 3000 and keeps its own configuration under `.local/cld/`,
separate from the installed `cld`. Do not use an installed `cld` for this path
because it may lag behind the checkout. Installed `cld` remains the right choice when the
task only operates a deployed Cloud installation.

Declare dependencies in the importing package. Pin exact versions. Use
`catalog:` for catalog entries in private packages and matching exact versions
in published packages. Peer ranges must include the workspace version.
Update `bun.lock` with the manifest. Keep the platform's `sideEffects` list
exact. Check published entries in a packed consumer outside the workspace.

Do not add speculative hooks, aliases, compatibility paths, casts,
placeholders, or adjacent cleanup. Preserve identity, permission, lifecycle,
data-ownership, and deployment boundaries unless the task explicitly changes
one of them.

## Keep the documentation contract current

Update the canonical Fibel page, example, or UI context when observable
behavior changes: public exports, defaults, errors, permissions, lifecycle,
routes, configuration, deployment, or shared component contracts. Internal
refactors with unchanged behavior need no public prose.

Keep detailed API knowledge in canonical documentation. Change `cloud-dev`
or `cloud-ui` only when the stable development workflow or a cross-cutting
platform invariant changes. Read
[Document Cloud core changes](apps/cloud/docs/docs/en/contributing/document-cloud-core-changes.md)
for exact ownership. Run `bun run --cwd apps/cloud/docs verify:docs` for site changes.
Update `apps/cloud/docs/evals/<skill>/evals.json` when the public workflow changes.
Use `bun scripts/check.ts skills` for structure, required terms and local paths.

## Verify the seam you changed

Start with the fastest check that can disprove the change. Reproduce bugs before
fixing them when practical, run focused tests at the highest public seam, then
widen to the owning package's typecheck, build, documentation checks, or root
checks only when the boundary requires it.
A fix pull request answers "How do we prevent this next time?" with a guard
(check, test, or convention ID) or a reason why none, and adds one new file at
`apps/cloud/docs/docs/en/contributing/lessons/YYYY-MM-DD-<unique-slug>.md`.
Follow [Add a lesson](apps/cloud/docs/docs/en/contributing/lessons-learned.md#add-a-lesson);
never insert entries into the shared page, which Fibel assembles at runtime.

Draft PRs run setup, `bun run check` and PR metadata checks. Their `gate`
fails by design. Marking a PR ready starts a new run. PR test shards select
affected workspaces and consumers. Integration can skip on a PR. The merge
queue runs the full workspace selection. WebKit, Grids, docs, packed consumers
and image checks have their own path filters. The queue's gate is authoritative.

In workflows use `./.github/actions/install`, `.github/psql.sh` and
`.github/start-playwright.sh`. Give cleanup steps their own timeouts.
Use the pinned GHCR mirror for Docker Hub images. Install image dependencies
with `bun scripts/ci-install.ts --image`. Set `INSTALL_LIMIT_SECONDS=120` in CI.

Locally, run `bun run --cwd <package folder> typecheck` and
`bun run test --filter <package folder>` for each package you touched; the
focused run includes the package's behavior and Chromium browser tests. Add
`bun run test --integration --filter <package folder>` against the local
test infrastructure when server code changed. Run the full `bun run check` and
`bun run test` only when a change touches the repository checks, the build or
test system, or many packages. See [What CI runs](apps/cloud/docs/docs/en/contributing/testing-ci.md#what-ci-runs).

Read [Testing](apps/cloud/docs/docs/en/contributing/testing.md) before adding tests.
Use `testShortId()` for short IDs and freeze clocks. Avoid `.only`, downloads
at import time and module mocks outside isolated suites. Gate SQL in hooks.
Call `.execute()` before passing lazy SQL to promise matchers.
Name DOM tests `*.behavior.test.ts(x)`. Read SSR props with `islandProps()`.
For [browser tests](apps/cloud/docs/docs/en/contributing/testing-browsers.md), use
`launchBrowser()`, at least `launchHookMs` for launch hooks and `pageErrors(page)`.
Wait for observable state with a deadline.
Bound child processes and cleanup. Split growing suites by measured CI times.
Test upgrades with existing data and queued work. Verify denied requests
against an existing target. For SQL budgets, assert the whole batch ran.

Review only the owned diff and run `git diff --check`. A finished handoff says
what behavior changed, which boundaries were checked, what ran, what passed,
and what could not be verified. Code, tests, current documentation, and agent
knowledge should agree before the work is done.
