import { expect, mock, test } from "bun:test";
import { type AclEntry, permits, type UnixDeps, unixIdentityOf } from "./unix";

const ADA = "11111111-1111-4111-8111-111111111111";
type Bound = {
  externalId: string | null;
  profile: "user" | "guest" | null;
  usable: boolean;
  owned: boolean;
  generation: number;
};
// Ada as Core knows her after the snapshot of generation 7, and her identity as the application stored it then
const ada: Bound = { externalId: "u-ada", profile: "user", usable: true, owned: true, generation: 7 };
const stored = (uid: string | null, gid: string | null, gids: string[] = [], generation: string | null = "7") => ({
  uid_number: uid,
  gid_number: gid,
  gids,
  generation,
});

const deps = (bound: Bound | "unavailable", row: Awaited<ReturnType<UnixDeps["read"]>> = null) => {
  const read = mock(async (_externalId: string) => row);
  const externalIdOf = mock(async (_input: unknown) =>
    bound === "unavailable"
      ? ({ ok: false, error: { code: "account_source_unavailable", message: "down", status: 500 } } as const)
      : ({ ok: true, data: bound } as const),
  );
  return { read, externalIdOf, deps: { source: { externalIdOf }, read } satisfies UnixDeps };
};

test("the drives stay closed before the switch, for an account of another source or that may not act, and while Core cannot answer", async () => {
  for (const [bound, reason] of [
    [{ ...ada, owned: false }, "not_owner"],
    [{ ...ada, externalId: null, profile: null, usable: false }, "not_freeipa"],
    // locked, expired or its category switched off
    [{ ...ada, usable: false }, "not_usable"],
    // Files serves the drives to people, not to guests
    [{ ...ada, profile: "guest" }, "not_usable"],
    ["unavailable", "unavailable"],
  ] as const) {
    const run = deps(bound);
    expect(await unixIdentityOf(ADA, run.deps)).toEqual({ ok: false, error: reason });
    // nothing of the application's own data is read for a closed drive
    expect(run.read).not.toHaveBeenCalled();
  }
});

test("a person's identity is the user ID, the primary group and every FreeIPA group's ID", async () => {
  const run = deps(ada, stored("4294967295", "1284400012", ["2000", "1284400012"]));
  expect(await unixIdentityOf(ADA, run.deps)).toEqual({ ok: true, data: { uid: 4_294_967_295, gids: new Set([1_284_400_012, 2000]) } });
  expect(run.externalIdOf).toHaveBeenCalledWith({ account: ADA });
  expect(run.read).toHaveBeenCalledWith("u-ada");
});

test("no usable identity: none stored yet, none in FreeIPA, or root's", async () => {
  for (const row of [null, stored(null, "1284400012"), stored("1284400012", null), stored("0", "1284400012"), stored("1284400012", "0")])
    expect(await unixIdentityOf(ADA, deps(ada, row).deps)).toEqual({ ok: false, error: "no_identity" });
  // a root group among the others grants nothing
  const run = deps(ada, stored("1000", "1000", ["0", "2000"]));
  expect(await unixIdentityOf(ADA, run.deps)).toEqual({ ok: true, data: { uid: 1000, gids: new Set([1000, 2000]) } });
});

test("an identity of another snapshot than the one Core applied last opens nothing", async () => {
  // Core applied generation 8, but storing its Linux facts failed or has not happened yet: the groups of 7 may be gone,
  // and no other generation counts either
  for (const generation of ["7", "9", null])
    expect(await unixIdentityOf(ADA, deps({ ...ada, generation: 8 }, stored("1000", "1000", ["2000"], generation)).deps)).toEqual({
      ok: false,
      error: "no_identity",
    });
  expect(await unixIdentityOf(ADA, deps({ ...ada, generation: 8 }, stored("1000", "1000", ["2000"], "8")).deps)).toMatchObject({
    ok: true,
  });
});

test("Core counts as it stood while the identity was read: a snapshot applied meanwhile, or a lock, opens nothing", async () => {
  // Core stands at 7 while the application still holds 6; Core applies 8 and the late store of 7 lands before the read
  const moved = (next: Bound) => {
    const run = deps(ada, stored("1000", "1000", ["2000"], "7"));
    run.externalIdOf.mockResolvedValueOnce({ ok: true, data: ada }).mockResolvedValueOnce({ ok: true, data: next });
    return run;
  };
  expect(await unixIdentityOf(ADA, moved({ ...ada, generation: 8 }).deps)).toEqual({ ok: false, error: "no_identity" });
  expect(await unixIdentityOf(ADA, moved({ ...ada, generation: 8, usable: false }).deps)).toEqual({ ok: false, error: "not_usable" });
  expect(await unixIdentityOf(ADA, moved({ ...ada, owned: false }).deps)).toEqual({ ok: false, error: "not_owner" });
  // the account was bound to another entry meanwhile
  expect(await unixIdentityOf(ADA, moved({ ...ada, externalId: "u-other" }).deps)).toEqual({ ok: false, error: "no_identity" });
  const steady = moved(ada);
  expect(await unixIdentityOf(ADA, steady.deps)).toMatchObject({ ok: true });
  expect(steady.externalIdOf).toHaveBeenCalledTimes(2);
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
