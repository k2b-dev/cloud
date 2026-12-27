# @k2b/ssr

`packages/ssr` is the SolidJS islands framework for Bun, published to npm as
`@k2b/ssr`. Every Cloud application, `@k2b/ui`, and the documentation site build
on it, and so do applications outside this repository. The root `AGENTS.md`
still applies.

This file holds only what no test, type, or check tells you. The
[`README.md`](README.md) and the skill [`ssr`](../../skills/ssr/SKILL.md) say what
the package does. Keep both in agreement with the code. Read the tests before you
change a behavior, because most rules of page swaps are written down only there.

## Boundaries

- The package knows no Cloud route, package, or domain state. Cloud adds its
  conventions in `@k2b/cloud/ssr`. The check `boundaries` finds imports only.
- `mountIslands()` and `disposeIslands()` stay internal, without a package export.
  Only nav disposes islands.
- `./nav` stays opt-in and gets no route matching and no client loaders. It
  compares the shell signature and never interprets it.
- `@k2b/ui` has `@k2b/ssr` as a peer. Every release of this package moves that
  range and also releases `@k2b/ui`.

## Check a change

```bash
bun run test --filter packages/ssr
bun run --cwd packages/ssr typecheck
```

- `test/unit` runs on Bun. `test/browser` runs in Happy DOM, which has no layout
  and no real Back and Forward. `test/engine` runs in a real browser through
  `packages/ui/test/browser.ts`, in CI in Chromium and in WebKit.
- The transform, the build, the mount runtime, and the adapters reach every
  application. After a change there, also run the tests of `@k2b/ui` and build
  one application: `APP_ID=tools bun run packages/cloud/scripts/build.ts`.
- Test `transform()` in both modes, `"ssr"` and `"dom"`. Test an adapter at the
  root and under a `basePath`.
- Cover a change to navigation in all three folders. For a swap, that includes
  each way to fail with its reported reason, rapid clicks, Back and Forward, and
  the test that 50 swaps leave no listeners behind.
- A change to the swap contract changes the README, the skill, and the page
  [URL state and navigation](../../apps/cloud/docs/docs/en/frontend/url-state-and-navigation.md)
  in the same pull request.

## Rules

### Everywhere in the browser

- One document can hold several copies of this package, because islands can be
  bundled separately. Keep state that the copies share under a `Symbol.for()` key
  on `globalThis`, the document, or the history object, never in a module variable.
- Each registration of an island keeps the mount function of its own copy. Another
  copy has another Solid instance, which cannot clean up what the first rendered.
- When an island renders, typed text moves to the field at the same place among equal
  fields, so text from the second field never lands in the first. Find the element that
  gets the focus before that text fires events, because a handler can change the markup.

### Build and adapters

- Bun can repeat an export in a shared chunk, so the build rewrites the exports. Do that
  in production only, because it can change the evaluation order of cyclic modules.
  Compute the manifest after it, so the version describes the files that are served.
- The manifest lists for each entry every module that it imports statically, also
  through other chunks. The loader takes its preloads from this list.
- Variants build one after another, so a build holds only one bundle in memory.
- An adapter answers asset requests only through `createAssetResponse()`. It holds
  the path check, caching, and compression for all adapters. It answers `304` before
  it reads the file.

### Page swaps

- Decide only in `src/nav-target.ts` whether nav takes a link or a form. A press, a
  click, and an island that listens to server markup must get the same answer.
- After every `await`, a swap checks that it is still the newest before it
  changes anything. The commit itself has no `await`. Otherwise a newer navigation
  could stop it halfway.
- A commit checks again after it disposed the old islands, also on Back and Forward. A
  cleanup can uninstall the swap or replace the column.
- A swap that fails while it is still the newest ends in one document load. So does
  a rollback that cannot finish, unless a newer swap already owns the entry. Call
  `reportFallback()` right before the load, or hosts do not count it. A new way to
  fail gets a `SwapFallbackReason` of its own.
- A swap writes history at most once, and so does a push through nav's wrapper. Browsers
  limit how often a page may write and then throw or drop the write. The departing
  scroll stays in memory until `pagehide`.
- A helper that moves history or loads a document calls `cancelIntent()` and
  `cancelPageSwap()` before it does so. Otherwise an older navigation could still win.
- Back and Forward are newer navigations too. They stop a `navigate()` or a `Link`
  handler that still waits.
- A raw `pushState` or `replaceState` fires a `navigate` event too. Nav takes only a
  change of the hash as a native navigation there. Otherwise an island that writes its
  state would end the swap that is loading.
- Nav listens to `popstate` in the capture phase. When it takes or absorbs one, it
  marks the event in `decisions`, stops it for later listeners, and forgets the
  departure. A second guard covers most of this, so tests stay green when one is missing.
- A request that started at the press serves one click and is then gone. It is no cache.
  A write makes it stale twice, when the write starts and when it ends. This holds for
  `fetch` and for `XMLHttpRequest`.
- `state.shown` names the history entry of the visible column, also while a traversal
  loads and after a veto. Nav stores the scroll position of the column under that entry.
  Without a marker, positions continue from `state.currentEntry`.
- While `deferScrollRestore()` waits, `state.pendingScroll` replaces the measured scroll.
  Its completion and every newer navigation clear it.
- A swap restores scroll once, right after the synchronous mount. Do not add a retry loop
  for content that loads later. Nothing says when that content is complete, and the
  loop would work against the person's own scrolling.
- Without a saved position, Back and Forward start at the top or at the hash, like any
  other swap. Otherwise the page would keep the scroll of the page before it.
- Back or Forward commits or reloads only while history is still on its entry. So
  `stillCurrent()` compares the address, the entry key, and the number of moves. Only
  the address shows a `replaceState` that bypassed nav's wrapper, because the entry keeps
  its key.
- Uninstall page swaps only to tear a page down. Entries written while they were
  installed keep manual scroll restoration, so the browser does not take over again.
- Two wrong scroll positions are known and accepted. Without the Navigation
  API, the entry of a dialog that closed with its own Back can get the scroll of the
  page. On Back to an entry from before the installation, Chromium may scroll the old
  column before the swap commits.

### Bun

- `Bun.plugin()` has no reliable `onStart`, so `ensureIslands()` also runs in
  `build.onLoad`.
- Read an island's source with ``import(`${path}?`)``. That registers the file with
  Bun's watcher, and `Bun.file().text()` does not.
