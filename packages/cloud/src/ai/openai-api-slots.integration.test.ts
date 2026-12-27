import { expect, spyOn, test } from "bun:test";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import { redis } from "../runtime/clients";
import { acquire } from "./openai-api-slots";

suiteFor("valkey")("OpenAI API distributed slots", () => {
  test("enforces limits across acquisitions, releases and removes expired leases", async () => {
    const userId = crypto.randomUUID();
    const key = `cloud:ai:openai-api:slots:user:${userId}`;
    const subject = { type: "user", userId } as const;
    const first = await acquire({ subject, limit: 2 });
    const second = await acquire({ subject, limit: 2 });
    try {
      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(await acquire({ subject, limit: 2 })).toBeNull();
      await first?.release();
      const freed = await acquire({ subject, limit: 2 });
      expect(freed).not.toBeNull();
      await freed?.release();
      await redis.send("ZADD", [key, "0", "expired-slot"]);
      const afterExpiry = await acquire({ subject, limit: 2 });
      expect(afterExpiry).not.toBeNull();
      expect(await redis.send("ZSCORE", [key, "expired-slot"])).toBeNull();
      await afterExpiry?.release();
    } finally {
      await first?.release();
      await second?.release();
      await redis.del(key);
    }
  });
  test("keys share account slots and equal UUIDs in different principal kinds cannot collide", async () => {
    const id = crypto.randomUUID();
    const subject = { type: "service_account", serviceAccountId: id } as const;
    const machine = await acquire({ subject, limit: 1 });
    const user = await acquire({ subject: { type: "user", userId: id }, limit: 1 });
    try {
      expect(machine).not.toBeNull();
      expect(user).not.toBeNull();
      expect(await acquire({ subject, limit: 1 })).toBeNull();
    } finally {
      await machine?.release();
      await user?.release();
    }
  });
  test("refreshes a live lease using server time and release stops the heartbeat", async () => {
    const userId = crypto.randomUUID();
    const key = `cloud:ai:openai-api:slots:user:${userId}`;
    const subject = { type: "user", userId } as const;
    // Records the lease's timer so the test can tick it, instead of waiting 30 seconds for it.
    const timers = spyOn(globalThis, "setInterval");
    let slot: Awaited<ReturnType<typeof acquire>> = null;
    try {
      slot = await acquire({ subject, limit: 1 });
      expect(slot).not.toBeNull();
      const beats = timers.mock.calls.filter(([, ms]) => ms === 30_000);
      expect(beats).toHaveLength(1);
      const tick = beats[0]![0];
      if (typeof tick !== "function") throw new Error("The lease timer has no function");
      // Age the lease, so that only a refresh by server time can raise it again.
      const member = String(await redis.send("ZRANGE", [key, "0", "0"]));
      await redis.send("ZINCRBY", [key, "-60000", member]);
      const initial: unknown = await redis.send("ZRANGE", [key, "0", "-1", "WITHSCORES"]);
      tick();
      // The refresh runs on the same connection, so it is applied before this read.
      const refreshed: unknown = await redis.send("ZRANGE", [key, "0", "-1", "WITHSCORES"]);
      expect(refreshed).not.toEqual(initial);
      await slot?.release();
      expect(await redis.send("ZCARD", [key])).toBe(0);
    } finally {
      timers.mockRestore();
      await slot?.release();
      await redis.del(key);
    }
  });
});
