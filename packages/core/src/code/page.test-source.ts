import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CodeUser, generateCodeSdk } from "@k2b/cloud/code";

/**
 * Runs a Code page's source as Code runs it: through the SDK's html tag, then its GET route. Tests and screenshots use
 * it so a page comes from Code source, never from hand-written HTML. Returns the page's HTML.
 */
export async function buildCodePage(
  source: string,
  user: CodeUser = {
    id: "visitor",
    username: "visitor",
    groupIds: [],
    groupNames: [],
    kind: "user",
    name: "Visitor",
  },
  path = "/",
): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "core-code-page-source-"));
  writeFileSync(join(directory, "sdk.js"), generateCodeSdk([], { mode: "personal" }).runtime);
  const entry = source.replace('"@sdk"', '"./sdk.js"').replace("import { app,", "import { __codeSdk, app,");
  const transpiler = new Bun.Transpiler({ loader: "ts" });
  writeFileSync(join(directory, "code.mjs"), `${transpiler.transformSync(entry)}\nexport { __codeSdk };`);
  const module = await import(join(directory, "code.mjs"));
  const response = await module.__codeSdk.run(`route:GET:${path}`, {
    method: "GET",
    path,
    query: "",
    contentType: "text/plain",
    body: "",
    params: {},
    user,
  });
  if (response.kind !== "html") throw new Error(`Expected a page, got ${response.kind}`);
  return response.body;
}
