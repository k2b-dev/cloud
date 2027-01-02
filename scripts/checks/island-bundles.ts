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
  // The three parts of the Assistant: the phone, the page and the panel. Each draws a whole chat in its first picture.
  // Maps, the files of Skills, the opened work, KaTeX, the drawn charts and the views beside the chat (a Code project, the
  // settings, the list of Code) load on demand; table formulas do not, because the first picture shows their
  // values. Before you raise one, look for code that the first picture does not need: a part that the server draws can also
  // load on demand and keep its picture (`onDemandView`), and a file shared with the phone brings the page's half of it there.
  // Each limit is the size measured 2026-12-30 on the test VM (#7431) plus 24 KiB.
  // 2,331,144 B: the phone; the files it shares hold only what it uses.
  // Measured 2027-01-02 with both lines together: 2,358,843 B. The line of the agents adds what cannot load on demand: the
  // phone keeps an unsaved text and shows both texts, also when the network has just come back (#7322), a message that was
  // not sent stays with the files that it lost, and its words stay until the server has them, also in two windows and with
  // a full storage. Four more KiB, 1,477 B headroom.
  { file: "apps/cloud/services/assistant/src/pwa/AssistantPwa.island.tsx", kib: 2305 },
  // 2,875,538 B: the page, without the three views.
  { file: "apps/cloud/services/assistant/src/frontend/AssistantWorkspace.island.tsx", kib: 2833 },
  // 2,863,470 B: the panel, without the list of Code.
  { file: "apps/cloud/services/assistant/src/frontend/AssistantPanel.island.tsx", kib: 2821 },
  // The Spaces part: "My tasks", a Space as a list per status, one task with its pickers (status, due date, people),
  // and the shared "+" menu of Spaces with its catalog; the quick add field loads when it opens.
  // Measured 2026-11-05: 1,079,170 B.
  // Measured 2026-12-28 in the merge queue: 1,179,096 B, 552 B below the limit. Two finished pull requests that follow
  // add 2,128 B: deleting and moving "this and the following ones" of a series (#6996) 977 B, and the dialogs with
  // picture cards (#7104) 1,151 B, for an input that keeps its height, a card with room for its other sentence and the
  // texts of the date cards. Three more KiB, 1,496 B headroom.
  // Measured 2026-12-30 with `main` and `line/service-accounts` together: 1,183,541 B. Each fits alone: `main` with
  // 1,182,411 B, the line with 1,181,124 B. Two more KiB, 1,227 B headroom.
  { file: "apps/cloud/services/spaces/src/pwa/SpacesPwa.island.tsx", kib: 1157 },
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
