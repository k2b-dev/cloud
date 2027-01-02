// Guard: an island built only from `@k2b/ui/v2` carries no v1 code. Beside v2 itself it may load the shared intl
// modules and the listed helpers, which v2 takes from modules that also hold v1 components (only the helper is
// bundled). A new import from a v1 module fails here; take the helper into a shared module instead.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, relative, resolve } from "node:path";
import { transform } from "../../../ssr/src/transform";

const src = resolve(import.meta.dir, "..");
/**
 * Modules outside v2 and intl that a v2 island may load, with the most bytes each may bring: helpers and constants
 * from modules that also hold v1 components, never the components (their bytes would far exceed these).
 */
// Measured 26.11.2026 (Bun 1.4, minified), plus a quarter for the helpers growing.
const allowed: Record<string, number> = {
  "content/MarkdownView.tsx": 2_500, // renderSafeMarkdown for `Prose`
  "content/markdown-info-block-messages.ts": 550,
  "content/markdown-info-blocks.ts": 7_200,
  "content/markdown-links.ts": 3_600,
  "content/markdown-reference-messages.ts": 700,
  "inputs/date-input.ts": 6_600, // formatDateInput, parseDateInput
  "inputs/date-picker.ts": 450, // dateKey, isCalendarDay, isDateKey
  "inputs/emoji/emoji-index.ts": 2_600, // every-export island imports standalone `EmojiPicker` directly; Reactions loads it lazily; the data loads on first open (2,050 B, 01.12.2026)
  // The suggestions of the icon picker in both languages and their search. The names of all icons load with the first open
  // picker (see the test below).
  "icons/icon-list.ts": 40_039, // 32,031 B
  "icons/icon-search.ts": 1_921, // 1,537 B
  "icons/icon-suggestions.ts": 530, // 424 B
  // Shared with the older field of v1: the names of the groups.
  "inputs/icon-messages.ts": 895, // 716 B
  "inputs/period.ts": 3_471, // 2,803 B of pure calendar arithmetic for the period picker and list queries.
  "inputs/qr-camera.ts": 4_665, // 3,732 B of camera lifecycle. The decoder loads on demand.
  "inputs/qr-messages.ts": 884, // 707 B shared with the original scanner.
  "motion.ts": 263, // 210 B for the shared reduced-motion preference.
  "inputs/signature.ts": 5_335, // 4,268 B for the shared signature format, parser and PNG export.
  // How a tile of `Pending` stays the same one, with its focus, when the list is made again.
  "internal/focus-return.ts": 728, // 582 B: whether a control that gets the focus back shows its ring, measured 27.12.2026
  "internal/keyed-for.tsx": 787, // 629 B: a list that keeps the element of an equal item, measured 27.12.2026
  // Both entry points draw the same illustrations and inline actions without importing one another's surfaces.
  "internal/illustration.tsx": 7_708, // 6,285 B
  "internal/menu-groups.ts": 560, // 448 B, the hint to group a long menu, shared with the original Dropdown
  "internal/motif-frame.tsx": 413, // 330 B, the frame of one motif
  "internal/open-layers.ts": 2_110, // 1,688 B: the Lightbox stands above an open dialog, shared with the v1 surfaces, a popover stays open below one, and the one order in which everything opened, so the last gets Escape first, measured 26.12.2026
  "internal/state-drawings.ts": 1_727, // 1,381 B with the motif of an unchosen detail, shared with the standalone Balance Flow frame
  "internal/state-action.tsx": 970, // 776 B
  "internal/state-sentence.tsx": 290, // 232 B: it keeps the mark after the action beside it, measured 23.12.2026
  "internal/after-press.ts": 605, // 484 B: when a press is over, so a list stands still during it, shared with the lists of Chat, measured 31.12.2026
  "internal/last-touch.ts": 285, // 228 B: whether a finger opened a list, shared with the v1 `Select`, measured 24.12.2026
  "internal/top-layer.ts": 1_085, // 868 B: popovers and modal dialogs, also in Safari from 15.4, measured 01.01.2027
  "internal/visible.ts": 224, // 179 B: what the page shows, also in Safari from 15.4, measured 01.01.2027
  "internal/words.ts": 223, // 178 B: words and signs without a lookbehind, measured 01.01.2027
  "internal/typed-validity.ts": 1_123, // 898 B: a typed field says that it refuses its text, and `createTypedFields` asks all of them what they still hold, measured 24.12.2026
  "internal/live-region.ts": 1_319, // 1,055 B for the shared, document-local live regions
  // The white field of a segmented control: one glide for the controls of both entry points, neither draws it for the other.
  "internal/segmented-glide.ts": 3_683, // 2,946 B, measured 31.12.2026
  "internal/resize-key.ts": 395, // 316 B for separator keys shared with the original workspace
  // Shared scrolling math and translated strings for SettingsDialog. No layout or control from v1.
  "internal/reveal-in-scroller.ts": 790, // 631 B, measured 16.12.2026
  "layout/settings-messages.ts": 2_435, // 1,948 B, measured 16.12.2026
  "layout/stable-id.ts": 528, // 422 B, shared ID checks for panes and settings categories
  "surfaces/notice-card-classes.ts": 370, // the notice classes of Markdown's info blocks
  "surfaces/person-color.ts": 270, // personColor for `Avatar`
};

const v2Index = JSON.stringify(join(import.meta.dir, "index.ts"));

/**
 * The modules of `packages/ui/src` an island of `source` loads on its first render (the entry chunk and what it imports
 * statically), with the bytes each brings, minified; the behaviour layer and the libraries stay outside. With `lazyFrom`
 * (a module path such as "v2/lightbox-frame.tsx"), the modules the island loads later with the chunk that holds it
 * instead: that chunk and what it imports statically, without what the first render brought already.
 */
const islandModules = async (source: string, lazyFrom?: string): Promise<Record<string, number>> => {
  const directory = await mkdtemp(join(tmpdir(), "k2-v2-only-"));
  const entry = join(directory, "island.ts");
  try {
    await Bun.write(entry, source);
    const result = await Bun.build({
      entrypoints: [entry],
      outdir: join(directory, "out"),
      target: "browser",
      conditions: ["browser", "production"],
      define: { "process.env.NODE_ENV": '"production"' }, // as `@k2b/ssr` builds for production
      minify: true,
      splitting: true,
      metafile: true,
      external: ["@ui-sdk/*", "@k2b/stdlib", "@k2b/stdlib/*", "@k2b/ssr", "@k2b/ssr/*", "marked", "dompurify"],
      plugins: [
        {
          name: "v2-only-solid",
          setup(build) {
            build.onResolve({ filter: /^solid-js(?:\/(?:web|store))?$/ }, (args) => {
              const module = args.path === "solid-js" ? "solid" : args.path.slice("solid-js/".length);
              return { path: Bun.resolveSync(`${args.path}/dist/${module}.js`, import.meta.dir) };
            });
            build.onLoad({ filter: /\.(tsx|jsx)$/ }, async ({ path }) => ({
              contents: await transform(await Bun.file(path).text(), path, "dom"),
              loader: "js",
            }));
          },
        },
      ],
    });
    if (!result.success || !result.metafile) throw new AggregateError(result.logs, "v2-only build failed");
    const outputs = new Map(Object.entries(result.metafile.outputs).map(([path, output]) => [basename(path), output]));
    const first = [...outputs].find(([, output]) => output.entryPoint && resolve(output.entryPoint) === entry);
    if (!first) throw new Error("entry missing");
    const closure = new Set([first[0]]);
    for (const name of closure)
      for (const edge of outputs.get(name)?.imports ?? []) if (edge.kind === "import-statement") closure.add(basename(edge.path));
    let names = closure;
    if (lazyFrom) {
      const start = [...outputs].find(([, output]) =>
        Object.keys(output.inputs).some((path) => relative(src, resolve(path)) === lazyFrom),
      )?.[0];
      if (!start || closure.has(start)) throw new Error(`${lazyFrom} is not in a chunk of its own`);
      names = new Set([start]);
      for (const name of names)
        for (const edge of outputs.get(name)?.imports ?? [])
          if (edge.kind === "import-statement" && !closure.has(basename(edge.path))) names.add(basename(edge.path));
    }
    const modules: Record<string, number> = {};
    for (const name of names)
      for (const [path, input] of Object.entries(outputs.get(name)?.inputs ?? {})) {
        const module = relative(src, resolve(path));
        if (input.bytesInOutput === 0 || module.startsWith("..")) continue;
        modules[module] = (modules[module] ?? 0) + input.bytesInOutput;
      }
    return modules;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

test("a touch list has no camera, signature, lightbox or document engine", async () => {
  const modules = await islandModules(`import { Workspace, Pane, Row, List, Button, createCollectionSelection } from ${v2Index};
    console.log(Workspace, Pane, Row, List, Button, createCollectionSelection);`);
  expect(modules["v2/content.tsx"]).toBeGreaterThan(0);
  expect(modules["v2/touch.ts"]).toBeGreaterThan(0);
  expect(Object.keys(modules).filter((path) => /qr-camera|qr-scanner|signature|lightbox|pdf-|qr-messages/.test(path))).toEqual([]);
}, 60_000);

test("a signature field loads its drawing surface only when signing", async () => {
  const entry = `import { SignatureInput } from ${v2Index};\nconsole.log(SignatureInput);\n`;
  const initial = await islandModules(entry);
  expect(initial["v2/signature-input.tsx"]).toBeGreaterThan(0);
  expect(initial["inputs/signature-pad.ts"]).toBeUndefined();
  const opened = await islandModules(entry, "v2/signature-surface.tsx");
  expect(opened["inputs/signature-pad.ts"]).toBeGreaterThan(0);
  expect(opened["inputs/SignatureInput.tsx"]).toBeUndefined();
}, 60_000);

test("an icon field carries the suggestions, and loads the names of all icons only with an open picker", async () => {
  const entry = `import { IconInput } from ${v2Index};\nconsole.log(IconInput);\n`;
  const initial = await islandModules(entry);
  expect(initial["icons/icon-list.ts"]).toBeGreaterThan(0);
  expect(initial["icons/icon-names-data.ts"]).toBeUndefined();
  expect(initial["v2/icon-all.tsx"]).toBeUndefined();
  const opened = await islandModules(entry, "v2/icon-all.tsx");
  expect(opened["icons/icon-names-data.ts"]).toBeGreaterThan(0);
  expect(opened["icons/icon-list.ts"]).toBeUndefined();
}, 60_000);

test("an island of v2 alone (every export, and useLocale) bundles no v1 module", async () => {
  const modules = await islandModules(`import * as v2 from ${v2Index};\nconsole.log(v2, v2.useLocale);\n`);
  const outside = Object.fromEntries(
    Object.entries(modules).filter(([module]) => !module.startsWith("v2/") && !module.startsWith("intl/")),
  );
  console.info("v2 island: modules outside v2 and intl", outside);
  expect(Object.keys(outside).sort()).toEqual(Object.keys(allowed).sort());
  for (const [module, bytes] of Object.entries(outside)) expect(bytes, module).toBeLessThanOrEqual(allowed[module] ?? 0);
}, 60_000);

test("a production island with a table carries neither the watch of its inputs nor its warning", async () => {
  const tables = await Promise.all([
    islandModules(`import { Table } from ${v2Index};\nconsole.log(Table);\n`),
    islandModules(`import { DataTable } from ${JSON.stringify(join(src, "index.ts"))};\nconsole.log(DataTable);\n`),
  ]);
  expect(tables[0]["v2/content.tsx"]).toBeGreaterThan(0);
  expect(tables[1]["content/DataTable.tsx"]).toBeGreaterThan(0);
  for (const modules of tables) expect(modules["internal/cell-input-watch.ts"]).toBeUndefined();
}, 60_000);

test("v1 illustrations, inline actions and announcements load the shared parts without v2", async () => {
  const entry = JSON.stringify(join(src, "index.ts"));
  const modules = await islandModules(
    `import { announce, Illustration, Placeholder } from ${entry};\nconsole.log(announce, Illustration, Placeholder);\n`,
  );
  expect(Object.keys(modules).filter((name) => name.startsWith("v2/"))).toEqual([]);
  expect(modules["internal/live-region.ts"]).toBeGreaterThan(0);
  for (const part of ["illustration", "state-action", "state-sentence"]) {
    expect(modules[`internal/${part}.tsx`]).toBeGreaterThan(0);
  }
  expect(modules["internal/state-drawings.ts"]).toBeGreaterThan(0);
}, 60_000);

// Guard: a page pays only for the parts it draws. A `Nav` without a tree and a `Menu` without a panel load neither:
// the tree comes with `navTree`, the panel with `menuPanel` (#4187 and #4157 had added 41 KB and 7.5 KB to every
// island with a `Nav` or a `Menu`, Chat's first chunk over its budget). The tree's and the panel's behaviour lives in
// the behaviour layer, outside this measure; their modules here pull it in, so their absence is the guard.
const lean = `import { Menu, Nav, Workspace } from ${v2Index};\nconsole.log(Menu, Nav, Workspace);\n`;
// Measured 27.11.2026 (Bun 1.4.4, minified): 64 453 bytes of this package's own code, plus a tenth for growing. It holds
// `Input` (5.5 KB) for the nav's search (#4443), which nearly every page loads anyway; a tree or a panel never.
// The head block (look rule 30) is always on in every pane with a head and a toolbar, so its measured bytes count
// exactly, without a reserve of their own: 294 in `Pane`/`Bar` and 11 in `status-toolbar` (#4537). The head search
// adds nothing here: it comes with `HeadSearch` (see below).
// Menu columns (look A, which Valentin approved as Cloud's pattern for a wide menu of a record's deeds) live in every
// `Menu`, not in a chunk of their own, so a menu in columns never shows first as one list: measured 03.12.2026 on main
// 9334f06b3d, main 70 574 bytes (69 810 on 03.12. morning; it grew with #5398 and the head and filter fixes), with
// columns 72 805; the budget takes that and keeps a reserve of 500.
// A menu named by a value keeps the width of the longest value it can show, and `name` stands before its words: that
// lives in every `Menu` too, so its button never changes width on the first choice. Measured 03.12.2026 on main
// 88b9a7690f: 72 805 bytes, with it 73 488 (683 more); the reserve of 500 stays.
// On the phone a head that scrolls away goes whole and its way back carries its deeds (#5418): the watch of such a head
// (loaded with the page's head, gone since #7606) keeps the deeds within reach and the focus on a deed while the
// window turns, and a `Menu wideOnly` closes when the window turns to the phone. Measured 04.12.2026 on main
// b9c439f4cb merged into #5418: 73 888 bytes, with it 74 345 (457 more: 319 the watch, 138 the menu); the reserve stays.
// A foot for the phone only (`Pane footPhoneOnly`) is one attribute every `Pane` writes, read once as the pane is made
// (as a reactive attribute it cost 132). Measured 04.12.2026 on main 36d124deaf: 74 399 bytes, with it 74 455 (56
// more); the reserve stays.
// A disabled `Button` says why (#5565), and the floating main action renders through it: its focusable `aria-disabled`,
// description, hint and form stand-in, which the server's first render and hydration need (the tip loads apart).
// Measured 04.12.2026 on main 1c9b169320 merged into #5565: 74 455 bytes, with it 75 282 (827 more: the reason's
// attributes, the form stand-in and the tip's loader, which a failed load lets the next focus or press retry); the
// reserve stays.
// A table's rows share one menu (`Table menu`, #5514): every `Menu` binds a context area that keeps the browser's menu
// while a row says so and leaves the open marks to the row (`behavior/menu`), and a page layer follows the theme and
// colour of its thing's scope, and of the page around it, while a popup is open (`page-layer`). Measured 04.12.2026 on
// main 5dfbb77f86 and again on d1d494ce43: 75 282 bytes (46 of the reserve left), with #5514 merged 76 126 (844
// more: 420 the layer, 233 the menu, 191 its behaviour); the budget takes the tenth for growing on top.
// While its sidebar is a drawer, a Workspace shows its main action (`primary`) beside the drawer's button in its head
// (#5059): from 768 px nothing floats, and the closed drawer hides the action in the sidebar's name row. Measured
// 04.12.2026 on main 0ffdae7796: 76 126 bytes, with it 76 329 (203 more: the head's copy of the action).
// A menu entry's keycaps come with `menuKeys`, so a menu without shortcuts loads none of their code; the menu only
// reads the entry's `keys`, and a fold names a folded button as assistive technology does (`words`). Measured
// 04.12.2026 on main 30bfa17b6e: 76 126 bytes, with it 76 231 (105 more), and again on main 71ca354a8b: 76 426, with
// it 76 531 (105 more); the reserve stays.
// A hosted "…" (`Menu hosted`) opens from the host's own "…" (`hostedMenus`): every `Menu` can be one, so its registry,
// its hand-over of the focus as it leaves the head, and its open against the host's button with the focus returned there
// (also after a press on the backdrop) load with it. Measured 04.12.2026 on main f4d0682101 (after #5514): 76 223
// bytes, with it 77 264 (1 041 more, as on 9df43779bb and 72b1fbab75); the reserve stays.
// A calculation's row in `Facts` may carry its sign (#5569), seen as "+" or "−" and heard as its word from the ui
// messages. Measured 04.12.2026 on main f4d0682101 (after #5514): 76 223 bytes, with it 76 275 (52 more, as on
// d1d494ce43); the reserve stays.
// A menu entry may stand apart in a palette colour (`accent`), its words included: every `Menu` loads the palette's
// names to check the value. Measured 05.12.2026 on main 9dfc8f6720: 77 624 bytes, with it 77 833 (209 more); the
// reserve stays.
// A pane for a wide screen only says on the phone a note with a title and a way out (`Pane wideOnly` with a note, its
// sign the app's mark), a framed `Button danger` takes the colour of wrong, and a `List` may stand `flush`. Measured
// 05.12.2026 on main 1152cc4586: 77 833 bytes, with it 77 923 (90 more); the reserve stays.
// A ghost button with words that starts a value stands with its words on the text edge (`Button flush`, `Menu flush`):
// one attribute every `Button` and every `Menu` trigger writes. Measured 05.12.2026 on main 582e129804: 77 923 bytes,
// with it 78 015 (92 more); the reserve stays.
// On the phone a context menu is a sheet (`Menu.Context`, a part of every `Menu`): the area answers the long press,
// Shift+F10 and the context menu key itself, opens one menu at a time and gives the focus back to its row, and the
// sheet's head names the deed and the thing. No panel and no sheet module come along (core loads its sheet apart).
// Loading the phone's binding later would drop a long press right after the page went live. Measured 05.12.2026 on
// main c22f5fd26e: 78 015 bytes, with it 80 005 (1 990 more: 1 305 the binding, 685 the menu's level per presentation
// and its head); the reserve stays.
// A password's eye (`Input reveal`: its toggle, its one word in `reveal-messages.ts`) and a code value in mono
// (`Input mono`) are in every `Input`. Measured 05.12.2026 on main after the context menu: 80 005 bytes, with them
// 80 735 (730 more); the reserve stays.
// A `Select multiple` keeps all its values through its form's reset (`defaultValue`), and its words and entries stand in
// their own module that `select-live` shares without a cycle. Measured 05.12.2026 on main 6fb9cab7c0: 80 768 bytes,
// with it 80 838 (70 more, as on 8796938fe4); the reserve stays.
// A FilterBar beside its StatusRow is one pair (`data-pair`): the pane tells it from the toolbars that count themselves
// in, so "+ Filter" ends the status row's row while nothing is set, on the server and live alike (#5791). Measured
// 06.12.2026 on main 309520fa34: 80 838 bytes, with it 80 995 (157 more); the reserve stays.
// A menu entry may carry the state of its thing as a dot (`status`) and quiet words after its name (`aside`), as the
// Code page's version choice has them: entries render in every `Menu`, so they load with it; the colours and the
// stronger words are CSS on the lead's `data-status`, the aside one shared template. Measured 06.12.2026 on main
// 7d81e67b84: 80 995 bytes, with it 81 226 (231 more); the reserve stays.
// `Empty fill` centres a state that is all its place holds (a panel page whose content it replaced): one attribute on
// `Empty`, which every Workspace island loads; its layout is CSS on `data-fill`. Measured 06.12.2026 on main 5a3f608f42:
// 81 226 bytes, with it 81 267 (41 more; `fill || undefined` saved only 2); the reserve stays.
// The assistant's button (`Button variant="ai"`) shows its verb alone, and assistive technology hears whose deed it is
// as its description ("Assistant"/"Assistent", in a catalog of the Button's own, `button-messages.ts`), unless its name
// already says so. Every `Button` carries the check. Measured 06.12.2026 on main 5a3f608f42: 81 226 bytes, with it
// 81 623 (397 more); with `Empty fill` beside it (main 94f1019fca: 81 267) 81 664, again 397 more; the reserve stays.
// That check knows "Assistent" only as a word of its own, also with a short ending ("Assistenten"), never inside a
// longer word ("Assistentenrechte"), and reads the plain words beside the `label`. Measured 06.12.2026 on
// feat/ai-button-verbs 517868ff53: 81 664 bytes, with it 81 754 (90 more); the reserve stays.
// A head folds before the first paint (#5921): the page's head carries the fold (`foldScript`, not in the bundle), each
// `Workspace` sends one line that calls it, and `Bar` and `Tabs` take the script's folds back to their state as the page
// comes alive, keep the focus on a part the reset hides and size a count's room by its figures. Measured 07.12.2026 on
// main 367d62a3c0: 81 754 bytes, with it 81 981 (227 more); the reserve stays.
// A pane with its own head carries that head's deeds at the way back's end on the phone (`Pane backActions`), read
// once for its check and its row. Measured 08.12.2026 on main d1bf5eff02: 81 963 bytes, with it 82 114 (151 more);
// the reserve stays.
// A head's own "…" stands right before its closing ×: a `Button closes` without words takes it from the fold's context
// (`bar-fold-context.ts`, so the button never loads the menu) and `Bar` draws it at its end only while no × took it.
// Measured 09.12.2026 on main af6411ee17: 82 114 bytes, with it 82 200 (86 more); the reserve stays.
// `Pane` is one expression without side effects (`/* @__PURE__ */ Object.assign(PaneColumn, { Split })`, not
// `Pane.Split = …` at the module's top, which kept the column and its split in every island that loads layout.tsx;
// rule `v2-pure-parts`), so this island, which draws no `Pane`, loads neither (#6070). Measured 09.12.2026 on main
// d7fb0c8601: 82 200 bytes, with it 67 897 (14 303 fewer); the budget drops by that, the reserve stays.
// An empty detail place can give its width to the list (`Workspace detailEmpty.widen`), whose rows then stand on one
// line; the island loads only the column's context for it, since #6070 no longer the split. Measured 09.12.2026 on main
// 875285e978: 67 897 bytes, with it 67 920 (23 more); the reserve stays.
// A menu at a field's end (a search's filter) keeps that field open while it is open (`data-held`, #6134): the menu marks
// the field it stands in, so a head's search on the phone no longer folds and takes the menu's sheet with it. Measured
// 09.12.2026 on main 3e519a9b4a: 67 920 bytes, with it 67 978 (58 more); the reserve stays.
// A stacked context column opens as a drawer from its `Button opensSide` (#6194): the button marks itself, and the
// workspace answers every such button with one listener (attach.tsx); the drawer loads with the live parts. Measured
// 09.12.2026 on main c4810efd4b: 67 978 bytes, with it 68 033 (55 more); the reserve stays.
// A bottom submenu measures the room for both levels before they appear. Nav keeps a busy refresh icon turning
// until it finishes a full turn, even if the request settles before the first frame. Both ship with the controls.
// Measured 16.12.2026 on main 5cb9de7abd: 67 846 bytes, with both 69 248 (1 402 more). The reserve stays.
// Workspace reacts to a changed sidebar state and settles a newly mounted bar before paint.
// Measured 17.12.2026 on 4523521ed2: 69 441 bytes, with both 69 508 (67 more). The reserve stays.
// Nav's search includes Input. The subtle variant marks its unit, keeps an empty field visible and focuses the
// native control on a click beside it. Measured 17.12.2026 on b15943574f at 69 508 bytes, with it 69 831 (+323).
// The tip of a symbol: every button carries `data-k2-tip`, and the first one starts the page's one listener (549 B; the
// tip itself loads with the first hover). Measured 23.12.2026: 69 651 bytes, with it 70 718 (1 067 more). The reserve stays.
// A long menu without named groups says so once in the console (448 B), and the menu hands it its entries. Measured
// 23.12.2026: 70 718 bytes, with it 71 354 (636 more). The reserve stays.
// A separator in a menu is keyed by the entry after it, so a section that arrives in an open menu moves no entry and the
// focus stays (#6739). Every `Menu` draws its entries this way. Measured 25.12.2026 on main 99dee43cf3: 71 664 bytes,
// with it 71 727 (63 more). The reserve stays.
// An open menu stays on its side of the button while the page moves a little, and a second right-click finds the side
// anew (#6799). Every `Menu` needs this. Measured 27.12.2026 against main 63599a4f5f: 71 733 bytes, with it 72 607 (874
// more). The reserve stays.
// A button that names a changing day or number keeps its width (`evenDigits`, a class on its words). Measured 27.12.2026
// against main 9a83476bd8: 72 607 bytes, with it 72 636 (29 more). The reserve stays.
// A button as wide as the longest words it can show (`reserve`): measured 28.12.2026 against main 7b249890de: 72,695 B,
// with it 72,817 B (122 more).
// A column that an island draws in a split of the server's page takes the width of its place, and every place that asks
// for the column beside a line finds it through the island (#7547, `seam-pane.ts`). Every `Pane` needs this at once: one
// that took its width later would jump. Measured 01.01.2027: 73 888 bytes, with it 74 762 (874 more).
// A mouse at rest never changes the choice in a menu (#7205): the page listens to the mouse from before a menu opens
// (`behavior/resting-mouse.ts`). Every `Menu` needs this. Measured 29.12.2026 on top of main 7d43b33dcc: 72 817
// bytes, with it 73 650 (833 more). No reserve is left, as before.
// Safari from 15.4 (#7493): popovers, modal dialogs and what is visible go through small helpers of their own, because
// it lacks the calls. Measured 01.01.2027 against main 45f2703c11: 73 898 bytes, with it 74 540 (642 more), and 12 for
// asking for the open dialog. Together with the column of an island (#7547) it is 75 581 bytes, 148 more than both limits
// allow: each change alone also let the minifier write the same other files shorter, above all `v2/menu.tsx`, and that
// saving counts only once. No reserve is left.
// Every head has one height (#7606): tabs without room move closer together before one goes into "Mehr", and a hidden
// "…" gives its focus back to the button it held. The watch of a head that scrolled away is gone. Measured 02.01.2027
// against main 20c54e73a5: 75 581 bytes, with the tabs 75 715 (134 more), and 16 for the focus. No reserve is left.
const leanBudget =
  Math.ceil(64_453 * 1.1) +
  305 /* head block, measured 28.11.2026 on 1574c0a269 */ +
  60 /* the clearing × of a searched Select and the tabs at a head's end together, measured 23.12.2026: 69 904 bytes */ +
  1_601 +
  683 +
  457 +
  56 +
  827 +
  500 +
  Math.ceil(844 * 1.1) +
  203 +
  105 +
  1_041 +
  52 +
  209 +
  90 +
  92 +
  1_990 +
  730 +
  70 +
  157 +
  231 +
  41 +
  397 +
  90 +
  227 +
  151 +
  86 -
  14_303 +
  23 +
  58 +
  55 +
  1_402 +
  67 +
  323 +
  1_067 +
  22 /* `still` on Input, which Nav's search brings: 72 607 bytes without it, 72 666 with it, measured 27.12.2026 */ +
  100 /* these changes with those of the task detail in one build, measured 23.12.2026: 71 046 bytes */ +
  636 +
  63 +
  874 +
  29 +
  122 +
  833 +
  874 /* the width of a column in an island of its own (#7547), see above */ +
  255 /* what a `Setting` asks of its Input (the unit in the name, a secret), which Nav's search brings: 73 633 bytes without it, 73 888 with it, measured 01.01.2027 */ +
  654 /* the helpers for Safari from 15.4 (#7493), see above */ +
  148 /* what both of them saved in the same files, see above */ +
  150; /* the tabs and the "…" of a head of one height (#7606), see above */

test("an island with a Workspace, a Nav and a Menu loads no tree and no menu panel, and stays under its measure", async () => {
  const modules = await islandModules(lean);
  expect(modules["intl/messages.ts"]).toBeUndefined();
  expect(modules["v2/media-mark.tsx"]).toBeUndefined();
  expect(modules["internal/reveal-in-scroller.ts"]).toBeUndefined();
  expect(modules["layout/settings-messages.ts"]).toBeUndefined();
  expect(Object.keys(modules).filter((name) => /^(?:inputs\/icon-|icons\/)/.test(name))).toEqual([]);
  const total = Object.values(modules).reduce((sum, bytes) => sum + bytes, 0);
  console.info(`Workspace, Nav and Menu: ${total} bytes of packages/ui/src (budget ${leanBudget})`);
  expect(
    Object.keys(modules).filter((module) =>
      [
        "v2/nav-tree.tsx",
        "v2/menu-panel.tsx",
        // the other behaviours' words (sorting, moving, lists, trees); this island says only `core-messages.ts`
        "v2/behavior/messages.ts",
        "v2/head-search.tsx",
        "v2/nav-drop.ts",
        "v2/row-drag.ts",
        "v2/accent.ts",
        "surfaces/person-color.ts",
        "v2/board.tsx",
        "v2/behavior/board.tsx",
        "v2/behavior/virtual.ts",
        "v2/virtual-list.tsx",
        "v2/virtual-messages.ts",
      ].includes(module),
    ),
  ).toEqual([]);
  expect(total).toBeLessThanOrEqual(leanBudget);
}, 60_000);

// A page's own accent (its contrast work: the primary's ink, the colour as text, a bar's quiet tone, the primary's
// edge) comes with `pageAccent`; `Workspace accent` only sets the values it made. Worked out in the Workspace itself it
// cost every island with a Workspace 1.1 KB (#4567).
test("pageAccent brings the page accent along", async () => {
  const modules = await islandModules(
    `import { Menu, Nav, pageAccent, Workspace } from ${v2Index};\nconsole.log(Menu, Nav, pageAccent, Workspace);\n`,
  );
  expect(modules["v2/accent.ts"]).toBeGreaterThan(800);
}, 60_000);

// A person on a button (`Button avatar`) is an `Avatar` the page passes in, so the face (its initials, its picture, the
// colour of the person) comes with `Avatar`: a button that drew the face itself cost every island 1 KB (28.11.2026).
test("Avatar brings the face along, and a button without a person loads none of it", async () => {
  const [lean, face] = await Promise.all([
    islandModules(`import { Button, Menu, Nav, Workspace } from ${v2Index};\nconsole.log(Button, Menu, Nav, Workspace);\n`),
    islandModules(`import { Avatar, Button, Menu, Nav, Workspace } from ${v2Index};\nconsole.log(Avatar, Button, Menu, Nav, Workspace);\n`),
  ]);
  expect(lean["surfaces/person-color.ts"]).toBeUndefined();
  expect(face["surfaces/person-color.ts"]).toBeGreaterThan(0);
  expect(face["v2/marks.tsx"]! - (lean["v2/marks.tsx"] ?? 0)).toBeGreaterThan(400);
}, 60_000);

// A head's search (`HeadSearch`: its symbol, its overlay, "/", its words and its held menu) comes with the part that
// places it, as the tree and the panel do: an island whose head has no search loads none of it.
test("HeadSearch brings the head search along", async () => {
  const modules = await islandModules(
    `import { HeadSearch, Menu, Nav, Workspace } from ${v2Index};\nconsole.log(HeadSearch, Menu, Nav, Workspace);\n`,
  );
  expect(modules["v2/head-search.tsx"]).toBeGreaterThan(0);
}, 60_000);

test("Cells brings its cells along, and an island without Cells loads none of them", async () => {
  const [light, cells] = await Promise.all([
    islandModules(lean),
    islandModules(`import { Cells, Menu, Nav, Workspace } from ${v2Index};\nconsole.log(Cells, Menu, Nav, Workspace);\n`),
  ]);
  expect(cells["v2/layout.tsx"]! - (light["v2/layout.tsx"] ?? 0)).toBeGreaterThan(0);
}, 60_000);

// A field (its frame: label line, deed, message) and a setting ("geändert · vorher …", its catalog) come with `Field`
// and `Setting`, never with the `Input` a nav's search uses: `Field.Row` is attached with a pure `Object.assign`, as
// `Avatar.Stack` is, since a top-level `Field.Row = …` kept the whole frame in every island (#4223, 2.3 KB). The
// quota of a nav comes with `NavQuota`.
test("Field, Setting and NavQuota bring their parts along, and a nav with its search loads none of them", async () => {
  const [lean, parts] = await Promise.all([
    islandModules(`import { Menu, Nav, Workspace } from ${v2Index};\nconsole.log(Menu, Nav, Workspace);\n`),
    islandModules(
      `import { Field, Menu, Nav, NavQuota, Setting, Workspace } from ${v2Index};\nconsole.log(Field, Menu, Nav, NavQuota, Setting, Workspace);\n`,
    ),
  ]);
  expect(lean["v2/setting-messages.ts"]).toBeUndefined();
  expect(parts["v2/setting-messages.ts"]).toBeGreaterThan(0);
  // the frame of a field is more than 1.5 KB of `controls.tsx`, and the quota more than 300 B of `components.tsx`
  expect(parts["v2/controls.tsx"]! - (lean["v2/controls.tsx"] ?? 0)).toBeGreaterThan(1500);
  expect(parts["v2/components.tsx"]! - (lean["v2/components.tsx"] ?? 0)).toBeGreaterThan(300);
}, 60_000);

test("navTree and menuPanel bring the tree and the panel along", async () => {
  const modules = await islandModules(
    `import { menuPanel, Menu, Nav, navTree, Workspace } from ${v2Index};\nconsole.log(Menu, Nav, Workspace, navTree, menuPanel);\n`,
  );
  expect(modules["v2/nav-tree.tsx"]).toBeGreaterThan(0);
  expect(modules["v2/menu-panel.tsx"]).toBeGreaterThan(0);
}, 60_000);

// A place that takes a dragged row comes with `navDrop`, as the tree and the panel do: a `Nav` that takes nothing
// loads none of it. The carried value (`row-drag.ts`, a few lines) is no part of its own: it rides along with `Row`
// (whose `drag` sets it) and with `navDrop` (which reads it).
test("navDrop brings the drop of a sidebar place along", async () => {
  const modules = await islandModules(
    `import { Menu, Nav, navDrop, Workspace } from ${v2Index};\nconsole.log(Menu, Nav, navDrop, Workspace);\n`,
  );
  expect(modules["v2/nav-drop.ts"]).toBeGreaterThan(0);
  expect(modules["v2/row-drag.ts"]).toBeGreaterThan(0);
}, 60_000);

test("Table keeps its editing controls out of the first render", async () => {
  const modules = await islandModules(`import { Table } from ${v2Index};\nconsole.log(Table);\n`);
  expect(modules["v2/content.tsx"]).toBeGreaterThan(0);
  for (const name of ["table-edit-live.tsx", "table-edit-position.ts", "date-picker.tsx", "select-live.tsx"])
    expect(modules[`v2/${name}`]).toBeUndefined();
}, 60_000);

test("a List of Rows that can be dragged loads no drop of a sidebar place", async () => {
  const modules = await islandModules(`import { List, Row } from ${v2Index};\nconsole.log(List, Row);\n`);
  const total = Object.values(modules).reduce((sum, bytes) => sum + bytes, 0);
  console.info(`List and Row: ${total} bytes of packages/ui/src`);
  expect(modules["v2/behavior/virtual.ts"]).toBeUndefined();
  expect(modules["v2/virtual-list.tsx"]).toBeUndefined();
  expect(modules["v2/virtual-messages.ts"]).toBeUndefined();
  expect(modules["v2/nav-drop.ts"]).toBeUndefined();
  expect(modules["v2/row-drag.ts"]).toBeGreaterThan(0);
}, 60_000);

// A board (its grid, its drag and drop, its sizes and its words) comes with `Board`: a page without one loads none of it.
test("Board brings the board along, and only it", async () => {
  const modules = await islandModules(`import { Board } from ${v2Index};\nconsole.log(Board);\n`);
  expect(modules["v2/board.tsx"]).toBeGreaterThan(0);
  expect(modules["v2/behavior/board.tsx"]).toBeGreaterThan(0);
  expect(modules["v2/nav-tree.tsx"]).toBeUndefined();
}, 60_000);

// A bound Button adds only its busy reading, a press taken before its watcher loads and a hook that loads its failure
// watcher after mount; the watcher, the page lookup, failure copy and toast rendering never ship in the island itself.
// Measured 02.12.2026 (Bun 1.4.4, minified, with the shared-row disable): 4,010 B of this package with the Button, plus a tenth for
// growing, as the lean budget above (before the binding, on a0f0b611f8: 3,629 B). Measured 04.12.2026 on fix/ui-fab-disabled
// (main 83c2d20cf1: 4,247 B): 4,843 B with a disabled reason, its SSR attributes (focusable `aria-disabled`, its
// description and hint, a disabled link's role and tab stop) and its lazy tip; the tip itself loads on demand. Measured
// again 04.12.2026 on fix/ui-fab-disabled: 5,187 B, as a disabled submit button with its reason sends no form (its
// unseen disabled stand-in takes Enter), a press before the tip loads opens it, and the tip on its way waits in a
// Suspense of its own instead of the page's. Since 04.12.2026 the tip loads through a signal instead of `lazy` and that
// Suspense, which suspends nothing and spares a Chat island Solid's Suspense (1,085 B): 5,352 B, within the budget. A
// failed load is retried by the next focus or press, and a press counts only for the reason it saw: 5,395 B.
// Measured 06.12.2026 on main 5a3f608f42: 5,489 B; with the assistant's description of `variant="ai"` (its check, the
// locale and the Button's own one-word catalog instead of the whole ui catalog) 6,001 B (512 more). Measured again on
// feat/ai-button-verbs fcdaa3de47: 6,093 B, as the check knows the word only as a word of its own; within the budget.
// A `Button opensSide` marks itself for its split's rule and the workspace's drawer (#6194): measured 09.12.2026 on
// main c4810efd4b: 6,188 B, with it 6,243 B (55 more).
// The tip of a symbol instead of the browser's title (its listener 549 B, the button's words for it 165 B): measured
// 23.12.2026: 6,184 B, with it 6,898 B (714 more).
// Words with a changing day or number keep their width (`evenDigits`, a class on the label): measured 27.12.2026 against
// main 9a83476bd8: 6,948 B, with it 6,977 B (29 more). The reserve stays.
// A button as wide as the longest words it can show (`reserve`, one attribute that the stylesheet draws): measured
// 28.12.2026 against main 7b249890de: 6,977 B, with it 7,088 B (111 more).
const buttonBudget = Math.ceil(5_187 * 1.1) + 512 + 55 + 714 + 29 + 111;
for (const bound of [false, true])
  test(`a Button ${bound ? "bound to a mutation" : "alone"} keeps failure reporting lazy and within its measure`, async () => {
    const source = bound
      ? `import { Button } from ${v2Index};\nconsole.log(() => Button({ children: "Save", mutation: { status: () => "idle", settledAt: () => null, retry: async () => "dropped" }, action: () => {} }));\n`
      : `import { Button } from ${v2Index};\nconsole.log(Button);\n`;
    const modules = await islandModules(source);
    const total = Object.values(modules).reduce((sum, bytes) => sum + bytes, 0);
    console.info(
      `Button ${bound ? "bound" : "alone"}: ${total} bytes of packages/ui/src (budget ${buttonBudget})`,
      modules["v2/button.tsx"],
    );
    expect(total).toBeLessThanOrEqual(buttonBudget);
    for (const module of ["v2/toast.tsx", "v2/toast-host.ts", "v2/behavior/toast.tsx", "v2/button-failure.ts", "v2/overlay-messages.ts"])
      expect(modules[module], module).toBeUndefined();
  }, 60_000);

// Guard (#6121): a page that offers the Lightbox carries only its shell; the frame comes with its own chunk when one
// opens, and the renderers of PDFs and text in a further one when such a file shows. Both measures hold, so neither the
// shell nor the frame grows unnoticed; a v1 module in the frame other than the listed helpers fails too.
const lightbox = `import { Lightbox } from ${v2Index};\nconsole.log(Lightbox);\n`;
// Minified with Bun 1.4.4. The shell keeps its original allowance. The frame now includes embedded
// controls, a bounded file reader, file navigation and printing. The table and PDF engines load separately. Measured
// 23.12.2026 for the flat viewer: shell 14,280 B, frame 70,423 B (type signs, the picture surface with its own scale
// menu, the file list, tools in the head or on a strip of their own). With the motif of a frame that failed to load
// (1.8 KB) and the tip of its button (715 B) the shell measured 16,817 B the same day. Measured 24.12.2026 with its place
// above an open dialog (#6703): frame 73,985 B. Measured 27.12.2026 with Enter in its fields kept from a form around
// the viewer (#7032): frame 77,940 B, 245 B of it for that rule. Measured 28.12.2026 with the panel on the right (#7013):
// frame 89,264 B, 4,660 B of it for the panel and the facts, 1,336 B for the names of the file kinds, and the rest for
// the sheet from below, the words, and the state of the panel. Measured 28.12.2026 with two fingers that zoom the file
// (#6893): frame 93,918 B, 2,054 B of it for the gestures and the rest for the ground around a file and what one finger
// does with a file on it.
// The shell measured 18,307 B on 01.01.2027; with the helpers for Safari from 15.4 (#7493) 19,128 B, 821 B more.
const lightboxShellBudget = Math.ceil(16_817 * 1.1) + 821;
const lightboxFrameBudget = Math.ceil(93_918 * 1.05);
/** The shared modules a lightbox can use, including the sentence in a failed preview. */
const frameHelpers = [
  "content/FileTypeIcon.tsx",
  "content/file-kind.ts", // the kind of a file in words, as the lists of files name it
  "content/file-list-messages.ts",
  "content/file-view-preview.ts",
  "internal/focus-return.ts",
  "internal/menu-groups.ts", // the scale menu
  "internal/motif-frame.tsx", // Failed draws its motif
  "internal/open-layers.ts", // the viewer above a dialog
  "internal/resume-video.ts", // a video whose address was renewed
  "internal/state-drawings.ts",
  "internal/state-sentence.tsx",
  "internal/top-layer.ts", // what is open above the viewer
  "internal/truncated-title.ts",
  "internal/words.ts", // what a Button asks of its name
  "surfaces/Skeleton.tsx", // createDelayedLoading
];
test("a Lightbox brings only its shell to the page, and its frame within its measure when it opens", async () => {
  const [shell, frame] = await Promise.all([islandModules(lightbox), islandModules(lightbox, "v2/lightbox-frame.tsx")]);
  const sum = (modules: Record<string, number>) => Object.values(modules).reduce((total, bytes) => total + bytes, 0);
  console.info(
    `Lightbox shell: ${sum(shell)} bytes (budget ${lightboxShellBudget}); frame: ${sum(frame)} bytes (budget ${lightboxFrameBudget})`,
    frame,
  );
  expect(shell["v2/lightbox-frame.tsx"]).toBeUndefined();
  expect(sum(shell)).toBeLessThanOrEqual(lightboxShellBudget);
  expect(sum(frame)).toBeLessThanOrEqual(lightboxFrameBudget);
  for (const modules of [shell, frame]) {
    expect(modules["v2/lightbox-table.tsx"]).toBeUndefined();
    expect(modules["v2/lightbox-text.tsx"]).toBeUndefined();
    expect(modules["v2/lightbox-print.ts"]).toBeUndefined();
    const outside = Object.keys(modules).filter((module) => !module.startsWith("v2/") && !module.startsWith("intl/"));
    expect(outside.filter((module) => !frameHelpers.includes(module))).toEqual([]);
  }
  for (const renderer of ["content/FileView.tsx", "content/PdfViewer.tsx", "content/VideoPlayer.tsx", "v2/lightbox-pdf.tsx"])
    expect(frame[renderer], renderer).toBeUndefined();
}, 60_000);

// The PDF chunk includes search, rotation, thumbnails and print layouts for mixed page sizes. Measured 23.12.2026 with
// the page column in the head and the scale menu: 23,252 B. Measured 27.12.2026 with a newer state of the shown document,
// which loads behind the pages and takes their place (#7018): 26,856 B. Measured 28.12.2026 with the small pages in the
// two columns of the panel, which draw only what is near the view (#7013): 29,483 B.
// Measured 28.12.2026 with two fingers that hold the pages while they zoom (#6893): 31,439 B, 974 B of it for the
// ground around the pages, 239 B for the part under the fingers, and 710 B for drawing only after they let go.
// The host serves pdf.js as a separate file.
const lightboxPdfBudget = Math.ceil(31_439 * 1.05);
test("a PDF in the Lightbox brings its pages without a v1 viewer, within their measure", async () => {
  const pages = await islandModules(lightbox, "v2/lightbox-pdf.tsx");
  const sum = Object.values(pages).reduce((total, bytes) => total + bytes, 0);
  console.info(`Lightbox PDF pages: ${sum} bytes (budget ${lightboxPdfBudget})`, pages);
  expect(pages["v2/lightbox-pdf.tsx"]).toBeGreaterThan(0);
  expect(sum).toBeLessThanOrEqual(lightboxPdfBudget);
  for (const viewer of ["content/PdfViewer.tsx", "content/PdfPages.tsx", "actions/Toolbar.tsx"])
    expect(pages[viewer], viewer).toBeUndefined();
}, 60_000);
