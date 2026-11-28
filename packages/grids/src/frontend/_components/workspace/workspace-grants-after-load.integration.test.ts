import { afterAll, beforeAll, describe, expect, spyOn } from "bun:test";
import { sql } from "@k2b/cloud";
import { testInfra } from "../../../../../../scripts/fixtures/test-infra";
import { postgresTest, testShortId, testUuid } from "../../../integration-test-utils";
import { migrate } from "../../../migrate";
import { loadGridsWorkspaceState } from "./workspace-state";
import * as access from "./workspace-state-access";
import type { AuthUser } from "./workspace-state-model";

// A page load reads the person's grants once and keeps them for that load (`userForOneLoad`). Work the load started
// that runs after it (a promise, a stream, a refresh) must not keep the old grant: once the load ends, the same user
// object reads afresh, and a grant revoked meanwhile is refused (W5 found this gap in the same pattern, 27.11.).

const fixture = { userId: testUuid(), baseId: testUuid(), basePublicId: testShortId(), accessId: "" };

beforeAll(async () => {
  if (!testInfra.database) return;
  await migrate();
  await sql`INSERT INTO auth.users (id, uid, provider, profile, display_name, given_name, sn)
    VALUES (${fixture.userId}::uuid, ${fixture.userId}, 'local', 'user', 'Mira Solberg', 'Mira', 'Solberg')`;
  await sql`INSERT INTO grids.bases (id, short_id, name) VALUES (${fixture.baseId}::uuid, ${fixture.basePublicId}, 'Werkstatt')`;
  const [grant] = await sql<{ id: string }[]>`
    INSERT INTO auth.access (user_id, permission) VALUES (${fixture.userId}::uuid, 'write'::auth.permission_level) RETURNING id::text AS id`;
  fixture.accessId = grant!.id;
  await sql`INSERT INTO grids.base_access (base_id, access_id) VALUES (${fixture.baseId}::uuid, ${fixture.accessId}::uuid)`;
});

afterAll(async () => {
  if (!testInfra.database) return;
  await sql`DELETE FROM grids.audit_log WHERE base_id = ${fixture.baseId}::uuid`;
  await sql`DELETE FROM grids.bases WHERE id = ${fixture.baseId}::uuid`;
  await sql`DELETE FROM auth.access WHERE id = ${fixture.accessId}::uuid`;
  await sql`DELETE FROM auth.users WHERE id = ${fixture.userId}::uuid`;
});

describe("the grants of a page load", () => {
  postgresTest("work still running after the load reads afresh and is refused once the grant is revoked", async () => {
    // the user object the load works with, as work it started would keep it
    const made: AuthUser[] = [];
    const original = access.userForOneLoad;
    const spy = spyOn(access, "userForOneLoad").mockImplementation((user) => {
      const own = original(user);
      made.push(own);
      return own;
    });
    try {
      const state = await loadGridsWorkspaceState(
        {
          user: { id: fixture.userId, memberofGroupIds: [] },
          baseShortId: fixture.basePublicId,
          href: `http://cloud.test/app/grids/${fixture.basePublicId}`,
          activeTableSlug: null,
        },
        { liveCursor: async () => null },
      );
      expect(state.kind).toBe("ok");
    } finally {
      spy.mockRestore();
    }
    const [user] = made;
    if (!user) throw new Error("the load made no user of its own");
    // the load is over; the person loses the base
    await sql`DELETE FROM grids.base_access WHERE base_id = ${fixture.baseId}::uuid AND access_id = ${fixture.accessId}::uuid`;
    expect(await access.resolveBaseLevel(user, fixture.baseId)).toBe("none");
    expect(await access.canReadBase(user, fixture.baseId)).toBe(false);
  });
});
