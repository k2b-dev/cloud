---
title: Testing
navTitle: Testing
section: Contributing
order: 1304
description: Run unit, render, and integration tests locally, and understand what the pull request gate and nightly run check.
tags: [contributing, testing, ci]
updated: 2027-01-01
---

# Testing

Cloud has two kinds of tests. Unit, render, and behavior tests run anywhere.
Integration tests need real infrastructure and run only when you point them at
it explicitly.

Unit tests must also pass with no `CLOUD_TEST_*` targets. CI supplies Valkey,
so its infrastructure preload initializes the platform clients; without a
target, it deliberately leaves them uninitialized. Tests that construct SQL
fragments or spy on native client methods can use `useUnitClients()` from
`scripts/fixtures/unit-clients.ts`. It binds fresh native clients to a closed
loopback port for each test, then restores the previous handles and lifecycle
state without replacing the runtime module. Tests that need platform startup
use `initializeTestPlatform()` from `scripts/fixtures/platform.ts` and close
their clients in teardown. Database executions still need a stub or a gated
integration suite. Isolated partial module mocks must preserve the real
module's other exports instead of relying on the preload having loaded them. `scripts/fixtures/platform-offline.test.ts` checks these
fixtures with all infrastructure targets removed, including in CI.

## Run every check

```bash
bun run check
bun run test
```

`bun run check` verifies dependencies, import boundaries, package cycles,
service API contracts, localization, capability presentation, CSS
architecture, formatting, fixture short IDs, the application set, the CI gate's
job list, and every package typecheck. A package typecheck covers its
`scripts/` as well as `src/`, so a package's build, smoke, and verification
scripts break the gate when they drift from the code they drive. The only
exceptions are scripts a package excludes by name in its `tsconfig.json` and
lists in its scripts README, currently three manual Grids tools. The root
`scripts/` directory is not typechecked. `bun run test` runs every workspace in
its own process and reports the integration files it skipped.

The root `tests/` folder belongs to no workspace, so the typecheck rule checks
it on its own through `tests/tsconfig.json`. Every diagnostic in a root test
fails the rule, and so do configuration errors, global errors, and a type
checker that stops for any other reason. The root tests import application
sources directly, and those sources use `@/` aliases that only their own
workspace resolves. The rule therefore ignores the diagnostics in those
application files, which each workspace's typecheck already covers. This
makes the cross-package type coverage of the root tests partial: a type
behind an unresolved alias, such as Spaces' `CreateItem` from `@/contracts`,
is `any` where a root test uses it, so a change to that type does not fail
the root tests' typecheck.

Both commands are heavy: each takes one of the machine's heavy-run slots,
waits when all are taken, and says so. By default there is one slot, so only
one heavy run proceeds at a time. CI runs without slots. Package typechecks
use two checker threads each, and the typecheck rule runs as many packages in
parallel as the run's share of memory allows (about 8 GiB per parallel type
checker). Before a pull request, the focused checks in
[What CI runs](#what-ci-runs) are usually enough.

The `sql-number-separators` check rejects numbers such as `30_000` in SQL
text: an `sql` or `tx` template, a text given to `unsafe(...)`, or a `.sql`
file. PostgreSQL reads them only from version 16 on, so write `30000`. Inside
`${…}` the code is TypeScript and may use them.

The `app-navigation` check covers built-in applications. It checks declared
page prefixes against `pageSwap` and flags direct changes to the URL or
the parent location, direct `popstate` listeners, and inline anchors that
reimplement modifier-key handling and cancel the click. Use `Link` with
`onNavigate` for custom actions. An island that stores scroll positions
can still update the current entry's metadata. See
[URL state and navigation](/en/docs/frontend/url-state-and-navigation).

The localization check also rejects hard-coded prose in frontends whose text
comes only from message catalogs, currently Mail: JSX text and expressions,
labels, titles, descriptions, placeholders, and toast or prompt messages with
two or more words. It reads every branch of a conditional, and in a template
literal a substitution next to a word counts as a second word. Single words
such as product names or protocol labels stay allowed.

The capability presentation check compiles the capability declaration each
built-in application passes to `app.start()` and requires a German title and
description for every Type, Query, Action, Command, and Universal Search tag.
The Assistant, approvals, search, and the capability catalog show these
texts to German readers.

### Heavy runs

Set `CLOUD_HEAVY_SLOTS=<n>` in your shell profile to allow n heavy runs at
once. Use about one slot per 16 GiB of memory and per 6 CPU cores, whichever
gives fewer: 1 on a 16 GiB laptop, 2 at 32 GiB and 12 cores, or 4 at 64 GiB and
24 cores. The typecheck rule divides the machine's memory by the slot count,
still budgeting about 8 GiB per parallel type checker. More slots mean fewer
type checkers per run.

Run other heavy commands through
`bun --no-env-file scripts/heavy.ts <command>`: browser test files,
`docker build`, performance scripts, or integration files run by hand. The
flag keeps the checkout's `.env` away from the command, and the helper
refuses to start without it. The helper takes a slot the same way and marks
the command with `CLOUD_HEAVY_LOCK=held`, so a nested `bun run check` or
`bun run test` does not wait again:

```bash
bun --no-env-file scripts/heavy.ts docker build -f apps/cloud/Dockerfile --build-arg APP_ID=mail .
bun --no-env-file scripts/heavy.ts bun test <file>.browser.test.ts
```

The older form
`flock /tmp/cloud-heavy-run.lock env CLOUD_HEAVY_LOCK=held <command>` still
works and occupies the first slot on hosts whose temp directory is `/tmp`,
so it also waits for integration runs.

A run whose environment sets a `CLOUD_TEST_*` target always takes the first
slot. Integration runs stay one at a time on the machine even with several
slots, because checkouts share the Valkey and Filegate test targets. Other
runs take the first slot only when every other slot is busy. When all slots
are busy, a run waits for one slot picked by its process ID, so it can keep
waiting while another slot frees up first.

## Write behavior tests

A behavior test renders Solid components into a
[happy-dom](https://github.com/capricorn86/happy-dom) document and drives them
like a user. Name it `*.behavior.test.ts` or `*.behavior.test.tsx` and put it
anywhere in a workspace package. `bun run test` finds every such file and runs
each package's behavior tests in a suite of their own, `<package> behavior`,
with browser conditions and the Solid DOM preload
(`packages/ui/test/solid-dom-preload.ts`), started from the repository root so
a package's server-rendering preload does not apply. Package `test` scripts
leave these files out with `--path-ignore-patterns '**/*.behavior.test.*'`.

To run one file directly:

```bash
bun --no-env-file test --isolate --conditions=browser \
  --preload ./packages/ui/test/solid-dom-preload.ts \
  ./apps/cloud/services/core/test/consent.behavior.test.tsx
```

Guard browser-only tests with `isServer` from `solid-js/web`, so a plain
`bun test` skips them instead of failing. `bun run check` fails when a test
that branches on `isServer` is not named `*.behavior.test.*`, or when the
runner would not pick up a behavior test.

Load heavy components once at module scope, not inside the first test: the
first import runs the Solid transform over the component's source graph, and
that time otherwise counts against the 5 s test timeout. A plain module-scope
import does not work, because the `@k2b/ui` browser build needs a document
while its modules evaluate. Load the component under a temporary harness from
`packages/ui/test/dom.ts`, after any top-level `mock.module` calls:

```tsx
const load = async () => {
  const dom = createDomTestHarness();
  try {
    return (await import("./RecordsView")).default;
  } finally {
    dom.cleanup();
  }
};
const RecordsView = isServer ? undefined : await load();
```

A test that starts a browser has 30 s instead; see
[Time limits](/en/docs/contributing/testing-browsers#time-limits).

Solid attaches its delegated event listeners, such as the one for `click`, to
the document that exists while a module evaluates, here the temporary one. A
test that clicks therefore calls `delegateEvents(["click"], dom.document)` for
its own document.

## Build shared fixtures outside test deadlines

Bun gives each test 5 s unless the test sets its own timeout; a test that
starts a browser [has 30 s](/en/docs/contributing/testing-browsers#time-limits). A fixture that
several tests share and that starts its own process, such as a packed CLI
plugin or a bundle, is built once at module scope. Its cost then stays
outside every test's deadline, and the deadline covers only the steps the
test checks. `apps/cloud/cli/src/served-plugins.test.ts` and
`plugins.test.ts` pack the echo plugin once at the top of the file. Installing
a plugin from a directory reads the directory in place, so every test can use
the same build.

Give every process that a test starts, and its cleanup, a deadline of its own.
Otherwise a process that hangs holds the test shard until the job ends.

A cleanup also undoes only what its own test created. A hook that runs into its
limit keeps running while the next test starts. Take the whole list before the
first `await`, so a late hook cannot delete the next test's folder.
`createCleanups` in `apps/cloud/cli/test/fixtures/cleanups.ts` does this.

A test that runs into its limit keeps running too. A suite that empties shared
tables between tests waits for that end first, so it cannot fail the next test.
`createTestBodies` in `apps/cloud/services/filesv2/test/test-bodies.ts` does
this.

A test file that runs the real Code checker sets a longer default instead.
One check takes 1 to 3 s, so a test that checks twice and imports the bundle
does not fit in 5 s on a loaded runner. Such a file imports its isolate from
`scripts/fixtures/checker-isolate.ts` or the acceptance checker from
`apps/cloud/services/core/src/code/acceptance.test-fixture.ts`, and calls
`setDefaultTimeout(CHECKER_TEST_TIMEOUT)` at the top. The value comes from
measured runs; a test that needs more sets its own timeout. `bun run check`
(`checker-test-timeout`) fails a test file that runs the real checker without
it. Integration files keep their 30 s integration timeout.

## Test with an app that Cloud does not know

Code for agents must not name an application. It uses what an application
declares, so an application of your own works like a built-in one. The example
app in `tests/fixtures/example-app` is there to test that. It is a small
greenhouse with types, queries, actions, events, and a view. It exists in tests
only, and `tests/example-app-ships-nowhere.test.ts` fails as soon as an image, a
package, or a built-in application would contain it.

Use it when you change how a chat, Code, or Core finds, describes, reviews, runs,
or shows what applications offer. Test both versions:

- `bare` declares only what the contract of `@k2b/cloud` requires. Its actions
  always ask, its things have the title that came with the reference, and its
  results are text.
- `full` also gives voluntary details: readers, icons, policies, reviews, an
  action that only people do, a place and a group for events, links, a view, and
  German titles. Others are missing, because no test needs them yet, for
  example search, commands, widgets, Skills, and pages.

Without a running Cloud, take the app as the directory would show it, or run one
of its queries and actions in the process of the test:

```ts
import { buildAiCapabilityCatalog } from "../packages/cloud/src/ai/capabilities";
import { callExampleApp, exampleApp, exampleAppEntry } from "./fixtures/example-app";

const example = exampleApp("bare");
const catalog = buildAiCapabilityCatalog([exampleAppEntry(example)]);
const answer = await callExampleApp(example, "plant.list", {});
```

In an [integration test](/en/docs/contributing/testing-integration),
`startExampleApp()` starts the app in a process of its own and returns when the
directory has it. The test needs a database, NATS, and Valkey. Load
`authorization-preload` before the app starts, because the app accepts only calls
that Core has signed:

```ts
import { afterAll, expect, test } from "bun:test";
import { suiteFor, testInfra, useMigratedDatabase } from "../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("my_test");
  afterAll(() => database.drop());
}
await import("../scripts/fixtures/authorization-preload");

import { getApp } from "@k2b/cloud";
import { startExampleApp } from "./fixtures/example-app";

suiteFor("database", "valkey", "nats")("an unknown app", () => {
  test("stands in the directory", async () => {
    await using app = await startExampleApp("full");
    expect(await getApp(app.id)).not.toBeNull();
  }, 60_000);
});
```

The app stops at the end of the block and leaves the directory. In `beforeAll`,
keep the app and call `app.stop()` in `afterAll`. Every app has an id and things
of its own, so tests can run at the same time. To test an app that changes the
meaning of an action, stop it and start it again with the same `id` and
`meaning: 2`. In
`tests/example-app.integration.test.ts` a model calls the app in a turn of a
chat.

If your test needs a voluntary field that the full version does not have, add it
in `tests/fixtures/example-app/definition.ts`. Write it into the
`voluntary({ … })` of the type, query, action, or event that it belongs to. Only
the full version then has it. The last test in `tests/example-app.test.ts` lists
these fields, so add the new one there too. If the app does not start without
the field, it is not voluntary.

The beds of the full version have service accounts, and who may do what with a bed stands
in tables of the app. `startExampleApp("full")` creates them. If your test mounts the
routes itself, call `prepareBedAccess(sql, app.id, bedIds)` first. Nobody can see or manage
a bed until your test adds an entry to `greenhouse_bed_access`, as
`tests/integration/identity/object-service-account-access.integration.test.ts` does.

### Keep code for agents free of app names

`bun scripts/check.ts app-neutral-agents` reads the code for agents in the
platform, in Core, and in the Assistant. The head of
`scripts/checks/app-neutral-agents.ts` lists the folders and what the check
cannot see. It reports three things:

- **Decision.** Code does something else for one application, for example
  `if (appId === "mail")`. Use a field that every application can declare.
- **Address.** An address of another application is written by hand, for example
  `/app/mail/…`. Use the address from the directory or from the reference.
- **Instruction.** A text for the model takes one application for granted. Say
  what the model shall look for, and let the search for tools name the
  application.

The places from before stand in `scripts/checks/app-neutral-agents/places.ts`,
each with its file, their number, the reason, and the part of the work that
removes them. The check fails when a file has more places than the list says,
and also when it has fewer. If you remove a place, lower its number, or delete
the entry when nothing is left. Do not add an entry for new code.

A built-in Skill may need an example with a real application:

- In the Skill `code-authoring`, write the example as a code block with its
  `<!-- check: … -->` line, in `SKILL.md`, `references/`, or `templates/`. Its
  `examples.test.ts` checks the block against the SDK, and the check does not
  count it. The row that the test demands for each action in
  `references/capabilities.md` does not count either.
- A sentence or any other table row that sends the model to one application
  counts everywhere. Describe how the model finds the application instead, or
  write it into the Skill that the application brings.
- Everywhere else, code blocks count too. Use an invented application or `core`
  there. If the example needs a real one, raise the number in the entry of the
  file and say why in the pull request.

## Pin the clock

Tests that render dates use a fixed instant. In behavior tests, use
`setSystemTime(new Date("2026-10-14T10:00:00.000Z"))` from `bun:test` and
restore the clock with `setSystemTime()` after each test.

A fixed date is safe only when everything the test compares uses the same
clock. When something else reads the real time, such as PostgreSQL with
`now()` or a page after a reload, start the test's clock at the real time and
move it from there. With a fixed date, the test passes until the day on which
its token or stored entry expires for the other clock.

In browser tests, fixtures stamp their data from a fixed clock, and each
context gets an init script that replaces the page's `Date` with one that
starts at that clock and flows from there. The Chat harness starts at
`chatTestNow`, exposes its flowing clock as `harness.now()`, and pins pages
with `pinPageClock` in `apps/cloud/services/chat/src/frontend/ChatWorkspace.browser.test.ts`.
A page built with `setContent` keeps the window of its blank page, so the
continuous month test in `@k2b/ui` runs the same function with
`page.evaluate` before `setContent`. Use `performance.now()` for durations
and deadlines.

Do not pin the date with Playwright's `clock`. `setFixedTime` and
`setSystemTime` also install its fake clock, which replaces timers,
animation frames, and `performance`. Scroll- and frame-driven UI then runs
on a timer instead of the page's rendering, so a test sees state that lags
only in the test. The Chat read-state tests failed in WebKit this way, and so
did the continuous month title
([#1139](https://github.com/k2b-dev/cloud/issues/1139)).

The `test-clock` check flags `.clock.setFixedTime(` and
`.clock.setSystemTime(` calls on a page or context. A line comment
`// playwright clock: <reason>` on the same line or directly above allows a
pin in a test whose subject is fake timers. The reason must be non-empty.
`clock.install()`, `runFor`, and `fastForward` stay allowed for deliberate
timer control, and `setSystemTime` from `bun:test` is not a finding.

Measure browser timing on the browser's clock. Playwright events such as
`request` reach the test process late under load, so tests that assert a browser
throttle or delay record `performance.now()` in the page, as the Chat read-state
tests do with `chatReadStarts` in an init script that wraps fetch. Wait for
browser-side windows with a timer inside the page. The `test-clock` check also
rejects clock reads inside Playwright event listeners.

The `test-clock` check rejects new `new Date()` and `Date.now()` reads in UI
tests, fixtures, harnesses, and suites. A line comment
`// real clock: <reason>` on the same line or directly above allows a read
that needs the real clock. The reason must be non-empty. Known findings live
in `scripts/checks/test-clock.baseline`. Its counts can only decrease;
`bun scripts/check.ts test-clock --fix` lowers counts and removes entries
when findings are gone.

## Wait for conditions, not time

A test waits for the state it needs: poll with a deadline, await an event,
a recorded close, or a log. A fixed sleep assumes the state arrived and is
still there. The live-routes slow-client test waits for the server's `1013`
close before it resumes the client. A test about the moment before a debounce
or delay fires acts in the same task as the trigger, as the Notebooks Timeline
scroll-restore test does, because a check after a real-time wait that the delay
has not fired yet fails on a slow runner. Wait for the state you assert, not
for a step before it: the continuous month test waits until the grid rests at
the week and the header names the month, because the view names the month in
an animation frame after the scroll event. A wait after an action names
something only the action changes: a condition that already held before it
returns at once, and the next step races the action. When an action loads the
same address again, mark the old document first and wait for a new document
without the mark, as the Storage and outgoing mail admin tests do. The
`test-waits` check cannot see this: whether a condition already holds depends
on the page's state before the action, not on the test's text.

A live region that a component fills after a timer is read with a bounded
wait, such as `waitForFunction` on its text, never once after `settled()`.
`settled()` waits for fonts, the first resize-observer delivery, and the frame
scheduled from that delivery. It then waits for running finite animations and
two quiet frames. It still rejects a page that keeps starting animations and
never waits for timers. The outcome line of `ChatOutcome` in `@k2b/ui` empties
its `role="status"` region and fills it 40 ms later, so that the same words spoken again are announced.
The answering case in `action-question.browser.test.ts` holds the fixture's
answer, waits until the status names the pending line, and only then releases
the answer ([#1572](https://github.com/k2b-dev/cloud/issues/1572)).

The `test-waits` check rejects new awaited fixed waits of at least 1,000 ms
with a numeric literal in test files and browser suites (`*.test.ts(x)`,
`*.browser-suite.ts(x)`). It also rejects a polling loop whose attempt count
decides the outcome, such as
`for (let i = 0; i < 100 && writes.length < 2; i++) await sleep(20)`. That
loop is a hidden 2 s budget, and a loaded runner outlasts it
([#2204](https://github.com/k2b-dev/cloud/issues/2204)). Wake the wait from
the condition's own signal instead, and let the test's timeout bound it. A line comment
`// fixed wait: <reason>` on the same line or directly above allows a wait
whose duration is the subject of the test. The reason must be non-empty.
Known findings live in `scripts/checks/test-waits.baseline`. Its counts can
only decrease; `bun scripts/check.ts test-waits --fix` lowers counts and
removes entries when findings are gone.

A test that checks what a timer of the code under test does, such as the renewal
of a heartbeat, does not wait for that timer. This also holds when the check
cannot see the wait, because its duration comes from a constant. Such a wait
leaves only the rest of the test's limit for the work around it, so one slow
request fails the test ([#7017](https://github.com/k2b-dev/cloud/issues/7017)).
Spy on `setInterval`, assert the interval, and call the recorded function:

```ts
const timers = spyOn(globalThis, "setInterval");
try {
  // Start the work, then:
  const beats = timers.mock.calls.filter(([, ms]) => ms === LEASE_MS / 3);
  expect(beats).toHaveLength(1);
  const tick = beats[0]![0];
  if (typeof tick !== "function") throw new Error("The timer has no function");
  tick();
} finally {
  timers.mockRestore();
}
```

Give the waits for the effect of the tick one shared deadline and an error that
says what is missing. Choose it long enough that a stall of the machine or of a
test server does not end it (rsql once answered nothing for 15 s in CI), and
early enough before the test's limit that the cleanup still runs, such as 20 s of
30 s.

When the duration or the firing of the timer is what the test is about, such as
a request timeout or a server deadline, the real timer fires: a call by hand
proves nothing about it. `server/request-timeout.test.ts` and
`services/storage-buckets/list.test.ts` in `packages/cloud` do this. A call by
hand also does not show that a timer fires at all. Where a short interval can be
chosen, a test lets it fire, as `runtime/request-sql-pool.integration.test.ts`
does for `startRuntimeHeartbeat`.

Visibility is a state to wait for, not a value to read once. `isVisible()`
and `isHidden()` return the page's state at that moment and do not wait, so
`expect(await locator.isVisible()).toBe(true)` right after an action depends on
how fast the browser renders. WebKit in CI is slower than a laptop
([#4606](https://github.com/k2b-dev/cloud/issues/4606)). Write
`await locator.waitFor({ state: "visible" })` or `{ state: "hidden" }`
instead. The `one-shot-visibility` check rejects new one-shot visibility
assertions in browser tests, suites, and harnesses. Known findings live in
`scripts/checks/one-shot-visibility.baseline`. Its counts can only decrease;
`bun scripts/check.ts one-shot-visibility --fix` lowers them.

Count what a person sees, not what the DOM holds. A component can keep parts it
does not draw at the current size: a table keeps its phone rows beside its
table, and a month cell keeps rows for other heights. A raw `count()` or
`querySelectorAll(…).length` counts those too, so the test passes or fails for
the wrong reason. Count with `visibleCount(locator)` and read with
`visibleTexts(locator)` from `@k2b/ui/v2/testing`, or use a `:visible` selector
or `locator.filter({ visible: true })`. The `visible-counts` check rejects new
raw counts of rows, items, and segments (`.k2-row`, `__row`, `__item`,
`__segment`, `__more`, `-item` classes, and the `row`, `listitem`, and `option`
roles) in browser tests, suites, and harnesses. A line comment
`// all-forms: <reason>` on the statement or directly above allows a count of
every form on purpose, such as the size of the DOM. Known findings live in
`scripts/checks/visible-counts.baseline`. Its counts can only decrease;
`bun scripts/check.ts visible-counts --fix` lowers them.

Name an element by what it is, not by its number among the matches. Playwright
looks for `locator.nth(index)` again at every use. When the page draws one more
match before it, the same number means another element, and a click even scrolls
to it. A test of the calendar measured the meeting on screen, and then clicked
the one of the week before, which had just been read in. A helper that searches
for an element therefore returns a locator with its id, its day, or another
attribute that stays.

Scroll-driven animations, such as the navigation label fade in `@k2b/ui`,
keep running and never finish. Before waiting for page animations to stop or
awaiting their `finished` promises, select only the document timeline with
`document.getAnimations().filter((animation) => animation.timeline === document.timeline)`.
Apply the same filter to element calls with `{ subtree: true }`, which can
include navigation labels. The `animation-settle` check requires an actual
`.timeline` property access in the surrounding statement of document-wide and
subtree calls in tests, browser suites, and browser harnesses, or a leading
`// animation-settle: all timelines` comment (optionally followed by a reason)
for deliberate inspection of all timelines.

Every enhanced link starts a document view transition. While one is active,
WebKit sends pointer input to `<html>`, so a click is lost, and the transition
can stay active after its own animations ended, so `settled()` may return
before it. After a navigation, a test awaits `viewTransitionEnded(page)` from
`packages/ui/test/browser.ts` before its next click or Back. See the Info and
thread tests in `apps/cloud/services/chat/src/frontend`.

On a wide screen, a closing `AppWorkspace` detail panel slides out first, and
only 140 ms later the content takes its room back in one step. Playwright's
stability check can pass before that step, so a press can start on a control
that then moves, and the click goes to an ancestor. After closing a detail
panel, a test moves the pointer off the content that moves, so no hover starts
while it settles, and awaits `settled(page)` before its next press. See the Info
reopening test in `apps/cloud/services/chat/src/frontend/ChatWorkspace.browser.test.ts`
([#2487](https://github.com/k2b-dev/cloud/issues/2487)).

Media that gets its size late moves controls the same way. Without the shipped
stylesheet, a `<video>` is 300 × 150 until its first frame arrives and then
takes the picture's size, so a control below it moves. Playwright checks the
hit target only for the first event of a click, so `click()` resolves even
when the release and the click land elsewhere. A test that presses a control
next to media lays the page out with `dist/styles.css`, as Cloud does, and
checks that the control stays where it appeared. See the "Try again" cases in
`packages/ui/src/inputs/qr-scanner.browser.test.ts`
([#2187](https://github.com/k2b-dev/cloud/issues/2187)).

After a pointer move, a test waits until the target matches `:hover`, or for
the control that the hover reveals, before it reads what the hover changes.
WebKit can apply `:hover` after `mouse.move()` resolves, and a reveal that only
changes `visibility` starts no animation for `settled()` to wait for. See
`hover()` in `packages/ui/src/layout/sidebar-row-label-room.browser.test.ts`.

A test that reads geometry before and after a hover moves the pointer with
`hoverInPlace(target, position)` from `packages/ui/test/browser.ts`, not with
`Locator.hover()`. When an actionability check fails, `hover()` tries again
and first scrolls the target with `scrollIntoView`, `block: "end"` on the
first retry. One retry on a busy runner moves the page, and every viewport box
read after it moves too. `hoverInPlace()` keeps only the first attempt's
scroll: a target that is not fully in view scrolls in once, and one in view
stays where it is. It waits until no view transition runs in the target's
frame, because `<html>` takes all pointer input during one. Then it checks that
the target is at the point and moves the mouse there. Any other cover fails at
once. Without a position, it points at the center of the target's first line
box, as `hover()` does, and it also works for a target in a frame
([#3013](https://github.com/k2b-dev/cloud/issues/3013)). The `hover-in-place`
check reports a `hover()` that has a `boundingBox()` or a page callback with
`getBoundingClientRect()`, `getClientRects()` or `elementFromPoint()` before
and after it in the same flow. Helpers of the same file count. A line comment
`// hover: <reason>` on the same line or directly above allows a hover whose
reads do not depend on the scroll position.

A browser test has 30 s for its page load, its mount, and its flow, and keeps
the page's shorter limit for each step (`page.setDefaultTimeout(5_000)`); see
[Time limits](/en/docs/contributing/testing-browsers#time-limits).

Before a test reads styles or geometry after an action, it awaits
`settled(page)` from `packages/ui/test/browser.ts` or waits for its own
condition. `settled()` waits for fonts, the first resize-observer delivery and
its scheduled frame, then for running finite animations on the document
timeline, and finally for two frames. It does not wait for infinite,
scroll-driven, or paused animations, because they never finish. When the page
starts new finite animations in that time, `settled()` throws and names them:
a page that keeps animating is not settled, and the test must wait for its own
condition. `settled()` does not change media emulation. Tests that are not
about motion pass `reducedMotion: "reduce"` to `newPage()` or `newContext()`.
See `open()` in `apps/cloud/services/oauth/src/frontend/authorization-page.browser.test.ts`
([#1476](https://github.com/k2b-dev/cloud/issues/1476),
[#1499](https://github.com/k2b-dev/cloud/issues/1499)).

The `settle-reads` check flags a style or geometry read that follows an action
with no settle in between. It checks `*.browser.test.ts`, `*.browser-suite.ts`,
and `*.browser-harness.tsx` files. A read is `boundingBox()`, or an
`evaluate()` or `evaluateAll()` callback that uses `getComputedStyle`,
`getBoundingClientRect`, `getClientRects`, `checkVisibility`, or
`elementFromPoint`. Actions are navigation, `setContent`, clicks, key presses,
hover, fill, focus, `dispatchEvent`, mouse, keyboard, and touchscreen calls,
`emulateMedia`, `setViewportSize`, and `newPage`. Settles are `settled()`,
`waitForFunction`, `expect.poll`, locator `waitFor`, `keptThrough`, and
`mostAtOnce`, when the test awaits them. The check reads each function body in source order, nested
blocks included. A call to a named helper in the same file counts as what the
helper does: a read before its first action or settle, and its last action or
settle. A helper whose return type names `Page` counts as an action unless it
ends in a settle.

Known findings live in `scripts/checks/settle-reads.baseline`. Its counts can
only decrease; `bun scripts/check.ts settle-reads --fix` lowers counts and
removes entries when findings are gone. A line comment `// settled: <reason>`
on the same line or directly above allows a read whose subject is the first
frame or the unsettled moment, such as a read of the server-rendered frame.
The reason must be non-empty. On a read inside a helper, it also covers the
helper's callers.

The `cookie-store` check rejects direct `cookies()` reads in tests, browser
suites, and browser harnesses. Use `storedCookie(page, name)` for cookies that
page scripts write; see [Engine differences](#engine-differences). A leading
`// cookie-store: <reason>` line comment allows a deliberate store read, such
as an HttpOnly cookie set by a server response. The reason must be non-empty.

## Test in Chromium and WebKit

See [Test in Chromium and WebKit](/en/docs/contributing/testing-browsers#test-in-chromium-and-webkit).

### Run WebKit locally

See [Run WebKit locally](/en/docs/contributing/testing-browsers#run-webkit-locally).

### When a WebKit page stops answering

See [When a WebKit page stops answering](/en/docs/contributing/testing-browsers#when-a-webkit-page-stops-answering).

### When a page never fires load

See [When a page never fires load](/en/docs/contributing/testing-browsers#when-a-page-never-fires-load).

### When WebKit reports an internal error

See [When WebKit reports an internal error](/en/docs/contributing/testing-browsers#when-webkit-reports-an-internal-error).

### Engine differences

See [Engine differences](/en/docs/contributing/testing-browsers#engine-differences).

### Test an application's page swaps

See [Test an application's page swaps](/en/docs/contributing/testing-browsers#test-an-applications-page-swaps).

## Replace modules in tests

`mock.module` replaces a module for the whole Bun process. Without
`--isolate`, `bun test` runs all files of a suite in one process in
file-system order, so a module mock leaks into every file loaded after it and
the result depends on the machine. A test or an imported helper that calls
`mock.module`, including inside a hook or function, therefore needs a package
`test` script with `--isolate`, or it runs the mocked part in a child process, as
`apps/cloud/services/notebooks/src/ws-lifecycle.test.ts` does. Prefer the child process
when `--isolate` would make the package suite much slower. `bun run check`
fails on `mock.module` in shared test files and their relative imports,
including `.test-fixture` helpers. It recognizes explicit `*_CHILD === "1"`
branches (and the `else` of `*_CHILD !== "1"`) as child-only code. A standalone
child fixture and helpers imported only by isolated behavior tests are outside
the shared suite. The rule resolves named and namespace `bun:test` mock imports.
Files configured as bunfig preloads and their relative imports intentionally
own process-wide setup. The helper graph follows relative imports only;
package specifiers such as `@k2b/cloud/...` are not followed.

The same isolation rule applies when a test installs a top-level `spyOn`,
imports a module, and restores the spy before running its tests. The imported
module can retain the replacement after restoration. If another file imported
that module first, the replacement never takes effect. Even a skipped
integration suite evaluates its static imports, so it can trigger this failure.
The `module-mocks` check also rejects these import-time spies in shared suites.

### Refuse requests to the network

A unit test replaces every service it does not start itself. A request that it
forgets often stays unnoticed: the host does not exist, so the request fails at
once, and the code treats that as "not available". When a DNS packet is lost,
the same request waits for 5 seconds or more and the test times out without
naming a cause. The preload `scripts/fixtures/no-network.ts` refuses every
`fetch` to a host other than the local machine and fails the test with the
address. The Assistant's `scripts/test.ts` loads it for the whole suite. Other
packages can add it with `--preload` once their tests replace all requests. It
watches `fetch` only.

### Keep the test compiler consistent

Server-rendering tests register their compiler with `registerSsrTestPlugin`
from `packages/ui/test/ssr-test-plugin.ts`, passing the same `createConfig`
options as their fixture, or passing its existing SSR configuration. This
helper preserves the framework's island wrappers. Use the runner's
`solid-dom-preload.ts` for browser behavior tests. DOM suites must not import
the SSR helper or SSR preload. For server fragments without framework islands
whose browser assets are built separately, pass `componentRoots: []`; other
fixtures discover only their own island roots.

A budget on island props reads them from the rendered HTML with
`islandProps()` from `scripts/fixtures/island-props.ts`. It parses each
wrapper's `<!--ssr-props:…-->` comment as `mount()` does and returns the bytes
per island and in total. It fails on HTML without islands, on a wrapper
without its comment, and on 0 bytes, so a format change fails the budget
instead of passing it. The `island-props-reads` check rejects test code that
reads the former `data-props` attribute.

The `test-solid-plugins` check rejects direct process-wide plugin registration
in tests and test helpers. A different compiler can silently change components
loaded by later files, even with `--isolate`. Compilers for a fixture bundle
belong in that build's `Bun.build({ plugins: [...] })`; plugins in a script
executed in a separate process stay in that process.

The same check reports a test file that loads JSX without the compiler, also
through another file, and shows the chain of imports. Such a test stops with
`Export named 'jsxDEV' not found` when it runs first in its process. Bun compiles
all static imports before it runs any of them, so register first and load the
module with `await import`.

The rule reads the source and does not run it. It knows only these
registrations, and everything else counts as not registered:

- A preload: the `bunfig.toml` of the folder. A script with `--cwd` does not use
  it, and an integration runner of the folder gets it only when it names the
  preload itself.
- A static import of a module that registers at its top level, with no top-level
  `await` before that.
- A plain statement at the top of your test file: `registerSsrTestPlugin()` or
  `await import` of such a module.
- The same in the callback of a `beforeAll` at the top of the file. It covers
  later `beforeAll` hooks and tests.
- The same in the callback of a `beforeEach` at the top of the file. It covers
  tests, never a `beforeAll`.
- A call of a helper that registers, awaited when the helper is `async`. The
  registration is a plain statement directly in the body of the helper, with only
  declarations and plain calls above it: no `if`, `try`, loop, `switch` or
  `return`. The same holds for the hook callbacks above. A helper is a test
  fixture, a harness or a file in a `test` folder.

A registration covers what stands below it. One inside a test, an `if` or a
`try`, or in a `beforeAll` of a `describe`, does not count, not even for a load
right below it in the same test. A helper counts when you import it by its name
and call it directly: not through a default or namespace import, and not when you
hand it to a hook as in `beforeAll(setup)`. The registration has to be the whole
statement, so `const plugin = registerSsrTestPlugin(…).plugin` does not count. A
function declaration is hoisted, so no statement above it covers it.

Because the rule reads the source, it does not find a load that the source does
not show: a path that is not a plain string, such as `new URL()`, a template or
`resolve()`, and an `import()` inside a function of the product, such as a page
that a request handler loads. Register the compiler yourself there. A test that
needs only a calculation imports it from a file without JSX.

## Run integration tests

See [Run integration tests](/en/docs/contributing/testing-integration#run-integration-tests).

### Sync namespaces on the test broker

See [Sync namespaces on the test broker](/en/docs/contributing/testing-integration#sync-namespaces-on-the-test-broker).

### Caller addresses and rate limits

See [Caller addresses and rate limits](/en/docs/contributing/testing-integration#caller-addresses-and-rate-limits).

### Fixture short IDs

See [Fixture short IDs](/en/docs/contributing/testing-integration#fixture-short-ids).

### Statement budgets for hot paths

See [Statement budgets for hot paths](/en/docs/contributing/testing-integration#statement-budgets-for-hot-paths).

### Denied requests, shared rules, and upgrades

See [Denied requests, shared rules, and upgrades](/en/docs/contributing/testing-integration#denied-requests-shared-rules-and-upgrades).

## Measure the public-site example

`bun scripts/lighthouse-public-site.ts` builds
`packages/cloud/examples/public-site` in production mode and serves it as
`http://public-site.localhost:<port>/` on a free port through the gateway's own request handler
(host decision, protections, compression) to the app's `app.public` surface.
A fixed snapshot replaces only the domain table and the registry. It then runs
Lighthouse 13.6.0 on Playwright's Chromium with mobile emulation and simulated
throttling, prints the SEO and performance scores of `/` and `/de/`, and exits
with 1 below SEO 100 or performance 95. Reports stay in
`.local/lighthouse-public-site/`.

The run uses the integration variables (`CLOUD_TEST_DATABASE_URL`,
`CLOUD_TEST_VALKEY_URL`, `CLOUD_TEST_NATS_SERVERS`, and
`CLOUD_TEST_NATS_CREDS_FILE` where needed): the measurement server starts like
the gateway process, and its telemetry publishes to its own test namespace,
which the script deletes. Run it before a release that changes the gateway's
app-domain path or `app.public`; it is not part of the gate.

## Request cache checks

The request-cache suites modify global settings and cache keys, so they run
through their own runner with disposable containers. See
[Verify request caches](/en/docs/contributing/request-cache-tests).

## What CI runs

See [What CI runs](/en/docs/contributing/testing-ci#what-ci-runs).

### Scale acceptance

See [Scale acceptance](/en/docs/contributing/testing-ci#scale-acceptance).

### Release versus main under load

See [Release versus main under load](/en/docs/contributing/testing-ci#release-versus-main-under-load).

### Where CI images come from

See [Where CI images come from](/en/docs/contributing/testing-ci#where-ci-images-come-from).

### Read what held a cleanup up

See [Read what held a cleanup up](/en/docs/contributing/testing-ci#read-what-held-a-cleanup-up).

### Read what a failed suite left running

See [Read what a failed suite left running](/en/docs/contributing/testing-ci#read-what-a-failed-suite-left-running).

### Read slow statements from a CI run

See [Read slow statements from a CI run](/en/docs/contributing/testing-ci#read-slow-statements-from-a-ci-run).
