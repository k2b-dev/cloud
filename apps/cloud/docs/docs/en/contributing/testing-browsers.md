---
title: Browser testing
navTitle: Browser testing
section: Contributing
order: 1307
description: Run Chromium and WebKit suites, diagnose browser failures, and verify page swaps.
tags: [contributing, testing, ci]
updated: 2027-01-01
---

# Browser testing

Continue from [Testing](/en/docs/contributing/testing).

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
own, and fails when the repository has none. Files that also need `CLOUD_TEST_*`
targets, such as the OAuth consent test, run with `--integration` instead.
`--filter` narrows the run to a package or a file name, and fails the run when
it matches no browser test.

In CI, WebKit runs in the Playwright container, and the tests connect to it
through `TEST_BROWSER_ENDPOINT`. That browser sees none of the files of the
machine that runs the test. Give it a page with `page.setContent()`, or serve
pages, stylesheets, and fonts through `page.route()` from the test process;
never open a `file://` address or another path of the test machine. A change
to a package, a PWA, or `apps/cloud/docs/src` with browser tests starts the WebKit
job in its pull request. The merge queue of `main` runs no WebKit, and the
[nightly run](/en/docs/contributing/testing-ci#which-tests-run-when) tests everything in it.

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
inside a hook of 5 s even when exit hangs, so the next file never
starts beside a browser still shutting down
([#1473](https://github.com/k2b-dev/cloud/issues/1473)). A
browser from `TEST_BROWSER_ENDPOINT` runs elsewhere and only gets the 2 s
graceful close.
A launch has its own budget of 20 s (`launchBudgetMs`), which
`launchBrowser()` passes to Playwright's launch or connect unless the test
sets `timeout`. In CI from 6 to 20 November 2026, a launch took at most
0.4 s in Chromium and 1.2 s in WebKit for files whose only setup is the
launch; the slowest launch of about 25,000 took 4.9 s on a stalled runner.
The budget is four times that. A hook that calls `launchBrowser()` still passes
at least `launchHookMs` (30 s) as its timeout: `}, 30_000);`. That is also what
it gets without a number, but the check below asks for the number. The launch's
own error then reports before the hook times out. Code at the top level of a test file has no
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
first test's limit. It starts its own browser, shares only on-disk caches with the
suites, and has its own bounded budget. The scenes include a real MapView tile
and dialog on local GeoJSON: ordinary dialogs do not exercise WebGL, so warming
them alone left the first map test paying the cold render cost (#5276). The map
scene waits for both maps to be ready and for a list selection to complete.
It uses the existing `packages/ui/dist` build, including the map worker, and
requires WebGL 2, as the live-map browser tests do.
Its cold duration is excluded from the ordinary scenes' runner-speed check.
When the warm-up fails, no suite runs. It also
fails when even its fastest scene after the first takes 2.5 s or more, against
about 1 s on a normal runner: such a runner makes the tests fail one by one at
the limits of their steps, and they read as hangs in the code they cover
([#3526](https://github.com/k2b-dev/cloud/issues/3526)).

When a test fails with `did not arrive (net::ERR_NETWORK_CHANGED)`, the
machine is the cause and not the change: Chromium ends requests that are on
their way when a network address comes or goes, for example with a new Docker network, and
`launchBrowser()` fails the running test on the spot instead of letting it go on
with a page that lacks a file.

A test that waits for the focus names the element, such as
`button.and(page.locator(":focus")).waitFor()`, because
`document.activeElement?.textContent?.includes(…)` is already true while the
focus is on `body`, which holds every text of the page.

Open each URL state that a test checks in its own page. Navigate a loaded page
in place only when the test checks navigation itself: reload, Back, Forward,
or a link. In [#1367](https://github.com/k2b-dev/cloud/issues/1367), an in-place
`goto` on an idle Notebooks page stalled before load in two WebKit CI runs,
and a Back to a graph page in a third. The cause was a collapsed receive
queue on the CI runner's kernel; see
[When a page never fires load](/en/docs/contributing/testing#when-a-page-never-fires-load).

States that a test sets with `setContent`, a fixture call, or another change
inside the page share one page per test. Open the page at the start of the
test, change the state inside it, and close the page at the end. Each new page
and each new document has a fixed cost. On a busy machine, a WebKit page takes
about 300 ms to open. Each `setContent` parses an inlined `dist/styles.css`
(857 KB) again, and each document runs its `addScriptTag` bundle again. On an
idle machine that stays below 5 s, but not under three heavy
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
[When a WebKit page stops answering](/en/docs/contributing/testing#when-a-webkit-page-stops-answering).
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
[When WebKit reports an internal error](/en/docs/contributing/testing#when-webkit-reports-an-internal-error).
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
in `apps/cloud/services/notebooks/src/frontend/lib/notebook-charts.browser.test.ts`.
The menus and lists of `@k2b/ui/v2` ignore that event. A list of your own that
marks the row under the mouse has to tell it from a movement. To test that, send
the event as `reportAgain` does in
`packages/ui/src/v2/resting-mouse.browser.test.ts`.

WebKit sends no `pointerleave` when the element under the pointer leaves the
document, as when a row drops a line while the pointer rests on it. A state
that lasts from `pointerenter` to `pointerleave`, such as a paused timer or a
list that holds still, then stays after the pointer went. Confirm such a state
with the next `pointerover` on the document: when its target is outside the
container, the pointer has left. To test it, rest the mouse on the element that
the change removes, make the change, and move the mouse away in the next step,
before WebKit updates the hover. See `pointAt` in
`apps/cloud/services/filesv2/src/frontend/UploadPanel.browser.test.ts` and the held toasts
in `packages/ui/src/feedback/toast.ts`.

To read the pixels of an `<img>` that stands in the page, make a bitmap from its
file: `createImageBitmap(await (await fetch(image.src)).blob())`. Do not pass
the element to `drawImage`. While WebKit decodes the picture to paint it on the
page, `drawImage` draws nothing and reports no error, even right after
`await image.decode()`. An `<img>` that was never added to the page is safe. See
`pagePicture` in `packages/ui/src/v2/lightbox.browser.test.ts`.

A fake server started by a test records a request when it arrives. The page
may have changed already, as seen in WebKit on a loaded machine. Never read
the newest recorded request after a click or key press. Note how many requests
have arrived before the step, wait for the request it causes, and compare that
one. See `requests.next` in
`apps/cloud/services/dashboard/src/frontend/dashboard-home.browser.test.ts`. An assertion
that no request was sent can only cover what has already arrived.

When a click opens a document that the test holds back, cancels, or answers with
`204`, pass `noWaitAfter: true` to the click. Otherwise the click can wait for
that navigation until the test's time limit.

Use `keptThrough(locator, change)` from `packages/ui/test/browser.ts` to check
that a mutation keeps an element and its height. Never read `boundingBox()`
right after a change: it does not wait and returns `null` for an element that
a refresh is replacing. See the claim test in
`apps/cloud/services/spaces/src/frontend/[id]/_components/kanban/kanban-board.browser-suite.ts`.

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
See the test that deletes with Undo in
`apps/cloud/services/spaces/src/frontend/[id]/_components/workspace/space-calendar.browser.test.ts`.

When a Playwright test catches an error and throws its own, it keeps the
caught one: pass it as `{ cause }`, put it in the message, or rethrow it.
Otherwise a red run loses Playwright's own reason, such as a closed page or a
destroyed context
([#4121](https://github.com/k2b-dev/cloud/issues/4121)). To wait for a
condition in the page, use `waitInPage(page, what, condition, reported)` from
`packages/ui/test/browser.ts`. A miss then fails with `what`, Playwright's
reason, and what `reported()` returns, such as the page's errors. The
`test-error-causes` check enforces this rule. A condition that returns a
promise needs `waitInPageAsync(page, what, condition, { arg })` from the same
file: `waitForFunction` calls its condition once per try and takes the promise
for a yes, also when it resolves to `false`. On the pages of `launchBrowser()`
a condition has to answer with a plain value: a promise, a function, a class or
a generator fails the wait at once and names the line of the test, whether the
condition is `async`, a browser call such as `caches.has()`, a function passed
by name, or a text. A text has to be one expression, with a semicolon at its
very end at most, that begins with no comment, `{`, `function`, `async
function`, `class` or `let`; write anything else as a function. A function given
to `waitForURL` answers with a plain value too. A script that starts its own browser, such as the steps of
the `verify-cloud` skill, has no such guard.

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
Reading a `Blob` that the page already holds, as `blob.text()` or
`blob.arrayBuffer()` does, is such a load too, and WebKit logs it as
`Cannot load blob:<url> due to access control checks.`
Playwright reports that log as a page error, so a test that navigates fails at
random. `pageErrors()` ignores only that report, only in WebKit, only for a URL
with the origin of the page, and only while a `goto`, `reload`, `goBack`, or
`goForward` of the test runs. The reload stream of the development server
(`/_ssr/_reload`) opens at any moment and belongs to no page under test, so its
refusal never counts. It reports everything else: a real CORS failure,
which names another origin, an unhandled rejection, a refusal during a
navigation that the page starts itself, such as after a click, and every other
error. `packages/ui/test/browser.browser.test.ts` guards these cases in
Chromium and WebKit.

A test that opens one page after another passes `waitUntil: "networkidle"` for
every page that it leaves again. Many parts of `@k2b/ui` import code only after
they mount. A `goto` that cancels such an import makes WebKit report
"Importing a module script failed." as an unhandled rejection, and that counts
as an error of the page.

### Time limits

In a file that starts a browser, each test and hook has 30 s unless it names a
limit itself. Every other test has Bun's 5 s, except in the browser and the
integration run of `bun run test`, which give every test 30 s. The launcher sets the 30 s
(`slowTestMs`) as Bun loads the file, so they hold in every package and for
every command, with or without `--isolate`. A helper that calls
`launchBrowser()` for the test counts too. Import the launcher at the top of the
file or helper: inside a test, it comes too late for the limit of that test. A
limit at a test or hook wins, and so does `setDefaultTimeout()` in the file.

Name a limit yourself only when a test needs more than 30 s, or when the limit
is what the test checks. A longer limit never replaces the cause of a slow step:
find out what the test waits for, or divide it. Keep the page's shorter limit for
each step, such as `page.setDefaultTimeout(5_000)`, because it names the step
that hangs.

The `browser-test-limit` check starts a few probe tests in each way in which the
packages start their tests, and measures their limits. It fails when a browser
test does not get the 30 s, or when a test without a browser has more or less than
5 s, for example because a package script passes `--timeout`. It reads the ways from the `test` and `test:part:*` scripts
and from the test runner, so a new package needs no entry. A script that starts
Bun through a file of its own, such as
`apps/cloud/services/assistant/scripts/test.ts`, has to run the test files that it
is given.

When a run is stopped because its time budget is over, the log names the browser
test that was still running, with the message `The run was stopped (SIGTERM)
while this test was still running.`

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
`apps/cloud/services/chat/src/frontend/ChatWorkspace.browser-fixture.ts` does this.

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
- The icon font consists of about fifty files, and a browser loads those whose
  icons a page shows. A page of a test serves all of them, as Core does:
  `iconSheet()` from `packages/ui/test/icon-font.ts` is the stylesheet with the
  files below `/icon-font/`, and `iconFontFile(pathname)` answers such an
  address. A page from `setContent` takes `inlineIconSheet()`, which leaves out
  the complete font that every face names as its second source. The
  `test-icon-font` rule reports a test that serves only one of the files, or
  the undivided font of the npm package.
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
  and the video of the `Lightbox` play on by themselves once the seek has ended.
  If the time then stands still although the video is there, they pause it and
  start it again. That freed every stall that a loaded machine produced, so
  their tests wait for playback in both engines. `recordVideos` from
  `packages/ui/test/video-events.ts` notes what a video does, and `explained`
  puts it in the message of a wait that fails. `recordVideos` can also force a
  refused `play()` or a stall.

### Test an application's page swaps

Before an application turns on `pageSwap`, it runs the shared contract in
`scripts/fixtures/page-swap-app.ts` against its real SSR pages
([Swap stability](/en/docs/frontend/url-state-and-navigation#swap-stability)).
The test file calls `installSsrTransform()` before it imports the page modules,
starts the harness with `startPageSwapApp()` in `beforeAll`, and registers
`pageSwapContract()` with two linked pages, a `ready` check, and optionally a
page with URL state, a tour through the heaviest pages, and extra regions to
compare. `apps/cloud/services/tools/src/frontend/page-swap.browser.test.ts` is the
example. The contract checks:

- links, Back, and Forward without a document load;
- the server render of a direct visit;
- one document load with a reported fallback for a failing page;
- a link to another application as a document load;
- the same layout after a swap as after a reload, at 390 and 1440 pixels;
- focus on a visible heading and the sidebar's current item in view;
- 50 swaps, and three rounds through the tour, without growing listeners,
  intervals, sockets, workers, or object URLs. A red run counts listeners by
  target and event, such as `document:keydown`. Before the first count the
  harness opens one tip, because the tip's code loads with its first use and
  then stays.

The footprint runs keep below WebKit's history budget of 100 writes per 10
seconds. They click links without Playwright's actionability wait, which
lasts several animation frames, and headless WebKit renders only about 30
frames a second. The links test keeps the full click checks.
