import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { buildIslands } from "../../../../../../packages/ssr/src/build";
import { islandIdFromFile } from "../../../../../../packages/ssr/src/island-id";
import { transform } from "../../../../../../packages/ssr/src/transform";

// No shared per-island budget mechanism exists on origin/main. The actual Chat
// production graph fell from 1,656,362 bytes (entry 841,920) to 1,264,263
// (entry 486,732). Keep a small margin, plus a separate static-import guard.
const ENTRY_BUDGET = 500 * 1024;
const STATIC_BUDGET = 1280 * 1024;
// The v2 islands of the full page and of the side panel, each with its own frame: v1's closure without v1's frame,
// plus @k2b/ui v2 and its behaviour layer (measured 1,621,741 bytes on 27.11.2026 with Info, Shared and the discussions
// on demand). Since 03.12.2026 each draws the chats as a `VirtualList` and loads only its own frame: on the same base,
// where the one v2 island measured 1,644,789 bytes, the page measured 1,657,439 (+12,650) and the panel 1,654,101
// (+9,312); the virtual list, its paging and its states make that. A small margin as above; each island stays within
// it on its own. On 04.12.2026 (#5538, Bun 1.4.4) a list hands the focus of a removed row to its neighbour, in
// `List` and `VirtualList`, which Chat draws: on the same main (30116f1730) the page measured 1,670,090 bytes and
// 1,674,402 with it (+4,312), the panel 1,666,366 and 1,670,678 (+4,312). Per module, measured on main a71877fc34:
// row-focus.js 3,453, virtual-list.js 635, content.js 225, and 71 for its words, which now live in row-focus.ts.
// Since 04.12.2026 a record's head can page (`RecordHead pager`): Chat's heads are record heads, so the pager's steps
// and words come along although Chat does not page. Its keys load only where a pager stands, which took the pager
// module in this graph from 3,136 to 1,602 bytes; its markup, its words (514) and the head's room for it (424) stay,
// about 2.5 KB. On main 3022dfbced with the pager the page measured 1,677,165 bytes and the panel 1,673,441, within
// the budget above, which stays.
// A table's rows share one menu (#5514), and a page layer follows the theme of its thing's scope while a popup is open:
// measured 04.12.2026 on main d1d494ce43, the page 1,678,376 and the panel 1,674,652 bytes; with #5514 merged
// 1,680,189 and 1,676,465 (+1,813 each). The budget takes that share and a tenth.
// A `List` the keyboard walks (#5571: keys, levels with their arrow, a choice with DataTable's rules) comes along too:
// measured 04.12.2026 (Bun 1.4.4) on main 0ffdae7796, the page 1,680,189 and the panel 1,676,465 bytes; with #5571
// merged 1,685,707 and 1,681,983 (+5,518 each). The budget takes that share.
// A page swap started from a search field keeps the field and its words (#5635; what it carries loads only then):
// measured 04.12.2026 (Bun 1.4.4) on main f4d0682101, the page 1,685,902 and the panel 1,682,178 bytes; with #5635
// 1,687,215 and 1,683,491 (+1,313 each). The budget takes that share.
// A menu entry's keys are words or keycaps, and a bar's "…" names a folded button as assistive technology does
// (#4220: the accessible name, its watched attributes, the keycaps' variants): measured 04.12.2026 (Bun 1.4.4) on main
// 4d21cf4f16, the page 1,687,419 and the panel 1,683,695 bytes; with #4220 1,688,276 and 1,684,552 (+857 each). The
// budget takes that share.
// A hosted "…" (`Menu hosted`, #5638) opens from the shell's "…": every `Menu` brings its registry, its hand-over of the
// focus and its open against the host's button; the page also brings the shell's side. Measured 04.12.2026 (Bun
// 1.4.4) on main f4d0682101, the page 1,685,902 and the panel 1,682,178 bytes; with #5638 merged 1,687,465 (+1,563)
// and 1,683,461 (+1,283). The budget takes the page's share.
// A `List` the keyboard walks takes the focus itself and hands it to its row, without scrolling after a press outside
// its rows: measured 05.12.2026 (Bun 1.4.4) on main 04ee2ab28c, the page 1,690,329 and the panel 1,686,325 bytes; with
// the change 1,690,646 and 1,686,642 (+317 each). The budget takes that share.
// Mutations end their calls on a back/forward cache restore through the page-restore listener that queries use, so the
// page carries one `pageshow` listener: measured 08.12.2026 (Bun 1.4.4) on main 9cb8d7d3ec, the page 1,690,926 and the
// panel 1,686,973 bytes; with the change 1,691,093 and 1,687,138 (+167, +165). The budget takes the page's share.
// An app reveals and focuses a row by its key (`RowsHandle`, #5984), also one that comes in the same update and one
// below a sticky group head; a list may keep no place, and a retry keeps the focus on the end row: measured 08.12.2026
// (Bun 1.4.4) on main 3dc2003486, the page 1,691,093 and the panel 1,687,138 bytes; with the change 1,691,984 and
// 1,688,029 (+891 each). The budget takes that share. This measurement ran on the test VM, whose build of the same
// commit comes out about 3 bytes larger than CI's (main measured 3 over its budget there and passes in CI); the cause
// is not known, so the share is the difference of two runs on one machine.
// A `VirtualList` or a windowed `Table` that is hidden when an app reveals a row (a phone's list behind an open entry)
// reveals it once it shows: measured 08.12.2026 (Bun 1.4.4) on the test VM on main 693747ebfc, the page 1,691,984 and the
// panel 1,688,029 bytes; with the change 1,692,191 and 1,688,236 (+207 each). The budget takes that share.
// A `VirtualList` draws its loading rows in the app's row shape (`loadingRow`) at the app's row height (`rowHeight`),
// a retry that brings its page focuses the first row it brought, and an arrow key keeps the row below a sticky group
// head: measured 08.12.2026 (Bun 1.4.4) on the test VM on #5984's head 05e03ddce8, the page 1,691,984 and the panel
// 1,688,029 bytes; with the change 1,693,126 and 1,689,171 (+1,142 each). The budget takes that share.
// `Loading` brings its parts for an own drawing, `Loading.Text` and `Loading.Lead` (#5999): Chat draws `Loading`
// itself, so its parts come along as members of it; the lists inside @k2b/ui draw their rows without them. Measured
// 08.12.2026 (Bun 1.4.4) on the test VM on main c80201f46e, the page 1,691,984 and the panel 1,688,029 bytes; with
// the change 1,692,619 and 1,688,664 (+635 each). The budget takes that share.
// A retried page's first row comes into view only while it still shows in the frame after the page came, so a scroll in
// that moment stands (#6026): measured 08.12.2026 (Bun 1.4.4) on the test VM on main 5ebdd39c7d, the page 1,693,003
// and the panel 1,689,048 bytes; with the change 1,693,353 and 1,689,398 (+350 each). The budget takes that share.
// A record's head can stand in one line while a column under it scrolls (RecordHead condense; the motion loads as a
// chunk of its own once a head condenses): measured 08.12.2026 (Bun 1.4.4) on the test VM on main 82dcd35ed7, the page
// 1,694,269 and the panel 1,690,314 bytes; with the change 1,695,006 and 1,691,051 (+737 each). The budget takes that share.
// The main deed's twin leaves a record's head on the phone where the workspace's floating button stands for it, and one
// that held the focus hands it to its head's "…" (bar-fold.ts): measured 08.12.2026 (Bun 1.4.4) on the test VM on main
// 9066f51cb9, the page 1,695,006 and the panel 1,691,051 bytes; with the change 1,695,814 and 1,691,859 (+808 each). The
// budget takes that share.
// A record's head draws the record's way under its facts (`RecordHead steps`, so `Steps`, its measure and its words
// come with every head): measured 08.12.2026 (Bun 1.4.4) on the test VM on main ae2d46cf74, the page 1,695,814 and the
// panel 1,691,859 bytes; with the change 1,699,530 and 1,695,575 (+3,716 each). The budget takes that share.
// A pane with its own head carries that head's deeds at the way back's end on the phone (`Pane backActions`): measured
// 08.12.2026 (Bun 1.4.4) on the test VM on main d1bf5eff02, the page 1,699,400 and the panel 1,695,445 bytes; with the
// change 1,699,609 and 1,695,654 (+209 each). The budget takes that share.
// A record's deeds stand with their words under its facts (`RecordHead deeds`, with their copies for a head in its one
// line): measured 09.12.2026 (Bun 1.4.4) on the test VM on main 5f8bf2a2e1, the page 1,699,544 and the panel 1,695,589
// bytes; with the change 1,700,041 and 1,696,086 (+497 each). The budget takes that share.
// A head's own "…" stands right before its closing × (a `Button closes` without words sets it before itself):
// measured 09.12.2026 (Bun 1.4.4) on the test VM on main af6411ee17, the page 1,700,041 and the panel 1,696,086 bytes;
// with the change, its fold context in a module of its own, 1,700,418 and 1,696,463 (+377 each). The budget takes that
// share.
// A `Pane.Split` that is all its column holds takes the column's height, and each of its panes scrolls on its own: the
// column learns from the split what it renders (`data-split-only`, #6070). Measured 09.12.2026 (Bun 1.4.4) on the test
// VM on main d7fb0c8601, the page 1,700,423 and the panel 1,696,468 bytes; with the change 1,700,719 and 1,696,764
// (+296 each). The budget takes that share.
// An empty detail place can give its width to the list before it, whose rows then stand on one line (`Workspace
// detailEmpty.widen`): measured 09.12.2026 (Bun 1.4.4) on the test VM on main 875285e978, the page 1,700,719 and the
// panel 1,696,764 bytes; with the change 1,700,861 and 1,696,906 (+142 each). The budget takes that share.
// A menu at a field's end (a search's filter) keeps that field open while it is open (`data-held`, #6134), and the head's
// search no longer watches for it: measured 09.12.2026 (Bun 1.4.4) on the test VM on main 3e519a9b4a, the page 1,701,058
// and the panel 1,697,103 bytes; with the change 1,701,114 (+56) and 1,696,882 (-221). The budget takes the page's share.
// A capability manifest names an operation's meaning revision (#6139); Chat loads the manifest schemas with the
// capability contracts (#6163): measured 09.12.2026 (Bun 1.4.4) on the test VM on main 22ea77e8e7, the page 1,701,154
// and the panel 1,696,922 bytes; with the change 1,701,207 and 1,696,975 (+53 each). The budget takes that share.
// Chat calls capabilities through their light contracts and loads the manifest schemas only with the first catalog
// (#6163): measured 09.12.2026 (Bun 1.4.4) on the test VM on main e00b54dd37, the page 1,701,207 and the panel 1,696,975
// bytes; with the change 1,684,387 and 1,680,155 (-16,820 each). The budget gives that back.
// A stacked context column opens as a drawer from its `Button opensSide` (#6194; the split's rule, the button's mark and
// the workspace's one listener): measured 09.12.2026 (Bun 1.4.4) on the test VM on main c4810efd4b, the page 1,684,380
// and the panel 1,680,148 bytes; with the change 1,684,608 and 1,680,376 (+228 each). The budget takes that share.
// A live socket reloads the page for an ended sign-in too (`SESSION_EXPIRED` or `session_expired`): measured 09.12.2026
// (Bun 1.4.4) on the test VM on main 7caf076e1a, the page 1,684,608 and the panel 1,680,376 bytes; with the change
// 1,684,633 and 1,680,401 (+25 each). The budget takes that share.
// A VirtualList's `rowHeight` is its slots' least height (#6158; a port's own narrow rows stand from the server's markup
// on): measured 09.12.2026 (Bun 1.4.4) on the test VM on main 32962dcd36, the page 1,684,633 and the panel 1,680,401
// bytes; with the change 1,684,698 and 1,680,466 (+65 each). The budget takes that share.
// A VirtualList's generic loading rows take the rows' shape (`loadingShape`, #6138): measured 09.12.2026 (Bun 1.4.4) on
// the test VM on main 561c3b8bd9, the page 1,684,705 and the panel 1,680,473 bytes; with the change 1,684,727 and
// 1,680,495 (+22 each). The budget takes that share.
// A chip with an icon draws no status dot and a section's last row fills to its line (#6225): measured 09.12.2026 in CI
// (run 48360526511, Bun 1.4.4), the page 1,684,714 bytes against 1,684,704. The budget takes that difference.
// Pane default previews and the Code versions pane frame (#6228): measured 09.12.2026 in CI (run 48403649512,
// Bun 1.4.4), the page 1,684,928 bytes against 1,684,736 (+192). The budget takes exactly that difference.
// A Nav fold may start open (`open`): measured 11.12.2026 in CI (Bun 1.4.4), the page 1,684,938 bytes (run 48846749623)
// against 1,684,914 on main 8dc2d15b2f (run 48845247560, +24). The budget takes exactly that difference.
// A field button names itself by its label and its visible value and describes a required state in words (#6448):
// measured 12.12.2026 in CI (Bun 1.4.4) on main 7377d7e86c, the page 1,685,429 bytes (run 49011791634) against
// 1,684,938 (run 49009546223, a CSS-only change, +491). The budget takes exactly that difference.
// Shared UI keeps the record header stable as metadata wraps and distinguishes single selections (#6457).
// On the test VM (Bun 1.4.4), we measured 7a2a5757f5, then rebuilt without its UI changes for main f86890a85a.
// The page grew from 1,685,438 to 1,685,663 bytes and the panel from 1,681,206 to 1,681,431 (+225 each).
// CI measured 1,685,654 bytes for the page on 7a2a5757f5 (run 49122597769).
const V2_STATIC_BUDGET =
  1640 * 1024 +
  Math.ceil(1_813 * 1.1) +
  5_518 +
  1_313 +
  857 +
  1_563 +
  317 +
  167 +
  891 +
  207 +
  1_142 +
  635 +
  350 +
  737 +
  808 +
  3_716 +
  209 +
  497 +
  377 +
  296 +
  142 +
  56 +
  53 -
  16_820 +
  228 +
  25 +
  65 +
  22 +
  10 +
  192 +
  24 +
  491 +
  225;

for (const island of ["ChatWorkspace.island.tsx", "ChatWorkspaceV2.island.tsx", "ChatPanelV2.island.tsx"])
  test(`Chat keeps dialogs, subpages, YAML and dictation outside the initial JS of ${island}`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "chat-bundle-budget-"));
    const entry = resolve(import.meta.dir, island);
    try {
      const result = await Bun.build({
        entrypoints: [entry],
        outdir: directory,
        target: "browser",
        conditions: ["browser", "production"],
        define: { "process.env.NODE_ENV": '"production"' },
        minify: true,
        splitting: true,
        metafile: true,
        plugins: [
          {
            name: "chat-budget-solid",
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
      if (!result.success || !result.metafile) throw new AggregateError(result.logs, "Chat budget build failed");
      const outputs = new Map(Object.entries(result.metafile.outputs).map(([path, value]) => [basename(path), value]));
      const first = [...outputs].find(([, output]) => output.entryPoint && resolve(output.entryPoint) === entry);
      if (!first) throw new Error("Chat entry missing");
      const closure = new Set([first[0]]);
      for (const path of closure) {
        for (const edge of outputs.get(path)?.imports ?? []) {
          if (edge.kind === "import-statement" && outputs.has(basename(edge.path))) closure.add(basename(edge.path));
        }
      }
      const inputs = [...closure].flatMap((path) => Object.keys(outputs.get(path)!.inputs)).join("\n");
      for (const module of [
        "NewChatDialog",
        "AddPeopleDialog",
        "ChannelDialogs",
        "ChatDetailsDialog",
        "LeaveChatDialog",
        "ThreadDialog",
        "MessageMutationDialog",
        // The dialog that edits a message brings the only Markdown field; the message field needs no editor.
        "/markdown/MarkdownEditor.",
        "ChatInfoPanel",
        "ChatNotificationSettings",
        "ChatThreadsPage",
        "ChatThreadColumn",
        "DiscoverChannels",
        "ForYou.tsx",
        "ChatSearch.tsx",
        "live-dictation-browser",
        "browser/resource-picker",
        "browser/file-chooser-messages",
        "yaml/",
        "contracts/capabilities.ts",
      ])
        expect(inputs).not.toContain(module);
      // Only the PWA uses AppWorkspace. The full page and the panel have separate v2 frames.
      if (island === "ChatWorkspace.island.tsx") expect(inputs).not.toMatch(/\/frontend\/v2\/|\/ui\/[^\n]*\/v2\//);
      else {
        expect(inputs).not.toContain("/chat-v1-parts.ts");
        expect(inputs).not.toContain("/layout/AppWorkspace.js");
        expect(inputs).not.toContain("/layout/app-workspace-controller.js");
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

test("the production Chat island entry and its preload closure stay within their measured budget", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chat-production-budget-"));
  const root = resolve(import.meta.dir, "../../../../../..");
  try {
    await buildIslands({
      pattern: "**/*.{island,client}.tsx",
      outdir: directory,
      cwd: root,
      componentRoots: [join(root, "apps/cloud/services/chat/src"), join(root, "packages/cloud/src")],
      errorFallback: join(root, "packages/cloud/src/ssr/IslandError.tsx"),
      verbose: false,
    });
    const manifest = (await Bun.file(join(directory, "manifest.json")).json()) as { entries: Record<string, string[]> };
    const sizes = (island: string) => {
      const files = manifest.entries[islandIdFromFile(join(root, `apps/cloud/services/chat/src/frontend/${island}`), root)];
      if (!files?.length) throw new Error(`Production Chat island missing: ${island}`);
      return {
        entry: Bun.file(join(directory, files[0]!)).size,
        static: files.reduce((bytes, file) => bytes + Bun.file(join(directory, file)).size, 0),
      };
    };
    const v1 = sizes("ChatWorkspace.island.tsx");
    const v2 = sizes("ChatWorkspaceV2.island.tsx");
    const panel = sizes("ChatPanelV2.island.tsx");
    console.info(
      `Chat production budget (Bun ${Bun.version}): v1 entry ${v1.entry}/${ENTRY_BUDGET}, static ${v1.static}/${STATIC_BUDGET} bytes; v2 static ${v2.static}/${V2_STATIC_BUDGET}, panel static ${panel.static}/${V2_STATIC_BUDGET} bytes`,
    );
    expect(v1.entry).toBeLessThanOrEqual(ENTRY_BUDGET);
    expect(v1.static).toBeLessThanOrEqual(STATIC_BUDGET);
    expect(v2.static).toBeLessThanOrEqual(V2_STATIC_BUDGET);
    expect(panel.static).toBeLessThanOrEqual(V2_STATIC_BUDGET);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
