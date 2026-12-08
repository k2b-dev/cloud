import { expect, mock, test } from "bun:test";
import {
  type AccountSourceError,
  type SourceRemovedAccount,
  SourceRemovedQuerySchema,
  type SourceSettleInput,
  SourceSettleInputSchema,
  type SourceStatus,
  SourceSyncInputSchema,
  type SourceSyncResult,
} from "@k2b/cloud/contracts";
import type { Result } from "@k2b/stdlib";
import type { SyncFacts } from "./linux";
import type { DirectoryRead } from "./snapshot";
import { type AccountSyncDeps, AccountSyncRefused, settleLeftAccounts, syncAccounts } from "./sync";

const snapshot: DirectoryRead = {
  accounts: [],
  groups: [],
  memberships: [],
  knownNames: ["ada"],
  idRanges: [],
  skipped: [{ kind: "account", name: "a:b" }],
  held: { externalIds: [], handles: [] },
  expired: { externalIds: [], handles: [] },
  linux: [],
  unixGroups: [{ externalId: "g-staff", gidNumber: 2000 }],
  directory: {
    groups: [{ externalId: "g-staff", handle: "staff", description: null, gidNumber: 2000, excluded: false }],
    memberUsers: [],
    memberGroups: [],
    managerUsers: [{ group: "g-staff", member: "u-ada" }],
    managerGroups: [],
  },
  transitionPolicy: "demote_to_local_guest",
};
const keepNothing = async () => {};
const version = async () => "0";
const resync = async () => {};
const nothingRemoved = {
  removed: async () => ({ ok: true as const, data: { accounts: [], next: null } }),
  settle: async () => refused("not_found"),
};
const applied: SourceSyncResult = {
  accounts: { created: 1, updated: 0, removed: 0, skipped: 0 },
  groups: { created: 0, updated: 0, deleted: 0 },
  memberships: 0,
  conflicts: [],
  protectedAdmins: [],
};
const next = { generation: 1_800_000_000_000_000, observedAt: "2030-01-02T03:04:05.000001Z" };
/** Core account IDs are UUIDs; the contract parses them. */
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const refused = (code: AccountSourceError["code"]) => ({ ok: false as const, error: { code, message: code, status: 409 as const } });
const owner = (owned: boolean) => ({ ok: true as const, data: { owned, generation: 7, next } });
const fake = (
  status: Result<SourceStatus, AccountSourceError>,
  sync: Result<SourceSyncResult, AccountSourceError> = { ok: true, data: applied },
) => {
  const read = mock(async (_observedAt: string): Promise<DirectoryRead> => snapshot);
  const write = mock(async (_input: unknown) => sync);
  const storeFacts = mock(async (_generation: number, _facts: SyncFacts) => {});
  const deps: AccountSyncDeps = {
    source: { ...nothingRemoved, status: async () => status, sync: write },
    read,
    storeFacts,
    version,
    resync,
    schedulePending: async () => {},
  };
  return { read, write, storeFacts, deps };
};

test("the directory is not read while the application does not own the account source", async () => {
  for (const [status, reason] of [
    [refused("account_source_not_declared"), "not_declared"],
    [owner(false), "not_owner"],
  ] as const) {
    const run = fake(status);
    expect(await syncAccounts(run.deps)).toEqual({ outcome: "skipped", reason });
    expect(run.read).not.toHaveBeenCalled();
    expect(run.write).not.toHaveBeenCalled();
  }
  await expect(syncAccounts(fake(refused("account_source_unavailable")).deps)).rejects.toThrow("Core could not report");
});

test("the version is noted before Core status, and a lost fact-store race triggers a new full sync without settling accounts", async () => {
  const run = fake(owner(true));
  const order: string[] = [];
  run.deps.source.status = async () => {
    order.push("status");
    return owner(true);
  };
  run.deps.version = async () => {
    order.push("version");
    return "7";
  };
  run.deps.read = async () => {
    order.push("read");
    return snapshot;
  };
  run.deps.storeFacts = async (_generation, _facts, version) => {
    expect(version).toBe("7");
    order.push("store");
    return false;
  };
  run.deps.resync = async () => {
    order.push("resync");
  };
  run.deps.source.removed = async () => {
    throw new Error("a stale full read never settles accounts");
  };
  expect(await syncAccounts(run.deps)).toEqual({ outcome: "skipped", reason: "directory_changed" });
  expect(order).toEqual(["version", "status", "read", "store", "resync"]);
});

test("an owner sends one final snapshot with the generation and observation time Core issued before the read", async () => {
  const run = fake(owner(true));
  const pending = mock(async () => {});
  run.deps.schedulePending = pending;
  expect(await syncAccounts(run.deps)).toMatchObject({ outcome: "applied", generation: next.generation, skipped: snapshot.skipped });
  expect(pending).toHaveBeenCalledTimes(1);
  // The directory is read as of Core's observation time, which also decides what has expired.
  expect(run.read.mock.calls[0]?.[0]).toBe(next.observedAt);
  // the Linux identities and group facts stay with the application, kept under the generation Core applied
  expect(run.storeFacts).toHaveBeenCalledWith(
    next.generation,
    {
      identities: snapshot.linux,
      groups: snapshot.unixGroups,
      memberships: snapshot.memberships,
      directory: snapshot.directory,
      accounts: snapshot.accounts,
    },
    "0",
  );
  expect(run.write.mock.calls[0]?.[0]).toEqual({
    ...next,
    final: true,
    accounts: [],
    groups: [],
    memberships: [],
    knownNames: ["ada"],
    idRanges: [],
  });
});

test("overlapping runs: the run that asked Core later wins, also when it finishes first", async () => {
  // A fake Core on one clock: each status call issues a later generation; a snapshot not above the last one is stale.
  let clock = 0;
  let last = 0;
  const appliedLocks: boolean[] = [];
  const core: AccountSyncDeps["source"] = {
    ...nothingRemoved,
    status: async () => {
      clock += 1;
      return { ok: true, data: { owned: true, generation: last, next: { generation: clock, observedAt: `2030-01-02T03:04:0${clock}Z` } } };
    },
    sync: async (input) => {
      const { generation, accounts } = SourceSyncInputSchema.parse(input);
      if (generation <= last) return refused("stale_generation");
      last = generation;
      appliedLocks.push(accounts[0]?.locked ?? false);
      return { ok: true, data: applied };
    },
  };
  const account = (locked: boolean) => ({
    externalId: "u-ada",
    handle: "ada",
    profile: "user" as const,
    givenName: "Ada",
    familyName: "Example",
    displayName: "Ada Example",
    email: null,
    expiresAt: null,
    locked,
    admin: false,
  });
  // Run A asks first and reads the unlocked account, but its read ends only after run B read the lock and applied it.
  let releaseA = () => {};
  const readA = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  const runA = syncAccounts({
    source: core,
    storeFacts: keepNothing,
    schedulePending: async () => {},
    version,
    resync,
    read: async () => {
      await readA;
      return { ...snapshot, accounts: [account(false)] };
    },
  });
  await Bun.sleep(0);
  const runB = await syncAccounts({
    source: core,
    storeFacts: keepNothing,
    schedulePending: async () => {},
    version,
    resync,
    read: async () => ({ ...snapshot, accounts: [account(true)] }),
  });
  releaseA();
  expect(runB).toMatchObject({ outcome: "applied", generation: 2 });
  expect(await runA).toEqual({ outcome: "skipped", reason: "stale_generation" });
  expect(appliedLocks).toEqual([true]);
});

test("a lost race skips, a refusal is routine, and only an unavailable Core retries", async () => {
  const lost = fake(owner(true), refused("stale_generation"));
  expect(await syncAccounts(lost.deps)).toEqual({ outcome: "skipped", reason: "stale_generation" });
  // a snapshot Core did not apply leaves the stored Linux identities alone
  expect(lost.storeFacts).not.toHaveBeenCalled();
  expect(await syncAccounts(fake(owner(true), refused("account_source_not_owner")).deps)).toEqual({
    outcome: "skipped",
    reason: "not_owner",
  });
  await expect(syncAccounts(fake(owner(true), refused("destruction_limit")).deps)).rejects.toBeInstanceOf(AccountSyncRefused);
  const unavailable = await syncAccounts(fake(owner(true), refused("account_source_unavailable")).deps).catch((error: unknown) => error);
  expect(unavailable).toBeInstanceOf(Error);
  expect(unavailable).not.toBeInstanceOf(AccountSyncRefused);
  const down = fake(owner(true));
  down.read.mockImplementation(async () => {
    throw new Error("connect ECONNREFUSED");
  });
  await expect(syncAccounts(down.deps)).rejects.toBeInstanceOf(AccountSyncRefused);
  expect(down.write).not.toHaveBeenCalled();
});

test("after a full run, removed accounts leave by the rule with their reason; a locked or skipped entry waits", async () => {
  const removed: SourceRemovedAccount[] = [
    { account: id(1), externalId: "u-ada", handle: "ada", profile: "user" },
    { account: id(2), externalId: "u-bob", handle: "bob", profile: "user" },
    { account: id(3), externalId: "u-cyd", handle: "cyd", profile: "guest" },
    { account: id(4), externalId: "u-dan", handle: "dan", profile: "user" },
    // Never bound to a directory entry: matched by username, as a snapshot matches it.
    { account: id(5), externalId: null, handle: "eve", profile: "guest" },
    { account: id(6), externalId: null, handle: "fay", profile: "user" },
  ];
  const calls: SourceSettleInput[] = [];
  const source = (answer: (input: SourceSettleInput) => Result<{ settled: true }, AccountSourceError>): AccountSyncDeps["source"] => ({
    ...nothingRemoved,
    status: async () => owner(true),
    sync: async () => ({ ok: true, data: applied }),
    removed: async () => ({ ok: true, data: { accounts: removed, next: null } }),
    settle: async (input) => {
      // Core parses what it receives: every settlement the application sends must pass the contract.
      const settlement = SourceSettleInputSchema.parse(input);
      calls.push(settlement);
      return answer(settlement);
    },
  });
  // Fay expired before Core bound her entry: her username names the reason.
  const read = {
    held: { externalIds: ["u-bob"], handles: ["bob", "eve"] },
    expired: { externalIds: ["u-ada", "u-bob"], handles: ["ada", "bob", "fay"] },
    generation: 7,
  };
  // Dan's email is taken by a Core account: he stays removed for the next run, the others still leave.
  const answer = (input: SourceSettleInput) =>
    input.account === id(4) ? refused("email_taken") : { ok: true as const, data: { settled: true as const } };

  expect(await settleLeftAccounts(source(answer), { ...read, transitionPolicy: "demote_to_local_guest" })).toEqual({
    returned: 3,
    purged: 0,
    held: 2,
    refused: 1,
  });
  expect(calls).toEqual([
    { action: "return", account: id(1), generation: 7, reason: "expired", profile: "guest" },
    { action: "return", account: id(3), generation: 7, reason: "out_of_scope", profile: "guest" },
    { action: "return", account: id(4), generation: 7, reason: "out_of_scope", profile: "guest" },
    { action: "return", account: id(6), generation: 7, reason: "expired", profile: "guest" },
  ]);

  calls.length = 0;
  await settleLeftAccounts(source(answer), { ...read, transitionPolicy: "demote_to_local" });
  expect(calls.map((call) => (call.action === "return" ? call.profile : null))).toEqual(["user", "guest", "user", "user"]);
  calls.length = 0;
  await settleLeftAccounts(source(answer), { ...read, transitionPolicy: "demote_to_local_user" });
  expect(calls.map((call) => (call.action === "return" ? call.profile : null))).toEqual(["user", "user", "user", "user"]);

  calls.length = 0;
  expect(await settleLeftAccounts(source(answer), { ...read, transitionPolicy: "delete" })).toEqual({
    returned: 0,
    purged: 3,
    held: 2,
    refused: 1,
  });
  expect(calls).toEqual([
    { action: "purge", account: id(1), generation: 7, reason: "expired" },
    { action: "purge", account: id(3), generation: 7, reason: "out_of_scope" },
    { action: "purge", account: id(4), generation: 7, reason: "out_of_scope" },
    { action: "purge", account: id(6), generation: 7, reason: "expired" },
  ]);

  // A newer snapshot or a lost source stops at once and quietly; an unavailable Core fails the run so it retries.
  for (const code of ["stale_generation", "account_source_not_owner"] as const) {
    calls.length = 0;
    expect(
      await settleLeftAccounts(
        source(() => refused(code)),
        { ...read, transitionPolicy: "delete" },
      ),
    ).toEqual({
      returned: 0,
      purged: 0,
      held: 0,
      refused: 0,
    });
    // Ada comes first and her settlement already stops the step.
    expect(calls).toHaveLength(1);
  }
  await expect(
    settleLeftAccounts(
      source(() => refused("account_source_unavailable")),
      { ...read, transitionPolicy: "delete" },
    ),
  ).rejects.toThrow("Core could not settle");
});

test("every page of removed accounts is visited, so waiting accounts never hide later ones", async () => {
  const account = (n: number): SourceRemovedAccount => ({ account: id(n), externalId: `u-${n}`, handle: `p${n}`, profile: "user" });
  const pages: Record<string, { accounts: SourceRemovedAccount[]; next: string | null }> = {
    first: { accounts: [account(1), account(2)], next: id(2) },
    [id(2)]: { accounts: [account(3)], next: null },
  };
  const asked: unknown[] = [];
  const settled: string[] = [];
  const source: AccountSyncDeps["source"] = {
    ...nothingRemoved,
    status: async () => owner(true),
    sync: async () => ({ ok: true, data: applied }),
    removed: async (input = {}) => {
      asked.push(input);
      const { after } = SourceRemovedQuerySchema.parse(input);
      return { ok: true, data: pages[after ?? "first"] ?? { accounts: [], next: null } };
    },
    settle: async (input) => {
      settled.push(SourceSettleInputSchema.parse(input).account);
      return { ok: true, data: { settled: true } };
    },
  };
  const read = { held: { externalIds: ["u-1", "u-2"], handles: [] }, expired: { externalIds: [], handles: [] }, generation: 7 };
  expect(await settleLeftAccounts(source, { ...read, transitionPolicy: "delete" })).toEqual({
    returned: 0,
    purged: 1,
    held: 2,
    refused: 0,
  });
  expect(asked).toEqual([{}, { after: id(2) }]);
  expect(settled).toEqual([id(3)]);

  // A lost source while listing stops quietly; Core unavailable fails the run.
  expect(
    await settleLeftAccounts(
      { ...source, removed: async () => refused("account_source_not_owner") },
      { ...read, transitionPolicy: "delete" },
    ),
  ).toEqual({ returned: 0, purged: 0, held: 0, refused: 0 });
  await expect(
    settleLeftAccounts({ ...source, removed: async () => refused("account_source_unavailable") }, { ...read, transitionPolicy: "delete" }),
  ).rejects.toThrow("Core could not list");
});

test("the rule runs after the snapshot applied, and never when Core refused it", async () => {
  const order: string[] = [];
  const run = fake(owner(true));
  run.deps.source.removed = async () => {
    order.push("removed");
    return { ok: true, data: { accounts: [], next: null } };
  };
  run.write.mockImplementation(async () => {
    order.push("sync");
    return { ok: true, data: applied };
  });
  expect(await syncAccounts(run.deps)).toMatchObject({ outcome: "applied", left: { returned: 0, purged: 0, held: 0, refused: 0 } });
  expect(order).toEqual(["sync", "removed"]);
  // The settlement is bound to the generation of the snapshot just applied.
  const bound = fake(owner(true));
  const settled: SourceSettleInput[] = [];
  bound.deps.source.removed = async () => ({
    ok: true,
    data: { accounts: [{ account: id(1), externalId: "u-ada", handle: "ada", profile: "user" }], next: null },
  });
  bound.deps.source.settle = async (input) => {
    settled.push(SourceSettleInputSchema.parse(input));
    return { ok: true, data: { settled: true } };
  };
  await syncAccounts(bound.deps);
  expect(settled.map((input) => input.generation)).toEqual([next.generation]);

  const refusedRun = fake(owner(true), refused("destruction_limit"));
  const removed = mock(async () => ({ ok: true as const, data: { accounts: [], next: null } }));
  refusedRun.deps.source.removed = removed;
  await expect(syncAccounts(refusedRun.deps)).rejects.toBeInstanceOf(AccountSyncRefused);
  expect(removed).not.toHaveBeenCalled();
});
