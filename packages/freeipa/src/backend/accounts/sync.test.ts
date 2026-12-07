import { expect, mock, test } from "bun:test";
import { type AccountSourceError, type SourceStatus, SourceSyncInputSchema, type SourceSyncResult } from "@k2b/cloud/contracts";
import type { Result } from "@k2b/stdlib";
import type { SourceSnapshot } from "./snapshot";
import { type AccountSyncDeps, AccountSyncRefused, syncAccounts } from "./sync";

const snapshot: SourceSnapshot = {
  accounts: [],
  groups: [],
  memberships: [],
  knownNames: ["ada"],
  idRanges: [],
  skipped: [{ kind: "account", name: "a:b" }],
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
  const read = mock(async (): Promise<SourceSnapshot> => snapshot);
  const write = mock(async (_input: unknown) => sync);
  const deps: AccountSyncDeps = { source: { status: async () => status, sync: write }, read };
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
