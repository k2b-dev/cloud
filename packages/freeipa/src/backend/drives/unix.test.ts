import { expect, mock, test } from "bun:test";
import { type AclEntry, permits, type UnixDeps, unixIdentityOf } from "./unix";

const ADA = "11111111-1111-4111-8111-111111111111";
type Bound = { externalId: string | null; owned: boolean };

const deps = (bound: Bound | "unavailable", row: Awaited<ReturnType<UnixDeps["read"]>> = null) => {
  const read = mock(async (_externalId: string) => row);
  const externalIdOf = mock(async (_input: unknown) =>
    bound === "unavailable"
      ? ({ ok: false, error: { code: "account_source_unavailable", message: "down", status: 500 } } as const)
      : ({ ok: true, data: bound } as const),
  );
  return { read, externalIdOf, deps: { source: { externalIdOf }, read } satisfies UnixDeps };
};

test("the drives stay closed before the switch, for an account of another source and while Core cannot answer", async () => {
  for (const [bound, reason] of [
    [{ externalId: "u-ada", owned: false }, "not_owner"],
    [{ externalId: null, owned: true }, "not_freeipa"],
    ["unavailable", "unavailable"],
  ] as const) {
    const run = deps(bound);
    expect(await unixIdentityOf(ADA, run.deps)).toEqual({ ok: false, error: reason });
    // nothing of the application's own data is read for a closed drive
    expect(run.read).not.toHaveBeenCalled();
  }
});

test("a person's identity is the user ID, the primary group and every FreeIPA group's ID", async () => {
  const run = deps(
    { externalId: "u-ada", owned: true },
    { uid_number: "4294967295", gid_number: "1284400012", gids: ["2000", "1284400012"] },
  );
  expect(await unixIdentityOf(ADA, run.deps)).toEqual({ ok: true, data: { uid: 4_294_967_295, gids: new Set([1_284_400_012, 2000]) } });
  expect(run.externalIdOf).toHaveBeenCalledWith({ account: ADA });
  expect(run.read).toHaveBeenCalledWith("u-ada");
});

test("no usable identity: none stored yet, none in FreeIPA, or root's", async () => {
  for (const row of [
    null,
    { uid_number: null, gid_number: "1284400012", gids: [] },
    { uid_number: "1284400012", gid_number: null, gids: [] },
    { uid_number: "0", gid_number: "1284400012", gids: [] },
    { uid_number: "1284400012", gid_number: "0", gids: [] },
  ])
    expect(await unixIdentityOf(ADA, deps({ externalId: "u-ada", owned: true }, row).deps)).toEqual({ ok: false, error: "no_identity" });
  // a root group among the others grants nothing
  const run = deps({ externalId: "u-ada", owned: true }, { uid_number: "1000", gid_number: "1000", gids: ["0", "2000"] });
  expect(await unixIdentityOf(ADA, run.deps)).toEqual({ ok: true, data: { uid: 1000, gids: new Set([1000, 2000]) } });
});

test("POSIX ACLs decide as Files decides: owner, named user under the mask, any matching group, then other", () => {
  const ada = { uid: 1000, gids: new Set([1000, 2000]) };
  const acl = (...entries: AclEntry[]) => ({ entries });
  const owned = { uid: 1000, gid: 1000 };
  const foreign = { uid: 3000, gid: 3000 };
  // the owner's bits, not the mask
  expect(permits(owned, acl({ tag: "owner", permissions: "rw-" }, { tag: "mask", permissions: "r--" }), ada, 6)).toBe(true);
  expect(permits(owned, acl({ tag: "owner", permissions: "r--" }, { tag: "other", permissions: "rwx" }), ada, 2)).toBe(false);
  // a named user entry, limited by the mask
  expect(permits(foreign, acl({ tag: "user", id: 1000, permissions: "rw-" }, { tag: "mask", permissions: "r--" }), ada, 2)).toBe(false);
  expect(permits(foreign, acl({ tag: "user", id: 1000, permissions: "rw-" }), ada, 6)).toBe(true);
  // one matching group is enough; a matching group that denies does not fall through to other
  expect(
    permits(foreign, acl({ tag: "group", id: 2000, permissions: "rw-" }, { tag: "group", id: 9000, permissions: "---" }), ada, 6),
  ).toBe(true);
  expect(permits(foreign, acl({ tag: "group", id: 2000, permissions: "---" }, { tag: "other", permissions: "rwx" }), ada, 4)).toBe(false);
  expect(permits({ uid: 3000, gid: 2000 }, acl({ tag: "owningGroup", permissions: "r--" }), ada, 4)).toBe(true);
  // no entry of the person: other
  expect(permits(foreign, acl({ tag: "group", id: 9000, permissions: "rwx" }, { tag: "other", permissions: "r--" }), ada, 4)).toBe(true);
  // root gets nothing for free
  expect(permits(foreign, acl(), { uid: 0, gids: new Set([0]) }, 4)).toBe(false);
});
