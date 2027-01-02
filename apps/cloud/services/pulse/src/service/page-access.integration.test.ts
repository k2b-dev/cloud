import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import { newShortId } from "../lib/short-id";
import { adminFixtureIdentity } from "../store/admin-identity.test-fixture";
import { accessScopeFor } from "./access.test-fixture";
import { adminBaseIdsAmong, authorizeBase, baseIdFor, identityScope, scopeFromAuthority } from "./access-control";

/**
 * A page load reads a person's grant on a base once, however many services check it; nothing beyond that load
 * keeps the answer: the next request, work the load left running, an API call and a transaction read it fresh.
 */
suiteFor("database", "valkey")("Pulse grant read per page load", () => {
  let memberId: string, baseId: string, accessId: string;
  beforeAll(async () => {
    const [person] = await sql<{ id: string }[]>`
      INSERT INTO auth.users(uid, provider, profile, display_name)
      VALUES (${`grant-reader-${crypto.randomUUID()}`}, 'local', 'user', 'Grant reader') RETURNING id`;
    memberId = person!.id;
    const [base] = await sql<{ id: string }[]>`
      INSERT INTO pulse.bases(short_id, name, timezone) VALUES (${newShortId()}, 'Grants', 'Europe/Berlin') RETURNING id`;
    baseId = base!.id;
  });
  afterAll(async () => {
    if (baseId) await sql`DELETE FROM pulse.bases WHERE id=${baseId}::uuid`;
    if (accessId) await sql`DELETE FROM auth.access WHERE id=${accessId}::uuid`;
    if (memberId) await sql`DELETE FROM auth.users WHERE id=${memberId}::uuid`;
  });
  const scope = () => {
    const identity = adminFixtureIdentity(memberId, false);
    const result = accessScopeFor(identity.actor, identity.accessSubject);
    if (!result.ok) throw new Error("Missing access scope");
    return result.data;
  };
  const grant = async () => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.access(user_id, permission) VALUES (${memberId}::uuid, 'read') RETURNING id`;
    accessId = row!.id;
    await sql`INSERT INTO pulse.base_access(base_id, access_id) VALUES (${baseId}::uuid, ${accessId}::uuid)`;
  };
  const revoke = async () => {
    await sql`DELETE FROM auth.access WHERE id=${accessId}::uuid`;
  };
  const grantReads = (statements: string[]) => statements.filter((text) => text.includes("MAX(a.permission)"));

  test("concurrent checks share one grant and the next request observes revocation", async () => {
    await grant();
    const meter = await meterSql();
    try {
      const entry = scope();
      const reads = await meter.during(async () => {
        const [read, again, write] = await Promise.all([
          authorizeBase(baseId, entry, "read"),
          authorizeBase(baseId.toUpperCase(), entry, "read"),
          authorizeBase(baseId, entry, "write"),
        ]);
        expect(read.ok && baseIdFor(read.data, "read")).toBe(baseId);
        expect(again.ok).toBe(true);
        expect(write.ok).toBe(false);
        expect(await adminBaseIdsAmong(entry, [baseId])).toEqual(new Set());
      });
      expect(reads).toHaveLength(1);
      expect(grantReads(reads)).toHaveLength(1);
      await revoke();
      const denied = scope();
      const repeated = await meter.during(async () => {
        expect((await authorizeBase(baseId, denied, "read")).ok).toBe(false);
        expect((await authorizeBase(baseId, denied, "admin")).ok).toBe(false);
      });
      expect(repeated).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  test("warm decisions cannot be moved to another user, target or credential", async () => {
    await grant();
    try {
      const entry = scope();
      expect((await authorizeBase(baseId, entry, "read")).ok).toBe(true);
      const other = adminFixtureIdentity(crypto.randomUUID(), false);
      expect(identityScope({ ...other, scope: { ok: true, data: entry } }).ok).toBe(false);
      expect(accessScopeFor(entry.authority.actor, other.accessSubject).ok).toBe(false);
      expect((await authorizeBase(crypto.randomUUID(), entry, "read")).ok).toBe(false);
      const limited = scopeFromAuthority({ ...entry.authority, credentialKind: "oauth", scopes: ["openid"] });
      if (!limited.ok) throw new Error("Missing limited scope");
      expect((await authorizeBase(baseId, limited.data, "read")).ok).toBe(false);
    } finally {
      await revoke();
    }
  });

  test("a transaction rechecks against its own writes even with a warm request", async () => {
    await grant();
    const entry = scope();
    expect((await authorizeBase(baseId, entry, "read")).ok).toBe(true);
    await sql.begin(async (tx) => {
      await tx`DELETE FROM auth.access WHERE id=${accessId}::uuid`;
      expect((await authorizeBase(baseId, entry, "read", tx)).ok).toBe(false);
    });
    expect((await authorizeBase(baseId, scope(), "read")).ok).toBe(false);
  });
});
