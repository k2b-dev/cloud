import { afterAll, beforeAll, describe, expect, onTestFinished, spyOn, test } from "bun:test";
import { RedisClient, SQL } from "bun";
import { bindPlatformClients, closePlatformClients, initializeClients, redis, sql } from "../../packages/cloud/src/runtime/clients";
import { stubConnections } from "../../packages/cloud/src/runtime/connections.test-fixture";
import { useUnitClients } from "./unit-clients";

// Startup, teardown and binding-order probes change process-global clients and
// connection state; keep them separate from the other root-script test files.
if (process.env.UNIT_CLIENTS_LIFECYCLE_CHILD !== "1") {
  test("unit fixtures preserve native bindings across later platform startup and teardown", async () => {
    const child = Bun.spawn([process.execPath, "test", import.meta.path], {
      env: { ...process.env, UNIT_CLIENTS_LIFECYCLE_CHILD: "1" },
      stdout: "pipe",
      stderr: "pipe",
    });
    onTestFinished(async () => {
      if (child.exitCode === null) child.kill();
      await child.exited;
    });
    const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    expect({ code, output: code === 0 ? "passed" : `${stdout}\n${stderr}` }).toEqual({ code: 0, output: "passed" });
  }, 60_000);
} else {
  const connections = stubConnections();
  beforeAll(closePlatformClients);
  describe("unit fixture before platform startup", () => {
    useUnitClients();
    test("platform teardown closes the currently bound native handles", async () => {
      const database = spyOn(sql, "close").mockResolvedValue();
      const failedClose = new Error("fixture cache close failed");
      const cache = spyOn(redis, "close").mockImplementation(() => {
        throw failedClose;
      });
      try {
        // Fail before teardown unbinds the handles; scoped restoration must
        // still run in order, even after a client close fails.
        await expect(closePlatformClients()).rejects.toBe(failedClose);
        expect(database).toHaveBeenCalledTimes(1);
        expect(cache).toHaveBeenCalledTimes(1);
      } finally {
        database.mockRestore();
        cache.mockRestore();
      }
    });
  });
  test("restores the pre-start lifecycle without trying to close placeholders", async () => {
    expect(() => sql.options).toThrow("sql used before platform start");
    expect(() => redis.connected).toThrow("redis used before platform start");
    await closePlatformClients();
  });
  test("rejects out-of-order restoration without replacing the active clients", async () => {
    const first = { sql: new SQL("postgres://127.0.0.1:1/unused_test"), redis: new RedisClient("redis://127.0.0.1:1") };
    const second = { sql: new SQL("postgres://127.0.0.1:1/unused_test"), redis: new RedisClient("redis://127.0.0.1:1") };
    const restoreFirst = bindPlatformClients(first);
    const restoreSecond = bindPlatformClients(second);
    try {
      expect(restoreFirst).toThrow("PLATFORM_CLIENT_BINDING_ORDER");
      expect(sql).toBe(second.sql);
      expect(redis).toBe(second.redis);
    } finally {
      restoreSecond();
      restoreFirst();
      await first.sql.close();
      first.redis.close();
      await second.sql.close();
      second.redis.close();
    }
  });
  describe("after platform startup", () => {
    let originalSql: SQL;
    let originalRedis: RedisClient;
    beforeAll(async () => {
      await initializeClients();
      originalSql = sql;
      originalRedis = redis;
    });
    afterAll(async () => {
      try {
        await closePlatformClients();
      } finally {
        connections.mockRestore();
      }
    });
    describe("unit fixture", () => {
      useUnitClients();
      test("temporarily installs fresh native handles", () => {
        expect(sql).toBeInstanceOf(SQL);
        expect(redis).toBeInstanceOf(RedisClient);
        expect(sql).not.toBe(originalSql);
        expect(redis).not.toBe(originalRedis);
      });
    });
    test("restores previous handles without freezing later live exports", async () => {
      expect(sql).toBe(originalSql);
      expect(redis).toBe(originalRedis);
      await closePlatformClients();
      expect(() => sql.options).toThrow("sql used before platform start");
      expect(() => redis.connected).toThrow("redis used before platform start");
      await initializeClients();
      expect(sql).toBeInstanceOf(SQL);
      expect(redis).toBeInstanceOf(RedisClient);
      expect(sql).not.toBe(originalSql);
      expect(redis).not.toBe(originalRedis);
      expect(sql.options.port).toBe(1);
    });
  });
}
