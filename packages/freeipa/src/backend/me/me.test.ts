import { afterAll, beforeAll, expect, mock, spyOn, test } from "bun:test";
import type { SourceSyncResult } from "@k2b/cloud/contracts";
import type { freeipa } from "@k2b/cloud/server/services";
import { audit, type FreeIpaConfig } from "@k2b/cloud/services";
import {
  addSshKey,
  changePassword,
  extendAccount,
  type MeDeps,
  ownAccount,
  type Person,
  removeSshKey,
  SSH_KEY_LIMITS,
  updateContact,
} from "./index";

type Answer = Awaited<ReturnType<typeof freeipa.client.call>>;

const config: FreeIpaConfig = {
  enabled: true,
  configured: true,
  missingSettings: [],
  url: "https://ipa.example.test",
  serviceUser: "svc",
  servicePassword: "secret",
  adminGroups: ["admins"],
  groupsBaseSync: ["staff"],
  groupsBaseIpaRealm: ["staff"],
  groupsExcluded: [],
  caCert: "",
  allowInsecure: false,
  syncGuard: { maxUserChanges: 100, maxUserChangePercent: 100, maxGroupDeletions: 100, maxGroupDeletionPercent: 100 },
  accountTransitionPolicy: "demote_to_local_guest",
};
const person: Person = { id: "00000000-0000-4000-8000-000000000001", uid: "ghopper", provider: "ipa", roles: ["user"] };
const KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIGraceHopperKey0000000000000000000000000000 grace@laptop";
/** Core's reservations: each status call reserves a later observation time. */
const reservation = (n: number) => ({ generation: 8 + n, observedAt: `2026-12-07T10:00:00.00000${n}Z` });
const stored: SourceSyncResult = {
  accounts: { created: 0, updated: 1, removed: 0, skipped: 0 },
  groups: { created: 0, updated: 0, deleted: 0 },
  memberships: 0,
  conflicts: [],
  protectedAdmins: [],
};
// Today is 7 December 2026; Grace's account runs until the end of January 2027.
const now = new Date("2026-12-07T10:00:00Z");

const entry = (extra: Record<string, unknown> = {}) => ({
  uid: ["ghopper"],
  ipauniqueid: ["e-grace"],
  givenname: ["Grace"],
  sn: ["Hopper"],
  mail: ["grace.hopper@example.test"],
  telephonenumber: ["+49 30 1234567"],
  mobile: ["+49 171 1234567"],
  street: ["Werkstraße 1"],
  postalcode: ["10115"],
  l: ["Berlin"],
  st: ["Berlin"],
  ipasshpubkey: [KEY],
  sshpubkeyfp: ["SHA256:abc grace@laptop (ssh-ed25519)"],
  uidnumber: ["1284400012"],
  gidnumber: ["1284400012"],
  homedirectory: ["/home/ghopper"],
  loginshell: ["/bin/bash"],
  krbprincipalexpiration: [{ __datetime__: "20270131235959Z" }],
  krbpasswordexpiration: [{ __datetime__: "20270214000000Z" }],
  nsaccountlock: false,
  memberof_group: ["staff"],
  ...extra,
});

const answer = (result: unknown): Answer => ({ result: { result }, error: null, id: 0 });
const rpcError = (name: string, code: number): Answer => ({ result: null, error: { code, message: name, name, kind: "rpc" }, id: 0 });

/** A FreeIPA and Core that answer as told; every call is recorded. */
const fakes = (
  state: { owned?: boolean; owner?: string | null; entry?: Record<string, unknown>; selfExtend?: boolean; busy?: boolean } = {},
) => {
  const current = { entry: state.entry ?? entry() };
  const calls: { method: string; options: Record<string, unknown>; session?: string }[] = [];
  const writes: Record<string, (options: Record<string, unknown>) => Answer> = {};
  const upsert = mock(async (_input: unknown) => ({ ok: true as const, data: stored }));
  let reserved = 0;
  // one change at a time, as the database lock orders them across replicas
  let held: Promise<unknown> = Promise.resolve();
  const deps: MeDeps = {
    config: async () => config,
    call: async (_config, method, _args, options, session) => {
      calls.push({ method, options, ...(session ? { session } : {}) });
      if (method === "user_show") return answer(current.entry);
      const write = writes[method];
      if (write) return write(options);
      const { all: _, ...changed } = options;
      current.entry = {
        ...current.entry,
        // an empty value removes the attribute, as in FreeIPA
        ...Object.fromEntries(
          Object.entries(changed).map(([key, value]) => [key, Array.isArray(value) ? value : value === "" ? [] : [value]]),
        ),
      };
      return answer(current.entry);
    },
    login: async (_config, _handle, password) =>
      password === "correct" ? { status: "success" as const, session: "grace-session" } : { status: "failed" as const },
    source: {
      status: async () => ({ ok: true as const, data: { owned: state.owned ?? true, generation: 8, next: reservation(++reserved) } }),
      accountOf: async () => ({ ok: true as const, data: { account: state.owner === undefined ? person.id : state.owner } }),
      upsert,
    },
    lock: async (_person, busy, work) => {
      if (state.busy) return busy;
      const run = held.then(() => {
        calls.push({ method: "lock", options: {} });
        return work();
      });
      held = run.catch(() => null);
      return run;
    },
    selfExtend: async () => state.selfExtend ?? true,
    expiryDays: async () => 365,
    now: () => now,
  };
  return { deps, calls, writes, upsert, current };
};

// Audit rows are Core's; these tests check what is written to FreeIPA and Core's account.
const spies = [
  spyOn(audit, "recordResult").mockImplementation(async (params) => params.result),
  spyOn(audit, "recordResultAfterSideEffect").mockImplementation(async (params) => params.result),
];
beforeAll(() => {
  for (const spy of spies) spy.mockClear();
});
afterAll(() => {
  for (const spy of spies) spy.mockRestore();
});

test("the page reads the person's own entry, only while this application owns the source and Core binds it to them", async () => {
  const run = fakes();
  const own = await ownAccount(run.deps, person);
  expect(own).toEqual({
    ok: true,
    data: {
      handle: "ghopper",
      email: "grace.hopper@example.test",
      displayName: "Grace Hopper",
      phone: "+49 30 1234567",
      mobile: "+49 171 1234567",
      employeeType: "",
      address: { street: "Werkstraße 1", postalCode: "10115", city: "Berlin", state: "Berlin" },
      sshKeys: [{ key: KEY, fingerprint: "SHA256:abc grace@laptop (ssh-ed25519)" }],
      linux: { uidNumber: 1_284_400_012, gidNumber: 1_284_400_012, home: "/home/ghopper", shell: "/bin/bash" },
      expiresAt: "2027-01-31T23:59:59.000Z",
      passwordExpiresAt: "2027-02-14T00:00:00.000Z",
      extend: "allowed",
    },
  });
  expect((await ownAccount(fakes({ owned: false }).deps, person)).ok).toBe(false);
  expect(await ownAccount(fakes({ owned: false }).deps, person)).toMatchObject({ error: { code: "not_owner" } });
  // an entry of the same name that Core binds to another account, or to none, is never shown or written
  expect(await ownAccount(fakes({ owner: "00000000-0000-4000-8000-000000000002" }).deps, person)).toMatchObject({
    error: { code: "not_freeipa" },
  });
  expect(await ownAccount(fakes({ owner: null }).deps, person)).toMatchObject({ error: { code: "not_freeipa" } });
  const local = fakes();
  expect(await ownAccount(local.deps, { ...person, provider: "local" })).toMatchObject({ error: { code: "not_freeipa" } });
  expect(local.calls).toEqual([]);
  expect(await ownAccount(fakes({ entry: entry({ krbprincipalexpiration: undefined }) }).deps, person)).toMatchObject({
    data: { expiresAt: null, extend: "never_expires" },
  });
  expect(await ownAccount(fakes({ selfExtend: false }).deps, person)).toMatchObject({ data: { extend: "off" } });
});

test("phone and address are written as given; an empty value removes it", async () => {
  const run = fakes();
  const changed = await updateContact(run.deps, person, {
    phone: "",
    address: { street: "Hafenweg 2", postalCode: "20457", city: "Hamburg", state: "" },
  });
  expect(changed).toMatchObject({ ok: true, data: { phone: "", address: { street: "Hafenweg 2", city: "Hamburg", state: "" } } });
  expect(run.calls.at(-1)).toEqual({
    method: "user_mod",
    options: { telephonenumber: "", street: "Hafenweg 2", postalcode: "20457", l: "Hamburg", st: "", all: true },
  });
  // the same values again change nothing in FreeIPA, and that is no failure: the client answers it without an entry
  run.writes.user_mod = () => ({ result: { result: null, count: 0, truncated: false, summary: "no modifications" }, error: null, id: 0 });
  expect((await updateContact(run.deps, person, { phone: "", address: { street: "", postalCode: "", city: "", state: "" } })).ok).toBe(
    true,
  );
});

test("an SSH key is added once, in a known format and within the bounds, and removed by its type and body", async () => {
  const run = fakes();
  expect(await addSshKey(run.deps, person, "not a key")).toMatchObject({ error: { code: "key_invalid" } });
  expect(await addSshKey(run.deps, person, `${KEY.split(" ").slice(0, 2).join(" ")} other comment`)).toMatchObject({
    error: { code: "key_exists" },
  });
  const second = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTY= grace@desk";
  expect(await addSshKey(run.deps, person, `  ${second}\n`)).toMatchObject({ ok: true });
  expect(run.calls.at(-1)?.options.ipasshpubkey).toEqual([KEY, second]);
  expect((await addSshKey(run.deps, person, `ssh-rsa ${"A".repeat(SSH_KEY_LIMITS.length)}`)).ok).toBe(false);

  const full = fakes({ entry: entry({ ipasshpubkey: Array.from({ length: SSH_KEY_LIMITS.keys }, (_, i) => `ssh-ed25519 AAAA${i}`) }) });
  expect(await addSshKey(full.deps, person, second)).toMatchObject({ error: { code: "too_many_keys" } });

  expect(await removeSshKey(run.deps, person, KEY.split(" ").slice(0, 2).join(" "))).toMatchObject({ ok: true });
  expect(run.calls.at(-1)?.options.ipasshpubkey).toEqual([second]);
  // the last key leaves an empty attribute, which FreeIPA reads as no keys
  await removeSshKey(run.deps, person, second);
  expect(run.calls.at(-1)?.options.ipasshpubkey).toBe("");
  const writes = run.calls.length;
  expect((await removeSshKey(run.deps, person, second)).ok).toBe(true);
  expect(run.calls.slice(writes).map((call) => call.method)).toEqual(["lock", "user_show"]);
  // the bound is in bytes: a comment of four-byte characters keeps the key under 8192 characters but not under 8 KiB
  const wide = `${second.split(" ").slice(0, 2).join(" ")} ${"😀".repeat(2_100)}`;
  expect(wide.length).toBeLessThan(SSH_KEY_LIMITS.length);
  expect(await addSshKey(run.deps, person, wide)).toMatchObject({ error: { code: "key_invalid" } });
});

test("changes of one account run one after the other, each on the entry as it is then, so none brings back what another removed", async () => {
  const run = fakes();
  const second = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTY= grace@desk";
  const [removed, added] = await Promise.all([removeSshKey(run.deps, person, KEY), addSshKey(run.deps, person, second)]);
  expect(removed.ok && added.ok).toBe(true);
  expect(run.current.entry.ipasshpubkey).toEqual([second]);
  // each change reads the entry after it took the lock
  expect(run.calls.map((call) => call.method)).toEqual(["lock", "user_show", "user_mod", "lock", "user_show", "user_mod"]);
  // while the lock is taken elsewhere, nothing is read or written
  const busy = fakes({ busy: true });
  expect(await addSshKey(busy.deps, person, second)).toMatchObject({ error: { code: "busy", status: 409 } });
  expect(await extendAccount(busy.deps, person)).toMatchObject({ error: { code: "busy" } });
  expect(busy.calls).toEqual([]);
});

test("a write that reached another entry of the same username fails, and an added key leaves that entry again", async () => {
  const run = fakes();
  const second = "ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTY= grace@desk";
  // renamed in between: the name now belongs to another entry, which already has a key of its own
  const other = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOtherPersonKey00000000000000000000000000 other@host";
  run.writes.user_mod = (options) =>
    options.ipasshpubkey === undefined
      ? answer(entry({ ipauniqueid: ["e-other"] }))
      : answer(entry({ ipauniqueid: ["e-other"], ipasshpubkey: [other, second] }));
  expect(await addSshKey(run.deps, person, second)).toMatchObject({ error: { code: "unavailable" } });
  expect(run.calls.slice(-2)).toEqual([
    { method: "user_mod", options: { ipasshpubkey: [KEY, second], all: true } },
    { method: "user_mod", options: { ipasshpubkey: [other] } },
  ]);
  expect(await updateContact(run.deps, person, { phone: "1", address: { street: "", postalCode: "", city: "", state: "" } })).toMatchObject(
    {
      error: { code: "unavailable" },
    },
  );
});

test("the password changes with the person's own session after the current one, and FreeIPA's policy answers", async () => {
  const run = fakes();
  expect(await changePassword(run.deps, person, { currentPassword: "wrong", newPassword: "new password" })).toMatchObject({
    error: { code: "wrong_password" },
  });
  expect(run.calls.filter((call) => call.method === "user_mod")).toEqual([]);
  run.writes.user_mod = () => rpcError("PasswordPolicy", 4203);
  expect(await changePassword(run.deps, person, { currentPassword: "correct", newPassword: "short" })).toMatchObject({
    error: { code: "password_rejected" },
  });
  delete run.writes.user_mod;
  expect(await changePassword(run.deps, person, { currentPassword: "correct", newPassword: "a long new password" })).toEqual({
    ok: true,
    data: null,
  });
  expect(run.calls.at(-1)).toEqual({ method: "user_mod", options: { userpassword: "a long new password" }, session: "grace-session" });
});

test("extending runs the account term from today to the end of that day, keeps a later expiry, and refreshes Core", async () => {
  const run = fakes();
  const extended = await extendAccount(run.deps, person);
  expect(extended).toMatchObject({ ok: true, data: { expiresAt: "2027-12-07T23:59:59.000Z" } });
  expect(run.calls.find((call) => call.method === "user_mod")?.options).toEqual({ krbprincipalexpiration: "20271207235959Z", all: true });
  // Core gets the entry as read after the write, with a time reserved after it: a sync that read the earlier expiry
  // before the write carries an earlier time and cannot win
  expect(run.calls.map((call) => call.method)).toEqual(["lock", "user_show", "user_mod", "user_show"]);
  expect(run.upsert).toHaveBeenCalledWith({
    observedAt: reservation(2).observedAt,
    account: expect.objectContaining({ externalId: "e-grace", handle: "ghopper", expiresAt: "2027-12-07T23:59:59.000Z" }),
  });
  // Core keeping a newer observation is no failure of the extension; the next sync brings it
  const kept = fakes();
  kept.upsert.mockResolvedValueOnce({ ok: true, data: { ...stored, accounts: { ...stored.accounts, updated: 0, skipped: 1 } } });
  expect(await extendAccount(kept.deps, person)).toMatchObject({ ok: true });
  expect(spies[1]!).toHaveBeenLastCalledWith(expect.objectContaining({ action: "freeipa.me.extend", metadata: { core: "pending" } }));

  const later = fakes({ entry: entry({ krbprincipalexpiration: [{ __datetime__: "20300101000000Z" }] }) });
  expect(await extendAccount(later.deps, person)).toMatchObject({ ok: true, data: { expiresAt: "2030-01-01T00:00:00.000Z" } });
  expect(later.calls.map((call) => call.method)).toEqual(["lock", "user_show"]);

  expect(await extendAccount(fakes({ selfExtend: false }).deps, person)).toMatchObject({ error: { code: "extend_off" } });
  expect(await extendAccount(fakes({ entry: entry({ krbprincipalexpiration: undefined }) }).deps, person)).toMatchObject({
    error: { code: "never_expires" },
  });
  expect(await extendAccount(fakes({ entry: entry({ nsaccountlock: "TRUE" }) }).deps, person)).toMatchObject({
    error: { code: "not_eligible" },
  });
  expect(await extendAccount(fakes({ entry: entry({ memberof_group: ["other"] }) }).deps, person)).toMatchObject({
    error: { code: "not_eligible" },
  });
  expect(
    await extendAccount(fakes({ entry: entry({ krbprincipalexpiration: [{ __datetime__: "20261201000000Z" }] }) }).deps, person),
  ).toMatchObject({ error: { code: "not_eligible" } });
});
