import { expect, test } from "bun:test";
import { RedisClient } from "bun";
// The full path lets `bun run test --integration` find this file (it looks for `scripts/fixtures/test-infra`).
import { requireInfraUrl, valkeySuite } from "../../scripts/fixtures/test-infra";
import { leaseValkeyDatabase, VALKEY_DB_ENV, valkeyDatabaseUrl } from "./test-valkey";

// Test processes share one Valkey but never its keys: each leases a database of its own, its platform clients and its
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

  test("two living leases never share a database, and neither sees the other's keys", async () => {
    const first = await leaseValkeyDatabase(base());
    const second = await leaseValkeyDatabase(base());
    try {
      expect(first?.index).toBeNumber();
      expect(second?.index).toBeNumber();
      expect(first!.index).not.toBe(second!.index);
      // nor the database this process leased when it started
      expect(String(first!.index)).not.toBe(process.env[VALKEY_DB_ENV]);
      expect(String(second!.index)).not.toBe(process.env[VALKEY_DB_ENV]);
      const a = new RedisClient(valkeyDatabaseUrl(base(), first!.index));
      const b = new RedisClient(valkeyDatabaseUrl(base(), second!.index));
      const mine = new RedisClient(requireInfraUrl("valkey"));
      try {
        await a.set("settings:ai.enabled", "true");
        expect(await a.get("settings:ai.enabled")).toBe("true");
        expect(await b.get("settings:ai.enabled")).toBeNull();
        expect(await mine.get("settings:ai.enabled")).toBeNull();
      } finally {
        a.close();
        b.close();
        mine.close();
      }
    } finally {
      await first?.release();
      await second?.release();
    }
  });

  test("a released database can be leased again and comes back empty", async () => {
    const first = await leaseValkeyDatabase(base());
    expect(first).toBeDefined();
    const left = new RedisClient(valkeyDatabaseUrl(base(), first!.index));
    try {
      await left.set("settings:ai.enabled", "left behind");
    } finally {
      left.close();
    }
    await first!.release();
    // the lowest free database is the one just released
    const again = await leaseValkeyDatabase(base());
    try {
      expect(again?.index).toBe(first!.index);
      const fresh = new RedisClient(valkeyDatabaseUrl(base(), again!.index));
      try {
        expect(await fresh.get("settings:ai.enabled")).toBeNull();
      } finally {
        fresh.close();
      }
    } finally {
      await again?.release();
    }
  });

  test("a script and a bun test run give their database back when they end", async () => {
    // Started without this process's database, each leases one of its own.
    const { [VALKEY_DB_ENV]: _own, ...env } = process.env;
    const leasesOf = async (pid: number) => {
      const client = new RedisClient(valkeyDatabaseUrl(base(), 0));
      try {
        const keys = (await client.send("KEYS", ["cloud:test:valkey-lease:*"])) as string[];
        const holders = await Promise.all(keys.map((key) => client.get(key)));
        return holders.filter((holder) => holder?.startsWith(`${pid}:`));
      } finally {
        client.close();
      }
    };
    const script = Bun.spawn(["bun", "--no-env-file", "-e", `await import(${JSON.stringify(`${import.meta.dir}/test-infra.ts`)});`], {
      env,
      stdout: "ignore",
      stderr: "pipe",
    });
    expect(await script.exited).toBe(0);
    expect(await leasesOf(script.pid)).toEqual([]);
    const run = Bun.spawn(["bun", "--no-env-file", "test", `${import.meta.dir}/test-infra-env.test.ts`], {
      cwd: `${import.meta.dir}/../..`,
      env,
      stdout: "ignore",
      stderr: "pipe",
    });
    expect(await run.exited).toBe(0);
    expect(await leasesOf(run.pid)).toEqual([]);
  }, 60_000);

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
