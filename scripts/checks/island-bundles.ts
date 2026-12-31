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
  // Maps, the files of Skills, the opened work, KaTeX and the drawn charts load on demand; table formulas do not, because
  // the first picture shows their values. Measured 2026-12-29 on the test VM (#7223): 2,359,044 / 3,323,782 / 2,916,918 B,
  // each limit about 8 KB above. Before you raise one, look for code that the first picture does not need: a part that the
  // server draws can also load on demand and keep its picture (`onDemandView`).
  // The phone keeps an unsaved text and shows both texts like the page does (#7322), also when the network has just come
  // back, so this part cannot load on demand. Measured 2026-12-30: 2,367,625 B. Two more KiB.
  // A message that was not sent stays in the first picture of its chat, now with the files that it lost: 2,370,184 B on
  // 2026-12-31. Two more KiB.
  // The phone keeps the words of a message until the server has them, also in two windows, and says so when its storage is
  // full: 2,372,116 B on 2026-12-31. Two more KiB.
  { file: "apps/cloud/services/assistant/src/pwa/AssistantPwa.island.tsx", kib: 2318 },
  { file: "apps/cloud/services/assistant/src/frontend/AssistantWorkspace.island.tsx", kib: 3254 },
  { file: "apps/cloud/services/assistant/src/frontend/AssistantPanel.island.tsx", kib: 2857 },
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
