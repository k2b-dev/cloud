import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { rule } from "./live-websocket";

const found = async (entry: string, api = 'new Hono().route("/live", demoLive.routes(channels));') => {
  const root = await mkdtemp(join(tmpdir(), "cloud-live-websocket-"));
  try {
    const src = join(root, "apps/cloud/services/demo/src");
    await mkdir(join(src, "api"), { recursive: true });
    await writeFile(join(root, "apps/cloud/services/demo/package.json"), "{}");
    await writeFile(join(src, "index.ts"), entry);
    await writeFile(join(src, "api/index.ts"), api);
    return (await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).map(({ file }) => relative(root, file ?? ""));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("reports an application that serves live updates without websocket handlers", async () => {
  expect(await found("export default await app.start({ fetch });")).toEqual(["apps/cloud/services/demo/src/index.ts"]);
});

test("accepts the handlers, and an application without live updates", async () => {
  expect(await found("const result = await app.start({ fetch });\nexport default { ...result, websocket };")).toEqual([]);
  expect(await found("export default await app.start({ fetch });", "new Hono();")).toEqual([]);
});
