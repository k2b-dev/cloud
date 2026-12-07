import { expect, mock, test } from "bun:test";
import { type AccountSourceError, type SourceStatus, SourceSyncInputSchema, type SourceSyncResult } from "@k2b/cloud/contracts";
import type { Result } from "@k2b/stdlib";
import type { DirectoryRead } from "./snapshot";
import { type AccountSyncDeps, AccountSyncRefused, settleLeftAccounts, syncAccounts } from "./sync";

const snapshot: DirectoryRead = {
  accounts: [],
  groups: [],
  memberships: [],
  knownNames: ["ada"],
  idRanges: [],
  skipped: [{ kind: "account", name: "a:b" }],
  held: [],
  expired: [],
  transitionPolicy: "demote_to_local_guest",
};
const nothingRemoved = {
  removed: async () => ({ ok: true as const, data: { accounts: [] } }),
  changeSource: async () => refused("not_found"),
  remove: async () => refused("not_found"),
};
const applied: SourceSyncResult = {
  accounts: { created: 1, updated: 0, removed: 0, skipped: 0 },
  groups: { created: 0, updated: 0, deleted: 0 },
  memberships: 0,
  conflicts: [],
  protectedAdmins: [],
};
const next = { generation: 1_800_000_000_000_000, observedAt: "2030-01-02T03:04:05.000001Z" };
const refused = (code: AccountSourceError["code"]) => ({ ok: false as const, error: { code, message: code, status: 409 as const } });
const owner = (owned: boolean) => ({ ok: true as const, data: { owned, generation: 7, next } });
const fake = (
  status: Result<SourceStatus, AccountSourceError>,
  sync: Result<SourceSyncResult, AccountSourceError> = { ok: true, data: applied },
) => {
  const read = mock(async (_observedAt: string): Promise<DirectoryRead> => snapshot);
  const write = mock(async (_input: unknown) => sync);
  const deps: AccountSyncDeps = { source: { ...nothingRemoved, status: async () => status, sync: write }, read };
  return { read, write, deps };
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

test("an owner sends one final snapshot with the generation and observation time Core issued before the read", async () => {
  const run = fake(owner(true));
  expect(await syncAccounts(run.deps)).toMatchObject({ outcome: "applied", generation: next.generation, skipped: snapshot.skipped });
  // The directory is read as of Core's observation time, which also decides what has expired.
  expect(run.read.mock.calls[0]?.[0]).toBe(next.observedAt);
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
    read: async () => {
      await readA;
      return { ...snapshot, accounts: [account(false)] };
    },
  });
  await Bun.sleep(0);
  const runB = await syncAccounts({ source: core, read: async () => ({ ...snapshot, accounts: [account(true)] }) });
  releaseA();
  expect(runB).toMatchObject({ outcome: "applied", generation: 2 });
  expect(await runA).toEqual({ outcome: "skipped", reason: "stale_generation" });
  expect(appliedLocks).toEqual([true]);
});

test("a lost race skips, a refusal is routine, and only an unavailable Core retries", async () => {
  expect(await syncAccounts(fake(owner(true), refused("stale_generation")).deps)).toEqual({
    outcome: "skipped",
    reason: "stale_generation",
  });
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

test("after a full run, removed accounts leave by the rule with their reason; a locked entry waits", async () => {
  const accounts = [
    { externalId: "u-ada", profile: "user" as const },
    { externalId: "u-bob", profile: "user" as const },
    { externalId: "u-cyd", profile: "guest" as const },
    { externalId: "u-dan", profile: "user" as const },
  ];
  const calls: unknown[] = [];
  const source = (answer: (input: { externalId: string }) => Result<unknown, AccountSourceError>): AccountSyncDeps["source"] => ({
    ...nothingRemoved,
    status: async () => owner(true),
    sync: async () => ({ ok: true, data: applied }),
    removed: async () => ({ ok: true, data: { accounts } }),
    changeSource: async (input) => {
      calls.push(input);
      return answer(input as { externalId: string }) as Result<{ accountId: string }, AccountSourceError>;
    },
    remove: async (input) => {
      calls.push(input);
      return answer(input as { externalId: string }) as Result<{ removed: true }, AccountSourceError>;
    },
  });
  const read = { held: ["u-bob"], expired: ["u-ada", "u-bob"] };
  // Dan's email is taken by a Core account: he stays removed for the next run, the others still leave.
  const answer = (input: { externalId: string }) =>
    input.externalId === "u-dan" ? refused("email_taken") : { ok: true as const, data: {} };

  expect(await settleLeftAccounts(source(answer), { ...read, transitionPolicy: "demote_to_local_guest" })).toEqual({
    returned: 2,
    purged: 0,
    held: 1,
    refused: 1,
  });
  expect(calls).toEqual([
    { direction: "return", externalId: "u-ada", profile: "guest", reason: "expired" },
    { direction: "return", externalId: "u-cyd", profile: "guest", reason: "out_of_scope" },
    { direction: "return", externalId: "u-dan", profile: "guest", reason: "out_of_scope" },
  ]);

  calls.length = 0;
  await settleLeftAccounts(source(answer), { ...read, transitionPolicy: "demote_to_local" });
  expect(calls.map((call) => (call as { profile: string }).profile)).toEqual(["user", "guest", "user"]);
  calls.length = 0;
  await settleLeftAccounts(source(answer), { ...read, transitionPolicy: "demote_to_local_user" });
  expect(calls.map((call) => (call as { profile: string }).profile)).toEqual(["user", "user", "user"]);

  calls.length = 0;
  expect(await settleLeftAccounts(source(answer), { ...read, transitionPolicy: "delete" })).toEqual({
    returned: 0,
    purged: 2,
    held: 1,
    refused: 1,
  });
  expect(calls).toEqual([
    { externalId: "u-ada", purge: true, reason: "expired" },
    { externalId: "u-cyd", purge: true, reason: "out_of_scope" },
    { externalId: "u-dan", purge: true, reason: "out_of_scope" },
  ]);

  // Losing the source stops at once and quietly; an unavailable Core fails the run so it retries.
  calls.length = 0;
  expect(
    await settleLeftAccounts(
      source(() => refused("account_source_not_owner")),
      { ...read, transitionPolicy: "delete" },
    ),
  ).toEqual({
    returned: 0,
    purged: 0,
    held: 0,
    refused: 0,
  });
  expect(calls).toHaveLength(1);
  await expect(
    settleLeftAccounts(
      source(() => refused("account_source_unavailable")),
      { ...read, transitionPolicy: "delete" },
    ),
  ).rejects.toThrow("Core could not settle");
});

test("the rule runs after the snapshot applied, and never when Core refused it", async () => {
  const order: string[] = [];
  const run = fake(owner(true));
  run.deps.source.removed = async () => {
    order.push("removed");
    return { ok: true, data: { accounts: [] } };
  };
  run.write.mockImplementation(async () => {
    order.push("sync");
    return { ok: true, data: applied };
  });
  expect(await syncAccounts(run.deps)).toMatchObject({ outcome: "applied", left: { returned: 0, purged: 0, held: 0, refused: 0 } });
  expect(order).toEqual(["sync", "removed"]);

  const refusedRun = fake(owner(true), refused("destruction_limit"));
  const removed = mock(async () => ({ ok: true as const, data: { accounts: [] } }));
  refusedRun.deps.source.removed = removed;
  await expect(syncAccounts(refusedRun.deps)).rejects.toBeInstanceOf(AccountSyncRefused);
  expect(removed).not.toHaveBeenCalled();
});
