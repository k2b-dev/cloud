import { expect, onTestFinished, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("a request that a test does not replace fails that test with its address, also when the code swallows the failure", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "no-network-"));
  writeFileSync(
    join(cwd, "requests.test.ts"),
    `import { expect, spyOn, test } from "bun:test";
test("swallowed", async () => {
  expect(await fetch(new Request("https://core.example.test/api/read?secret=1", { method: "POST" })).catch(() => null)).toBeNull();
});
test("replaced", async () => {
  const request = spyOn(globalThis, "fetch").mockResolvedValue(new Response("ok"));
  expect(await (await fetch("https://core.example.test/api/read")).text()).toBe("ok");
  request.mockRestore();
});
test("own server", async () => {
  using server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("own") });
  expect(await (await fetch(server.url)).text()).toBe("own");
});
`,
  );
  const child = Bun.spawn([process.execPath, "--no-env-file", "test", "--preload", join(import.meta.dir, "no-network.ts")], {
    cwd,
    env: { ...process.env, BUN_OPTIONS: "--no-env-file" },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  onTestFinished(async () => {
    if (child.exitCode === null) child.kill();
    await child.exited;
    rmSync(cwd, { recursive: true, force: true });
  });
  const [code, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);
  expect(code, output).toBe(1);
  expect(output).toContain("The test did not replace https://core.example.test/api/read\n");
  expect(output).toMatch(/\(fail\) swallowed/);
  expect(output).toMatch(/\(pass\) replaced/);
  expect(output).toMatch(/\(pass\) own server/);
});
