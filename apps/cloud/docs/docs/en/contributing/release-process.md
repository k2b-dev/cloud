---
title: Release process
navTitle: Release process
section: Contributing
order: 1302
description: How a change on a feature branch becomes a versioned Cloud release with images, CLI, website, PWA, and npm packages.
tags: [contributing, release, versioning, ci]
updated: 2027-01-02
---

# Release process

Cloud releases from `main`. A pull request describes its effect in a small file
under `.changeset/`. [Changesets](https://changesets.dev) collects these
entries in one release pull request, which writes the versions and changelogs.
Merging it publishes. Nobody edits version numbers or a changelog by hand.

## Branch and merge

`main` is protected. Work on a feature branch, open a pull request, and let the
`gate` check pass. An independent review then looks at exactly this commit, and a
change to a path in `factory.json` also needs a second, separate approval of this
commit. The maintainers take care of it.
[CONTRIBUTING.md](https://github.com/k2b-dev/cloud/blob/main/CONTRIBUTING.md#open-a-pull-request)
lists the steps, and the
[software factory](https://github.com/k2b-dev/software-factory) defines the
roles. The maintainers put the pull request into the merge queue, which runs the
gate on the exact merge result, often with
[more tests than the pull request](/en/docs/contributing/testing-ci#which-tests-run-when),
lets only
[reviewed commits](/en/docs/contributing/testing-ci#only-reviewed-commits-land)
pass, and squash-merges the pull request, so the PR title
becomes the commit on `main`. `main` itself is not verified again; `main.yml`
starts straight from the push.

The title is a [Conventional Commit](https://www.conventionalcommits.org/) of
the form `type(scope): outcome`, such as
`fix(mail): keep list subscriptions after provider restart`. It names the
change in the history. It does not decide the next version; the entry does.

A change to a runtime contract (configuration, routes, permissions, data
format, deployment) needs a `minor` entry for `@k2b/cloud-product` and a note on
the matching [Operations](/en/docs/operations) page. It lands in the next
`cloud-vX.Y.Z` automatically.

When a pull request for a built-in app shows screenshots of the UI, take them
in light mode; use dark mode only when the change is about dark rendering. Use
demo data, never a person's real data, and show only the states that changed
or that a decision depends on. Pull requests are public, and one baseline
theme lets reviewers compare screenshots across changes.

## Describe the change

Add one Markdown file directly to `.changeset/` in the same pull request. Give it
a lowercase name after the change, such as `mail-lists.md`. The check refuses
every other file there except `README.md` and `config.json`, because Changesets
skips some of them and reads others that nobody sees. Between the `---` lines
stands one line per package with its bump, and below them the text for the
changelog:

```markdown
---
"@k2b/cloud-product": minor
---

Mail shows a list subscription in the message header and can end it there.
```

| What the pull request changes | Entry |
| --- | --- |
| A published package: `packages/cloud`, `ui`, `ssr`, `stdlib`, or `editor` | Names that package, such as `"@k2b/ui": patch` |
| An application, a PWA, a website, the CLI, or `skills/cloud-cli` | Names `@k2b/cloud-product` |
| Something else that can reach a release: public documentation, other skills, a Dockerfile, Compose, the lockfile, a patch, or an application's `package.json` | Any entry. If nothing is released, an entry without a package that gives the reason |
| Only tests, `scripts/`, workflows, contributor pages, `AGENTS.md`, `skills/verify-cloud`, or a workspace that nobody releases yet (`unreleasedWorkspaces` in `scripts/workspace.ts`) | None |

An entry without a package looks like this:

```markdown
---
---

The Dockerfile comment names the new base image; the image stays the same.
```

Choose the bump by what the reader has to do:

| Change | Below 1.0 | From 1.0 |
| --- | --- | --- |
| A fix | `patch` | `patch` |
| Something new that keeps existing use working | `minor` | `minor` |
| A breaking change | `minor`, and the text starts with `**Breaking:**` | `major` |

A breaking change needs a yes from the maintainer before it is built. All
packages are below 1.0 today. Changesets would turn `major` into 1.0.0, so the
check refuses it.

Write the text for the person who uses the result, in one to three sentences.
Say what changes for them and, for a breaking change, what they have to do. A
pull request that changes several packages can name them in one entry with the
same text or in several entries with their own text. Do not name a package only
because it uses the changed one: every package that ships a released package
gets a patch release by itself, up to `@k2b/cloud-product`.

The Cloud changelog lists such a library only as an updated dependency, without
its text. When people who use or operate Cloud notice the change, name
`@k2b/cloud-product` as well.

The `check` job reads the pull request's own files and entries and prints the
missing entry ready to paste. Run it on your commits before you push:

```bash
bun scripts/check-changeset.ts
```

It also prints the versions that all pending entries give.

To take an unreleased change back, delete its entry and add one without a package
that says what you take back. The deleted entry alone covers nothing, because it
does not say whether the whole change is gone.

A Dependabot pull request passes without an entry, and its update ships with the
next release. If it changes a published package, add the entry in a pull request
of its own; the `packed` check refuses a release that would keep the old version
for changed contents.

## Refresh the bundled location snapshot

The image mirror keeps every pinned DB-IP month, so builds and rebuilds of old
releases do not depend on db-ip.com. To ship newer data, run
`bun scripts/geoip-snapshot.ts <YYYY-MM>` and review the Dockerfile pin and
[sign-in location snapshot details](/en/docs/operations/sign-in-locations).
The pull request's `mirror` job copies the new month to the mirror. Merge it
while DB-IP still serves that month: the current or previous month.

## Decide on a release

| The pending entries hold | Who decides |
| --- | --- |
| No breaking change | Nobody has to be asked. The project lead releases when the last nightly run on `main` passed |
| A breaking change | The maintainer says yes to exactly this release. The last nightly run on `main` must have passed too |

A breaking change is an entry whose text starts with `**Breaking:**`. The release
pull request shows all pending entries. A yes counts for the entries it showed at
that time: when another breaking change joins them, the project lead asks again.
The yes to build a breaking change is not a yes to release it.

This command shows the last nightly run on `main`. A run on another branch does not
count. It includes all browser tests in WebKit, which the merge queue of `main` leaves
out, so a release never ships without them:

```bash
gh run list --workflow nightly.yml --branch main --limit 1
```

If it failed, fix the cause first. After the fix is on `main`, wait for the next
nightly run or start one with `gh workflow run nightly.yml --ref main`. You may start
it right after the landing, because its load comparison waits up to 25 minutes for the
images of the new commit.

A release publishes images, packages, and the CLI. It does not update an
installation; its operator does that, see
[Roll out a release](/en/docs/operations/build-and-deploy#roll-out-a-release).

## Cut the release

`main.yml` runs on every push to `main`:

1. While entries are pending, its `release-pr` job runs
   `bun scripts/release.ts version` and writes the result to the branch
   `changeset-release/main`. The release pull request `chore: release main`
   shows every package with its new version and text. It deletes the entries,
   updates `version`, `CHANGELOG.md`, and the pins between the packages, and
   refreshes `bun.lock`. The product version is in `apps/cloud/package.json`,
   its changelog in `apps/cloud/CHANGELOG.md`. The `cld` CLI, all images, the
   website, and the PWAs carry the product version and never appear themselves.
2. Merging the release pull request starts `main.yml` again. The `release-plan`
   job sees that this commit gives the product a new version. It creates a tag
   and a GitHub release for everything the commit versions: `cloud-vX.Y.Z` for
   Cloud and `npm-cloud-vX.Y.Z`, `npm-ui-vX.Y.Z`, `npm-ssr-vX.Y.Z`,
   `npm-editor-vX.Y.Z`, and `npm-stdlib-vX.Y.Z` for the packages.
3. No workflow starts from these tags. The same run continues: its `images` job
   builds every image of the release set once
   (one per application from `scripts/workspace.ts` plus `cloud-website`,
   `cloud-pwa-auth`, and `cloud-notes`; `bun scripts/workspace.ts images` lists them) for
   `linux/amd64` only, attests its build provenance, and tags its image index
   `sha-<12>`, plus `vX.Y.Z` for a release. A failed attestation is
   tried again after 60 and 180 seconds, so a short transparency-log outage
   does not fail the run; after the third failure the run fails. `main.yml` then calls
   `release.yml`, which reuses these images instead of
   building them again, builds the CLI binaries, and attaches them to the
   `cloud-vX.Y.Z` GitHub release.
4. `release.yml` also publishes each released package with npm provenance.
   `bun pm pack` writes the archive with exact versions, and `npm publish`
   uploads that archive. A prerelease version such as `0.8.0-rc.1` publishes under the
   `next` dist-tag; a stable version publishes under `latest`. If npm already has
   a newer `latest`, the version gets the dist-tag `older`, so a release that
   finishes late never takes `latest` back. `@k2b/cloud`
   pins exact `@k2b/ui`, `@k2b/ssr`, `@k2b/editor`, and `@k2b/stdlib` versions, so it publishes only after
   all four are installable from npm. When the same release publishes any of
   them, the workflow waits up to 20 minutes in total; otherwise the pinned
   version must already be on npm, or `@k2b/cloud` stays unpublished and the
   release fails. `@k2b/ui` pins an exact `@k2b/stdlib` version and needs a
   matching `@k2b/ssr` as its peer, and `@k2b/editor` pins exact `@k2b/ui` and
   `@k2b/stdlib` versions; both wait the same way.
5. The last job, `complete`, attaches `release.json`. A release without this file
   is not finished.

A run publishes only the release of its own commit, because npm and GitHub record
the commit of the run as the source. For every other unfinished release, the
`resume` job of a run on `main` starts one run of `main.yml` on its tag
`cloud-vX.Y.Z`.

Every push to `main` also builds `sha-<12>` images for staging. Those tags are
not releases: they carry no changelog entry and no support commitment.

### Merge the release pull request

The project lead approves the release pull request once the release is
[decided](#decide-on-a-release), and puts it into the merge queue. It needs no
review, because `main.yml` writes it and the `check` job compares it with the
entries.

The release pull request runs the normal CI. Every push to `main` with pending
entries rewrites it, so queue it when no other merge is on its way. The
`check` job compares it with the entries of its base, on the pull request and
again in the merge queue. Versions, pins, changelogs, and `bun.lock` must be
exactly what these entries give. The job fails when a merge ahead of the pull
request brought a new entry, when one of these files was edited by hand, or when
the pull request holds any other change. Wait for the `release-pr` job of the
latest `main.yml` run, then queue it again. It needs the status `approval` on its
last commit. Every rewrite is a new commit and needs a new approval.
In [#1221](https://github.com/k2b-dev/cloud/issues/1221), a stale release PR
left `@k2b/ui` unbumped, so published Cloud code imported an export its pinned
UI version did not have.

To correct a text, change the entry on `main` with a normal pull request. The
next push rewrites the release pull request, so an edit of its branch or body is
lost.

It also runs the `packed` check with `--release`, including in the
merge queue, to test already published sibling pins from npm and versions
this release publishes from their tarballs. A published sibling pin equal to its
workspace version must also have the same shipped TypeScript surface. A new Cloud
release fails clearly if that source changed without a version bump. A checkout
whose Cloud version is already published tests changed snapshot sources from
current tarballs instead. See
[What CI runs](/en/docs/contributing/testing#what-ci-runs).

The comparison checks TypeScript file bytes, including shipped comments and
compiler output. To resolve a mismatch, merge an entry for the affected package
and wait for the refreshed release pull request. Do not edit versions manually.

A released `@k2b/ssr` moves both the development pin and the required peer range
in `@k2b/ui`. The caret range starts at the SSR version that UI uses to build
its public types. The `dependencies` check verifies the proposed versions.
The UI consumer test checks the range against the installed SSR archive.

### Resume an interrupted release

A release is finished when its GitHub release `cloud-vX.Y.Z` has `release.json`.
Until then, every run on `main` looks at it again. It always finishes with the
versions it started with: tags, GitHub releases, and npm versions that exist stay
as they are, and only missing ones are added.

- **A job failed:** re-run the failed jobs of that run. The `resume` job of later
  runs shows its address in the warning `Unfinished release`. It starts no second
  run, because the same job would fail again on every push.
- **The release reached `main` in one push with later commits, or GitHub dropped
  its run from the queue:** the `resume` job of the next run on `main` creates
  `cloud-vX.Y.Z` and starts the release on it. To avoid waiting, start `main.yml`
  without a version.
- **A re-run does not help,** because it needs a fix in `release.yml` that `main` has
  by now, or because the files it hands from job to job are gone. GitHub keeps the
  image parts for one day and the CLI files for seven. Start the release again. The
  new run builds everything on the tag, but takes `release.yml` from `main`:

  ```bash
  gh workflow run main.yml --ref main -f version=X.Y.Z
  ```

- **`release-plan` or `resume` fails with `Resource not accessible by integration`:**
  a workflow file changed on `main` after the release commit. GitHub then refuses
  the first tag on this commit from the run's own token. A maintainer creates it
  from a current checkout of `main`, with a `gh` login that has the `workflow`
  scope:

  ```bash
  gh auth refresh --scopes workflow
  bun scripts/release.ts resume
  ```

  The command starts the release on its tag, or names the failed run. Then re-run
  the failed jobs there. To avoid this, merge no workflow change between the
  release pull request and the `release-plan` job of its run.

`bun scripts/release.ts resume --dry-run` shows the unfinished releases and
changes nothing. Starting a release again is a maintainer step. Releases from before
Changesets, up to the one that added `apps/cloud/package.json`, cannot start again.

### Set up the identities

To start CI automatically when the release pull request is opened or updated, install
a private GitHub App owned by the repository's organization. Grant write access
to contents, issues, and pull requests in this repository. Configure a
[workload federation policy](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/creating-a-workload-federation-policy-for-a-github-app)
for this repository, `.github/workflows/main.yml`, branch `main`, event `push`
and the additional claim `environment=release-please`. This last condition
excludes the image and publishing jobs, which also use OpenID Connect. The
environment and the variable below keep the name of the release tool that Cloud
used first, because the policy checks it. The job requests
an installation token for this repository only. The policy itself can grant
access to all the app's permissions, so limit the app's installation scope.

After configuring trust, set the Actions variable `RELEASE_PLEASE_APP_CLIENT_ID`
to the app's client ID. The next push to `main` uses that identity. If token
creation fails, the job stops before updating the PR. Remove the variable to
restore the previous credentials. Manual runs and repositories without that
variable use `RELEASE_PLEASE_TOKEN` if configured, otherwise `GITHUB_TOKEN`.
With the latter, GitHub asks a maintainer to approve the PR's workflows.
The required gate, the merge queue, and the [release decision](#decide-on-a-release)
stay in place.

Each package publishes through an npm Trusted Publisher for `k2b-dev/cloud`
with the workflow file `main.yml`. Configure it for a new package, such as
`@k2b/editor`, or for a package that moves into this repository, such as
`@k2b/stdlib`, before its first release from here. `release.yml` runs the publish, but it is a
reusable workflow, and npm checks the workflow that calls it.

A new published package also needs an `npm-<directory>` job in `release.yml` and
a dependency in `apps/cloud/package.json`. A new private workspace needs an
entry in the `ignore` list of `.changeset/config.json`, unless its name starts
with `@k2b/cloud-app-`. Tests in `scripts/` fail while one of them is missing.

### Image sources and pins

The image builds take their base images, the Dockerfile frontend, BuildKit, and
the SBOM generator from the public mirror `ghcr.io/k2b-dev/mirror` at the
digests pinned in `.github/mirror-images.txt`, never from Docker Hub, so a
release does not depend on Docker Hub's limit for anonymous pulls. The
provenance attestation names the mirror reference with the same digest as the
Docker Hub image. See
[Where CI images come from](/en/docs/contributing/testing#where-ci-images-come-from).

`release.json` lists every image with its tag and digest. Deployments pin the
`vX.Y.Z` tag or the digest from that file; see
[Build and deploy](/en/docs/operations/build-and-deploy#choose-an-image-tag).

### Release a fix merged from a security advisory

A fix built in a private security advisory fork reaches `main` when the
maintainer merges it on the advisory page. GitHub writes one commit titled
`Merge commit from fork`, without a pull request in this repository, so the
`check` job never sees it and nobody asks for its entry. This is the only way to
`main` around the merge queue, because a pull request here would publish the
vulnerability before the fix is released.

GitHub runs no workflows in the fork and enforces none of the steps for a normal
pull request, so do them before the maintainer merges:

1. Merge `main` into the fork branch as described below. Then run the full check and
   test, integration included, on exactly that commit.
2. An independent review looks at this commit. Its result goes into the advisory,
   not into a public issue or pull request.
3. If the fix touches a path in `factory.json`, the project lead approves this
   commit in the advisory.

A later change in the fork needs these steps again.

Put the entry into the fork branch, like in any other pull request. Name the
behavior, not the vulnerability, until the advisory is published. If the merge
came without one, add it to `main` with a pull request that contains only the
entry. Check that the refreshed release pull request lists it before you
release. Publish the advisory after the release, with the released
`@k2b/cloud` version as the first patched version.

The advisory's pull request compares the fork branch with the fork's own
`main`, which GitHub does not keep current, so it can show no conflict while
the branch conflicts with `main`. Before the maintainer merges it,
fast-forward the fork's `main` to `main`, merge `main` into the fork branch,
push both to the fork only, and check that
`git merge-tree --write-tree origin/main HEAD` reports no conflict.

Before asking the maintainer to merge, check the advisory page and the current
`main` commit: the fix may already have been merged there even if an earlier
review still says it is pending.

## Verify the CLI assets

The GitHub release for `cloud-vX.Y.Z` also carries the `cld` binaries
(`cld_darwin_arm64`, `cld_darwin_x64`, `cld_linux_arm64`, `cld_linux_x64`),
the `cloud-cli-skill.tar.gz` skill archive, and `checksums.txt` with the
SHA-256 of each. Current `cld` versions embed the skill and ignore the
archive; it stays published for installed `cld` versions that still download
it. The release workflow signs `checksums.txt` keylessly with
Cosign and publishes the Sigstore bundle `checksums.txt.sigstore.json`. Verify
it with Cosign 2.4.2 or newer:

```bash
cosign verify-blob \
  --bundle checksums.txt.sigstore.json \
  --certificate-identity-regexp '^https://github\.com/k2b-dev/cloud/\.github/workflows/release\.yml@refs/heads/main$' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  checksums.txt
sha256sum --check --ignore-missing checksums.txt
```

The installer and `cld update` run the same check whenever `cosign` is on
`PATH`; SHA-256 is always checked. Releases published before the bundle carry
only a detached signature `checksums.txt.sig` and certificate
`checksums.txt.pem`. The installer and `cld update` use these only when a
release has no bundle. New releases still publish both files, taken from the
bundle, so already installed `cld` versions keep updating; they will be
dropped in a later release.

## Ship a hotfix

A hotfix is the smallest fix for a bug that is live and urgent. Branch from the
release tag, not from `main`, so that the fix is tried on the version that has the
bug:

```bash
git switch -c hotfix/mail-subscriptions cloud-v0.7.0
```

Open the pull request against `main` as usual, with an entry. The review, the
merge queue, and the [release decision](#decide-on-a-release) apply as for every
other change. The queue runs the full gate except WebKit, which the pull request
runs for the packages that it changes. The next release includes the
fix. If `main` already contains unreleased changes, the fix ships with them; a
separate patch line for an old minor is not maintained.

## Roll back

Pin the previous `vX.Y.Z` or its digests from that release's `release.json`,
then run the fleet preflight against the running installation:

```bash
CLOUD_IMAGE_TAG=v0.7.0 bun run release:preflight
```

The preflight takes a release tag `vX.Y.Z` or a `sha-<commit>` tag; see
[Roll out a release](/en/docs/operations/build-and-deploy#roll-out-a-release)
for what it compares. It needs `CLOUD_IMAGE_TAG`, `SYNC_NAMESPACE`,
`CLOUD_CORE_URL`, and `CLOUD_ADMIN_TOKEN` in the process environment. Check migration compatibility
before rolling back across a release that changed the database; the changelog
marks such releases.

## Do not

- edit `version` fields or a `CHANGELOG.md`, or run `changeset version` in a pull request;
- create tags without `scripts/release.ts`, or move or delete them;
- push to `main` directly, or merge around the merge queue. The one exception is a
  [fix from a security advisory](#release-a-fix-merged-from-a-security-advisory);
- release without the [decision](#decide-on-a-release) it needs;
- re-run a release for a tag that already exists, except to
  [resume an interrupted release](#resume-an-interrupted-release). Otherwise, fix forward with a new patch release.
