import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { listFiles, packageFolders } from "./files";
import type { Finding, Rule } from "./rule";

const SERVES_LIVE = /\b\w*[lL]ive\.routes\(/;
const EXPORTS_WEBSOCKET = /export default \{[^}]*\bwebsocket\b[^}]*\}/;

/**
 * `defineLive().routes()` upgrades its requests through Bun, which needs the WebSocket handlers in the server that the
 * application's entry exports. Without them every live socket fails with 500, and the pages only stop hearing of
 * changes, so nobody notices at first.
 */
export const rule: Rule = {
  name: "live-websocket",
  description: "Applications that serve live updates export the websocket handlers from src/index.ts",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    for (const folder of packageFolders(workspaceRoot)) {
      const entry = join(folder, "src", "index.ts");
      if (!existsSync(entry) || !readFileSync(entry, "utf8").includes("app.start(")) continue;
      if (EXPORTS_WEBSOCKET.test(readFileSync(entry, "utf8"))) continue;
      const serves = listFiles(join(folder, "src"), /(?<!\.test)\.tsx?$/).some((file) => SERVES_LIVE.test(readFileSync(file, "utf8")));
      if (serves)
        findings.push({
          file: entry,
          message:
            'serves live updates without a websocket handler. Add `websocket` from "hono/bun": `export default { ...result, websocket }`.',
        });
    }
    return findings;
  },
};
