import { afterAll, expect, spyOn, test } from "bun:test";
import { createSql, redis } from "@k2b/cloud";
import { accountSource, oauthTokens, session } from "@k2b/cloud/services";
import { SOURCE_CALL_BUDGET_MS } from "@k2b/cloud/services/account-source/budget";
import { buildProjectedUser } from "@k2b/cloud/services/session/user";
import { bindPlatformClients, processQuiesce, withRequestSql } from "../../../../scripts/fixtures/platform";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import * as snapshots from "../backend/accounts/snapshot";
import * as switches from "../backend/accounts/switch";
import routes from "./source";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("freeipa_source_routes");
  afterAll(() => database.drop());
}
await import("../../../../scripts/fixtures/authorization-preload");

const user = buildProjectedUser({
  id: "11111111-1111-4111-8111-111111111111",
  uid: "admin",
  provider: "local",
  profile: "user",
  effective_admin: true,
});
const signIn = () =>
  spyOn(session, "authenticateRequest").mockResolvedValue({
    user,
    data: { userId: user.id, sid: "web", authEpoch: 0, expiresAt: "2099-01-01T00:00:00Z", kind: "web" },
  });
const headers = { cookie: "session_token=browser" };

suiteFor(
  "database",
  "nats",
  "valkey",
)("FreeIPA source preview requests", () => {
  test("source routes retain human and delegated administrator admission and OAuth mutation ceilings", async () => {
    const verify = spyOn(oauthTokens, "verifyAccessToken");
    const start = spyOn(switches, "startSourceSwitch").mockResolvedValue(null);
    try {
      for (const kind of ["human", "delegated", "agent"] as const) {
        for (const scopes of [["read"], ["write"], ["admin"]]) {
          if (kind === "human") verify.mockResolvedValue({ kind: "user", user, scopes, payload: {} });
          else
            verify.mockResolvedValue({
              kind: "service_account",
              oauthClientId: "source-client",
              scopes,
              payload: {},
              serviceAccount: {
                id: "22222222-2222-4222-8222-222222222222",
                name: "Fixture",
                kind: kind === "delegated" ? "user_delegated" : "agent",
                status: "active",
                delegatedUserId: kind === "delegated" ? user.id : null,
                appId: null,
                resourceType: null,
                resourceId: null,
                createdAt: "2026-01-01T00:00:00Z",
                createdBy: user.id,
              },
              delegatedUser: kind === "delegated" ? user : null,
            });
          start.mockClear();
          const response = await routes.request("/switch", {
            method: "POST",
            headers: { authorization: "Bearer fixture", "content-type": "application/json" },
            body: "{}",
          });
          const admitted = kind !== "agent" && !scopes.includes("read");
          expect(response.status).toBe(admitted ? 409 : 403);
          expect(start.mock.calls).toHaveLength(admitted ? 1 : 0);
        }
      }
    } finally {
      start.mockRestore();
      verify.mockRestore();
    }
  });

  test("a paused runtime leaves a recoverable start response", async () => {
    const auth = signIn();
    const start = spyOn(switches, "startSourceSwitch").mockRejectedValue(new switches.SourceSwitchUnavailable());
    try {
      const response = await routes.request("/switch", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: "{}",
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ code: "switch_unavailable", message: expect.stringContaining("Retry") });
    } finally {
      start.mockRestore();
      auth.mockRestore();
    }
  });

  test("a full pool expires admission before answering, drains while still full and never claims later", async () => {
    const auth = signIn();
    const reserve = spyOn(accountSource, "reserveTakeover").mockRejectedValue(new Error("Unexpected late takeover"));
    const pool = createSql({ max: 1 });
    const lease = await pool.reserve();
    const restore = bindPlatformClients({ sql: pool, redis });
    let held = true;
    const release = () => {
      if (held) lease.release();
      held = false;
    };
    // Let a missing bound settle too, so teardown never waits on the connection the test holds.
    const watchdog = setTimeout(release, SOURCE_CALL_BUDGET_MS * 3);
    let quiet: Promise<unknown[]> | undefined;
    let stopped: Promise<void> | undefined;
    switches.sourceSwitchRuntime.start();
    try {
      const request = new Request("http://cloud.test/switch", {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ ticket: "fixture-ticket-0123456789" }),
      });
      const started = performance.now();
      const response = withRequestSql(request, () => routes.fetch(request));
      const admissionDeadline = performance.now() + 2_000;
      while (processQuiesce.inFlight() === 0 && performance.now() < admissionDeadline) await Bun.sleep(5);
      expect(processQuiesce.inFlight()).toBe(1);
      quiet = processQuiesce.quiesce();
      stopped = switches.sourceSwitchRuntime.stop();
      const answer = await response;
      expect(answer.status).toBe(503);
      expect(await answer.json()).toMatchObject({ code: "switch_unavailable", message: expect.stringContaining("Retry") });
      expect(performance.now() - started).toBeLessThan(SOURCE_CALL_BUDGET_MS + 1_000);
      expect(await quiet).toEqual([]);
      await stopped;
      expect(held).toBe(true);
      expect(processQuiesce.inFlight()).toBe(0);
      expect(await lease`SELECT id FROM freeipa.source_switches`).toHaveLength(0);
      release();
      await Bun.sleep(20);
      expect(await pool`SELECT id FROM freeipa.source_switches`).toHaveLength(0);
      expect(reserve).not.toHaveBeenCalled();
    } finally {
      clearTimeout(watchdog);
      release();
      await quiet;
      await stopped;
      await switches.sourceSwitchRuntime.stop();
      await processQuiesce.resume();
      restore();
      await pool.close();
      reserve.mockRestore();
      auth.mockRestore();
    }
  }, 30_000);
  test("a real HTTP preview survives directory replies beyond the default idle period", async () => {
    const auth = signIn();
    const methods: string[] = [];
    const read = spyOn(snapshots, "readSourceSnapshot").mockImplementation(async (observedAt, signal) => {
      const lists = await snapshots.readDirectoryLists(async (method) => {
        signal?.throwIfAborted();
        methods.push(method);
        // fixed wait: Four delayed replies must exceed Bun's 10-second idle timeout to exercise the raised preview timeout.
        await Bun.sleep(3_250);
        signal?.throwIfAborted();
        return { id: 0, error: null, result: { result: [], truncated: false } };
      }, 0);
      return {
        ...snapshots.buildSourceSnapshot(
          lists,
          { baseGroups: [], realmGroups: [], excludedGroups: [], adminGroups: [] },
          new Date(observedAt),
        ),
        transitionPolicy: "demote_to_local",
      };
    });
    const preview = spyOn(accountSource, "preview").mockResolvedValue({
      ok: false,
      error: { code: "account_source_not_owner", message: "Fixture preview completed", status: 403 },
    });
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 10, fetch: routes.fetch });
    try {
      const response = await fetch(new URL("/preview", server.url), { headers, signal: AbortSignal.timeout(25_000) });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ message: "Fixture preview completed" });
      expect(methods).toEqual(["group_find", "user_find", "user_find", "idrange_find"]);
    } finally {
      await server.stop(true);
      preview.mockRestore();
      read.mockRestore();
      auth.mockRestore();
    }
  }, 30_000);

  test.each(["cancel", "refuse"] as const)("preview restores its timeout after %s and forwards the request signal", async (outcome) => {
    const auth = signIn();
    const entered = Promise.withResolvers<void>();
    const controller = new AbortController();
    const preview = spyOn(accountSource, "preview");
    const read = spyOn(snapshots, "readSourceSnapshot").mockImplementation(async (_observedAt, signal) => {
      expect(signal).toBeInstanceOf(AbortSignal);
      entered.resolve();
      if (outcome === "refuse") throw new snapshots.SnapshotRefused("ID ranges are unavailable");
      await new Promise<void>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
      throw new Error("unreachable");
    });
    const timeouts: number[] = [];
    try {
      const pending = routes.request(
        new Request("http://cloud.test/preview", { headers, signal: controller.signal }),
        {},
        {
          timeout(_request: Request, seconds: number) {
            timeouts.push(seconds);
          },
        },
      );
      await entered.promise;
      controller.abort();
      expect((await pending).status).toBe(outcome === "refuse" ? 409 : 500);
      expect(timeouts).toEqual([240, 10]);
      expect(preview).not.toHaveBeenCalled();
    } finally {
      controller.abort();
      read.mockRestore();
      preview.mockRestore();
      auth.mockRestore();
    }
  });
});
