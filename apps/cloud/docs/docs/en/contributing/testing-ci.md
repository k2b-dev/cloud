---
title: Continuous integration checks
navTitle: Continuous integration checks
section: Contributing
order: 1309
description: Understand the pull request gate, scale acceptance, CI images, and failure artifacts.
tags: [contributing, testing, ci]
updated: 2027-01-02
---

# Continuous integration checks

Continue from [Testing](/en/docs/contributing/testing).

## What CI runs

Draft pull requests run only `changes`, the shared UI build in `setup`,
`check` (`bun run check` and PR metadata checks), and `gate`. They skip all
test shards and path-filtered jobs, including browser tests, integration,
Grids certification, documentation builds, production bundles, images, and
the image mirror. The `check` job reports the light checks. The required
`gate` deliberately fails with "Draft: light checks only - the full gate
runs after ready for review", even when all light checks pass. Run focused
tests locally while the PR is a draft.

Marking a PR ready for review (`ready_for_review`) starts the full gate,
even without a new commit. A pull request enters the merge queue only
after the **new full gate run** passed: its `gate` job appears only after its
dependencies finish, and the previous draft gate remains red until then.
Opening, reopening, or pushing to a non-draft PR
also runs the full gate. Which tests that gate runs depends on the event, see
[Which tests run when](#which-tests-run-when). New PR runs cancel older runs of
the same PR; merge queue runs each have a unique concurrency group and are
never cancelled by this concurrency policy.
This reduces draft runner demand but does not give merge queue jobs a
scheduler priority over other jobs already queued.

A failed merge queue run cancels itself when `changes`, `check` or `docs`
fails. These jobs fail early, while other jobs still run or wait for runners.
The jobs `stop-after-changes`, `stop-after-check` and `stop-after-docs` then
cancel the rest of the run, and the `gate` reports the failure. They are the
only jobs whose token may write actions; they check out nothing and run one
command. Pull requests keep running every job, because their run shows every
failure. A job that runs into its `timeout-minutes` ends as cancelled and
does not start a stop job. The `ci-gate` check enforces these rules.

### Which tests run when

A pull request runs the tests of what it changes, also in WebKit. The merge queue
of `main` runs all unit tests, with Chromium, and all integration tests on the merge
result. It starts no WebKit job. The nightly run tests everything in WebKit. Three
test jobs keep a path filter in the queue too: the Grids certification, `mail-bm25`,
and `runner-attacks`. The integration tests of Grids run only in its certification.

A [fix merged from a security advisory](/en/docs/contributing/release-process#release-a-fix-merged-from-a-security-advisory)
does not go through the merge queue.

| Run | Unit, WebKit, and integration tests | Grids certification, `mail-bm25`, `runner-attacks` |
| --- | --- | --- |
| Pull request | The packages and applications with a changed file, the [suites kept for them](#suites-kept-for-a-shared-package), and the suites under `tests/` and `scripts/` | When Grids, Mail, or Runner itself changed |
| Pull request that changes only the [text editor](#the-text-editor-of-the-ui-package) of `packages/ui` | The tests that show the editor, in every package, and the suites under `tests/` and `scripts/` | None |
| Pull request that [needs everything](#when-a-pull-request-runs-everything) | All | All three |
| Draft pull request | None | None |
| Merge queue of `main` | All unit and integration tests, no WebKit | Only when their application or a shared input changed |
| Merge queue of a [line](#a-line-beside-main) | As in a pull request, for what the entry changes, but on the merge result | When Grids, Mail, or Runner itself changed |
| Workflow started by hand | All | All three |
| Nightly run | All integration tests, on three versions of PostgreSQL, the first of 15 parts of the unit tests, and all of WebKit | Grids certification |

The nightly run and the merge queue complete each other: the queue leaves out
WebKit, and the nightly run leaves out most unit tests.

#### When the nightly run finds a fault in WebKit

A fault that only Safari shows can be on `main` for up to a day. In exchange, every
change lands sooner. Somebody repairs a fault that the nightly run finds in WebKit
before new work starts, because no release is possible until a nightly run on `main`
passes again.

The issue "Nightly is red" names the red jobs and, for each shard, the test files
that failed. To repeat such a file, see
[Run WebKit locally](/en/docs/contributing/testing-browsers#run-webkit-locally).
A pull request with the fix runs the tests of the packages that it changes in
WebKit. Set the label `full-tests` when it can change more.

#### Lines and the release pull request

A pull request to a branch `line/<name>` follows the same rows. The merge queue of
a line selects its tests as a pull request does, in Chromium and in WebKit. It runs
everything for the same reasons, for example when the entry changes a critical path.
A pull request from a line to `main` always runs everything. The release pull request
changes `bun.lock`, so it runs everything, also all of WebKit.

Type checks, repository checks, production bundles, packed packages, images, and the
documentation build do not follow this selection.

`runner-attacks` runs the attack tests of Runner. In the merge queue it runs when
a change touches Runner, a shared path, `apps/cloud/deploy/`, or a Compose file
`apps/cloud/compose*.yml`. The shared paths are the pattern `shared` in the job
`changes` of `ci.yml`, for example `packages/cloud/` and `bun.lock`. A pull request
that changes Runner or needs everything runs the attack tests too. If it only
touches a shared path, such as a file of `packages/cloud/` that is not critical,
they run in the merge queue. For a change that touches none of these paths, the
queue does not run them.

A pull request does not run the tests of a package only because it uses a
changed one. A change to a component in `packages/ui` runs the tests of
`packages/ui`, but not the browser tests of every application that shows the
component. The same is true for a test that reads a file of another package.
The full set in the merge queue is there to find such a failure, and for WebKit the
nightly run.

#### When a pull request runs everything

- It changes a path that [`factory.json`](https://github.com/k2b-dev/cloud/blob/main/factory.json)
  lists under `critical`. For a line, the lists of `main` and of the line add up,
  as in [the review lock](#a-line-beside-main).
- It changes a file outside every package and application, such as `bun.lock`,
  the root configuration, `patches/`, `.github/`, `scripts/`, `tests/`, or
  `skills/`. An entry in `.changeset/` does not count, and the
  [planned test times](#planned-test-times-in-a-pull-request) have a rule of their own.
- It changes a file of `packages/ui` that runs the tests of every package, such
  as `test/browser.ts`, or a file that it imports by path. `testRunnerFiles` in
  `scripts/affected-workspaces.ts` lists them.
- It goes from a branch `line/<name>` to `main`.
- It has the label `full-tests`.
- The selection fails or finds no changed file.

Set the label `full-tests` when a change is likely to break other packages, for
example a new default of a shared component. The label counts from the next push.
Set it before the last push, or push an empty commit after it:

```bash
git commit --allow-empty -m "ci: run all tests"
```

Setting the label starts no run of its own, because that run would cancel one
that may already do everything. Removing it also counts from the next push.

#### Planned test times in a pull request

A pull request that adds or splits a test can enter its time in
`scripts/test-weights.json` without running everything. Each line that it adds,
changes, or removes counts as a change to the package that the line names before
its first space: `"@k2b/ui src/…"` runs the tests of `@k2b/ui`. So a wrong time
shows in the pull request and not only in the merge queue. Moved lines and
spaces change nothing.

The pull request still runs everything when

- it changes only this file, apart from entries in `.changeset/`, as a refresh
  of the weights does;
- a changed line names no package, such as `workspace root scripts …`;
- a section is added or removed, a value is no number, or a line stands there
  twice;
- the file is new or removed, or one of its two versions cannot be read.

#### The text editor of the UI package

The text editor is the one part of `packages/ui` that CI tests without the rest. The
part is `src/text-editor/`, `src/styles/text-editor.css`, and `test/text-editor-*`.
A change to these files alone runs every suite with a test that shows the editor, in
`packages/ui` and in the packages that use it, such as Notebooks and Mail. Any other
changed file in `packages/ui` runs the whole package as well.

A new test needs no entry in a list. It counts when its source names the editor: the
import `@k2b/ui/text-editor`, a path of the part, or a class that starts with
`k2b-ste` or `k2b-text-editor`. The name can also stand in a TypeScript file that the
test names by its path, such as the page that it opens.

Inside `packages/ui`, only tests use the editor. The test
`scripts/affected-workspaces.test.ts` fails when another file starts to use it, or
when the editor uses a file outside `packages/ui` by its path. The message names the
file and says what to do. The size limits of the package and of the applications run
with every change to the editor.

#### When the merge queue rejects your pull request

The queue may run a test that your pull request did not run. If it fails there:

1. Open the failed run of the merge queue and read which suite failed.
2. Run the suite on your branch, after you merged `main` into it. `bun run test`
   takes a part of the suite name as its filter.
3. If your change caused the failure, fix the code or the test. Set the label
   `full-tests` before you push, so the pull request runs all tests this time.
4. If your change did not cause it, do not start the run again to get a green
   one, see [When a job may be started again](#when-a-job-may-be-started-again).

#### Suites kept for a shared package

Some suites often fail because of a change in another package. `keptSuites` in
`scripts/run-tests.ts` names them for each shared package, and a pull request
that changes the package runs them too. A suite belongs there after it found
real faults in at least three pull requests that had not changed its own
package.

### Job limits

Each job has a `timeout-minutes` shortly above what it needs, so a lost machine
holds up a pull request or the merge queue only a few minutes longer than a
normal job. A job without a time budget gets its longest time in recent green
runs plus 5 minutes, and at least 5 minutes. Test shards are described under
[What CI runs](#what-ci-runs). When a job grows toward its limit, make it faster
or raise the limit with new measurements.

Sometimes the code of the repository arrives slowly: a download that stays
below 500 kB/s for 20 seconds is given up, and `actions/checkout` starts it
again in the same job, with three attempts in all. When all three are too slow,
a second step of the job checks out once more, again with three attempts. It has
the same version, inputs, `env` and condition as the first one. If it fails too,
the job is red. The first step then still looks green, because it may fail, so
read the log of both steps. Every workflow that checks out the repository sets
`GIT_HTTP_LOW_SPEED_LIMIT` and `GIT_HTTP_LOW_SPEED_TIME` for this and has the
second step behind each checkout. Only `git fetch` is retried: the one of
`actions/checkout`, and one through `.github/retry.sh`. A job that loads
contents later, for example with `filter`, a sparse checkout, or a script
that uses Git over the network, must load them in the fetch instead, or set
both variables to `0` for that step. The `ci-checkout` rule checks the
workflows.

### When a job may be started again

Sometimes the machine fails, not the change. A job may be started again only in
these six cases:

- **GitHub lost the machine.** The job ran past its limit, it has no log at all,
  and every step that finished is green.
  [This `docs` job](https://github.com/k2b-dev/cloud/actions/runs/51676039732/job/159740112417)
  stopped during a setup step like that.
- **The machine is too slow for browser tests.** The job stops during the browser
  warm-up with the message `This runner is too slow for browser tests, so no
  suite runs`, and no suite ran.
- **The code never arrived.** Every attempt of the checkout, in both of its
  steps, ended with `Operation too slow`. Every step that runs code or tests was
  skipped. Nothing else in the run is red except `gate`.
- **The image registry did not answer.** A job of `Main` stopped because the
  registry answered with an error of its own, ran into a time limit, or did not
  find a layer that it had. Nothing else in the run is red. Start the red jobs
  again once, on the same commit, with the answer of the registry as proof in
  [#6685](https://github.com/k2b-dev/cloud/issues/6685).

  The case holds only for jobs of `Main` that do nothing but build, upload, or
  download, or that failed at the registry before their first test. As soon as a
  test or a check of the job has run and is red, it does not apply.

  When the job fails again after this one start, nobody starts it a second time.
  The project lead gets the answer of the registry.
- **The machine was too slow, and nothing is red.** The job ran into its limit
  and has a log, one step took many times as long as in green runs, and no test
  and no check of the job had failed by then. Without the
  [lost time](#lost-time) the job would have ended within its limit.
- **The machine was many times too slow, and tests ran into their own time
  limit.** Nothing else is red, and all four points are true for each red test:

  1. Its only error is that it reached its own time limit.
  2. Its usual time, multiplied by the slowdown of the job, is at least this
     limit. The usual time of a test is the median of the green runs of the same
     day in which it passed; one run is enough. The slowdown is the median over
     all tests that passed in both jobs and usually take at least 0.2 seconds.
  3. Every one of these tests took at least three times as long, from the start
     of the job to its end.
  4. The pull request changes neither the package of the test nor one of its
     declared dependencies, also over several steps.

  If the job ran into its limit too, the lost time must also explain that.

A test that found a real fault is never repeated. If the logs do not show one of
these points, the test counts as red and the job does not start again.

A job that ran into its limit but has a log is not a lost machine: the log says
where it stopped. The test that was running when the 20 minutes were over is not
red. The runner reports it as `(stopped)`. But it has no result: it may hang, or
it may have failed and was still cleaning up. So the change must not be able to
reach it, see [Lost time](#lost-time).

#### Lost time

The lost time is the measured time minus the usual time. Add it to the usual time
of the whole job. If the sum is more than the limit, the machine explains why the
job did not end. If it is not, look for a hang in the change first.

Only time lost in steps that the change cannot affect counts, such as the
download of the repository or the upload of a build cache. Such a step can be
anywhere in the job, and the job needs no tests. The usual time of the step and
of the whole job is what they took in recent green runs, not an estimate. The
time of a slow step that runs code, tests or checks of the repository does not
count: the change may have made it slow or made it hang.

Test suites are the one exception. Their time can only explain the limit of the
job when both are true:

- The pull request changes neither the package of the test that was stopped nor
  one of its declared dependencies. This is point 4 of a red test, and it holds
  also when nothing is red.
- The machine was slow in the whole job: every measured test took at least three
  times as long, from the start of the job to its end. This holds also when
  nothing is red. If only one suite was slow, or one test hung, the machine is not
  the reason.

Of the other suites, those count whose package and declared dependencies the pull
request does not change.

In such a job, the usual time of a suite is the median of at least two green
runs of the same day that ran the same test files in it. The usual time of the
whole job is the median of at least two such runs with the same files in every
suite. If there are fewer, and a green run of the day shows that the parts were
cut in a new way, the weights in `scripts/test-weights.json` take their place:
for a suite its weight, and for the whole job their sum, which the job prints at
its start as `about … min`. Only two runs that tested everything can show a new
cut: a pull request that tests only some packages has parts of its own. The proof
says which of the two it used. A suite counts at most with its usual time
multiplied by the slowdown of the job. What it took beyond that is not explained
by the machine.

In [this `check` job](https://github.com/k2b-dev/cloud/actions/runs/52166281158/job/161310922876),
the download of the repository took 13 min 39 s instead of less than 25 s, so
more than 13 minutes were lost. The whole job takes about 9 to 15 minutes in
green runs. Even 9 minutes plus the 13 lost minutes are more than its limit of
21 minutes. All 131 checks that had run were green.

#### Prove it first

The last four cases need a proof, as a comment in
[#6685](https://github.com/k2b-dev/cloud/issues/6685), before anything starts. It
names the run, the job and the commit. For code that never arrived, it also names
the attempts, and for the image registry its answer. For a slow step that is no
test suite, it names the step and shows the calculation above.

If a test is red, or the time was lost in test suites, a script compares the logs
and prints the rest of the comment:

```bash
bun scripts/compare-slow-job.ts --commit <sha> --red <job> --green <job> <job>
```

`<sha>` is the head of the pull request, or the commit of the entry in the merge
queue. `<job>` is the number at the end of the address of a job, or a file with
its log. Choose the same job from green runs of the same day that tested the same
packages. If the parts were cut in a new way since then, name such a run too.

The script marks each point as `met`, `not met` or `no answer`, with its numbers.
Only when every point is met and each `Note` is answered may the job start again.
The last line says how many notes are open. The script starts nothing itself and
writes nothing on GitHub.

The script is strict where the logs leave a doubt:

- A test that reached its limit and has a second error is not met. One thing is
  no second error: Bun ends the browser of a test at its limit, and the step that
  was waiting for it fails right after. A hook at its limit is always not met.
- Fewer than 20 tests to compare give no answer. Neither does a quarter of the job
  in which no measured test ended, or a red test without a usual time.
- The log must show how each suite ended. Either it ended by itself, with a summary
  that counts the same results as the log and explains the exit code, or the runner
  says that it stopped the suite. Any other end is not met, for example when a test
  ends its own process. A green run with such a suite does not count.
- A green run that ran other test files in a suite does not count for this suite.
- The test that was stopped must not have printed an error. It must not have run
  longer than its usual time multiplied by the slowdown, but one second is always
  fine. Its usual time is the median time from the result before it to its own
  result in the green runs of the same day; one run is enough. If no green run shows
  which test it was, there is no answer.
- In a suite that was stopped, nothing counts the results at the end. So the script
  gives no answer, or says not met, when it cannot assign a line of this suite: an
  error that belongs to no red test, a result behind other text on its line, or
  results that are not the same and in the same order as in the green runs.
- Of a suite that was stopped, only the tests that passed there and in a green run
  count as lost time. By its weight, only the time beyond the whole weight counts.

Only the package of a test and its declared dependencies decide whether the
change can reach it. A changed file outside every package can reach every test,
except a release entry and `scripts/test-weights.json`. For a red or stopped
test of a suite that belongs to no package, there is no answer, and the time of
such a suite does not count.

A test can also use a package that its own package does not declare. The log does
not show which test does that. So the point stays met, and the script prints a
`Note` for each such package that the change touches. Each note asks whether the
red or stopped test, or a slow test in the lost time, uses the changed package at
all, also through another package or through a helper in `scripts/`. The way that
the note names is only an example.

The job does not start again before each one is answered in the comment in #6685.
If a test uses the changed package, the change can reach it after all, and the job
does not start again at all.

#### Start it once

In all six cases, start the job again once, on the same commit. There is one
second start for each commit. Putting the pull request into the merge queue again
after such a run is this one start; there is no second one behind it. When the
code never arrived, the one start counts for the whole run.

If the job fails again, start nothing more. Look for the cause in the change and
in the tests. If the code did not arrive a second time, tell the project lead. A
nightly run that becomes green after the code had not arrived counts for a
release, because no test of the job had run before.

Nothing starts a job again by itself. Inside a job of `Main`, a login, a pull, a
push, or a build does run once more by itself when the registry failed, after a
pause and never a third time. That repeats only the fetching or the upload, never
a test or a check, and the log says `Attempt 2 of 2`.

### Only reviewed commits land

In the merge queue, `gate` fails for a pull request whose head commit does not
have the successful status `review`. A pull request that touches a critical path
also needs the status `approval`. The release pull request needs `approval` and
no `review`. On a pull request outside the queue, `gate` reports only the tests.

The critical paths are the globs in `factory.json` on `main`. For a pull request
to a [line](#a-line-beside-main), the globs in `factory.json` on that line count
as well. The lock reads the lists from the branches, never from the pull request.
A moved file counts with its old and its new name. GitHub lists at most 3,000
files of a pull request, so a larger one always needs `approval`.

`scripts/review-lock.ts` reads the statuses twice: in `changes`, before any test
starts, and in `gate`, right before it turns green. The second time it also
checks the pull requests ahead in the queue that the tested commit contains.
The run shows which pull request is stopped and what is missing. After the
missing status is set, put the pull request into the queue again.

If GitHub does not answer after three attempts, nothing lands and the run says
why. The same happens if `factory.json` is missing or has no valid list on `main`
or, for a pull request to a line, on that line. The message names the branch.
If the lock itself is broken, revert it with a pull request. The queue runs the
workflow of the entry itself, so the revert lands without the two statuses.

For the same reason, the lock does not stop somebody with write access who
removes it on purpose. The `ci-gate` check fails when a change drops the lock
from the workflow by accident.

### A line beside main

A line is a branch `line/<name>` for a long piece of work that is not ready for
`main`. The name holds only lowercase letters, digits, and hyphens. The settings
on GitHub decide which line has a merge queue. That queue asks for the same statuses
as the one of `main`, but it runs only the
[tests of what each entry changes](#which-tests-run-when). The review lock refuses the
queue of any other branch. Pull requests land on a line with a merge commit, so
the commits of `main` keep their identity there. The queue compares each entry
with the state right before it.

For a line, a path is critical when `factory.json` on `main` or on the line lists
it. The two lists add up, so a line can add paths but never remove one of `main`.
When a line adds a file that decides about access, add its path to `factory.json`
on that line, in the same pull request or before. The path counts as soon as the
line has it, for every pull request that the lock checks from then on.

To bring `main` into a line, merge it on a branch and open a pull request to the
line:

```bash
git fetch origin
git switch --create next-main origin/line/next
git merge origin/main
bun scripts/check-changeset.ts --base origin/line/next --target line/next
```

What comes from `main` needs no release entry again, also after a release. If you
change more than a conflict requires, that change needs an entry. Versions change
only on `main`: on a line, every version, and the changelog of each changed one,
must be those of the newest commit of `main` that the pull request contains. In a
conflict, take both from `main`.

#### Before a line goes to main

The queue of a line leaves out what it does not expect to break. The nightly run on
the line and the pull request to `main` find the rest. The pull request from
`line/<name>` to `main` runs everything, also all of WebKit.

Start the nightly run on the line by hand before its first pull request to `main`:

- on every day on which something landed on the line;
- on the last commit of the line, right before you open the pull request.

Repair what it finds on the line first.

```bash
gh workflow run nightly.yml --ref line/next
```

It tests the newest commit of the line, also in all of WebKit. It does not wait for
the nightly run of `main` or replace it. It skips
`gateway-load` and changes no issue, so read its result on the page of the run.

The full `gate` runs `bun run check`, `bun run test`, and the
integration suites against PostgreSQL 17, NATS JetStream, Valkey,
Gotenberg, and Stalwart 1.0.0 for JMAP. Path-filtered jobs, such as the Grids
certification, the WebKit browser tests, the documentation checks, and the image
boot smoke, run when their inputs changed. See
[Which tests run when](#which-tests-run-when).

The path-filtered `mail-bm25` job runs Mail's migration and startup-index
integration suites again on PostgreSQL 17 with checksum-pinned `pg_textsearch`
1.5.1 preloaded. It covers BM25 builds, concurrent-build exclusion, interrupted
index repair, and the shared Mail startup lease. In the merge queue it runs for
Mail and shared input changes, including its Dockerfile. The ordinary integration
shards keep covering native search without the optional extension. Development Compose
uses PostgreSQL 15 without it; production Compose leaves Postgres to the
operator, so this job builds its own test image. Extension creation must
succeed before tests start. When the package is available, the BM25 build test
also requires integration setup to have enabled it in its private database.

Manual PostgreSQL waits and SQL commands in all GitHub workflows, including
nightly and release runs, use `.github/psql.sh`.
It requires a successful `SELECT 1` over TCP against the named database within
60 seconds before running the requested command once. A socket-only init
server or a `pg_isready` success for a missing database does not pass this
check. A timeout reports the last probe's error to help diagnose missing
databases, authentication failures, or unreachable servers. The `ci-postgres`
rule scans every workflow and prevents direct Docker or Compose SQL commands
and readiness probes, including quoted scripts that span lines, from
bypassing the helper.

Changes are compared against the merge base of the PR head and base, so changes
that landed on the base branch alone do not select tests. A moved file counts at
its old and its new path. The `check` job always runs every rule over the whole
repository. `scripts/affected-workspaces.ts` prints the selection and the shard
counts:

```bash
bun scripts/affected-workspaces.ts --event pull_request --compare "$(git merge-base origin/main HEAD)" HEAD
bun run test --workspaces "apps/cloud/services/mail apps/cloud/services/chat"
```

`gate` runs with `always()` and rejects draft PR events before aggregation,
so a light result for the same head SHA cannot authorize a PR after it becomes
ready. Ready runs aggregate every job and require `mirror` and `unit` to
succeed. A path-filtered job may skip only when `changes` reported that it is not
needed. Integration may skip only on a pull request whose selection contains
no integration tests; merge groups and manual runs always require it. Outside a
pull request, `gate` also fails when `changes` selected only a part of the tests.
The `ci-gate` rule and its tests check the job list, exact draft and path conditions,
the red draft gate, skip allowances, event triggers, and concurrency policy.

The full test set uses at least fifteen unit shards, thirty WebKit shards,
and seven integration shards. All three counts follow the total measured
weight, reserving 15% of aggregate capacity for growth. The actual plan must
still fit the target on every shard: 15 minutes for unit and integration, 11
minutes for WebKit.
CI discovers the actual suites, so new files also contribute
their table's estimate for an unmeasured suite. The minimum counts preserve existing headroom;
the 20-minute execution budgets stay unchanged. A suite that exceeds the
target on its own still needs to split or have its measurement refreshed;
adding shards cannot divide it. A PR selection uses the same planner without
the full-set minimum counts, at most one shard per discovered suite. Each mode
uses its measured seconds per suite in `scripts/test-weights.json`, assigning
the longest suites first. An unknown
suite counts as the median of its table; an unknown integration suite counts as
the 90th percentile (nearest rank) of the integration table, so it is planned as
one of the slow ones until CI has measured it. Each shard lists its unmeasured
suites as a notice in its log; a new test still needs no entry of its own. The browser table contains WebKit
measurements; Chromium runs inside the unit suites. Equal weights use the suite
name to order suites; the least-loaded shard wins, with suite count and shard
index breaking load ties. No unit suite weighs more than nine tenths of the
15-minute target; a larger one splits into `test:part:*` scripts of its package.
The unit runner also checks this 810-second planning cap against each completed
suite's observed time. An overrun emits a warning naming the suite, its elapsed
time, the cap and the weight-refresh hint before the next suite starts. It does
not change the exit code or stop the shard because runner speeds vary.
Runner tests verify that the parts of UI, Cloud, the documentation, Core, Grids, Spaces and Notebooks
cover every test file exactly once, including behavior tests and files inside bracketed route directories.
A shard names each suite that ran more than 1.2 times its weight, so the table
is refreshed before the shard reaches its budget. Each suite runs in a session of
its own. A process that is still running in that session after the suite
exited is stopped, and the shard names the suite and the process in a
"Test suite left processes running" warning. Such a process holds the job's
output open, and GitHub then waits for it until the job timeout (#4748). Integration keeps the Grids
exclusion. Every integration shard gets fresh service containers, and `gate` requires the whole
matrix to succeed. Stalwart starts on every integration shard because suite
assignment changes with the weights and file set. Its startup overlaps
installation; immediately before the tests, CI waits up to 90 seconds for
`/jmap/session` to return `200` (the measured 60-second startup plus 30 seconds
of reserve). Nightly uses the same server and readiness check in each Postgres
matrix entry.

A pull request runs Grids certification when it changes Grids or needs
everything; the merge queue runs it when Grids or a shared path changed.
Its three jobs distribute whole phases. The first two share the browser tests
so that they can run alongside the long database tests in the third job.
Each Grids file runs exactly once in certification. A skipped test fails the job.
Each shard and the nightly run start a dedicated Garage bucket for attachments,
transfers and finalisation. The runner checks access before it creates a test
database. The job removes the bucket and its volumes even if a test fails.

The path-filtered `stdlib` job runs when `packages/stdlib` changed. It checks
the finance generators of `@k2b/stdlib` against independent validators: the
EN16931 Schematron with Saxon on the runner's Java, a Python cross-check,
DATEV's pinned schemas, and original CII invoices. The scripts download their
pinned inputs and verify their SHA-256. The unit tests of `@k2b/stdlib` run in
the `unit` shards; its DATEV schema tests also fetch the pinned DATEV archives.

In the `unit` job, `TMPDIR` of the test run is a memory file system of at most
2 GiB, so a test that replaces a file never waits for the runner's disk. The
test files sampled for it each used about 150 MB at most. A test that fills the file
system fails with `ENOSPC: no space left on device`. Run locally, the tests use
your usual temporary directory and need no setup.

The path-filtered `ui` job builds and typechecks `@k2b/ui` and its standalone
fixture. UI tests run in the `unit` shards when the selection holds
`packages/ui`, including the package's test parts, behavior suite, standalone
fixture render test, and packed-consumer check. The `ui` job does not repeat them. `gate` requires both
`unit` and, when `changes.outputs.ui` is true, `ui`.

`ci.yml` and `nightly.yml` start the same WebKit job, from
`.github/workflows/webkit.yml`. Its shards are called `webkit / webkit (1)` and so on.
In the queue of `main`, the output `webkit` of `changes` is `false`, so the job is
skipped and `gate` accepts it. The `ci-gate` rule fails when this output changes.

The unit, WebKit, integration, and Grids jobs run on the runner that the
repository variable `CI_HEAVY_RUNNER` names, and on `ubuntu-24.04` when it is
unset. Maintainers set it to a larger GitHub-hosted runner when standard runner
capacity is short; that runner is billed per minute. Deleting the variable
returns the jobs to standard runners without a pull request.

Each shard prints its predicted and actual time. Its runner stops an active
suite and fails with an annotation at the 20-minute budget, before the 28-minute
job limit. The suite gets 5 more seconds, so that a test that failed just before
can still print its failure. Then the runner ends all its processes, the tests
before their browsers and servers. The test that was running has no result: the
runner reports it as `(stopped)`, not as failed. A suite that ends by itself in
these 5 seconds keeps its own result, and one that is crashing counts as failed. A shard that finishes above its target (11 minutes for
WebKit, 15 for unit and integration) stays green and gets a warning annotation
that asks for a weight refresh. The budget also includes NATS housekeeping and
integration database bootstrap.
To refresh the weights, run
`bun scripts/test-weights.ts --mode <mode> --run <id> <id> <id>` with at least three
recent completed runs, including slow or failed runs, using `gh-agent` authentication.
Take nightly runs for `--mode browser`, and runs of the merge queue for `--mode unit`
and `--mode integration`. Without `--mode`, name runs of both kinds: each mode uses
the runs that measured it. The script writes the
median of each suite over the selected runs, including completed suites from
failed jobs, so one slow runner cannot set a weight. The planning target already
reserves time for a slow runner. The script retains previous measurements for suites an aborted job
did not finish and removes suites no longer in the checkout. An interrupted
suite's elapsed time is only a lower bound, so it does not replace a complete
measurement. The script plans the current checkout,
excluding Grids from integration.
It reports the smallest shard count whose predicted slowest shard fits 11
minutes for WebKit, or 15 for unit and integration. For example, refresh WebKit
with `bun scripts/test-weights.ts --mode browser --run <id> <id>`.
Leave measured room below the target for new files. A recommendation that only
just fits can fail the runner guard as soon as another browser file is added.
If one suite alone exceeds that target, split the suite: `test:part:<name>`
scripts in the package become the suites `<package> <name>` in place of its `test`
script, and together they must run the same files. Cloud runs `src/ssr`,
`src/ai`, and `src/code` as separate `ssr`, `ai`, and `code` parts, and the shell's
files of `src/ssr` as `ssr-shell`; its `rest` part excludes these files,
and browser behavior tests keep their separate suite. Spaces splits the
folder of its Space page by file name: `workspace-item` runs the
`space-screen-*` files, and `workspace` runs every other file there. `board-panels` runs the board, the
settings and the sidebar of a Space. A WebKit suite is one test
file, so split the file. Each new file imports `packages/ui/test/browser` itself,
because the runner finds WebKit files by that import. When splitting a suite,
the importer cannot divide its old aggregate measurement between new names.
Derive initial weights from completed file-group timestamps, account for
process overhead, and record the source run and calculation in the pull request.
The next completed run replaces those estimates through the normal importer.
An integration suite that
a package runs through its own script splits with `test:integration:list`,
which turns each listed file into a suite of its own; the runner test fails
when a single integration suite is weighted above 10 minutes. Commit the
refreshed weights; the shard counts follow from them. Keep the 20-minute
execution budget unchanged. Refresh after browser suites grow or timings drift, even
when the jobs still pass. An outdated table can balance predicted times while
leaving actual times far apart.

Each completed green suite immediately reports when it exceeds its planning
weight by more than 20%, including the estimate used for a new or
renamed suite. The annotation remains available if a later suite exhausts the
shard budget. Refresh those measurements before queueing the change; a new
suite's estimate is not evidence that a long browser flow fits it.

The runner tests check that every unit, WebKit, and integration suite is
assigned exactly once and each predicted shard fits its target. WebKit must
fit 55% of its 20-minute execution budget. They also cover deterministic
assignment and distributing unmeasured new files. A UI coverage guard derives
its expected files from `listTestFiles(packages/ui)` and expands the actual
`unit` matrix's package parts and behavior commands. Every UI test file must
run exactly once; adding a file outside the selected paths fails the guard.
The packed-consumer check must also run once. These
checks validate the measured plan rather than a future runner's speed.
Importer tests cover failed jobs, unexecuted suites, and replacing old weights
when the selected runs are faster. Actual times still depend on the runner: a whole
job running several times slower cannot be bounded by historical file weights.

The WebKit target comes from the November 7 measurements for
[#1998](https://github.com/k2b-dev/cloud/issues/1998). That first refresh used all
33 WebKit job logs from runs
[42371812311](https://github.com/k2b-dev/cloud/actions/runs/42371812311),
[42373338426](https://github.com/k2b-dev/cloud/actions/runs/42373338426), and
[42377096341](https://github.com/k2b-dev/cloud/actions/runs/42377096341).
The latter two stopped shard 4 at 20 minutes with no preceding failed tests;
the first finished that shard in 13.7 minutes. Across the 65 completed-file
observations shared with the green shard, the per-file duration ratios had
medians of 1.490 and 1.480 in the failed runs. Their combined nearest-rank p95
was 1.610 (sort the ratios, take observation `ceil(0.95 * 65)`). This is evidence
of a job-wide slowdown; its hardware or process cause remains unconfirmed.

Reserve the full 2-minute browser warm-up limit, then allow that measured
slowdown: `11 * 1.61 + 2 = 19.71 < 20` minutes. The first refresh selected
fifteen shards at 10.97 minutes, leaving too little room for new browser files:
adding one file in [#2810](https://github.com/k2b-dev/cloud/pull/2810) tipped
the runner guard to 660.45 seconds against its 660-second target.

`scripts/test-weights.json` holds the current weights, and the pull request that
last changed it names the runs they come from. The shard counts follow from that
table and the files in the checkout, with a 15% reserve:
`bun scripts/affected-workspaces.ts --all` prints the matrix of the full set.
A new suite or part may carry a weight estimated from an
earlier run until the next refresh measures it.
These are planning estimates, not new CI wall times or a guarantee for files of
any size. Keep contexts isolated between tests, as required above.
Refresh the weights when the measured workload grows; keep the execution budget
at 20 minutes.

[Planned test times in a pull request](#planned-test-times-in-a-pull-request)
says which tests such a change runs.

### How much slower a shard runs than planned

A sample of 51 runs of 24 and 25 December 2026 compared each shard's finished
suites with their weights:

| Jobs | Shards | Median | Slowest 10 % | Slowest 1 % | Slowest |
| --- | ---: | ---: | ---: | ---: | ---: |
| unit | 1,326 | 1.01x | 1.20x | 1.36x | 1.71x |
| WebKit | 3,069 | 0.99x | 1.20x | 1.33x | 2.50x |

At the slowest 1 % a unit shard stays within 20 minutes with up to 882 seconds of
weights, and a WebKit shard with up to 886 seconds beside its warm-up of 22
seconds. No cut covers the rare slowest machines: at 2.5x a shard could hold
only 480 seconds of weights.

### Outdated weights

The nightly `test-weights` job takes the median time of every suite and sums it for
each shard of the full set. The times of unit and integration tests come from the
last three successful merge queue runs of `main`, and those of WebKit from the last
three nightly runs of `main` that ended, also red ones. When fewer than three of
these runs measured a kind of test, the job leaves it out and says so in a warning.
When a shard takes more than 1.2 times its weights, the job opens the issue
"Test weights are stale", or adds to the open one, with the shards and their
most grown suites. It compares shards, not whole tables: one grown suite hardly
shows among all of them, but it can push its own shard past the budget. Only a
run on `main` writes the issue. Refresh the table with the command from the issue,
then close the issue. To see the
current findings without writing anything, add `--check`.

Inspect a selection without
starting services with `bun run test --integration --exclude grids --shard 1/3 --list`.

The job limit of a test shard is the 20-minute budget, 5 minutes for the end of
the job, and the setup. GitHub counts both against the limit, and the end of a
job took up to about 5 minutes during a GitHub Actions incident. With the usual
setup of 1 to 2 minutes, 6 to 7 minutes are left for such an incident. The
longest setups seen took about 6 to 8 minutes, which leaves less than 3 minutes.
The runner tests require a test job's limit to be more than 5 and less than 10
minutes above its budget.

The `packed` job packs `@k2b/cloud`, `@k2b/ui`, `@k2b/ssr`, `@k2b/editor`, and `@k2b/stdlib` with
`npm pack`, using the same file list as `npm publish`. It installs them in a
fresh project outside the workspace, typechecks the public source, builds a
page with an island using the installed production build script, and starts
the app against disposable services. Normal pull requests use the workspace
tarballs. On a release pull request, whose diff changes
`apps/cloud/CHANGELOG.md`, it runs with `--release`, also in the merge
queue. Older sibling pins still come from npm. For a published pin equal to the
workspace version, it compares the tarballs’ TypeScript files and public package
metadata before choosing npm. If Cloud’s own version is already published, the
checkout is a snapshot: changed sibling sources use current tarballs. If Cloud’s
version is unpublished, changed same-version sibling sources fail with “source
changed without a version bump”. Merge a
[release entry](/en/docs/contributing/release-process#describe-the-change) for
the affected package, or wait until a stale release PR is refreshed. This is a
byte comparison, so shipped comments and compiler output changes also count.
Matching
published types come from npm, and unpublished sibling pins must match the
workspace version. Registry or comparison failures fail the check. Run it locally
with Docker and npm available:

```bash
bun run --cwd packages/ui build
bun --no-env-file scripts/heavy.ts bun scripts/check-cloud-packed-consumer.ts --release
```

`@k2b/cloud` publishes TypeScript sources, so an application author's compiler
checks them, not ours. The nightly `dependencies` job runs the same consumer
with `--newest-typescript`: it installs the newest TypeScript that the minimum
release age allows and stops after the typecheck, without Docker. It does not
gate pull requests, because a compiler release must not block them. When it
fails, change the reported type so that it holds with both versions.

Both the Cloud and UI packed-consumer installs inherit the repository's minimum
release age. If Bun explicitly blocks dependency resolution on that policy, the
check reports `PACKED_CONSUMER_RELEASE_AGE_BLOCKED` and retains Bun's original
output with the package, required range, and age limit. Inspect that dependency:
its required version must reach the configured age, or the upstream dependency
range must be corrected. The check stays failed because consumer validation is
incomplete. It does not retry, skip validation, or relax the age policy.

Both packed-consumer installs use `scripts/ci-install.ts` with captured
output. In CI (`CI=true`), each attempt gets two minutes and one retry only
after exceeding that total-time limit. Local installs get 300 seconds and do
not retry. A CI retry removes only that consumer's partial `node_modules`,
retaining the tarballs, manifest, age policy and download cache. Ordinary
failures, including age blocks, fail immediately. Eight recent green packed
jobs measured p50 1.50 s and p95/max 5.60 s from the install label to the next
step, including the intervening isolation checks. After exhausting the
permitted attempts, `PACKED_CONSUMER_INSTALL_STALLED` names the install stall.
The UI artifact stays outside `node_modules` until installation, including a
retry, finishes. Before installation, `PACKED_CONSUMER_ARTIFACT_STAGED_EARLY`
rejects a package staged where retry cleanup would delete it.
On POSIX, stalled installs terminate the process group, including descendants
holding captured output pipes open or using inherited output. Bounded commands
forward SIGINT, SIGTERM and SIGHUP to the group, then remove the handlers.

UI pack, extraction and runtime-smoke commands have a 120-second
process deadline with forced termination. Recent green UI packed checks took
about 12 seconds for the whole check, so this reuses the measured CI install
bound with ample headroom. A timeout reports `PACKED_CONSUMER_COMMAND_TIMEOUT`,
the command, working directory and the last 64 KiB of each output stream.
This diagnostic limit applies per command, including an exhausted install;
successful command output remains complete. POSIX timeout cleanup also kills
the command's process group. The `packed-consumer-processes` check rejects raw
`Bun.spawn` or `Bun.spawnSync` calls without an explicit timeout in consumer
scripts (including `scripts/check-cloud-packed-consumer.ts`) and their command
and disposable-infrastructure helpers. Cloud commands retain their existing
five-minute limit while sharing
the asynchronous runner, process-group cleanup and signal forwarding.

The `check` job also runs `scripts/check-changeset.ts`. On a pull request it
requires a release entry for what the changed files ship. On a release pull
request, and again in the merge queue, it writes the release from the entries of
the base commit into a temporary folder and fails when a version, a pin, a
changelog or `bun.lock` differs. It reads only Git, the installed Changesets and
Bun, so it needs no network. `scripts/check-changeset.test.ts` and
`scripts/release.test.ts` run both cases on a copy of the real manifests.
`scripts/release-workflows.test.ts` compares the order of the npm jobs in
`release.yml` with the dependencies and peers in the manifests. See
[Describe the change](/en/docs/contributing/release-process#describe-the-change).

Jobs of the CI and nightly workflows install workspace dependencies through
`.github/actions/install`. It restores the Bun install cache that `main.yml`
writes for the current `bun.lock`. With that cache, `bun ci` needs no
registry. `scripts/ci-install.ts` stops an install that takes over two
minutes and retries a stalled install once. Any other install failure fails
at once. A pull request that changes `bun.lock` installs from the registry
until it merges. Before the install, the action sets the default TCP receive
buffer to 8 MiB, so a slow browser cannot stall a test server's response; see
[When a page never fires load](/en/docs/contributing/testing#when-a-page-never-fires-load). The
`ci-install` check rejects direct dependency installs in workflows. Only the release workflow keeps a plain `bun ci`, because it can
finish an older release from a commit without the install action.

Dockerfiles copy the same standalone helper and run
`bun scripts/ci-install.ts --image --ignore-scripts`, followed by their
existing production or workspace filters. Image mode uses
`bun install --frozen-lockfile`. Image installs have no total-time limit by
default, preserving source and development builds on slow operator networks.
The optional `INSTALL_LIMIT_SECONDS` build argument opts into a limit, with
integer seconds from 1 to 2,147,483 to stay within the timer's supported range.
CI image builds, including nightly browser smoke, explicitly pass `120`.
The argument declared in the dependencies stage is inherited by `deps-dev`;
independent build stages declare their own. CI measurements support that
CI-only bound: 38 uncached layers across eight green runs took p50 7.8 s,
p95 12.9 s and at most 16.2 s. They do not bound operator installs.
Only an attempt exceeding the opted-in limit is retried once, after removing
partial workspace installs while retaining the download cache. Other failures
stop at once. Warning/error markers inside BuildKit are plain build-log text,
not GitHub annotations, because BuildKit prefixes their output.
The `ci-image-builds` rule requires the explicit CI build argument on build-push
actions and literal `docker build` / `docker buildx build` commands at the start
of a run-step command. Such a command must also reach a Dockerfile that exists:
the top folder has none, so it needs `--file`. The `ci-install` rule also requires an
`ARG INSTALL_LIMIT_SECONDS` declaration in each Dockerfile using the image helper.
Its install detection strips leading Docker RUN `--flag` words, then checks
literal first command words: `bun` (or a path ending in `/bun`) followed by `ci`,
`install` or `i`, optionally after assignment words. It checks JSON exec forms,
plain `sh -c` / `bash -c` command strings, and shell heredocs with no command or
an explicit `sh` / `bash` prefix. Commands after shell separators are checked;
comments and echo/data arguments are ignored. Continuations require a backslash
at the end of the line, with no trailing whitespace. This is not a full shell
interpreter: control words such as `if`, `env` / `exec` prefixes, other `sh -c`
forms, variable-expanded commands and npm can remain outside detection.

The standalone `cld` test compiles the release target. On Linux x64, Bun
downloads that target's runtime into its install cache on first use. The
`unit` job and the nightly `ubuntu-next` job fetch it in a named step before
the tests, so the download runs outside the test's 60 s budget. When the test
fails or comes within five seconds of its timeout, it prints a trace of every
step and child process: pid, duration, exit status, output sizes, whether each
stream ended, and the last output. This shows which step stalled.

The Assistant CLI recovery and local-tool unit suites run in private child
processes so their filesystem module instrumentation cannot leak into other
package tests. Their parents have a 60-second bound; each real child test keeps
its existing budget. These suites print
`[assistant-cli-trace]` only when a test or its setup/cleanup fails or times
out. The trace keeps the last 128 phase events, elapsed times and a dropped
count. It includes filesystem calls, numbered handle operations (including
each real `sync()`), stream reads and tool/download phases; it records no
paths, file contents or request credentials. A cleanup timeout may print its
trace before the next test or at the end of the file, because Bun can skip
`onTestFinished` in that case. These diagnostics preserve the existing real
filesystem operations. The added Promise boundaries can shift microtask
ordering, so green runs with tracing cannot disprove an ordering race in
#5354. The filesystem instrumentation is guarded against activation outside the
private child process.

Locally, run the typecheck and the focused tests of each package you touched,
for example:

```bash
bun run --cwd apps/cloud/services/grids typecheck
bun run test --filter apps/cloud/services/grids
```

The focused run includes the package's behavior tests and its browser tests in
Chromium, so it also covers a UI change. When you changed server code, add
`bun run test --integration --filter apps/cloud/services/grids` with the `CLOUD_TEST_*`
targets from [Run integration tests](/en/docs/contributing/testing#run-integration-tests). A documentation
change runs the checks in
[Document Cloud core changes](/en/docs/contributing/document-cloud-core-changes#run-the-relevant-checks).
Run the full `bun run check` and `bun run test` only when you change the
repository checks, the build or test system, or many packages.

The integration and Grids jobs run Gotenberg at debug log level, so the
service log at the end of a failed job contains LibreOffice's own error
message for a failed PDF/A conversion. GitHub Actions prints that raw debug
log under **Stop containers**, including after successful jobs; it is not
filtered or redacted. Each service retains one to two MiB in two rotating
one-MiB log files.

After a failure, a best-effort step also prints only that job's Gotenberg
container status, OOM flag, exit code and restart count. The step has a
one-minute limit and cannot replace the original job failure. No conversion
is repeated, restarted or given more time. The diagnostics gather evidence
for #926; its exit-1 PDF/A failure remains unexplained.

Cleanup and diagnostic steps conditioned on `always()` or `failure()` have
their own one-minute timeout and `continue-on-error: true`. This bounds them
independently of the job timeout and preserves a test failure. Container log
commands print at most their last 200 lines (50 for Playwright). The
`ci-cleanup-timeouts` check requires a positive step timeout on these
conditions in every workflow, including compound conditions; a job timeout
does not satisfy the check.

An integration suite that starts its own container needs only Docker and its
`CLOUD_TEST_*` targets, so it runs in the gate as well; the Files
stable-reference suite starts a private Filegate this way, and the Assistant
artifact suite a disposable PostgreSQL. The integration job pulls such images
first through `.github/pull-images.sh`, with retries, because `docker run` does
not retry a failed pull. When you add a suite like this or change its image,
add the image to that pull step in `.github/workflows/ci.yml` and
`.github/workflows/nightly.yml`. The `mirror-images` check cannot see which job
runs a test file, so it does not report a missing image there; without it, the
job pulls a Docker Hub image from Docker Hub.

A file server that a test starts keeps its data in memory, at most 256 MiB. On
the runner's disk every delete waits until the disk has written it, so a disk
that stalls runs a test into its time limit. The Files suites create such a
volume with `apps/cloud/services/filesv2/test/memory-volume.ts`.

Tests that read a rendered PDF call Poppler's `pdftotext`, `pdfinfo`, `pdffonts`, and
`pdfimages` from `PATH`; locally, install Poppler (`poppler-utils` on Debian
and Ubuntu). CI does not install Poppler on the runner: `.github/poppler.sh
install` pulls a Poppler image pinned by digest with the job's other images,
starts it without network access, and links the four tools into
`/usr/local/bin` as wrappers that run each call in that container. Installing
from the runner's apt mirror hung, and Homebrew failed when its API host
`formulae.brew.sh` timed out. In CI, the tools can open only files under the
checkout, the temporary directory, and `$RUNNER_TEMP`. A test that writes its
PDF anywhere else fails there with `Couldn't open file`, although it passes
locally. To move to another Poppler version, bump the image in
`.github/mirror-images.txt` and the mirror reference in that script, as
described under [Where CI images come from](/en/docs/contributing/testing#where-ci-images-come-from). The
image's publisher deletes its date tags after about eight months, so move the
pin to a newer tag before that.

### Scale acceptance

The nightly `scale-acceptance` job runs `scripts/scale-acceptance.ts`. It boots
one gateway and two replicas each of Core, Mail, Chat, and Notebooks from
`apps/cloud/deploy/compose.prod.yml` and the test overlay
`scripts/fixtures/compose.scale-test.yml`, in its own
Compose project with its own PostgreSQL, NATS, Valkey, and SMTP sink. It never
uses the development stack or `.env`, and it removes every container, volume,
and built image tag when it ends, also after a failure or a signal.

The gateway and all Core replicas start together. Once Core is ready, all
replicas of Mail, Chat, and Notebooks start together. After readiness, the
harness inspects every application container and requires `RestartCount` to
be zero, reporting the container name and count on failure.

Steps pin requests to one replica through its own published port, except the
Mail and Chat steps that explicitly use the gateway:

- a Chat message posted on replica A reaches a live socket on replica B;
- a Notebooks Yjs update sent through replica A reaches a client on replica B;
- one durable outgoing mail is delivered once while two Core replicas run;
- Mail compose opens through the gateway; acquiring again on B with the same editor returns A's lease;
- six Mail autosaves alternate between A and B without lost revisions or recovery copies;
- Mail heartbeats on B keep the lease while eight concurrent saves run on A;
- reloading Mail compose releases on one pod and acquires on the other;
- a Mail takeover on B reaches the old editor live on A and rejects its old token;
- a Mail attachment upload starts on A, resumes and finishes on B, and downloads intact on A;
- sending a Mail draft on B removes its editing lease everywhere;
- Mail A restarts gracefully while editing continues through B and the gateway;
  every routing gap fails the run, with request samples kept as evidence;
- Chat A stops gracefully and is removed, then a surge adds replacements, which
  must be ready with `RestartCount` 0, before the last original Chat replica
  stops. Gateway requests continue for at least
  70 seconds after each stop. Registry gaps fail the run. Upstream-unavailable
  502s and network errors during a stop and its next five seconds are counted
  separately as `p4InFlight` (RISK P4); every other failure fails the run;
- Core is killed with SIGKILL while it sends a mail, and the other Core
  replica delivers it exactly once after recovery, which takes about five
  minutes.

At the end, the run fails unless both replicas of every app are different
running containers and each served at least one step, except for the explicitly
killed Core and retired Chat containers. Retirement never excuses an unserved
replica. The Chat stop and surge scenario adds at least 140 seconds. The suite
runs nightly, not on pull requests, because it builds five images. Run it
locally with Docker:

```bash
bun run --cwd packages/ui build
bun --no-env-file scripts/scale-acceptance.ts
```

The script takes a heavy slot itself. Add `--image-tag <tag>` to use published
images instead of building them. `--replicas 1` is the negative control: every
step reaches the only container of each app, and the final check fails because
replica B is replica A.

### Release versus main under load

The nightly `gateway-load` job compares the latest Cloud release recorded in
`apps/cloud/package.json` with the exact main commit selected by the
workflow. It pulls immutable `vX.Y.Z` and `sha-<12>` gateway and Core images
and records their resolved image identities in `.local/gateway-load-report.json`.
Every pull has a one-minute limit, and the job never substitutes another image.

The workflow "Main" publishes the images of a commit some minutes after it
lands. The job therefore waits up to 25 minutes for the images of its own
commit, says in its log what it waits for, and asks GitHub how "Main" stands.
It fails at once when that workflow failed or was cancelled, and after five
pulls when it succeeded and the image still does not arrive. While GitHub does
not answer, the job keeps waiting. The release images exist already and have
five attempts with five- to twenty-second backoffs. The time to wait comes on
top of the 25 minutes of the comparison, within the job's 70 minutes.

Five pairs run in alternating order against separate, disposable stacks.
Each round sends 80 requests to Core's login page through the gateway with one
Core replica, then 80 with two ready replicas. Replacing the old replica starts
a 1,400-request phase, matching scale acceptance's 70-second observation window.
Arrivals are 50 ms apart, with a two-second
client deadline and at most 40 requests outstanding. The generator does not
retry requests. An arrival that exceeds its concurrency budget counts as a
failure. The report retains p50, p95, failed request counts and scheduling lag
for every phase and round, including failed requests in latency measurements.

Each phase derives its latency limit from the five release controls:
`maximum + (maximum - minimum)`. Main's median round p50 and p95 must stay
within those limits. The same formula defines the failed-request limit,
compared with main's worst round. An error-free release therefore permits no new
errors; an already failing release does not establish a zero-loss guarantee.
The JSON artifact includes the controls, resulting limits, total and round
durations, and comparison. A swap p95 limit at or above the client deadline is
marked uninformative because timeouts dominate it. The artifact is retained
also when the comparison fails. This is a fixed-profile regression test, not
a capacity certification or a guarantee for every update.

`scripts/gateway-load.test-fixture.ts` uses the database, NATS and Valkey gates
from `scripts/fixtures/test-infra.ts`. Without all three `CLOUD_TEST_*` targets
it skips; configured but unreachable targets fail. The measured stacks own
fresh infrastructure so release and main do not share schemas, caches or
broker state. No installation settings or credentials are used. The fixture
is explicitly invoked by nightly and is outside ordinary test discovery.

The job runs only on `main`, so a branch run on GitHub skips it. Try a change
to it by hand before it lands, with the usual test-infrastructure variables and
a main commit whose images have been published:

```bash
GITHUB_SHA=$(git rev-parse origin/main) bun --no-env-file test ./scripts/gateway-load.test-fixture.ts
```

A newer Docker can accept what the older one on GitHub's machines refuses, so
use the runner's Docker version when a change touches how containers or
networks start. The two stacks use `10.231.71.0/24` and `10.231.72.0/24`.
Docker refuses to create them while another of its networks overlaps, and the
run stops with that error. The fixture cleans up its
containers, volumes and networks on success, failure and normal interruption;
private scratch is retained under `.local/` and excluded from the artifact.

### Scroll time of long lists

The nightly `virtual-list` job, "Virtual list scroll budget", runs in Chromium
and in WebKit. It scrolls a list and a table of 10,000 rows, each at 1440 and
390 px, and does two things:

- It checks the limits of the current state in 2,000 steps for each list and
  width: rows in the page, rows drawn in each step, no gaps while scrolling, and
  growth of the page and of memory. The browser tests of `packages/ui` check the
  same limits without real frames.
- It compares the time of a step with the reference, one fixed commit, on the
  same machine. The reference has its own folder with its own packages and its
  own build. One test file scrolls both states and reads the clock.

Each comparison takes six pairs. In a pair, both states scroll the same 300
steps three times, in turns, and the order changes from pass to pass and from
pair to pair. The 300 steps are three stretches of 100: at the top, in the middle
and at the end of the list. The jump to the next stretch and the two steps after
it are not timed. A step does the same work in every pass. What the list costs
comes back at the same step, and what the machine adds does not. The job therefore
keeps the shortest of the three times of each step. From these times it forms five
numbers for each state:

- **All steps** is the mean of every step. It shows a cost in each step.
- **Slowest 5 %** is the mean of the slowest steps. It shows a cost that only
  some steps have, which hardly moves the mean of all steps.
- **Steps at the top**, **in the middle** and **at the end** are the means of the
  three stretches. They show a cost that only some rows have.

For each number, the job takes the ratio of current to reference in every pair.
It fails when the median of these ratios is above 1.12, which means 12 % more
time.

The job finds a list that needs a quarter more time in every step, twice the time
in every 20th step, or twice the time after the first 1,500 rows. Smaller faults
can pass: 10 % more time in every step passes in about half of the jobs, and 25 %
more in only every 20th step passes nearly always. The comparison also does not
see a cost that falls on other steps in each pass, or one that only appears
between the three stretches. The 2,000 steps of the first check go through every
row, but their time decides nothing.

A slow machine slows both states down, so it does not change the ratio. The time
in milliseconds decides nothing.

A red job of this kind means one of three things:

- **A list got slower.** The summary of the job names it first, with its width
  and the change, for example `List at 1440 px, all steps: +27.0 % per step`. Look
  for the cause in the changes since the last green run. The fault is not always
  in the list itself. A style rule for its rows once cost a quarter more time,
  see `2026-12-24-neighbour-question-in-long-lists.md` in the `lessons` folder.
- **A limit of the current state failed.** The failed test ends in "keep bounded
  DOM, scroll work and memory", and the log shows the values.
- **Nothing was compared, or not everything.** The reference is missing, did not
  build, or is not the commit that is written down, both sides scrolled the same
  state, or a list or a time is missing or comes twice. The log names the reason.

Do not start the job again until it is green. The measurement repeats itself,
and one disturbed pair does not decide.

The reference and the limit are in
`packages/ui/test/virtual-list-comparison.ts`. The reference is not the last
release, because a small slowdown in every release would then add up unnoticed.
Change it only when lists take more time for a good reason, or when the old
commit no longer installs or builds. Change it in a commit of its own that
touches nothing else, and give the reason in the pull request. After such a
change, the numbers of earlier nights no longer compare.

### Where CI images come from

No workflow pulls from Docker Hub: its limit for anonymous pulls failed CI runs.
Every Docker Hub image that CI, the release workflows, or the image builds use
is pinned by digest in `.github/mirror-images.txt` and comes from the public
mirror `ghcr.io/k2b-dev/mirror/<name>:<tag>`, which serves the same digest:

- Service containers, the `docker/setup-buildx-action` BuildKit image, the
  SBOM generator of the release image builds, and the `# syntax=` and `FROM`
  lines of every Dockerfile name the mirror reference, for example
  `ghcr.io/k2b-dev/mirror/postgres:17-alpine@sha256:…`.
- Steps and test fixtures that start an image by its Docker Hub name, such as
  `docker run nats:2.14.3-alpine`, Compose, or the Files Filegate suites, get
  it from `.github/pull-images.sh` in the same job. The script pulls the
  mirrored digest and tags it with the Docker Hub name, so Docker finds the
  image locally and never contacts Docker Hub. A script may name the mirror
  reference instead, as the runtime recovery acceptance and
  `.github/poppler.sh` do.

The `mirror` job in `ci.yml` runs `.github/mirror-images.sh` before every job
that pulls an image. It copies each listed image whose digest the mirror does
not serve yet, unchanged, and checks that every listed digest can be pulled
without credentials. Consumers pull by digest, so the mirror's tags are only
labels. Registry requests are retried, and an image that still fails does not
stop the others. The same workflow, `mirror-images.yml`, also runs weekly and
on demand. A new package created by the first copy must be public; if the
check reports that it is not, change its visibility in the package settings on
GitHub once.

The Core image's DB-IP snapshot is the one mirror entry that is not a Docker
Hub image: `ghcr.io/k2b-dev/mirror/dbip-lite:<YYYY-MM>`. It is referenced by
tag and pinned by the gzip checksums in the Dockerfile. `.github/mirror-images.sh`
copies it from DB-IP while DB-IP still serves that month. It holds only data
and is pushed for `linux/amd64`; the Dockerfile takes that manifest with
`FROM --platform=linux/amd64`, so source builds for other architectures can
copy the same data. Published release images target `linux/amd64` only.

The `mirror-images` check fails when a workflow or Dockerfile would pull a
Docker Hub image directly, including through BuildKit's default SBOM generator,
when a mirror reference does not carry the digest from the list, and when a
list entry is no longer used.

To add or bump an image:

1. Look up the digest of its manifest list:

   ```bash
   docker buildx imagetools inspect postgres:17-alpine --format '{{json .Manifest}}' | jq -r .digest
   ```

2. Add or change the `<name>:<tag>@sha256:<digest>` line in
   `.github/mirror-images.txt`.
3. Use `ghcr.io/k2b-dev/mirror/<name>:<tag>@sha256:<digest>` in Dockerfiles,
   service containers, BuildKit, and scripts, or pass the Docker Hub name to
   `.github/pull-images.sh` before a step starts it. Run
   `bun scripts/check.ts mirror-images`; it names every reference that still
   carries the old digest.

The pull request mirrors the new digest in its own `mirror` job before its other
jobs pull it. A pull request from a fork cannot write packages: its `mirror` job
fails on a new digest until a maintainer runs the `Mirror images` workflow on a
branch of this repository with the same list. Dependabot does not update Docker
images in this repository; bump them through the list.

To try the copy against a local registry, log in to Docker Hub first: the
script copies every listed image, which takes more manifest requests than
Docker Hub allows anonymous clients.

```bash
docker run --detach --rm --name mirror-registry --publish 127.0.0.1:5000:5000 registry:2
MIRROR=localhost:5000/mirror .github/mirror-images.sh
docker rm --force mirror-registry
```

`gate` is the only required status check. It needs every other job in
`ci.yml` and passes only when each one reports `success`, or `skipped` for a
path-filtered job listed in its `MAY_SKIP` variable. The variable names the
outputs of `changes` that decide about the job, and a skip counts only when they
say that the job is not needed. Any other result fails it and names the job:
`failure`, `cancelled`, `timed_out`, a job skipped behind a failed `setup`, and `abandoned` from a GitHub Actions outage. A path-filtered
job skipped because `changes` did not succeed fails through the result of
`changes`. The gate fails as well when it receives no job results.

The `ci-gate` check keeps `needs` and `MAY_SKIP`, including the outputs, in line
with the jobs. A job may have an `if:` only as a path filter: it needs `changes`,
and its condition reads `needs.changes.outputs`. `scripts/checks/ci-gate.test.ts` runs the gate
step from `ci.yml` against these results. Like the runner, it needs `jq` on
`PATH`.

The gate also builds the production bundle of every application whose package
changed, and of every application when `packages/cloud`, `packages/ssr`,
`packages/stdlib`, `packages/ui`, or another shared input changed. The production build rejects code that
development and the tests accept, such as a Bun builtin imported into browser
code. Build one application the same way with:

```bash
NODE_ENV=production APP_ID=grids bun run packages/cloud/scripts/build.ts
```

`bun run test` runs the browser tests in Chromium. The gate's `webkit` job runs
them again in WebKit with `bun run test --browser`, against
the Playwright image as in [Run WebKit locally](/en/docs/contributing/testing#run-webkit-locally). It runs
when the selection contains browser tests, and with every full selection, such as
a change to `scripts/`. At its end, it lists every process that crashed on the
runner; see
[When WebKit reports an internal error](/en/docs/contributing/testing#when-webkit-reports-an-internal-error).

CI and nightly start the Playwright server through `.github/start-playwright.sh`.
It installs the exact catalog version with up to three attempts, then starts
the server without an npm download. A failed start prints the container logs
and recreates the container, with up to three attempts and a 120-second
readiness wait each. The `ci-runtime-downloads` check rejects inline
`run-server` commands in workflow steps; use the helper when adding a job.
The standalone CLI test's Bun runtime prefetch also gets three attempts before
the tests start. Each download attempt is limited to 120 seconds.

The nightly workflow repeats the integration suites against PostgreSQL 15, the
oldest supported version, 17, and 18, which production runs but the supported
range does not include yet. Each version runs in three shards, because one job
reached its 60-minute limit before the last suites. It also runs the longer
acceptance checks that are too slow for every pull request. Its `browser-smoke`
job builds the Core, gateway, Accounts, Grids, Mail, and Chat images, boots them
against fresh infrastructure, and runs the Mail and Chat browser smokes against
that stack. It runs independently of the Assistant browser suites, so a failure
in one does not hide the other's result. A smoke that fails prints what its pages
show, because the stack is gone when someone reads the log.

The last job, `report`, keeps at most one open issue titled "Nightly is red"
with `.github/nightly-report.sh`. A run on `main` with a failed or cancelled job
opens the issue with the labels `new` and `bug`, or adds a comment to the open
one, with the red jobs and a link to the run. A job that reaches its time limit
counts as cancelled. The next run in which every job passes closes every open
issue of the job. An issue a person wrote under the same title stays as it is.
When GitHub does not answer the lookup, the job fails and writes nothing. A run
on another branch only prints its red jobs.

Timing budgets run nightly, not in `ci.yml`, which checks
deterministic work. The `mail-v2-boot` job boots Mail v2 nine times per state
with the minified islands in Chromium and WebKit. For now it only reports each
median with the runner, the browser version, and the commit. Its budget comes from
at least five of these nightly runs: their largest median times 1.1.

The `notebook-typing` job types and clicks in a short and a long made-up note, in
the minified editor in Chromium and WebKit. It prints the median of a key in the
text, a key in a table cell, a click into a cell, and the opening of a column menu
and of the menu after `/`, and the tasks over 50 ms while typing. The limits at the
top of `typing-budget.test-fixture.ts` hold two kinds of values:

- The work of a key, and the time without an answer that every tenth key exceeds in the
  calmest of three runs. Both are multiples of the work of a key in bare CodeMirror,
  which types the same keys beside each run. A busy machine slows both down, so only a
  slower editor changes the ratio much.
- The steps of a click and of each menu: changes to the editor, carets set, whole
  notes read, blocks drawn, and controls measured. Their times are printed only,
  because a slower machine changes them as much as a slower editor does.

The limits of the steps let the current editor pass and the older, slower one fail. The
limits of a key hold what is reached so far: they notice when a key gets slower, but the
older editor stays within them. For a new limit, measure both editors in the same run, on
a quiet and on a busy machine, and set it between all values of the two if they do not
overlap. The gate holds the work of a key: `typing-work.browser.test.ts`
counts its changes to the editor, whole reads, and redrawn blocks. A key changes the
editor once and draws no table again. The other blocks are still drawn again when they
move, and each kind of block still reads the note.

The Nightly `grids` job retains complete phase logs, JUnit reports, and
verification environment metadata in a `nightly-grids-certification-*` artifact
when certification fails, as the `grids` job of `ci.yml` does. Read these
reports before attributing a phase failure to a specific test.

The smokes accept pending legal documents using the version
rendered in the consent page's `data-legal-version` attribute; they must not read
island props, whose encoding is internal.

Both smokes receive `--app-url` for the public origin. When the browser reaches
the stack over loopback, `relayPublicOrigin` in `scripts/fixtures/browser-smoke.ts`
sends the page's mutations and opens its live sockets with that origin and the
fixture's session cookie. The application's origin checks still apply.

### Read what held a cleanup up

Bun reports a hook that ran out of time only as `(unnamed)`. With a database
target, the log therefore says what the database does while a `beforeAll`,
`beforeEach`, `afterEach` or `afterAll` still runs, 5 seconds before its limit
or halfway to a limit below 10 seconds:

```text
[test-infra] afterAll at apps/cloud/services/mail/src/service/example.integration.test.ts:40 still runs after 25 s, its limit is 30 s.
Database activity: 2 connection(s) at work.
  [412] mail_0123456789abcdef_test: idle in transaction for 26 s, its transaction is open for 26 s
      last statement: UPDATE mail.mailboxes SET name = ? WHERE id = $1
  [415] mail_0123456789abcdef_test: running for 25 s, waits for Lock:transactionid, held up by [412]
      statement: DELETE FROM mail.mailboxes WHERE id = $1::uuid
```

Look at the place first: the hook can belong to a preload and not to the test
file whose tests ran before it. `held up by` names the connection that holds the
lock, and its line shows its last statement. Values are left out: `?` stands for
a value that was written into the statement, `$1` for a parameter. The shared
fixture (`scripts/fixtures/test-work.ts`) does this for every integration test.

### Read what a failed suite left running

After an integration suite fails, the runner prints the same lines under
`Database activity:` once more, next to the suite's output. A statement listed
there outlived its test.

Such a statement cannot stall the suites after it in the `integration` and
`packed` jobs: their PostgreSQL sets `client_connection_check_interval`, so it
ends within seconds of its test process and logs `connection to client lost`.
Find its plan in the slow statement log below only when it finished; otherwise
the activity line has its text.

### Read slow statements from a CI run

The test PostgreSQL in the `integration`, `grids`, and `packed` jobs logs every
completed statement that took 250 ms or longer. For queries whose execution
took as long, `auto_explain` also logs the plan, including queries that run
inside functions. Use these entries when a test got slower in CI but not
locally: they tell a slow database apart from a slow test process.

Find the PostgreSQL log in the job log:

- `integration` and `packed`: open the `Stop containers` step and look for
  `Print service container logs:` followed by the `postgres` container name.
- `grids`: open the `Print the Postgres log and remove containers` step and
  expand the `grids-postgres log` group.

To search it, download the job log and filter it, for example:

```bash
gh run view --job <job-id> --log > job.log
grep -n -A 20 'duration: ' job.log
```

Each entry starts with the time in UTC, the process ID, the database, and the
application name:

- Suites that create their own database show it as `<prefix>_<random>_test`,
  such as `mail_a931..._test`. Suites that use the job's shared database show
  `cloud_ci_test`, `cloud_packed_test`, or `grids_test`; tell them apart by the
  statement text and the time. `CREATE DATABASE` and `DROP DATABASE` also run
  on the shared database.
- Most test connections set no application name and show `[unknown]`.
  Connections that an application opens through its declaration show
  `cloud:<app>`.

A slow query produces a statement entry and a plan entry with the same process
ID. They can come in either order: for a prepared query that returns rows,
the `execute` entry and its parameters come first; for an `INSERT`, `UPDATE`,
or `DELETE` without `RETURNING`, the plan comes first.

```text
2026-10-05 13:12:03.456 UTC [812] mail_a931..._test [unknown]: LOG:  duration: 903.530 ms  execute P...: SELECT ... WHERE mc.mailbox_id = $3 ::uuid
2026-10-05 13:12:03.456 UTC [812] mail_a931..._test [unknown]: DETAIL:  Parameters: $1 = '...', $2 = '...', $3 = '...'
2026-10-05 13:12:03.457 UTC [812] mail_a931..._test [unknown]: LOG:  duration: 903.211 ms  plan:
	Query Text: SELECT ... WHERE mc.mailbox_id = $3 ::uuid
	Query Parameters: $1 = '...', $2 = '...', $3 = '...'
	Nested Loop  (cost=0.84..16.90 rows=1 width=28)
	  ...
```

Not every slow statement has a plan. `auto_explain` times only the execution
of a query, so DDL and other utility statements, such as migrations,
`CREATE DATABASE`, `DROP DATABASE`, `ANALYZE`, or `COMMIT`, and queries that
spent their time in parsing or planning show only the statement entry. The
PostgreSQL 15 of the `grids` job has no `Query Parameters` line in its plans;
read the parameters from the statement entry.

Compare the PostgreSQL time at the start of each entry with the GitHub
timestamps of the test step's output. Ignore the GitHub timestamps in front of
the PostgreSQL lines: the log is printed when the job ends, so they all show
the time of that step.

- Entries in the slow window show which statements took the time. The plan
  shows the chosen strategy with estimated costs; a `JIT:` section means the
  query was compiled. The plan has no actual row counts or timings, so
  reproduce a suspicious plan locally with `EXPLAIN (ANALYZE, BUFFERS)`.
- A statement that fails or is cancelled logs no duration. Look for `ERROR:`
  and `FATAL:` lines in the slow window, such as `canceling statement due to
  statement timeout` or `terminating connection due to administrator command`.
- No `duration:` and no `ERROR:` or `FATAL:` lines in the slow window, while
  the log still starts with the database initialization, mean that no
  statement took 250 ms or longer. The time went to the test process, the
  network, or many shorter statements.
- PostgreSQL logs checkpoints by default. A long checkpoint in the same window
  can point to slow disk writes on the runner.

A plan can also come from statistics that no longer describe a table. When
autovacuum analyzes a table while earlier tests have left it empty, and a test
then fills it faster than autovacuum analyzes it again, PostgreSQL plans as if
the table were still empty. Such a plan changes with whether autovacuum ran in
between. Skewed data or a condition whose selectivity PostgreSQL misjudges can
look similar. Two signs in the plan point to stale statistics:

- A scan that runs once over the whole table, such as most `Seq Scan` nodes,
  estimates far fewer rows than the test inserted. On the inner side of a
  nested loop and in a subplan, an estimate counts the rows of one loop, so
  `rows=1` for a lookup by key is normal there.
- An index is used without a condition on its first column, such as an
  `Index Cond` on only the second column of a two-column index. Each loop then
  reads the whole index.

To check a table locally, compare `reltuples` and `relpages` in `pg_class` and
`last_analyze` and `last_autoanalyze` in `pg_stat_user_tables` with what the
test inserted. A table with `reltuples` 0 and `relpages` above 0 is planned as
empty however many rows it holds. If `EXPLAIN (ANALYZE, BUFFERS)` shows a
different plan after an `ANALYZE` of the table, the statistics were the cause.
A test that measures a query runs `ANALYZE` on every table it bulk-loads that
the query reads before it measures, as
`apps/cloud/services/mail/src/service/view-counts.integration.test.ts` does.

The log is bounded: Docker keeps two log files of 4 MB for each PostgreSQL
container and drops the oldest entries when both are full. A full local
integration run writes about 0.7 MB, most of it the text of large migrations
that took longer than 250 ms. If the log no longer starts with the database
initialization, entries were dropped. Parameter values are cut after 256 bytes.
