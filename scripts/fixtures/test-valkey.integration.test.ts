import { expect, test } from "bun:test";
import { RedisClient } from "bun";
// The full path lets `bun run test --integration` find this file (it looks for `scripts/fixtures/test-infra`).
import { requireInfraUrl, valkeySuite } from "../../scripts/fixtures/test-infra";
import { claimValkeyDatabase, VALKEY_DB_ENV, valkeyDatabaseUrl } from "./test-valkey";

// Test processes share one Valkey but never its keys: each takes a database of its own, its platform clients and its
// own clients use it, and a process it starts inherits it (#4629).
valkeySuite()("a Valkey database per test process", () => {
  const base = () => process.env.CLOUD_TEST_VALKEY_URL!.trim();

  test("this process, its platform clients and its own clients use one database of their own", () => {
    const own = requireInfraUrl("valkey");
    expect(new URL(own).pathname).toMatch(/^\/[1-9]\d*$/);
    expect(process.env.REDIS_URL).toBe(own);
    expect(process.env.VALKEY_URL).toBe(own);
    expect(own).toBe(valkeyDatabaseUrl(base(), Number(process.env[VALKEY_DB_ENV])));
  });

  test("two test contexts do not see each other's keys", async () => {
    const [first, second] = [await claimValkeyDatabase(base()), await claimValkeyDatabase(base())];
    expect(first).toBeNumber();
    expect(second).toBeNumber();
    expect(first).not.toBe(second);
    const a = new RedisClient(valkeyDatabaseUrl(base(), first!));
    const b = new RedisClient(valkeyDatabaseUrl(base(), second!));
    const mine = new RedisClient(requireInfraUrl("valkey"));
    try {
      await a.set("settings:ai.enabled", "true");
      expect(await a.get("settings:ai.enabled")).toBe("true");
      expect(await b.get("settings:ai.enabled")).toBeNull();
      expect(await mine.get("settings:ai.enabled")).toBeNull();
      // A database is empty when a process takes it, whatever an earlier process left there.
      expect(await claimValkeyDatabase(base())).toBeNumber();
    } finally {
      await a.del("settings:ai.enabled");
      a.close();
      b.close();
      mine.close();
    }
  });

  test("a process a test starts inherits the test's database", async () => {
    const child = Bun.spawn(
      [
        "bun",
        "--no-env-file",
        "-e",
        `const { testInfra } = await import(${JSON.stringify(`${import.meta.dir}/test-infra.ts`)}); console.log(testInfra.valkey);`,
      ],
      { env: process.env, stdout: "pipe", stderr: "pipe" },
    );
    const [output, code] = [await new Response(child.stdout).text(), await child.exited];
    expect(code).toBe(0);
    expect(output.trim()).toBe(requireInfraUrl("valkey"));
  });
});
