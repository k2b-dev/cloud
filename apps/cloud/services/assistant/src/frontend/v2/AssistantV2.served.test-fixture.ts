import { setSystemTime } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createConfig } from "@k2b/ssr";
import { registerSsrTestPlugin } from "../../../../../../../packages/ui/test/ssr-test-plugin";
import type { ServedPage } from "./AssistantV2.browser.test-fixture";
import { FIXTURE_NOW } from "./assistant-v2.fixture";

// The Assistant's page as a person gets it: the server's markup first, then the islands of a production build, whose
// parts load on their own. A test holds the code back or cuts it off to look at what the page does until then.

// Below the app's packages, where the build finds the modules the islands import; Git ignores the folder.
const root = mkdtempSync(resolve(import.meta.dir, "../../../node_modules/.assistant-served-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
type Head = { theme: string; colors: string };
const ssr = createConfig<Head>({
  dev: false,
  verbose: false,
  rootDir: root,
  componentRoots: [resolve(import.meta.dir, "..")],
  template: ({ body, scripts, theme, colors }) =>
    `<!doctype html><html lang="de" class="${theme}"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/harness.css"></head>` +
    `<body class="k2b-ui app-accent-scope" data-k2b-primary="ai" style="margin:0;${colors}">${body}${scripts}</body></html>`,
});
registerSsrTestPlugin(ssr);
const { servedPage } = await import("./AssistantV2.served-page.fixture");

/** The code the page loads before it works; every other file belongs to a part that loads on its own. */
const manifest: { entries: Record<string, string[]> } = JSON.parse(readFileSync(join(root, "_ssr", "manifest.json"), "utf8"));
const startCode = new Set(Object.entries(manifest.entries).flatMap(([id, files]) => [`${id}.js`, ...files]));
/** The islands' own files. Holding these holds the page; holding all would use up the browser's connections for fonts too. */
const islandCode = new Set(Object.keys(manifest.entries).map((id) => `${id}.js`));

const files = [...new Bun.Glob("*.js").scanSync(join(root, "_ssr"))];
const holding = (words: string) => {
  const found = files.filter((file) => !startCode.has(file) && readFileSync(join(root, "_ssr", file), "utf8").includes(words));
  if (found.length !== 1) throw new Error(`"${words}" stands in ${found.length} parts of the page's code`);
  return found[0]!;
};
/** The file that brings each view, found by a class only that view draws. */
export const viewCode = {
  codeProject: holding("cp-tab-label"),
  prefs: holding("gs-about"),
  apps: holding("cp-clist"),
  project: holding("gp-split"),
};

const viewFiles = new Set<string>(Object.values(viewCode));

/** What a test does with the code of the page: `start` holds the islands back, `parts` the views beside the chat. */
export type CodeGate = { start?: Promise<unknown>; parts?: Promise<unknown>; cut?: (file: string) => boolean; asked?: string[] };

export const served = (gate: CodeGate = {}): ServedPage => ({
  document: async (props, url, head) => {
    // Drawn at the instant the page's own clock starts from, so both say the same times.
    setSystemTime(new Date(FIXTURE_NOW));
    try {
      // The props go to the island as data, as the server sends them.
      const response = await ssr.html(() => servedPage(JSON.parse(JSON.stringify(props)), url.pathname === "/app/assistant/panel"), head);
      return await response.text();
    } finally {
      setSystemTime();
    }
  },
  code: async (route, path) => {
    const file = basename(path);
    const part = !startCode.has(file);
    if (part) gate.asked?.push(file);
    if (part && gate.cut?.(file)) return route.abort("connectionfailed");
    await (viewFiles.has(file) ? gate.parts : islandCode.has(file) && gate.start);
    return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: await Bun.file(join(root, "_ssr", file)).text() });
  },
});
