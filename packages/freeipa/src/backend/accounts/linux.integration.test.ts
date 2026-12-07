import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "../../migrate";
import { LINUX_PAGE_SIZE, listLinuxIdentities, storeLinuxIdentities } from "./linux";
import type { LinuxIdentity } from "./snapshot";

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

suiteFor("database")("Linux identities", () => {
  beforeAll(async () => {
    await migrate();
  });
  beforeEach(async () => {
    await sql`DELETE FROM freeipa.linux_identities`;
    await sql`DELETE FROM freeipa.linux_identity_state`;
  });

  test("a sync replaces the identities; a run that ends after a newer one keeps nothing", async () => {
    // IDs above the signed 32-bit range, as an ID range up to 2^32 - 1 gives them, come back as numbers
    await storeLinuxIdentities(10, [
      identity("ada", { uidNumber: 4_294_967_295, gidNumber: 3_000_000_000 }),
      identity("old", { preserved: true, shell: null, gidNumber: null }),
    ]);
    const first = await listLinuxIdentities();
    expect(first.identities.map((row) => [row.handle, row.preserved, row.shell, row.uidNumber, row.gidNumber])).toEqual([
      ["ada", false, "/bin/bash", 4_294_967_295, 3_000_000_000],
      ["old", true, null, 1_284_400_003, null],
    ]);
    expect(first.storedAt).not.toBeNull();

    await storeLinuxIdentities(12, [identity("bob")]);
    await storeLinuxIdentities(11, [identity("ada"), identity("eve")]);
    expect((await listLinuxIdentities()).identities.map((row) => row.handle)).toEqual(["bob"]);
    // the same generation again (a retried job) is the same directory
    await storeLinuxIdentities(12, [identity("bob"), identity("cyd")]);
    expect((await listLinuxIdentities()).identities.map((row) => row.handle)).toEqual(["bob", "cyd"]);
  });

  test("the list pages by username and stores more rows than one insert carries", async () => {
    const many = Array.from({ length: 2_345 }, (_, i) => identity(`p${String(i).padStart(5, "0")}`));
    await storeLinuxIdentities(1, many);
    const seen: string[] = [];
    let after: string | undefined;
    do {
      const page = await listLinuxIdentities(after);
      expect(page.identities.length).toBeLessThanOrEqual(LINUX_PAGE_SIZE);
      seen.push(...page.identities.map((row) => row.handle));
      after = page.next ?? undefined;
    } while (after);
    expect(seen).toEqual(many.map((row) => row.handle));
  });
});
