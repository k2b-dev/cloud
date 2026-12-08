import { expect, onTestFinished, test } from "bun:test";
import { resolve } from "node:path";

// CI supplies Valkey, which initializes native clients in the preload and can hide
// unit fixtures that rely on startup or on modules loaded before a partial mock.
for (const file of [
  "ai/routes.integration.test.ts",
  "services/migration-ddl.integration.test.ts",
  "services/idle-workers.test.ts",
  "services/outgoing-mail/enqueue.test.ts",
  "services/outgoing-mail/index.test.ts",
  "services/notifications/batches-retry.test.ts",
  "services/identity/issue-invocation.test.ts",
  "services/session/user.test.ts",
]) {
  test(`Cloud unit fixtures and skipped integration hooks need no infrastructure: ${file}`, async () => {
    const root = resolve(import.meta.dir, "../..");
    const env = { ...process.env, BUN_OPTIONS: `--no-env-file --preload=${resolve(import.meta.dir, "test-infra.ts")}` };
    for (const key of Object.keys(env)) if (key.startsWith("CLOUD_TEST_")) Reflect.deleteProperty(env, key);
    const child = Bun.spawn([process.execPath, "--no-env-file", "test", "--isolate", `./packages/cloud/src/${file}`], {
      cwd: root,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    onTestFinished(async () => {
      if (child.exitCode === null) child.kill();
      await child.exited;
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code, `${stdout}\n${stderr}`).toBe(0);
  });
}
