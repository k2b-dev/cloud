import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "../../migrate";
import { readUnixIdentity } from "../drives/unix";
import { storeSyncFacts } from "./linux";
import type { LinuxIdentity } from "./snapshot";

const noGroups = { groups: [], memberUsers: [], memberGroups: [], managerUsers: [], managerGroups: [] };
const only = (identities: LinuxIdentity[]) => ({ identities, groups: [], memberships: [], directory: noGroups });

const identity = (handle: string, extra: Partial<LinuxIdentity> = {}): LinuxIdentity => ({
  externalId: `u-${handle}`,
  handle,
  uidNumber: 1_284_400_000 + handle.length,
  gidNumber: 1_284_400_000 + handle.length,
  home: `/home/${handle}`,
  shell: "/bin/bash",
  preserved: false,
  ...extra,
});

/** The stored identities by username; IDs as text, as they are BIGINT. */
const stored = () =>
  sql<{ handle: string; preserved: boolean; shell: string | null; uid: string | null; gid: string | null }[]>`
    SELECT handle, preserved, shell, uid_number::text AS uid, gid_number::text AS gid FROM freeipa.linux_identities
    ORDER BY handle, external_id`;

suiteFor("database")("Linux identities", () => {
  beforeAll(async () => {
    await migrate();
  });
  beforeEach(async () => {
    await sql`DELETE FROM freeipa.linux_identities`;
    await sql`DELETE FROM freeipa.unix_memberships`;
    await sql`DELETE FROM freeipa.unix_groups`;
    await sql`DELETE FROM freeipa.linux_identity_state`;
  });

  test("a sync replaces the identities; a run that ends after a newer one keeps nothing", async () => {
    // IDs above the signed 32-bit range, as an ID range up to 2^32 - 1 gives them, come back as numbers
    await storeSyncFacts(
      10,
      only([
        identity("ada", { uidNumber: 4_294_967_295, gidNumber: 3_000_000_000 }),
        identity("old", { preserved: true, shell: null, gidNumber: null }),
      ]),
    );
    expect((await stored()).map((row) => [row.handle, row.preserved, row.shell, row.uid, row.gid])).toEqual([
      ["ada", false, "/bin/bash", "4294967295", "3000000000"],
      ["old", true, null, "1284400003", null],
    ]);
    expect(await sql`SELECT 1 FROM freeipa.linux_identity_state WHERE stored_at IS NOT NULL`).toHaveLength(1);

    await storeSyncFacts(12, only([identity("bob")]));
    await storeSyncFacts(11, only([identity("ada"), identity("eve")]));
    expect((await stored()).map((row) => row.handle)).toEqual(["bob"]);
    // the same generation again (a retried job) is the same directory
    await storeSyncFacts(12, only([identity("bob"), identity("cyd")]));
    expect((await stored()).map((row) => row.handle)).toEqual(["bob", "cyd"]);
  });

  test("a sync stores more rows than one insert carries", async () => {
    const many = Array.from({ length: 2_345 }, (_, i) => identity(`p${String(i).padStart(5, "0")}`));
    await storeSyncFacts(1, only(many));
    expect((await stored()).map((row) => row.handle)).toEqual(many.map((row) => row.handle));
  });

  test("a person's drive identity comes from the same sync: user, primary group and the groups they belong to", async () => {
    await storeSyncFacts(20, {
      identities: [identity("ada", { uidNumber: 1000, gidNumber: 1000 }), identity("old", { preserved: true })],
      groups: [
        { externalId: "g-staff", gidNumber: 2000 },
        { externalId: "g-big", gidNumber: 4_294_967_295 },
      ],
      // a membership of a group without a Linux ID is not kept
      memberships: [
        { account: "u-ada", group: "g-staff" },
        { account: "u-ada", group: "g-big" },
        { account: "u-ada", group: "g-plain" },
      ],
      directory: noGroups,
    });
    expect(await readUnixIdentity("u-ada")).toEqual({
      uid_number: "1000",
      gid_number: "1000",
      gids: ["2000", "4294967295"],
      generation: "20",
    });
    // a preserved entry and an unknown one have no identity
    expect(await readUnixIdentity("u-old")).toBeNull();
    expect(await readUnixIdentity("u-nobody")).toBeNull();

    // the next sync replaces groups and memberships with the identities; an older one keeps nothing
    await storeSyncFacts(21, {
      identities: [identity("ada", { uidNumber: 1000, gidNumber: 1000 })],
      groups: [],
      memberships: [],
      directory: noGroups,
    });
    await storeSyncFacts(20, {
      identities: [identity("ada")],
      groups: [{ externalId: "g-staff", gidNumber: 2000 }],
      memberships: [{ account: "u-ada", group: "g-staff" }],
      directory: noGroups,
    });
    expect(await readUnixIdentity("u-ada")).toEqual({ uid_number: "1000", gid_number: "1000", gids: [], generation: "21" });
  });
});
