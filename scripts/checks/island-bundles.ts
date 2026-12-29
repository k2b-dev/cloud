import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { buildIslands } from "../../packages/ssr/src/build";
import { islandIdFromFile } from "../../packages/ssr/src/island-id";
import type { Finding, Rule } from "./rule";

// Production static closures include Solid, the mount runtime and Cloud's error fallback.
// Measured 2026-11-04: 88,446 / 103,432 / 213,247 B; budgets round up with approximately 10% headroom.
// Dynamic imports are excluded, exactly as in the production SSR asset manifest.
const budgets = [
  { file: "packages/cloud/src/ssr/PwaPartCount.island.tsx", kib: 96 },
  { file: "apps/cloud/services/pwa/src/frontend/_components/PairingNotice.island.tsx", kib: 112 },
  { file: "apps/cloud/services/pwa/src/frontend/_components/StartParts.island.tsx", kib: 230 },
  // The Assistant part renders a chat on its first frame, so the shared chat timeline is part of its closure; KaTeX
  // loads only for math. Measured 2026-11-05 with these roots: 2,155,527 B (with KaTeX 2,258,365 B and fewer roots).
  // Measured 2026-11-07 with first-use table controls: 2,210,862 B; original 2160 KiB cap restored.
  // Measured 2026-11-07 with the model trigger's level indicator and its load-error card: 2,215,053 B.
  // Measured 2026-11-09 on fbbe964a50 with the toast stack (#2979) and the sheet motion (#2981): 2,220,367 B; about
  // 10 % headroom, rounded up to the next KiB (Valentin go 09.11.).
  // Measured 2026-12-23 on the test VM with the forms of apps, the searchable Select and the motifs of empty places
  // together: 2,444,118 B (budget before: 2,443,264 B); three more KiB, about 2 KB headroom.
  // Measured 2026-12-23 on the test VM after every delete turned red (#6582): 2,446,446 B (2,445,886 B before it, +560 B
  // for `danger` on actions and entries); one more KiB, 914 B headroom.
  // Measured 2026-12-24 on the test VM after table formulas read numbers as people write them (#1186): 2,452,715 B
  // (2,446,277 B before it, +6,438 B: the cell reader and stdlib's `decimalParse`; the whole `decimal` object would add
  // 10 KB of money code). Chat Markdown evaluates formulas on its first frame. Seven more KiB, 1,813 B headroom.
  // Measured 2026-12-24 on the test VM after a date field says why a save refused its text (#6666): 2,454,650 B
  // (2,454,341 B before it, +309 B in the shared fields); one more KiB, 902 B headroom.
  // Measured 2026-12-24 on the test VM after menus, toasts and windows stand among the open layers of v2 (#6703):
  // 2,457,104 B (2,455,144 B before it, +1,960 B in the shared surfaces); three more KiB, 1,520 B headroom.
  // Measured 2026-12-26 on the test VM after `List` marks the results of a search field (#6905): 2,460,749 B (2,458,620 B
  // before it with 4 B headroom left, +2,129 B in the shared rows); three more KiB, 947 B headroom.
  // Measured 2026-12-26 on the test VM after the error pages stopped importing `@k2b/ui/v2` in the browser (#6941):
  // 2,461,092 B (2,460,749 B before it, +343 B: the bundler joins two shared chunks that only that page kept apart; no module came
  // in); the limit stays, 604 B headroom.
  // Measured 2026-12-26 on the test VM after Escape closes only the topmost thing (#6802): +972 B, because the shared
  // fields listen on their own element, what an unfolded row holds decides before it, and one place numbers everything
  // that opens. That is more than the 604 B left above, so both together need one more KiB.
  // Measured 2026-12-27 in the checks of #6998: 2,463,106 B, because an open menu keeps its side (#6799); one more KiB,
  // 638 B headroom.
  // Measured 2026-12-27 on the test VM after table formulas know cell addresses and 10 more functions (#6946), together
  // with #6802: 2,474,929 B (2,462,064 B without it, +12,865 B: one parser for names and addresses, and the functions).
  // Chat Markdown evaluates formulas on its first frame; the code that moves addresses stays out. Together
  // with #6998 it is 2,475,727 B; thirteen more KiB than there, 1,329 B headroom.
  // Histories name the account that acted (#6933): +516 B, measured 2026-12-27 in CI (the badge of `Avatar`, and the account
  // in the contract of a person's activity). It fits into the headroom above.
  // Measured 2026-12-28 on the test VM after table formulas can join text and take conditions (#6946): 2,481,341 B
  // (2,473,599 B without it: SUMIFS, COUNTIFS, LOOKUP, JOIN, RANK and `&`, and the reader that finds the words in the HTML
  // of a cell). Chat Markdown evaluates formulas on its first frame. Six more KiB, 1,859 B headroom.
  { file: "apps/cloud/services/assistant/src/pwa/AssistantPwa.island.tsx", kib: 2425 },
  // The web Assistant renders chat Markdown; KaTeX loads only for math, so it stays out of the static closure.
  // Measured 2026-11-07 with first-use table controls: 3,058,884 B (KaTeX remains on demand).
  // Measured 2026-11-07 with the model trigger's level indicator and its load-error card: 3,062,712 B.
  // Measured 2026-11-09 on fbbe964a50 with the toast stack (#2979) and the sheet motion (#2981): 3,078,988 B; about
  // 10 % headroom, rounded up to the next KiB (Valentin go 09.11.).
  // Measured 2026-11-27 on the test VM after the page moved to v2 and the panel got its own island: 3,295,391 B (main
  // before it: 3,096,364 B); after merging main with #4333: 3,360,532 B, about 0.8 % headroom. My apps, Personalize and
  // Project settings stand in the island so their server data is the first picture: a lazy part of an island cannot
  // keep its server markup until its code arrives (#4419).
  // Measured 2026-12-05 on the test VM after the v2 runs tab (v4 rows, run detail, VirtualTableBody with paging):
  // 3,401,800 B (main with the old runs tab 3,372,723 B); about 0.4 % headroom.
  // Measured 2026-12-06 on the test VM after the shared Code page got its empty state (`CodeProject.empty`, the copied
  // cld command) and its view of Code the person may not see: 3,419,662 B (main 2eeed6e701 before it: 3,413,061 B);
  // about 0.4 % headroom. Both views render on the server, so a lazy part would lose their first picture (#4419).
  // Measured 2026-12-07 on the test VM on 70c81a7fbc (#5921, heads fold before the first paint): 3,434,725 B (3,434,430
  // B before main 2b6992ba5a came in; main 367d62a3c0: 3,431,557 B). The growth is the live fold's code (fold-measure/bar-fold +2 KB minified, the tabs'
  // reset, focus and count room +0.8 KB); the page's script itself goes in the page head, not the island. About 0.2 %
  // headroom; the coordinator's decision on #5921.
  // Measured 2026-12-09 on the test VM after a split tells its column it is the column's only content (#6070):
  // 3,440,043 B (main af6411ee17 before it: 3,439,748 B, +295 B); 597 B headroom, so the budget stays.
  // Measured 2026-12-09 on the test VM after a toast's Undo answers Ctrl+Z (#921; one keydown listener per toast
  // region that clicks the first `[data-undo]` button, and the `undo` mark on the toast's action): 3,440,840 B (main
  // d68e79f3b1 before it: 3,440,163 B, +677 B); 824 B headroom; the coordinator's decision on #6130.
  // Measured 2026-12-09 on the test VM after the capability contracts split into calls and manifests (#6163; Chat loads
  // the manifest schemas only with the first catalog, the Assistant still loads both at once): 3,441,750 B (main
  // e00b54dd37 before it: 3,441,354 B, +396 B); one more KiB, 938 B headroom.
  // Measured 2026-12-09 on the test VM after the UnsavedBar's cut reason opens whole in a popover (its first popover:
  // the popover primitive comes with it; a lazy part does not help, as the shared overlays module holds it):
  // 3,444,650 B (main 7caf076e1a before it: 3,442,056 B, +2,594 B); three more KiB, 1,110 B headroom.
  // Measured 2026-12-09 on the test VM (Bun 1.4.4) after a Project's chats and the Code list draw only the rows in view
  // (#6158): 3,456,160 B (main 32962dcd36 before it: 3,444,675 B, +11,485 B: `VirtualList` with its paging end, the
  // list's first in the island; Code's `VirtualTableBody` was in it already). Both lists render on the server, so a lazy
  // part would lose their first picture (#4419). Twelve more KiB, 1,888 B headroom; the coordinator's decision on #6158.
  // Measured 2026-12-09 after Pane default previews and the Code versions pane heads (#6228), with main merged:
  // 3,459,123 B; two more KiB cover the shared contract and frame, with 973 B headroom.
  // Measured 2026-12-23 after app forms in chat (#6524): 3,455,471 B, and the searchable dropdown (#6529): 3,470,921 B;
  // about 0.9 % headroom for what lands with them. Making it smaller again is #6572.
  // Measured 2026-12-27 on the test VM after table formulas know cell addresses and 10 more functions (#6946): 3,509,396 B
  // together with #6802, the same growth as in the Assistant part above; with #6998 it is
  // 3,510,194 B; nine more KiB, 1,102 B headroom.
  // Measured 2026-12-27 in CI together with histories that name the account that acted (#6933): 3,511,745 B, +1,551 B; one
  // more KiB, 575 B headroom.
  // Measured 2026-12-28 in the merge queue: 3,511,187 B, 109 B below the limit, after a note opens with its whole first
  // screen (#6950, +412 B) and the dialogs for keys, tools and accounts (#7086, +68 B). The finished pull requests that
  // follow add 938 B, nearly all of it sentences: files written in pieces (#7098) 578 B, the dialogs of #7099, #7104
  // and #7096 together 360 B. Two more KiB, 1,219 B headroom.
  // Measured 2026-12-28 on the test VM after table formulas can join text and take conditions (#6946): 3,519,728 B
  // (3,511,986 B without it), the same growth as in the Assistant part above. Eight more KiB, 1,808 B headroom.
  { file: "apps/cloud/services/assistant/src/frontend/AssistantWorkspace.island.tsx", kib: 3439 },
  // The panel's own island: the same workspace in v2's panel frame (`PanelLayout ui="v2"`), with Waiting for you and Code.
  // Measured 2026-12-02 on the test VM: 2,830,303 B (the page's island 3,303,135 B); about 12 % headroom.
  { file: "apps/cloud/services/assistant/src/frontend/AssistantPanel.island.tsx", kib: 3150 },
  // The Spaces part: "My tasks", a Space as a list per status, one task with its pickers (status, due date, people),
  // and the shared "+" menu of Spaces with its catalog; the quick add field loads when it opens.
  // Measured 2026-11-05: 1,079,170 B.
  // Measured 2026-12-28 in the merge queue: 1,179,096 B, 552 B below the limit. Two finished pull requests that follow
  // add 2,128 B: deleting and moving "this and the following ones" of a series (#6996) 977 B, and the dialogs with
  // picture cards (#7104) 1,151 B, for an input that keeps its height, a card with room for its other sentence and the
  // texts of the date cards. Three more KiB, 1,496 B headroom.
  { file: "apps/cloud/services/spaces/src/pwa/SpacesPwa.island.tsx", kib: 1155 },
];
const manifestSchema = z.object({ entries: z.record(z.string(), z.array(z.string())) });

export const rule: Rule = {
  name: "island-bundles",
  description: "PWA islands and the web Assistant stay within measured production JavaScript budgets",
  async run({ workspaceRoot }) {
    const output = await mkdtemp(join(tmpdir(), "cloud-island-budgets-"));
    try {
      const cwd = workspaceRoot;
      await buildIslands({
        cwd,
        componentRoots: [
          join(workspaceRoot, "apps/cloud/services/pwa/src"),
          join(workspaceRoot, "packages/cloud/src"),
          join(workspaceRoot, "apps/cloud/services/assistant/src/frontend"),
          join(workspaceRoot, "apps/cloud/services/assistant/src/pwa"),
          join(workspaceRoot, "apps/cloud/services/spaces/src/pwa"),
        ],
        pattern: "**/*.{island,client}.tsx",
        outdir: output,
        verbose: false,
        dev: false,
        errorFallback: join(workspaceRoot, "packages/cloud/src/ssr/IslandError.tsx"),
      });
      const manifest = manifestSchema.parse(JSON.parse(await readFile(join(output, "manifest.json"), "utf8")));
      const findings: Finding[] = [];
      for (const { file, kib } of budgets) {
        const modules = manifest.entries[islandIdFromFile(join(workspaceRoot, file), cwd)];
        if (!modules?.length) throw new Error(`Missing production bundle for ${file}`);
        let bytes = 0;
        for (const module of new Set(modules)) bytes += (await stat(join(output, module))).size;
        console.info(`${file}: ${bytes} B / ${kib * 1024} B`);
        if (bytes > kib * 1024)
          findings.push({
            file: join(workspaceRoot, file),
            message: `Static island closure is ${bytes} B; budget is ${kib * 1024} B. Import the smallest public component or contract entry.`,
          });
      }
      return findings;
    } finally {
      await rm(output, { recursive: true, force: true });
    }
  },
};
