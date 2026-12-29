import { expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { accounts, serviceAccountCredentials } from "@k2b/cloud/services";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import { testShortId } from "../../../../../../scripts/fixtures/test-short-id";
import { grantSpaceAccess, listSpaceAccess, listSpaceApiKeys, spaceAccessAdapter, updateSpaceAccessPermission } from "./access";

const suite = suiteFor("database", "nats", "valkey");

const fixture = async () => {
  const suffix = crypto.randomUUID();
  const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${`spaces-manager-${suffix}`}, 'local', 'user', 'Mara Lind') RETURNING id`;
  const [resource] = await sql<{ id: string }[]>`INSERT INTO spaces.spaces (short_id, name)
    VALUES (${testShortId()}, 'Manager guard') RETURNING id`;
  const [machine] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind)
    VALUES (${`spaces helper ${suffix}`}, 'agent') RETURNING id`;
  const [bound] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
    VALUES (${`spaces key ${suffix}`}, 'resource_bound', 'spaces', 'space', ${resource!.id}) RETURNING id`;
  const entries: string[] = [];
  const grant = async (principal: Parameters<typeof grantSpaceAccess>[0]["principal"], permission: "admin" | "read") => {
    const result = await grantSpaceAccess({ spaceId: resource!.id, principal, permission });
    if (!result.ok) throw new Error(result.error.message);
    entries.push(result.data.id);
    return result.data;
  };
  const human = await grant({ type: "user", userId: user!.id }, "admin");
  const agent = await grant({ type: "service_account", serviceAccountId: machine!.id }, "admin");
  const callerUser = await accounts.users.get({ id: user!.id });
  if (!callerUser) throw new Error("Missing fixture user");
  return {
    spaceId: resource!.id,
    human,
    agent,
    boundId: bound!.id,
    grant,
    caller: {
      credentialKind: "session" as const,
      scopes: [],
      actor: { kind: "user" as const, user: callerUser },
      accessSubject: { type: "user" as const, userId: user!.id },
    },
    cleanup: async () => {
      await sql`DELETE FROM spaces.spaces WHERE id = ${resource!.id}::uuid`;
      for (const id of entries) await sql`DELETE FROM auth.access WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${machine!.id}::uuid, ${bound!.id}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${user!.id}::uuid`;
    },
  };
};

suite("Space manager mutation invariants", () => {
  test("the list of API keys says that the account of a key is disabled", async () => {
    const f = await fixture();
    try {
      const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: f.boundId, name: "Import", scopes: ["read"] });
      if (!key.ok) throw new Error(key.error.message);
      const states = async () => (await listSpaceApiKeys(f.spaceId)).map(({ name, state }) => ({ name, state }));
      expect(await states()).toEqual([{ name: "Import", state: "active" }]);
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${f.boundId}::uuid`;
      expect(await states()).toEqual([{ name: "Import", state: "account_disabled" }]);
    } finally {
      await f.cleanup();
    }
  });

  test("Code metadata follows target management in the custom Space access presenter", async () => {
    const f = await fixture();
    const [account] = await sql<{ id: string; handle: string }[]>`INSERT INTO auth.service_accounts (name, kind, title, handle)
      VALUES (${"code:spaces.space:" + f.spaceId}, 'code', 'Private Space', 'code-b100000002') RETURNING id, handle`;
    try {
      const grant = await f.grant({ type: "service_account", serviceAccountId: account!.id }, "read");
      for (const context of [{}, { cloudAdmin: true }, { permission: "read" as const }]) {
        const entry = (await listSpaceAccess(f.spaceId, sql, context)).find((row) => row.id === grant.id);
        expect(entry?.serviceAccountHandle).toBeUndefined();
        expect(entry?.displayName).not.toContain("Private Space");
      }
      const entry = (await listSpaceAccess(f.spaceId, sql, { permission: "admin" })).find((row) => row.id === grant.id);
      expect(entry?.serviceAccountHandle).toBe(account!.handle);
      expect(entry?.displayName).toContain("Private Space");
    } finally {
      await f.cleanup();
      await sql`DELETE FROM auth.service_accounts WHERE id=${account!.id}::uuid`;
    }
  });

  test("public and resource-bound admin entries cannot replace the final independent manager, including adapter removal", async () => {
    const f = await fixture();
    try {
      await f.grant({ type: "public" }, "admin");
      await f.grant({ type: "service_account", serviceAccountId: f.boundId }, "admin");
      expect((await updateSpaceAccessPermission({ spaceId: f.spaceId, accessId: f.agent.id, permission: "read" })).ok).toBe(true);
      const updated = await updateSpaceAccessPermission({ spaceId: f.spaceId, accessId: f.human.id, permission: "read" });
      expect(updated).toMatchObject({ ok: false, error: { code: "LAST_MANAGER", status: 409 } });
      expect(await spaceAccessAdapter.remove(f.spaceId, f.human.id)).toMatchObject({
        ok: false,
        error: { code: "LAST_MANAGER", status: 409 },
      });
      const foreign = await updateSpaceAccessPermission({
        spaceId: f.spaceId,
        accessId: crypto.randomUUID(),
        permission: "admin",
        caller: f.caller,
      });
      expect(foreign).toMatchObject({ ok: false, error: { status: 404 } });
      expect((await listSpaceAccess(f.spaceId)).find((entry) => entry.id === f.human.id)?.permission).toBe("admin");
    } finally {
      await f.cleanup();
    }
  });

  test("concurrent demotions of the last two managers cannot both succeed", async () => {
    const f = await fixture();
    try {
      const results = await Promise.all(
        [f.human, f.agent].map((entry) =>
          updateSpaceAccessPermission({
            spaceId: f.spaceId,
            accessId: entry.id,
            permission: "read",
          }),
        ),
      );
      expect(results.filter((result) => result.ok)).toHaveLength(1);
      expect(results.find((result) => !result.ok)).toMatchObject({ ok: false, error: { code: "LAST_MANAGER" } });
      expect((await listSpaceAccess(f.spaceId)).filter((entry) => entry.permission === "admin")).toHaveLength(1);
    } finally {
      await f.cleanup();
    }
  });

  test("a caller whose manager grant changes while waiting for the resource lock is reauthorized", async () => {
    const f = await fixture();
    let pending: ReturnType<typeof updateSpaceAccessPermission> | undefined;
    try {
      await sql.begin(async (tx) => {
        const [resource] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid FROM spaces.spaces
          WHERE id = ${f.spaceId}::uuid FOR UPDATE`;
        pending = updateSpaceAccessPermission({ spaceId: f.spaceId, accessId: f.agent.id, permission: "read", caller: f.caller });
        const deadline = Date.now() + 5_000;
        while (true) {
          const [row] = await sql<{ blocked: boolean }[]>`SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock'
              AND ${resource!.pid}::int = ANY(pg_blocking_pids(pid))
          ) AS blocked`;
          if (row?.blocked) break;
          if (Date.now() >= deadline) throw new Error("Access mutation did not wait for the resource lock within 5 seconds");
          await Bun.sleep(10);
        }
        await tx`UPDATE auth.access SET permission = 'read' WHERE id = ${f.human.id}::uuid`;
      });
      expect(await pending).toMatchObject({ ok: false, error: { status: 403 } });
      expect((await listSpaceAccess(f.spaceId)).find((entry) => entry.id === f.agent.id)?.permission).toBe("admin");
    } finally {
      await pending;
      await f.cleanup();
    }
  });
});
