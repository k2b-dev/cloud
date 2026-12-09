---
title: Testing
navTitle: Testing
section: Contributing
order: 1304
description: Run unit, render, and integration tests locally, and understand what the pull request gate and nightly run check.
tags: [contributing, testing, ci]
updated: 2026-11-28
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
bun --no-env-file scripts/heavy.ts docker build -f packages/mail/Dockerfile .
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
  ./packages/core/test/consent.behavior.test.tsx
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

A browser test has the same 5 s budget for its pages, documents, and scans;
see [Test in Chromium and WebKit](#test-in-chromium-and-webkit).

Solid attaches its delegated event listeners, such as the one for `click`, to
the document that exists while a module evaluates, here the temporary one. A
test that clicks therefore calls `delegateEvents(["click"], dom.document)` for
its own document.

## Build shared fixtures outside test deadlines

Bun gives each test 5 s unless the test sets its own timeout. A fixture that
several tests share and that starts its own process, such as a packed CLI
plugin or a bundle, is built once at module scope. Its cost then stays
outside every test's deadline, and the deadline covers only the steps the
test checks. `packages/cloud-cli/src/served-plugins.test.ts` and
`plugins.test.ts` pack the echo plugin once at the top of the file. Installing
a plugin from a directory reads the directory in place, so every test can use
the same build.

A test file that runs the real Code checker sets a longer default instead.
One check takes 1 to 3 s, so a test that checks twice and imports the bundle
does not fit in 5 s on a loaded runner. Such a file imports its isolate from
`scripts/fixtures/checker-isolate.ts` or the acceptance checker from
`packages/core/src/code/acceptance.test-fixture.ts`, and calls
`setDefaultTimeout(CHECKER_TEST_TIMEOUT)` at the top. The value comes from
measured runs; a test that needs more sets its own timeout. `bun run check`
(`checker-test-timeout`) fails a test file that runs the real checker without
it. Integration files keep their 30 s integration timeout.

## Pin the clock

Tests that render dates use a fixed instant. In behavior tests, use
`setSystemTime(new Date("2026-10-14T10:00:00.000Z"))` from `bun:test` and
restore the clock with `setSystemTime()` after each test.

In browser tests, fixtures stamp their data from a fixed clock, and each
context gets an init script that replaces the page's `Date` with one that
starts at that clock and flows from there. The Chat harness starts at
`chatTestNow`, exposes its flowing clock as `harness.now()`, and pins pages
with `pinPageClock` in `packages/chat/src/frontend/ChatWorkspace.browser.test.ts`.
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
thread tests in `packages/chat/src/frontend`.

On a wide screen, a closing `AppWorkspace` detail panel slides out first, and
only 140 ms later the content takes its room back in one step. Playwright's
stability check can pass before that step, so a press can start on a control
that then moves, and the click goes to an ancestor. After closing a detail
panel, a test moves the pointer off the content that moves, so no hover starts
while it settles, and awaits `settled(page)` before its next press. See the Info
reopening test in `packages/chat/src/frontend/ChatWorkspace.browser.test.ts`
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

A browser test that opens its own context or page gives itself a budget, as
the Chat suites do (`test(name, run, 30_000)`), and keeps the page's shorter
limit for each step (`page.setDefaultTimeout(5_000)`). Bun's default of 5 s
is meant for one step, not for a page load, a mount, and a flow.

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
See `open()` in `packages/oauth/src/frontend/authorization-page.browser.test.ts`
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

Layout, focus, touch, and paint need a real engine, so these tests drive one
through Playwright. They are named `*.browser.test.ts`, except a few behavior
tests that start a browser. Each one starts its browser with `launchBrowser()`
from `packages/ui/test/browser.ts`:

```ts
import { browserName, launchBrowser } from "../../test/browser";

const browser = await launchBrowser();
```

`TEST_BROWSER` chooses the engine: `chromium`, the default, or `webkit`, the
engine of Safari and of every browser on iOS. `bun run check` fails when a test
starts a Playwright browser type directly, or when a Playwright test does not
import the launcher directly as `.../test/browser`, without a file extension:
`bun run test --browser` finds the tests by that import. The former nightly
Studio browser suites have been retired; Assistant tests use the shared launcher.

`bun run test --browser` runs only these tests, each file in a process of its
own, and fails when it finds none. Files that also need `CLOUD_TEST_*`
targets, such as the OAuth consent test, run with `--integration` instead.
`--filter` narrows the run to a package or a file name.

In CI, WebKit runs in the Playwright container, and the tests connect to it
through `TEST_BROWSER_ENDPOINT`. That browser sees none of the files of the
machine that runs the test. Give it a page with `page.setContent()`, or serve
pages, stylesheets, and fonts through `page.route()` from the test process;
never open a `file://` address or another path of the test machine. A change
to a package, a PWA, or `docs-site/src` with browser tests starts the WebKit
job.

When a test times out, `bun test` stops every process the test file started,
including the shared browser. `launchBrowser()` starts a new browser for the
next `newPage()` or `newContext()`, so one hung test fails alone. Closing a page
or context of the killed browser succeeds, so the error that the hung step
reports after the timeout names what it waited for, not the cleanup in
`finally`. Open pages and contexts in each test, not in `beforeAll`: a page
kept across tests closes with its browser.
`packages/ui/test/browser.browser.test.ts` guards this recovery.

Opening a page or context uses the existing 20 s launch budget too. If an
opening never answers, a page reports a crash, or a replacement reaches its
own launch timeout or cannot connect to its remote endpoint,
the shared helper keeps that failure and rejects later opens in the file
immediately. It retires the affected browser through the bounded close below.
A disconnected browser after a test timeout still gets its normal replacement;
successful recovery does not fail later tests. A local replacement killed by
Bun while launching or opening a page also remains retryable. The browser
helper tests guard terminal failures and both kinds of timeout recovery.

`browser.close()` from `launchBrowser()` is bounded. It asks the browser to
exit and waits up to 2 s, then kills its process group and waits up to 2 s until
no living member remains. Zombies and dead processes awaiting reaping count
as exited; signal 0 alone cannot distinguish them from living members. A
living child still counts after its group leader exits. This keeps `afterAll`
inside Bun's 5 s hook timeout even when exit hangs, so the next file never
starts beside a browser still shutting down
([#1473](https://github.com/k2b-dev/cloud/issues/1473)). A
browser from `TEST_BROWSER_ENDPOINT` runs elsewhere and only gets the 2 s
graceful close.
A launch has its own budget of 20 s (`launchBudgetMs`), which
`launchBrowser()` passes to Playwright's launch or connect unless the test
sets `timeout`. In CI from 6 to 20 November 2026, a launch took at most
0.4 s in Chromium and 1.2 s in WebKit for files whose only setup is the
launch; the slowest launch of about 25,000 took 4.9 s on a stalled runner.
The budget is four times that. Bun's 5 s hook default is the close budget
above, so a hook that calls `launchBrowser()` passes at least `launchHookMs`
(30 s) as its timeout: `}, 30_000);`. The launch's own error then reports
before the hook times out. Code at the top level of a test file has no
timeout. `bun run check` (`browser-launch`) fails such a hook in a test file
or browser suite that keeps a shorter or an unreadable timeout. It checks
calls lexically inside the hook, including its nested callbacks, not a helper
that the hook calls
([#3874](https://github.com/k2b-dev/cloud/pull/3874)).
A close that needed the kill and a launch still pending after 4 s print a
`launchBrowser:` line with their durations next to the failure. A failed
launch carries its duration and budget in the error. After a launch timeout,
Playwright can wait 30 s before it kills the browser, so a failed local
launch kills its own process group first, within the 2 s kill wait; the next
launch names the failed one. A process group still alive after the kill
fails the hook with those timings.
`packages/ui/test/browser.browser.test.ts` guards a hung close, a hung
launch, and the next launch. `packages/ui/scripts/browser-process.test.ts` guards zombie-only groups
and living orphans with real Linux processes.

`bun run test --browser` first runs `packages/ui/test/browser-warmup.ts`. It
draws real `@k2b/ui` surfaces once, so a fresh engine's one-time costs, such as
WebKit's shader compile in a new Playwright container
([#2149](https://github.com/k2b-dev/cloud/issues/2149)), do not fall inside the
first test's 5 s. It starts its own browser, shares only on-disk caches with the
suites, and has its own bounded budget. The scenes include a real MapView tile
and dialog on local GeoJSON: ordinary dialogs do not exercise WebGL, so warming
them alone left the first map test paying the cold render cost (#5276). The map
scene waits for both maps to be ready and for a list selection to complete.
It uses the existing `packages/ui/dist` build, including the map worker, and
requires WebGL 2, as the live-map browser tests do.
Its cold duration is excluded from the ordinary scenes' runner-speed check.
When the warm-up fails, no suite runs. It also
fails when even its fastest scene after the first takes half of a test's 5 s,
against about 1 s on a normal runner: such a runner makes the tests fail one by
one at their limit, and they read as hangs in the code they cover
([#3526](https://github.com/k2b-dev/cloud/issues/3526)).

Open each URL state that a test checks in its own page. Navigate a loaded page
in place only when the test checks navigation itself: reload, Back, Forward,
or a link. In [#1367](https://github.com/k2b-dev/cloud/issues/1367), an in-place
`goto` on an idle Notebooks page stalled before load in two WebKit CI runs,
and a Back to a graph page in a third. The cause was a collapsed receive
queue on the CI runner's kernel; see
[When a page never fires load](#when-a-page-never-fires-load).

States that a test sets with `setContent`, a fixture call, or another change
inside the page share one page per test. Open the page at the start of the
test, change the state inside it, and close the page at the end. Each new page
and each new document has a fixed cost. On a busy machine, a WebKit page takes
about 300 ms to open. Each `setContent` parses an inlined `dist/styles.css`
(857 KB) again, and each document runs its `addScriptTag` bundle again. These
costs fit the 5 s test timeout on an idle machine, but not under three heavy
slots ([#1485](https://github.com/k2b-dev/cloud/issues/1485),
[#1497](https://github.com/k2b-dev/cloud/issues/1497)). When many states use
one stylesheet, load it once and replace the body for each state, as `show()`
does in `packages/ui/src/styles/touch-targets.browser.test.ts`. An exhaustive
check, such as a tap on every pixel, looks only where its result can change,
and a test compares it with the full check; see `takenPixels` in the same
file.

When `goto`, `reload`, `goBack`, or `goForward` on a launcher page fails or
times out, the error appends a navigation diagnosis. It names the call and how long it
waited, the URL before the call and at failure, and up to five recent responses
with their status, method, and URL. It also reports whether a document
committed, the navigation response status, DOMContentLoaded and load events,
open requests, failed requests with their error, and a main-thread probe. A navigation cut off when
Bun's test timeout closes the browser carries the same evidence instead of a
cleanup error; the probe reports that the page or browser is closed. Do not
call Playwright between catching an error and reporting it: after the browser
closed, Playwright rejects every call with one shared error object and
rewrites its message, so the reported error names the later call.
The probe also lists what the page itself fetched (its last ten resource
timing entries) and the scripts the document holds, so a module script whose
imports the page never asked for shows apart from a network event the test
missed.
No commit with an open document request points to the server or network.
A commit with an open subresource points to that request. A silent main
thread after a commit points to a blocked page; see
[When a WebKit page stops answering](#when-a-webkit-page-stops-answering).
A probe that answers adds the page timing of the document it reached, named by
that document's address: when its response ended, when DOMContentLoaded and
load started, and its age, all from the document's navigation start. Before a
commit, WebKit answers from the previous document, so the timing is that
document's. A late DOMContentLoaded or load points to a slow or busy page. An
early one that the diagnosis reports as not fired points to an event the test
did not receive ([#3836](https://github.com/k2b-dev/cloud/issues/3836)).
Before a commit, Chromium holds the probe until the navigation ends, so there
silence alone proves nothing.
A failed request with `WebKit encountered an internal error` adds a hint; see
[When WebKit reports an internal error](#when-webkit-reports-an-internal-error).
`packages/ui/test/browser.browser.test.ts` guards the diagnosis for an
uncommitted navigation, a committed navigation whose load never fires, a
navigation that fails with request errors, and a navigation cut off by Bun's
test timeout.

A step that scrolls the page, such as `focus()` on an element below the fold,
dispatches its `scroll` event on the next frame. Chart inspection, popovers,
and menus that close on scroll can then undo the result of the next step.
Let one frame pass after such a step (`requestAnimationFrame` in
`page.evaluate`) before a step whose result a scroll can undo. The scroll also
moves content under a mouse pointer that an earlier click left in place, and
WebKit then sends a `pointermove` without any mouse movement, up to about
100 ms later. Do not mix clicks into a keyboard flow that scrolls: press the
control by keyboard instead. See `showFirst` and the repeated enhancement case
in `packages/notebooks/src/frontend/lib/notebook-charts.browser.test.ts`.

WebKit sends no `pointerleave` when the element under the pointer leaves the
document, as when a row drops a line while the pointer rests on it. A state
that lasts from `pointerenter` to `pointerleave`, such as a paused timer or a
list that holds still, then stays after the pointer went. Confirm such a state
with the next `pointerover` on the document: when its target is outside the
container, the pointer has left. To test it, rest the mouse on the element that
the change removes, make the change, and move the mouse away in the next step,
before WebKit updates the hover. See `pointAt` in
`packages/filesv2/src/frontend/UploadPanel.browser.test.ts` and the held toasts
in `packages/ui/src/feedback/toast.ts`.

A fake server started by a test records a request when it arrives. The page
may have changed already, as seen in WebKit on a loaded machine. Never read
the newest recorded request after a click or key press. Note how many requests
have arrived before the step, wait for the request it causes, and compare that
one. See `requests.next` in
`packages/dashboard/src/frontend/dashboard-home.browser.test.ts`. An assertion
that no request was sent can only cover what has already arrived.

Use `keptThrough(locator, change)` from `packages/ui/test/browser.ts` to check
that a mutation keeps an element and its height. Never read `boundingBox()`
right after a change: it does not wait and returns `null` for an element that
a refresh is replacing. See the claim test in
`packages/spaces/src/frontend/[id]/_components/kanban/kanban-board.browser-suite.ts`.

Use `mostAtOnce(page, selector, change)` from `packages/ui/test/browser.ts` to
check that Undo or a refresh never shows an entity twice and ends with exactly
one. Scope a locator that reads the entity to its row, not to the page. Await
Playwright calls and read their values: `expect(await box.isChecked())`.
In Playwright tests, never use `expect(promise).resolves` or `.rejects`.
Besides hiding the reason for a rejection, Bun's matcher waits in a nested
event loop that runs Playwright's channel messages out of order and can close
the browser connection. This shows as `Cannot find object to "message": jsonPipe@…`
and a next test that fails within milliseconds
([#1502](https://github.com/k2b-dev/cloud/issues/1502)). The `browser-test-promises`
check enforces this rule. Await promises directly and assert on their values;
for an expected rejection, capture the reason and assert on it.
See the tray Undo test in
`packages/spaces/src/frontend/[id]/_components/calendar/calendar-tray.browser-suite.ts`.

When a Playwright test catches an error and throws its own, it keeps the
caught one: pass it as `{ cause }`, put it in the message, or rethrow it.
Otherwise a red run loses Playwright's own reason, such as a closed page or a
destroyed context
([#4121](https://github.com/k2b-dev/cloud/issues/4121)). To wait for a
condition in the page, use `waitInPage(page, what, condition, reported)` from
`packages/ui/test/browser.ts`. A miss then fails with `what`, Playwright's
reason, and what `reported()` returns, such as the page's errors. The
`test-error-causes` check enforces this rule.

Every page from `launchBrowser()` answers Cloud's own capability catalog read
(`GET /api/capabilities/v1/catalog`) with an empty catalog, in the page and
without a request. Shared browser modules make this read by themselves, such as
the file-provider discovery while a page is idle, so a fixture that serves only
its own endpoints would see it at random. A test file that serves a catalog,
counts its reads, or fails it on purpose launches with
`launchBrowser({ serveShellCatalog: true })`; its pages then send the read to
the fixture. Other methods and paths always reach the fixture.

Collect page errors with `pageErrors(page)` from `packages/ui/test/browser.ts`
and assert `expect(errors).toEqual([])`; new tests do not register a
`pageerror` listener of their own. The `page-errors` check enforces this rule;
its baseline lists older suites that still have their own listener. While a page waits for its next document,
WebKit refuses every load that the page starts, such as a stream that opens
again after the navigation cancelled it. It logs the refusal as
`Fetch API cannot load <url> due to access control checks.`, also for a
same-origin request whose promise is handled
([playwright#43120](https://github.com/microsoft/playwright/issues/43120)).
Playwright reports that log as a page error, so a test that navigates fails at
random. `pageErrors()` ignores only that report, only in WebKit, only for a URL
with the origin of the page, and only while a `goto`, `reload`, `goBack`, or
`goForward` of the test runs. It reports everything else: a real CORS failure,
which names another origin, an unhandled rejection, a refusal during a
navigation that the page starts itself, such as after a click, and every other
error. `packages/ui/test/browser.browser.test.ts` guards these cases in
Chromium and WebKit.

### Run WebKit locally

Playwright's WebKit needs system libraries that most Linux machines do not
have. The Playwright image brings them, and `playwright run-server` serves its
browsers to tests outside the container. `TEST_BROWSER_ENDPOINT` makes
`launchBrowser()` connect to that server instead of starting a browser. The
server must have the `playwright` version of the root `package.json` catalog.
The tests read `@k2b/ui` from `packages/ui/dist`, which `--browser` does not
rebuild, so build it first:

```bash
bun run --cwd packages/ui build
version=$(bun -p 'require("./package.json").workspaces.catalog.playwright')
docker run --detach --name playwright-webkit --network host --init --ipc=host \
  --user pwuser --workdir /home/pwuser "mcr.microsoft.com/playwright:v$version-noble" \
  npx -y "playwright@$version" run-server --port 3333 --host 127.0.0.1

TEST_BROWSER=webkit TEST_BROWSER_ENDPOINT=ws://127.0.0.1:3333/ \
  bun run test --browser --filter packages/ui

docker rm --force playwright-webkit
```

Host networking lets the browser reach the servers that tests start on
`127.0.0.1`. On a Mac, Playwright's WebKit runs without the image: install it
with `./packages/ui/node_modules/.bin/playwright install webkit` and leave
`TEST_BROWSER_ENDPOINT` unset.

### When a WebKit page stops answering

WebKit on Linux plays media through GStreamer. Stopping a `<video>` or
`<audio>` element while its source still waits for data can deadlock the page:
the main thread waits in a GStreamer state change for the source thread, which
waits for the main thread. The page never answers again, however long a test
waits. It is a race, not a slowdown: in CI, the other tests of the suite ran
at their usual speed around the one that hung. An island that discards a
server-rendered `<video src>` when it mounts stops it this way, so media gets
its source only in the browser, as
[Islands](/en/docs/frontend/islands-and-hydration#load-media-only-in-the-browser)
describes. This deadlock made the Spaces item detail video test time out in
CI.

Apart from this deadlock, WebKit in the Playwright image stalled the main
thread of a fresh page for 15 to 100 seconds, but only on a development
machine with 24 CPUs and a load average of 180 or more. Run WebKit tests on a machine with
spare cores.

The Spaces item detail suite gives its page 15 seconds to become interactive.
When that fails, the error reports whether the page's main thread still
answers a short probe, the status of each island module, page errors, failed
requests, and how busy the host's CPUs were, how much time the hypervisor took
from them, and how often a task waited for one. A main thread that answers
while an island module is missing, answered with an error, or did not mount
points to a product or test bug. A main thread that does not answer is blocked
by a script, a media deadlock, or, on saturated CPUs only, load. Its
backtrace shows which. While the page hangs, print the main thread of every
WebKit page process from a container that shares the browser container's
processes:

```bash
docker run --rm --network host --pid=container:playwright-webkit \
  --cap-add SYS_PTRACE --security-opt seccomp=unconfined \
  "mcr.microsoft.com/playwright:v$version-noble" bash -c '
  apt-get update -qq && apt-get install -y -qq gdb > /dev/null
  for pid in $(pgrep -x WPEWebProcess); do
    gdb -q -batch -p "$pid" -ex "set sysroot /proc/$pid/root" -ex "thread apply 1 bt 16"
  done'
```

A main thread in `gst_pad_stop_task` under `gst_element_change_state` is the
media deadlock.

### When a page never fires load

A navigation that commits but never fires load, or never commits, waits for a
response that does not finish. The navigation diagnosis lists that response
under "Requests still open". When the test server wrote the whole response,
look at the sockets on the server's port while the page waits:

A test server can record what it receives and answers with
`recordTestServer()` from `packages/ui/test/browser.ts`: wrap its `fetch`
with `record`, call `listen` with its URL, and `stop` when it stops. The
navigation diagnosis then prints, under each request that is still open,
whether the server never received it, received it without answering, or
answered it. The Chat harness in
`packages/chat/src/frontend/ChatWorkspace.browser-fixture.ts` does this.

```bash
sudo ss -tnoiepm state all '( sport = :PORT or dport = :PORT )'
grep -A1 '^TcpExt' /proc/net/netstat
```

A browser socket with a receive buffer of about 1 KB (`rb` in `skmem`), no
unread data, and drops (`d`), next to a server socket that waits on a 2 KB
window, is a collapsed receive queue. Rising `PruneCalled`, `TCPRcvQDrop`, and
`BeyondWindow` counters confirm it. On Linux 6.17, the kernel of the CI
runners, this happens when the busy browser reads a large page, bundle, or
font slowly. The receive buffer then shrinks, and the connection never
recovers ([#1367](https://github.com/k2b-dev/cloud/issues/1367)). Every CI job
that installs dependencies sets an 8 MiB default receive buffer through
`.github/actions/install`. When
browser tests stall like this on a development machine, apply the CI setting
until the next reboot:

```bash
sudo sysctl -w net.ipv4.tcp_rmem="4096 8388608 33554432"
```

### When WebKit reports an internal error

`WebKit encountered an internal error` is the error that WebKit gives every
load still open when its network process ends. The navigation in progress and
the requests of the old page then fail together, the next test gets a new
network process, and it passes. Offline emulation with
`context.setOffline(true)` gives the same error without a crash. The webkit
job in CI records every process that crashes on the runner, also in the
Playwright container, with `.github/process-crashes.sh`. At the end of the job
it lists each crash as an error with its time, process name, and signal. A
`WPENetworkProce` crash at the time of the failed test confirms the cause.

For a backtrace, let the kernel write core files to a directory that the
Playwright container mounts. Start the container with `--ulimit core=-1 -v
/tmp/cores:/tmp/cores` after this setup:

```bash
sudo mkdir -m 1777 -p /tmp/cores
sudo sysctl -w kernel.core_pattern=/tmp/cores/core.%e.%p
```

Then read a core in the same image. Copy its libraries before installing gdb,
because the install can update the C library, and gdb then reads the wrong
symbols:

```bash
docker run --rm -v /tmp/cores:/cores:ro "mcr.microsoft.com/playwright:v$version-noble" bash -c '
  mkdir -p /orig/usr && cp -a /usr/lib /orig/usr/lib && ln -s usr/lib /orig/lib
  cp -a /lib64 /orig/lib64 && ln -s /ms-playwright /orig/ms-playwright
  apt-get update -qq && apt-get install -y -qq gdb > /dev/null
  for core in /cores/core.WPENetworkProce.*; do
    gdb -q -batch -ex "set sysroot /orig" -ex "bt 30" \
      /ms-playwright/webkit-*/minibrowser-wpe/bin/WPENetworkProcess "$core"
  done'
```

In [#1431](https://github.com/k2b-dev/cloud/issues/1431), WebKit 26.6 of
Playwright 1.63.0 crashed its network process in about one of seven runs of
the Notebooks graph test file in CI. Each crash came in a Back from a note page
that cancelled the page's font load. The process aborted after it used an
object that was already released, mostly in `g_object_ref` under
`soup_session_send_async`. That is the libsoup
3.6.5 double release of
[microsoft/playwright#42803](https://github.com/microsoft/playwright/issues/42803).
Playwright 1.64.1 bundles libsoup 3.6.6 with the fix.

### Engine differences

Write each test so that it checks the same behavior in both engines. Where
they legitimately differ, branch on `browserName` and say why next to the
branch:

- Playwright drives WebKit's touch input only as a whole tap. A test that holds
  or moves a finger, or that changes the default font size, needs Chromium's
  DevTools protocol. Such a test is skipped in WebKit with
  `test.skipIf(browserName === "webkit")` and a comment that names the reason.
- `Input.dispatchTouchEvent` stamps an event without `timestamp` when its
  call arrives, and Chromium flings a touch scroll at the speed it reads from
  these stamps. On a loaded machine several moves arrive at once and the list
  flings far further. A test that scrolls by touch and then touches something
  in the scrolled list stamps its events one 60 Hz frame apart and stamps the
  lift 100 ms after the last move. Chromium treats a finger that rests 80 ms
  or longer before it lifts as stopped, so the list stops without a fling.
  It moves about as far as the finger did, give or take a few pixels, so
  assert a bound rather than an exact scroll position.
- `Input.dispatchTouchEvent` returns once the browser has passed the touch on,
  not once the page has handled it. With the page's main thread busy, the call
  returns while the page still has to dispatch the touch and its pointer
  events. Before a test reads what a touch changed, it waits for the page's own
  record of that touch: a one-shot capture listener for the last event, such
  as `touchend` or `touchcancel`, installed before the touch is sent, then
  `page.waitForFunction` for that record. `swipe()` in
  `signature-input.browser.test.ts` does this.
- WebKit matches `forced-colors: active` under emulation but has no forced
  colours mode that repaints author colours.
- WebKit does not support `reading-flow` yet, so focus and VoiceOver keep the
  source order where a grid or flex layout shows elements in another order.
  Put elements in the source in the order they are shown, in every layout,
  so that a focus order test expects the same order in both engines.
- WebKit stores a `document.cookie` write in its network process
  asynchronously, so `context.cookies()` right after a key or click can still
  return the previous value ([#1496](https://github.com/k2b-dev/cloud/issues/1496)).
  Read cookies that page scripts write with `storedCookie(page, name)` from
  `packages/ui/test/browser.ts`. It waits until the browser store agrees with
  the document and returns the full cookie with its attributes. The
  `cookie-store` check enforces this.
- Chromium keeps a running animation at one point for the whole task; WebKit
  moves it on between two reads in the same `evaluate()`. Two boxes read while
  a bottom sheet slides in therefore sit at different heights, as if they
  overlapped. A locator `waitFor` returns as soon as the sheet is visible, in
  its first frame, so a test that compares boxes of something that just
  appeared awaits `settled(page)` first
  ([#3441](https://github.com/k2b-dev/cloud/issues/3441)).
- Playwright's WebKit draws overlay scrollbars that reserve no gutter.
- Playwright's WebKit ignores the charset of a routed response. A page that a
  test serves names it with `<meta charset="utf-8">`, as every Cloud page
  does.
- Chromium's phone emulation widens `window.innerWidth` to content that is
  wider than the screen. Measure sideways overflow against
  `document.documentElement.clientWidth`.
- Playwright can read and type into a page before its first frame, and WebKit
  can hold that frame back while a page loads or the machine is busy. A dialog
  places its initial focus in the next frame after it opens; until then, keys
  go to the element the browser focused first, which is the content's
  `autofocus` element or else its first focusable element. A test that types
  into a dialog right after it opens first waits for the dialog's content and
  then for one frame:
  `await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))`.
  Waiting for the content alone is not a frame: a test that read focus after
  it failed in WebKit CI (#1456). Where keys must reach the target at once,
  the target carries `autofocus` or, as in the `Lightbox`, the component
  focuses it while it opens, and the test reads focus in the same
  `page.evaluate` that opens the dialog, before any frame can pass.
- `PdfViewer` draws with pdf.js in both engines, so a browser test that needs
  pages gives it a real PDF, such as `pdfFixture()` from
  `packages/ui/test/pdf-fixture.ts`. A few bytes that only start with
  `%PDF` end in the viewer's "This PDF cannot be shown here" state, which
  suits a test of the area's states. Behavior tests in happy-dom mock
  `pdf-document` instead, because pdf.js needs a real browser.
- Fonts differ between machines and engines. A test that expects text to wrap
  or fit uses text that is clearly too long or clearly short enough.
- Core's `fonts.css` serves every face with `font-display: optional`: a face
  that misses the first frame never replaces the fallback on that page. A
  fixture that builds it (`buildFontAssets`) uses `plexPreloads(fonts)` from
  `packages/ui/test/plex-preloads.ts`, with `fonts` the address it serves the
  font files at. It puts `links` in its head before the stylesheet, as Cloud's
  page head does, answers its routes with `fulfill`, which holds `fonts.css`
  until the preloaded faces are served, and brings the page with `show`, by
  navigation. A fixture with its own server awaits `ready` before it answers
  `fonts.css` and reports each served face to `served`. After `setContent`,
  some runs set the page in the fallback font. Without the preloads, a late
  face stays out of the server's page, but WebKit draws text laid out later
  with it, such as an island's first render. A test of a slow first visit
  puts Cloud's own font head in its page (`FONT_PRELOAD_LINKS` and
  `FONT_FALLBACK_HEAD` from `scripts/fixtures/cloud-font-head.ts`) and delays
  the font files in its server: a route held in Playwright stays a failed face
  in WebKit, so it never shows what a late download does. The `core-font-preloads` rule
  reports a test or fixture that builds `fonts.css` without `plexPreloads`;
  its baseline lists the older ones and only shrinks.
- Playwright's WebKit on Linux can stop a video for good when `play()` arrives
  during a seek or right as it ends. The video reports `playing`, often then
  `waiting` and `stalled`, and its time no longer advances, although the whole
  video is buffered. A loaded machine makes it more likely. A media fragment
  such as `#t=0.001` starts a seek too: WebKit starts it once the first frame
  has loaded, Chromium already with the metadata. `VideoPlayer` starts a
  posterless address without a fragment of its own at `#t=0.001`, and a renewed
  address at the point where it continues. A test that plays or seeks a video
  waits until it shows a frame and no seek is under way,
  `!video.seeking && video.readyState >= 2`, and then calls `play()` itself.
  Played that way, the video did not stall in several hundred runs on a loaded
  machine; `play()` from the page's own handlers as the seek ended, or one
  frame later, stalled in 7 of 520. Because `playing` also comes before a
  stall, a test that checks playback waits for `ended`. A test also lets each
  seek end before it starts the next one: seeks that overlap can end at the
  first one's point instead of the last one's. After a renewal, `VideoPlayer`
  plays on by itself once the metadata has loaded, in WebKit during its seek;
  moving that `play()` to the end of the seek did not measurably make it stall
  less often. Renewed playback can therefore stall in Linux WebKit, so its test
  waits for `ended` in Chromium and only for `playing` in WebKit.

### Test an application's page swaps

Before an application turns on `pageSwap`, it runs the shared contract in
`scripts/fixtures/page-swap-app.ts` against its real SSR pages
([Swap stability](/en/docs/frontend/url-state-and-navigation#swap-stability)).
The test file calls `installSsrTransform()` before it imports the page modules,
starts the harness with `startPageSwapApp()` in `beforeAll`, and registers
`pageSwapContract()` with two linked pages, a `ready` check, and optionally a
page with URL state, a tour through the heaviest pages, and extra regions to
compare. `packages/tools/src/frontend/page-swap.browser.test.ts` is the
example. The contract checks:

- links, Back, and Forward without a document load;
- the server render of a direct visit;
- one document load with a reported fallback for a failing page;
- a link to another application as a document load;
- the same layout after a swap as after a reload, at 390 and 1440 pixels;
- focus on a visible heading and the sidebar's current item in view;
- 50 swaps, and three rounds through the tour, without growing listeners,
  intervals, sockets, workers, or object URLs.

The footprint runs keep below WebKit's history budget of 100 writes per 10
seconds. They click links without Playwright's actionability wait, which
lasts several animation frames, and headless WebKit renders only about 30
frames a second. The links test keeps the full click checks.

## Replace modules in tests

`mock.module` replaces a module for the whole Bun process. Without
`--isolate`, `bun test` runs all files of a suite in one process in
file-system order, so a module mock leaks into every file loaded after it and
the result depends on the machine. A test or an imported helper that calls
`mock.module`, including inside a hook or function, therefore needs a package
`test` script with `--isolate`, or it runs the mocked part in a child process, as
`packages/notebooks/src/ws-lifecycle.test.ts` does. Prefer the child process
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

## Run integration tests

Disposable PostgreSQL containers in CI, nightly, release smoke checks, and the local
`compose.sync-test.yml` and `compose.scale-test.yml` fixtures keep their data on
a tmpfs capped at 4 GiB, with `fsync`, `synchronous_commit`, and
`full_page_writes` disabled. Their data is lost when the container stops; they
do not exercise crash durability. These settings reduce storage work during
tests but do not establish the cause of sporadic slow statements. CI
samples the whole cluster's tmpfs usage every 30 seconds during integration tests,
including WAL, to check capacity. Keep these settings confined to disposable
containers: a test database name does not make a shared development server
safe to reconfigure.

Integration tests gate themselves on `CLOUD_TEST_*` variables through
`scripts/fixtures/test-infra.ts`, which is loaded as a `bun test` preload:

| Variable | Example |
| --- | --- |
| `CLOUD_TEST_DATABASE_URL` | `postgres://postgres:postgres@127.0.0.1:5432/cloud_{checkout}_test` |
| `CLOUD_TEST_NATS_SERVERS` | `nats://127.0.0.1:4222` |
| `CLOUD_TEST_NATS_CREDS_FILE` | `/path/to/cloud/.local/nats/test.creds` (absolute path) |
| `CLOUD_TEST_VALKEY_URL` | `redis://127.0.0.1:6380` (no database index) |
| `CLOUD_TEST_FILEGATE_URL` | `http://127.0.0.1:4000` |
| `CLOUD_TEST_GOTENBERG_URL` | `http://127.0.0.1:3001` |
| `CLOUD_TEST_JMAP_URL` | `http://admin:cloud_jmap_test@127.0.0.1:8080` (dedicated test server) |
| `CLOUD_TEST_CLICKHOUSE_URL` | `http://cloud_ci:cloud_ci@127.0.0.1:8123` (test admin URL) |
| `CLOUD_TEST_RSQL_URL` | `http://127.0.0.1:8081` |
| `CLOUD_TEST_S3_ENDPOINT` | `http://127.0.0.1:3900` |
| `CLOUD_TEST_S3_BUCKET` | `cloud-test` (must end in `-test`) |
| `CLOUD_TEST_S3_ACCESS_KEY_ID` | Test-only S3 access key |
| `CLOUD_TEST_S3_SECRET_ACCESS_KEY` | Test-only S3 secret key |
| `CLOUD_TEST_S3_REGION` | `garage` |

The object-store suite uses a disposable Garage 2.3 instance. Start only that
fixture with `docker compose -f compose.test-s3.yml up -d --wait`; its Compose
file declares the test-only key, secret, bucket, and loopback port. Export those
values as the five `CLOUD_TEST_S3_*` entries above, then run
`bun run test --integration --filter object-store`. Stop it with
`docker compose -f compose.test-s3.yml down --volumes`. CI and nightly do this
automatically. Missing S3 configuration skips the suite; an endpoint with
missing credentials, region, a bucket without the `-test` suffix, or unusable
storage fails. The suite also needs the database and Valkey test targets. It
writes these connection values directly to the encrypted Core settings and
restores them afterward; production S3 environment variables do not exist.

The ports are the development stack's defaults. If you moved them with
`CLOUD_DEV_POSTGRES_PORT`, `CLOUD_DEV_TEST_VALKEY_PORT`, `CLOUD_DEV_NATS_PORT`, or `CLOUD_DEV_CLICKHOUSE_PORT`
([Change host ports](/en/docs/operations/monorepo-development#change-host-ports)),
use the same ports here.

A suite runs when its variables are present and fails loudly when the target
is unreachable. When a variable is absent, the suite is skipped and the
matching runtime variables (`NATS_SERVERS`, `GOTENBERG_URL`, and so on) are
removed, because unset is the off switch for those clients. `DATABASE_URL` and
`REDIS_URL` instead point at a closed loopback port
(`postgres://127.0.0.1:1/unset`, `redis://127.0.0.1:1`): Bun's default `sql`
and `redis` handles would otherwise dial `localhost`, so an ungated test that
reaches for them fails with a connection error instead of touching the stack
configured in `.env`.

`CLOUD_TEST_JMAP_URL` includes URL-encoded Basic Auth credentials in the form
`http://admin:<password>@127.0.0.1:<port>`. It has no runtime alias. The gate
checks `/jmap/session` within three seconds; an unset target skips JMAP suites,
and a configured but unusable target fails. Use a dedicated test server: the
fixture imports and deletes mail.

Start the same Stalwart 1.0.0 server locally with:

```bash
docker run --detach --name cloud-test-stalwart --publish 127.0.0.1:8080:8080 \
  --env STALWART_RECOVERY_ADMIN=admin:cloud_jmap_test \
  stalwartlabs/stalwart:v1.0.0@sha256:baafeacd6cbde77acdd94af49972d41c6709e54a376df48e18a9fe3f445eb3d5
```

Without a configuration file, Stalwart starts in setup mode. The recovery admin
can read and write mail immediately, and data lives in memory. Sending mail
needs a configured domain and account and is not covered here. Only HTTP on
port 8080 listens. Startup can take 60 seconds while the web admin download
times out; wait until `curl --silent --output /dev/null --write-out '%{http_code}'
http://127.0.0.1:8080/jmap/session` returns `200`, then run:

```bash
CLOUD_TEST_JMAP_URL=http://admin:cloud_jmap_test@127.0.0.1:8080 \
  bun run test --integration --filter stalwart
```

The fixture checks the authenticated session and Inbox, uploads and imports a
fictional message, finds it through `Email/changes`, then deletes it.
The Mail suite `jmap-stalwart-emails.integration.test.ts` checks production
email reading and mapping against the CI Stalwart server. Stop the server and
remove its anonymous volumes with
`docker rm --force --volumes cloud-test-stalwart`.

`CLOUD_TEST_CLICKHOUSE_URL` is an **admin URL**, including URL-encoded userinfo,
for example `http://cloud_ci:cloud_ci@127.0.0.1:8123` for the throwaway CI service.
It has no runtime alias: Pulse gets its store connection from app settings.
The gate checks `/ping` within three seconds. An unset target skips ClickHouse
suites; a configured but unusable target fails loudly. Diagnostics redact URL
passwords for every infrastructure kind.

ClickHouse tests use one `pulsetest_<8 hex>_` prefix per process. Generated
setup SQL grants the service user only that database wildcard. When loaded with
a configured target, `scripts/fixtures/test-clickhouse.ts` registers its own
`afterAll` hook to remove exactly that prefix's databases, users, settings
profiles, roles, quotas and row policies. Cleanup validates the prefix
before dropping anything and leaves objects outside it alone. Use a dedicated
test instance: checks deliberately probe instance-wide admin privileges and
create temporary users. CI and nightly provide ClickHouse 26.9.19.9 for these
suites. See [development setup](/en/docs/operations/monorepo-development#connect-pulse-to-development-clickhouse)
for local credentials. Installation tests in `pulse/src/migrate.integration.test.ts`
keep their own disposable Postgres database and run in the integration runner's
one-file process, as the previous schema test did.

Run integration tests through `bun run test`: the infrastructure preload selects
the explicit targets and initializes the platform's native SQL and Redis clients.
For a direct single-file run, use `BUN_OPTIONS=--no-env-file` and the same
`CLOUD_TEST_*` targets. `tests/integration/test-infra-redis-binding.integration.test.ts`
proves that the platform Redis client reaches the explicit Valkey target.

`bun run test` keeps the checkout's `.env` away from tests. The file
configures the development stack, for example `APP_URL` for a stack served
under another address, and its values would replace the defaults the tests
expect: the OAuth issuer would become the stack's public address. The runner
therefore starts itself with `--no-env-file` and hands the flag to every test
process through `BUN_OPTIONS`, which a Bun process started by a test inherits
with the rest of the environment. Tests see the same configuration as in CI
and in worktrees, which have no `.env`; variables you export in the shell
still reach them.

Package scripts receive the fixture preload through the same `BUN_OPTIONS`,
so a Bun process that such a test starts maps the `CLOUD_TEST_*` targets
again. Give that process another database through `CLOUD_TEST_DATABASE_URL`,
not only `DATABASE_URL`. A `DATABASE_URL` that names the test database with
its own `application_name` stays unchanged, so a test can find the sessions
of the process it started. To run a production script with exactly the
variables an operator would set, pass that environment without
`...process.env` and start the script with `--no-env-file`.

A direct `bun test` loads the dotenv files of its working directory. With a
`CLOUD_TEST_*` variable set, the fixture refuses such a process when a file
like `.env` exists there. Start a direct run from that directory with
`BUN_OPTIONS=--no-env-file bun test …`: unlike `bun --no-env-file test`, the
variable also reaches the Bun processes that tests and package scripts start.

Use `{checkout}` in the database name to give each worktree its own test
database. It expands to the checkout directory's name in lowercase, with
non-alphanumeric characters replaced by underscores, repeated underscores
collapsed, and leading and trailing underscores removed. The slug is shortened
so the full PostgreSQL database name fits within 63 bytes. For example,
`cloud_{checkout}_test` becomes `cloud_fix_cache_test` in a checkout named
`fix-cache`. A URL without the token keeps its existing database name.

The expanded database name must end in `_test`. Integration tests create and
delete rows; the fixture refuses any other name. Never point them at the
development database. `bun run test --integration` connects to the `postgres`
maintenance database on the same server and creates the target database if
missing, before probing it and running migrations. The configured PostgreSQL
role needs permission to create databases for templates and private fixtures,
even when the shared target already exists.

Use the token when running tests from several worktrees: migrations are
forward-only, so sharing a database lets one branch's schema changes leak into
another branch's tests. Every suite in a checkout shares its target database,
and it keeps what earlier runs left behind. A test that asserts on a
database-wide listing with a limit, such as
the oldest candidates of a background job, runs in a private database from
`useMigratedDatabase()` in `scripts/fixtures/test-infra`. Call `drop()` in
`afterAll` or `finally`.

Bun runs a top-level `afterAll` or `beforeAll` hook even when every test in
the file is skipped. Without `CLOUD_TEST_*` the platform `sql` is not started,
so a top-level hook that closes or queries it fails with "sql used before
platform start", and the run shows a failure that names no test. Guard such
a hook on the gated database (`if (!database) return;`) or put it inside a
gated suite. The `test-hook-sql` check rejects a top-level hook that uses the
platform `sql` before a guard.

Suites whose fixtures leave outbox work after cleanup use a private migrated database.
Deleting fixture records can enqueue more rows through triggers, even after
the suite has cleaned its application outbox. Those rows otherwise remain for
later suites and delay their dispatchers. Select the private database before
importing `authorization-preload` or a fixture that imports it, then register
`drop()` in `afterAll` immediately. When checking isolation, count shared outbox
rows after all cleanup hooks have finished.

The bootstrap also prepares an immutable PostgreSQL template with Core and
**every application's migrations**, using the same migration entry point as
the shared target. `createMigratedDatabase()` clones it without binding Bun's
default SQL client; `useMigratedDatabase()` also binds that client before its
first query. Mail's integration preload uses the clone before loading its
runtime. Ordinary file setup must not replay Core setup after cloning.
`createDisposableDatabase()` and `useFreshDatabase()` still create empty
databases for schema migration tests and suites that build stand-in tables.

Bun cannot stop the body of a test that timed out: its statements keep
running, or its transaction keeps holding locks, and every later hook would
wait on them. In a private database that the process owns, nothing else runs,
so after each test the fixture ends that leftover work: a statement still
running for more than 250 ms is cancelled, and a transaction left open is
ended. Termination waits for the backend to exit and release its locks, within
the fixture's own five-second deadline shared across all ended transactions.
The eight-transaction regression measured about 1.2 seconds on the test VM.
The cleanup hook allows ten seconds, so the fixture can report its own timeout
before Bun's hook watchdog expires. If a backend does not exit, cleanup fails
rather than reporting it ended. Termination and its failure recheck match both
the PID and the owned database; a stale PID belonging to another database is ignored.
Ordinary cleanup with no leftover work adds no wait. It logs each with its
statement and blocking processes, so the report also names what held the
timed-out test. `useFreshDatabase()` and
`useMigratedDatabase()` mark their database as owned; a preload that binds
its own private database calls `ownTestDatabase(name)`, as Filesv2's does.
The shared test database is never touched this way, because other processes
may use it at the same time.

With a database target configured, the preload observes test and per-test hook
callbacks before they are registered, including parameterized tests. If the
guard cancels or terminates work after a callback timed out, its late database
rejection is reported as a guard warning instead of an unhandled error between
tests. The original timeout still fails. SQL errors and cancellation during a
running callback still fail normally. Private-database suites run serially;
concurrent tests must not share a database that the guard owns.
`tests/integration/test-infra-cancellation.integration.test.ts` checks active
statements, timed-out hooks, idle transactions, and recovery of the next test.

Templates are keyed by a content hash of workspace runtime sources and assets,
the lockfile, workspace definition, and migration fixture code. Runtime inputs
are hashed conservatively because migrations import shared helpers and assets;
ordinary `*.test.*`, `*.spec.*`, and `*.test-fixture.*` edits do not invalidate
them. Other runtime-adjacent fixtures are included conservatively. A PostgreSQL
session advisory lock serializes builders across processes and shards. A template is published only
after migrations finish and its connections close, and then refuses direct
connections. An interrupted build is replaced by the next builder. Existing
clones keep their schema when sources change. The runner holds a shared advisory
lease until all its files finish, and each file holds its own lease. The last
user drops the template; the next run also removes marked templates and builds
whose processes died without releasing them. Cleanup takes exclusive advisory
locks and skips active runs and builders. Templates are never cloned from the
configured target's test data.

Run through `bun run test --integration` to keep a cold template build outside
the file's 30 s hook budget. The runner hashes sources once and forwards that
identity to its children; file hooks only acquire a lease and clone the database.
A direct file run without that runner may need to build the template first.
No timeout extension is needed. The fixture regression in
`tests/integration/test-database-template.integration.test.ts` checks that a
migrated private database is ready within three seconds, builders serialize,
and a migration source edit produces a new template.

Each integration file must declare the settings its requests and assertions
need. For example, call `useTestSettings({ "app.url": "http://localhost:3000" })`
from `@k2b/cloud/services/settings/settings.test-fixture` inside the gated
suite. It restores stored values and removes previously absent rows after the
suite, invalidating the Valkey and identity configuration caches. A suite that
chooses values during setup, such as a temporary server's URL, calls
`preserveTestSettings(keys)` before registering its setup hooks. Include every
shared setting the suite changes; a fresh process does not reset the database
or Valkey between files.

The same rule holds for NATS. The development broker keeps the application
streams in the `DEV` account, which accepts connections without credentials,
and bounds tests in the `TEST` account
([Configure local NATS accounts](/en/docs/operations/monorepo-development#configure-local-nats-accounts)).
`CLOUD_TEST_NATS_CREDS_FILE` names the `.creds` file of the test identity,
`.local/nats/test.creds` in the checkout that runs the stack, also when the
tests run from a worktree. It becomes the runtime `NATS_CREDS_FILE`; tests
never use one from the environment or `.env`.
Tests that open their own connection use `connectTestNats()` from
`scripts/fixtures/test-infra`; `bun run check` fails when test code connects
without credentials. Both `connectTestNats()` and the fixture's NATS check
refuse a connection that lands in `DEV`. A broker without accounts, like the
one in CI, needs no credentials file.

Valkey separates tests from the stack by instance. Cache keys such as
`settings:<key>` carry no namespace, so a shared Valkey would hand the running
stack's cached settings to the tests and the tests' values to the stack. The development
stack therefore runs a second Valkey only for tests on port `6380`; the one on
`6379` belongs to the applications. A database index is no way out, because
the fixture refuses one. In CI, the gate's Valkey serves only the tests, so it
stays on `6379`. Within the test Valkey, `scripts/fixtures/test-valkey.ts` leases
each test process a numbered database of its own for as long as it lives and
empties it only right after the lease; when all are leased, the process shares
database 0 without emptying it. The platform's clients and `requireInfraUrl("valkey")` use it, and a
process a test starts inherits it, so test files never share cache keys (#4629).

```bash
CLOUD_TEST_DATABASE_URL='postgres://postgres:postgres@127.0.0.1:5432/cloud_{checkout}_test' \
CLOUD_TEST_NATS_SERVERS=nats://127.0.0.1:4222 \
CLOUD_TEST_NATS_CREDS_FILE=/path/to/cloud/.local/nats/test.creds \
CLOUD_TEST_VALKEY_URL=redis://127.0.0.1:6380 \
bun run test --integration
```

`--integration` first prepares the test database by running Core setup and every application migration (idempotent, a few seconds), then runs only the integration files, one fresh global per file. `--shard <n>/<total>` splits
the suites across parallel jobs, balanced by measured suite time, which is how
the gate runs them. `--max-minutes <m>` fails a run that takes longer than m
minutes. `--exclude <name>` leaves out suites whose name or path matches, and
`--filter <name>` keeps only those. Repeat `--filter` to run suites matching
any of the given names or workspace paths, each suite once:

```bash
bun run test --filter packages/core --filter packages/cloud
```

`--exclude` removes matches from that union before sharding. Run
`bun run test --help` for all runner options.

Suites that exercise sessions, tokens, or access against a real Core identity
authority additionally import `scripts/fixtures/authorization-preload` right
after the gate; it starts the authority only when database and NATS targets are
configured. Bun runs file-level `afterAll` hooks in the order they were
registered, so the preload's teardown, which stops the authority and the process
Sync, runs before the file's own file-level `afterAll`. Put teardown that still
needs either, such as stopping a live outbox, in an `afterAll` inside the
suite's `describe`; Bun runs it when the suite ends.

A new integration test needs no configuration of its own: import the appropriate
suite gate from `scripts/fixtures/test-infra.ts`, use the resolved runtime
variables, and conventionally name the file `*.integration.test.ts`. The shared
gate import makes the file discoverable; the filename alone does not.

bun:test does not stop a timed-out test body. An integration test ends the
work it starts: teardown cancels and awaits every sync, job, or loop the test
started before it restores shared stand-ins. A stand-in shared by several
tests routes calls to the test that owns them and rejects calls from an ended
test; see `packages/mail/src/service/remote-changes-fixture.ts`.

Keep a test that needs one of these targets out of the Playwright suites
(`*.browser.test.ts`): the nightly browser job sets no `CLOUD_TEST_*`
variables, so the test would only ever be skipped there.

When a package has a `test:integration` script, `bun run test --integration`
runs that script instead of the package's integration files, so the script
must run every one of them through discovery rather than a hand-written file
list. The `integration-discovery` check rejects package scripts that name
individual `*.integration.test.*` files and substring filters such as
`health.integration` or `health.integration.test`. Packages that need no
special setup, including Gateway Ops, use the root runner directly with
`bun run test --integration --filter packages/gateway-ops`.

A package whose script also accepts one of its files can add a
`test:integration:list` script that prints the files without starting
infrastructure. The root runner then runs each listed file as a suite of its
own, `bun run test:integration <file>`, so CI shards balance the package by
measured file times instead of carrying it as one block.

Mail's entry point reuses the root runner's infrastructure-gate discovery,
including gated files without an `.integration` suffix. It also retains the
explicitly opted-in large-mailbox performance and IMAP connector suites. All
selected files run with `--isolate`, so the Mail preload gives each file its own
database clone and Sync runtime;
unit and browser files run through the normal test jobs instead. Inspect the
selection without starting infrastructure with
`bun run --cwd packages/mail test:integration:list`; run one file with
`bun run --cwd packages/mail test:integration src/service/sent-projection.integration.test.ts`.
The root runner runs Mail this way, one file per suite.

Mail's `jmap-stalwart.integration.test.ts` runs in the gate against the CI
Stalwart server to verify Session handling and folder discovery.
The opt-in suite remains available for other real JMAP servers.

Mail also has a read-only JMAP conformance suite at
`packages/mail/src/service/connectors/jmap-conformance.integration.test.ts`.
It is skipped unless `MAIL_JMAP_CONFORMANCE_CONFIG` points to a private JSON
file with `origin` (a public HTTPS origin), `username` and `password`.
It verifies the primary Mail account and reads all folders, including their
roles and rights. It does not create, change or send messages. Keep the file
outside Git and restrict its permissions. Run the suite explicitly against a
test account; normal tests use an in-process server and no real credentials.

```bash
MAIL_JMAP_CONFORMANCE_CONFIG=/path/to/private-jmap-config.json \
  bun run --cwd packages/mail test:integration src/service/connectors/jmap-conformance.integration.test.ts
```


### Sync namespaces on the test broker

Integration tests share one NATS JetStream account, locally the `TEST`
account of the development broker, and @k2b/sync keeps them apart only by
namespace. JetStream reserves the full size of every stream against the
account, 1 GiB per topic, job, and dead-letter stream by default, so each
namespace a test leaves behind blocks 1.5 to 2 GiB of the account's limit. The
fixture therefore cleans up after every test process:

- Each test process gets its own namespace, `test-<8 hex digits>`, as
  `SYNC_NAMESPACE`. It replaces any value from the environment or `.env`.
- A test that creates its own Sync instance takes its namespace from
  `testSyncNamespace("<label>")`, exported by `scripts/fixtures/test-infra`.
  The name is derived from the process namespace, so the test needs no
  cleanup code of its own. `bun run check` fails when test code passes
  `createSync` any other namespace.
- When the process's tests are done, passed or failed, the fixture deletes
  the streams of the process namespace and of every namespace derived from it.
- A killed or timed-out process never reaches that cleanup. `bun run test`
  therefore first deletes every test namespace whose streams were all created
  more than an hour ago, longer than any test process runs.

The cleanup waits for all test files of a process only when Bun loads the
fixture as a preload: under `bun run test`, and under a direct `bun test`
started from the repository root or from a package whose `bunfig.toml`
preloads the fixture, like Grids. A direct `bun test` from another package
directory loads the fixture inside its first test file. The cleanup then runs
before that file's own `afterAll` hooks and misses every later file, so what
those files leave waits for the sweep of a later `bun run test`.

The cleanup selects streams only by their `sync.namespace` metadata and never
touches a namespace that does not start with `test-`, such as `dev`. Do not
give an installation that uses the test broker a `test-` namespace.

A preload that keeps a Sync instance running until its own `afterAll`, like
Mail's, uses a separate `test-` namespace and deletes it after draining: the
fixture's cleanup runs first, while that instance is still live.

### Caller addresses and rate limits

Per-IP rate limits count in the shared test Valkey, across every test file,
test process, and concurrent run. A fixed address or a small pool lets
unrelated tests spend each other's budget, so a route that allows one request
per minute answers 429 at random. `rateLimit()` counts a request by user only
when it carries a Cloud session. Every other request, whether anonymous or
authenticated with an API key, an OAuth access token, or a test's stand-in
bearer token, counts by address. Without `x-forwarded-for`, that is the address
`unknown`, which every such request shares.

Give each caller its own address, for example from `uniqueCallerAddress()` in
`scripts/fixtures/caller-address`, a fresh address in the IPv6 documentation
range `2001:db8::/32`. Reuse one address only when the test exercises the
limit itself.

### Fixture short IDs

Raw fixture inserts bypass the service's collision retry. Take short IDs from
`testShortId()` in `scripts/fixtures/test-short-id`, passing the column's
length when it differs from the default six characters. Its counter is
deterministic per process; the `o` mark never appears in `readableId()` output,
so fixture IDs stay apart from service-generated IDs.

Never cut a random UUID or `Math.random()` to short-ID length: the small space
repeats and fails a unique index at random. Truncated SQL hashes such as
`substr(md5(seed || row_id), 1, 6)` have the same collision risk, even with
distinct inputs. The `test-short-ids` rule flags both forms, including SQL
hash inputs split across template interpolations.

### Statement budgets for hot paths

A path that runs per message, keystroke, delivery, or ordinary request gets
a test that pins its number of SQL statements (DATA-13). `meterSql()` from
`scripts/fixtures/sql-meter` puts a loopback proxy in front of the test
database and rebinds the platform's `sql` handle through it. `during(run)`
returns the statements the process ran while `run` was pending, as SQL text
without parameters:

```ts
const meter = await meterSql();
try {
  const statements = await meter.during(() => editTenTimes());
  expect({ perEdit: statements.length / 10, statements }).toEqual({ perEdit: 0, statements: expect.any(Array) });
} finally {
  await meter.close();
}
```

A test file can open and close any number of meters, also overlapping ones.
The proxy stays for the whole process, and the last `close()` binds the
handle to the database directly again. A pool that a module creates while a
meter is open keeps the proxy and still works after `close()`.

The meter drains earlier asynchronous logger writes before opening a window
or rebinding the pool. Logger writes started by the measured operation drain
before the window closes and count toward its SQL cost. It does not filter
logging statements or pause other background work.

Warm the caches with one event before the measured window. Keep the window to
the events under test, because timers that fire inside it count too. Settings
and other cache-aside reads live in the Valkey that every integration file of a
run shares, so another file's write can empty the cache inside your window:
count such cache fills separately (or leave them out of the pin) and prove in
their own test that a cold cache adds only those reads. Pin the
number you measured, and name the issue when it is above the target. A fix
lowers the number in the same pull request. Current budgets:
`packages/cloud/src/server/middleware/request-budget.integration.test.ts`
(2 per signed-in request) and
`packages/notebooks/src/ws-edit-budget.integration.test.ts` (8 per edit, target 0).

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

Draft pull requests run only `changes`, the shared UI build in `setup`,
`check` (`bun run check` and PR metadata checks), and `gate`. They skip all
test shards and path-filtered jobs, including browser tests, integration,
Grids certification, documentation builds, production bundles, images, and
the image mirror. The `check` job reports the light checks. The required
`gate` deliberately fails with "Draft: light checks only - the full gate
runs after ready for review", even when all light checks pass. Run focused
tests locally while the PR is a draft.

Marking a PR ready for review (`ready_for_review`) starts the full gate,
even without a new commit. Wait for the **new full gate run** to pass before
merging or enabling auto-merge: its `gate` job appears only after its
dependencies finish, and the previous draft gate remains red until then.
Opening, reopening, or pushing to a non-draft PR
also runs the full gate. Every `merge_group` and manual workflow run uses
the full gate, regardless of draft state. New PR runs cancel older runs of
the same PR; merge queue runs each have a unique concurrency group and are
never cancelled by this concurrency policy.
This reduces draft runner demand but does not give merge queue jobs a
scheduler priority over other jobs already queued.

A failed merge queue run cancels itself when `check` or `docs` fails. These
jobs fail early, while the test shards still run or wait for runners. The
jobs `stop-after-check` and `stop-after-docs` then cancel the rest of the
run, and the `gate` reports the failure and the cancelled jobs. They are the
only jobs whose token may write actions; they check out nothing and run one
command. Pull requests keep running every job, because their run shows every
failure. A job that runs into its `timeout-minutes` ends as cancelled and
does not start a stop job. The `ci-gate` check enforces these rules.

The full `gate` runs `bun run check`, `bun run test`, and the
integration suites against PostgreSQL 17, NATS JetStream, Valkey,
Gotenberg, and Stalwart 1.0.0 for JMAP. Path-filtered jobs, such as the Grids
certification, the WebKit browser tests, the documentation checks, and the image
boot smoke, run when
their inputs changed. The gate runs on the pull request and again in the merge
queue, and its result is authoritative.

The path-filtered `mail-bm25` job runs Mail's migration and startup-index
integration suites again on PostgreSQL 17 with checksum-pinned `pg_textsearch`
1.5.1 preloaded. It covers BM25 builds, concurrent-build exclusion, interrupted
index repair, and the shared Mail startup lease. It runs for Mail and shared
input changes, including its Dockerfile. The ordinary integration shards keep
covering native search without the optional extension. Development Compose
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

On a pull request, the unit (including Chromium), WebKit, and integration
shards test only the affected workspaces: the changed ones, every workspace
that depends on them transitively through its `package.json` dependencies,
and every workspace whose source names a path in them. A workspace whose tests
walk every workspace (through `packageIds()`,
`appIds()`, `workspacePackages()` or a `packages/*` glob), such as Cloud's
capability catalog test, runs with every application selection. Changes are compared
against the merge base of the PR head and base, so changes that landed on the
base branch alone do not select tests. A moved file counts at its old and
its new path. WebKit also runs when the selection holds a workspace with
browser tests. The workspace root unit suites under `tests/` and `scripts/`
always run; application selections also include the root browser and
integration suites.
The full set runs when a change touches a shared workspace (`packages/cloud`,
`packages/core`, `packages/editor`, `packages/gateway`, `packages/ssr`,
`packages/stdlib`, `packages/ui`) or a shared input outside a workspace:
root configuration, `bun.lock`, `styles.css`, `scripts/` (including rules),
`.github/`, patches, or shared test fixtures. Selection or test discovery
errors also run the full set. Documentation can be an input to application
tests: changes under `docs-site/docs/` select the documentation workspace and
the packages whose tests read it. Skill files and Markdown outside a workspace
select the full set. The existing documentation path filter still applies.
The `check` job always runs every rule over the whole repository. The merge
queue, `workflow_dispatch`, and nightly keep their full test sets.
`scripts/affected-workspaces.ts` prints the selection and shard counts:

```bash
git diff --name-only --no-renames origin/main...HEAD | bun scripts/affected-workspaces.ts --event pull_request
bun run test --workspaces "packages/mail packages/chat"
```

`gate` runs with `always()` and rejects draft PR events before aggregation,
so a light result for the same head SHA cannot authorize a PR after it becomes
ready. Ready runs aggregate every job and require `mirror` and `unit` to
succeed. Integration may skip only on a pull request whose selection contains
no integration tests; merge groups and manual runs always require it. WebKit
may skip when its selection contains no browser tests. Existing path filters
still control the other optional jobs; failed or cancelled jobs fail the gate.
The `ci-gate` rule and its tests check the job list, exact draft and path conditions,
the red draft gate, skip allowances, event triggers, and concurrency policy.

The full test set uses at least fifteen unit shards and thirty WebKit shards,
and seven integration shards. Unit and WebKit counts follow the total measured
weight, reserving 15% of aggregate capacity for growth. The actual plan must
still fit the existing 15-minute unit or 11-minute WebKit target on every shard.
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
Runner tests verify that UI, Spaces and Notebooks parts cover every test file exactly once,
including behavior tests and files inside bracketed route directories.
A shard names each suite that ran more than 1.2 times its weight, so the table
is refreshed before the shard reaches its budget. Each suite runs in a session of
its own. A process that is still running in that session after the suite
exited is stopped, and the shard names the suite and the process in a
"Test suite left processes running" warning. Such a process holds the job's
output open, and GitHub then waits for it until the job timeout (#4748). Integration keeps the Grids
exclusion; Grids certification runs in its own path-filtered job. Every
integration shard gets fresh service containers, and `gate` requires the whole
matrix to succeed. Stalwart starts on every integration shard because suite
assignment changes with the weights and file set. Its startup overlaps
installation; immediately before the tests, CI waits up to 90 seconds for
`/jmap/session` to return `200` (the measured 60-second startup plus 30 seconds
of reserve). Nightly uses the same server and readiness check in each Postgres
matrix entry.

The path-filtered `stdlib` job runs when `packages/stdlib` changed. It checks
the finance generators of `@k2b/stdlib` against independent validators: the
EN16931 Schematron with Saxon on the runner's Java, a Python cross-check,
DATEV's pinned schemas, and original CII invoices. The scripts download their
pinned inputs and verify their SHA-256. The unit tests of `@k2b/stdlib` run in
the `unit` shards; its DATEV schema tests also fetch the pinned DATEV archives.

The path-filtered `ui` job builds and typechecks `@k2b/ui` and its standalone
fixture. UI tests run in the existing unfiltered `unit` shards, including the
package's test parts, behavior suite, standalone fixture render test, and
packed-consumer check. The `ui` job does not repeat them. `gate` requires both
`unit` and, when `changes.outputs.ui` is true, `ui`.

The unit, WebKit, integration, and Grids jobs run on the runner that the
repository variable `CI_HEAVY_RUNNER` names, and on `ubuntu-24.04` when it is
unset. Maintainers set it to a larger GitHub-hosted runner when standard runner
capacity is short; that runner is billed per minute. Deleting the variable
returns the jobs to standard runners without a pull request.

Each shard prints its predicted and actual time. Its runner stops an active
suite and fails with an annotation at the 20-minute budget, before the
30-minute job limit. A shard that finishes above its target (11 minutes for
WebKit, 15 for unit and integration) stays green and gets a warning annotation
that asks for a weight refresh. The budget also includes NATS housekeeping and
integration database bootstrap.
To refresh the weights, run
`bun scripts/test-weights.ts --run <id> <id> <id>` with recent completed runs,
including slow or failed runs, using `gh-agent` authentication; add
`--mode integration` to refresh only integration timings. The script keeps the
maximum measurement in the selected runs, including completed suites from
failed jobs. It retains previous measurements for suites an aborted job
did not finish and removes suites no longer in the checkout. An interrupted
suite's elapsed time is only a lower bound, so it does not replace a complete
measurement. Later refreshes replace observed weights, so an exceptional slow
runner does not increase them permanently. The script plans the current checkout,
excluding Grids from integration.
It reports the smallest shard count whose predicted slowest shard fits 11
minutes for WebKit, or 15 for unit and integration. For example, refresh WebKit
with `bun scripts/test-weights.ts --mode browser --run <id> <id>`.
Leave measured room below the target for new files. A recommendation that only
just fits can fail the runner guard as soon as another browser file is added.
If one suite alone exceeds that target, split the suite: `test:part:<name>`
scripts in the package become the suites `<package> <name>` in place of its `test`
script, and together they must run the same files. Cloud runs `src/ssr`,
`src/ai`, and `src/code` as separate `ssr`, `ai`, and `code` parts; its `rest`
part excludes these trees,
and browser behavior tests keep their separate suite. When splitting a suite,
the importer cannot divide its old aggregate measurement between new names.
Derive initial weights from completed file-group timestamps, account for
process overhead, and record the source run and calculation in the pull request.
The next completed run replaces those estimates through the normal importer.
An integration suite that
a package runs through its own script splits with `test:integration:list`,
which turns each listed file into a suite of its own; the runner test fails
when a single integration suite is weighted above 10 minutes. Commit the
refreshed weights and adjust the matrix together; keep the 20-minute execution
budget unchanged. Refresh after browser suites grow or timings drift, even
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

The current browser weights use maxima from the WebKit jobs of runs
[45486435794](https://github.com/k2b-dev/cloud/actions/runs/45486435794), a
main merge queue run, and
[45498231860](https://github.com/k2b-dev/cloud/actions/runs/45498231860), a
failed pull request run. The table covers all 514 current files. Nineteen
shards predict 724.8 seconds, above the target, and twenty-one predict 655.9
seconds, only 4.1 seconds below it. Twenty-two predict 626.1 seconds
(10.44 minutes), leaving 33.9 seconds (5.1%) below the target. Replaying the
plan with ten additional unmeasured files at the table's 11.6-second median
gives 631.3 seconds, still 28.7 seconds below the target.
These are historical planning estimates, not new CI wall times or a guarantee
for files of any size. Keep contexts isolated between tests, as required above.
Refresh the weights and reconsider the matrix when the measured workload grows;
keep the execution budget at 20 minutes.

Inspect a selection without
starting services with `bun run test --integration --exclude grids --shard 1/3 --list`.

One third of the job limit stays in reserve because setup and GitHub's job
finalization count against it. Finalization took up to about 5 minutes during
a GitHub Actions incident.

The `packed` job packs `@k2b/cloud`, `@k2b/ui`, `@k2b/ssr`, `@k2b/editor`, and `@k2b/stdlib` with
`npm pack`, using the same file list as `npm publish`. It installs them in a
fresh project outside the workspace, typechecks the public source, builds a
page with an island using the installed production build script, and starts
the app against disposable services. Normal pull requests use the workspace
tarballs. On a release pull request, whose diff changes
`.release-please-manifest.json`, it runs with `--release`, also in the merge
queue. Older sibling pins still come from npm. For a published pin equal to the
workspace version, it compares the tarballs’ TypeScript files and public package
metadata before choosing npm. If Cloud’s own version is already published, the
checkout is a snapshot: changed sibling sources use current tarballs. If Cloud’s
version is unpublished, changed same-version sibling sources fail with “source
changed without a version bump”. Refresh a stale release PR, or land a scoped
`fix`/`feat` commit for the affected package so release-please bumps it. This is a
byte comparison, so shipped comments and compiler output changes also count.
Matching
published types come from npm, and unpublished sibling pins must match the
workspace version. Registry or comparison failures fail the check. Run it locally
with Docker and npm available:

```bash
bun run --cwd packages/ui build
bun --no-env-file scripts/heavy.ts bun scripts/check-cloud-packed-consumer.ts --release
```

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

The release checks parse with the `release-please` root devDependency, which
`bun install` provides, so they need no download. The `release-please-version`
check keeps it on the version that the comment of `main.yml`'s
release-please-action pin names, as in `# v5.0.0, release-please 17.6.0`.
When you bump that pin, update the comment and the devDependency together.

The `release-body` job parses the live release PR body with that parser,
including in the merge queue. It fails if a bumped component is missing, has
another version, or swallowed another section. It also tests historical
fixtures when the guard, its fixtures, or the parser pin changes. Its self-test
then also reads the pinned action's `package-lock.json` and fails when the
action bundles another release-please than the comment names. The `check` job
runs `bun scripts/check-release-pr-body.ts --message` on pull requests and
again in the merge queue. It reads the live PR title and body, refuses
HTML-like markup in the parts that release-please copies into release notes,
and parses the squash message that the merge will write. After fixing the
text, re-run the failed `check` job to check it again. See
[Release process](/en/docs/contributing/release-process#let-release-please-cut-the-release).

Jobs of the CI and nightly workflows install workspace dependencies through
`.github/actions/install`. It restores the Bun install cache that `main.yml`
writes for the current `bun.lock`. With that cache, `bun ci` needs no
registry. `scripts/ci-install.ts` stops an install that takes over two
minutes and retries a stalled install once. Any other install failure fails
at once. A pull request that changes `bun.lock` installs from the registry
until it merges. Before the install, the action sets the default TCP receive
buffer to 8 MiB, so a slow browser cannot stall a test server's response; see
[When a page never fires load](#when-a-page-never-fires-load). The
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
of a run-step command. The `ci-install` rule also requires an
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
bun run --cwd packages/grids typecheck
bun run test --filter packages/grids
```

The focused run includes the package's behavior tests and its browser tests in
Chromium, so it also covers a UI change. When you changed server code, add
`bun run test --integration --filter packages/grids` with the `CLOUD_TEST_*`
targets from [Run integration tests](#run-integration-tests). A documentation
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
described under [Where CI images come from](#where-ci-images-come-from). The
image's publisher deletes its date tags after about eight months, so move the
pin to a newer tag before that.

### Scale acceptance

The nightly `scale-acceptance` job runs `scripts/scale-acceptance.ts`. It boots
one gateway and two replicas each of Core, Mail, Chat, and Notebooks from
`compose.prod.yml` and the test overlay `compose.scale-test.yml`, in its own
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
`.release-please-manifest.json` with the exact main commit selected by the
workflow. It pulls immutable `vX.Y.Z` and `sha-<12>` gateway and Core images
and records their resolved image identities in `.local/gateway-load-report.json`.
Image pulls have five attempts with five- to twenty-second backoffs and a
one-minute limit per attempt. An unavailable image then fails clearly; the
job never substitutes an older main image.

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
is explicitly invoked by nightly and is outside ordinary test discovery:

```bash
bun --no-env-file test ./scripts/gateway-load.test-fixture.ts
```

Run with the usual test-infrastructure variables and `GITHUB_SHA` set to the
full main commit whose images have been published. The fixture cleans up its
containers, volumes and networks on success, failure and normal interruption;
private scratch is retained under `.local/` and excluded from the artifact.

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
path-filtered job listed in its `MAY_SKIP` variable. Any other result fails it
and names the job: `failure`, `cancelled`, `timed_out`, a job skipped behind a
failed `setup`, and `abandoned` from a GitHub Actions outage. A path-filtered
job skipped because `changes` did not succeed fails through the result of
`changes`. The gate fails as well when it receives no job results.

The `ci-gate` check keeps `needs` and `MAY_SKIP` in line with the jobs. A job
may have an `if:` only as a path filter: it needs `changes`, and its condition
reads `needs.changes.outputs`. `scripts/checks/ci-gate.test.ts` runs the gate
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
the Playwright image as in [Run WebKit locally](#run-webkit-locally). It runs
when the selection contains browser tests, including consumer tests, and with
every full selection, such as a change to `packages/cloud` or `scripts/`. At its end, it lists every process that crashed on the
runner; see
[When WebKit reports an internal error](#when-webkit-reports-an-internal-error).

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
range does not include yet. It also runs the longer acceptance checks that are too
slow for every pull request. Its `browser-smoke` job builds the Core, gateway,
Accounts, Grids, Mail, and Chat images, boots them against fresh infrastructure,
and runs the Grids, Mail, and Chat browser smokes against that stack. It runs
independently of the Assistant browser suites, so a failure in one does not hide
the other's result.

Timing budgets run nightly, not in the pull request gate, which checks
deterministic work. The `mail-v2-boot` job boots Mail v2 nine times per state
with the minified islands in Chromium and WebKit. For now it only reports each
median with the runner, the browser version, and the commit. Its budget comes from
at least five of these nightly runs: their largest median times 1.1.

The Nightly `grids` job retains complete phase logs, JUnit reports, and
verification environment metadata in a `nightly-grids-certification-*` artifact
when certification fails, as the pull request Grids job does. Read these
reports before attributing a phase failure to a specific test.

The smokes accept pending legal documents using the version
rendered in the consent page's `data-legal-version` attribute; they must not read
island props, whose encoding is internal.

Grids and Chat also receive `--app-url` for the public origin. When the browser
reaches the stack over loopback, their smokes relay the application's session
live socket with that public origin and the fixture's session cookie. The
application's origin checks still apply. Grids reports only known refusal
codes and close metadata; it does not print cookies, frame bodies, or arbitrary
close reasons.

### Read what a failed suite left running

After an integration suite fails, the runner prints `Database activity:` next
to the suite's output: every statement still running on the test server, how
long it has run, what it waits on, and which backends block it. A statement
listed there outlived its test.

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
`packages/mail/src/service/view-counts.integration.test.ts` does.

The log is bounded: Docker keeps two log files of 4 MB for each PostgreSQL
container and drops the oldest entries when both are full. A full local
integration run writes about 0.7 MB, most of it the text of large migrations
that took longer than 250 ms. If the log no longer starts with the database
initialization, entries were dropped. Parameter values are cut after 256 bytes.
