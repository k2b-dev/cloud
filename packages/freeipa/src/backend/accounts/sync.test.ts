import { expect, mock, test } from "bun:test";
import type { AccountSourceError, SourceStatus, SourceSyncResult } from "@k2b/cloud/contracts";
import type { Result } from "@k2b/stdlib";
import type { SourceSnapshot } from "./snapshot";
import { type AccountSyncDeps, AccountSyncRefused, syncAccounts } from "./sync";

const at = new Date("2030-01-02T03:04:05.000Z");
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
const refused = (code: AccountSourceError["code"]) => ({ ok: false as const, error: { code, message: code, status: 409 as const } });
const owner = (owned: boolean, generation = 0) => ({ ok: true as const, data: { owned, generation } });
const fake = (
  status: Result<SourceStatus, AccountSourceError>,
  sync: Result<SourceSyncResult, AccountSourceError> = { ok: true, data: applied },
) => {
  const read = mock(async (): Promise<SourceSnapshot> => snapshot);
  const write = mock(async (_input: unknown) => sync);
  const deps: AccountSyncDeps = { source: { status: async () => status, sync: write }, read, now: () => at };
  return { read, write, deps };
};

test("the directory is not read while the application does not own the account source", async () => {
  for (const [status, reason] of [
    [refused("account_source_not_declared"), "not_declared"],
    [owner(false, 7), "not_owner"],
  ] as const) {
    const run = fake(status);
    expect(await syncAccounts(run.deps)).toEqual({ outcome: "skipped", reason });
    expect(run.read).not.toHaveBeenCalled();
    expect(run.write).not.toHaveBeenCalled();
  }
  await expect(syncAccounts(fake(refused("account_source_unavailable")).deps)).rejects.toThrow("Core could not report");
});

test("an owner sends one final snapshot whose generation is its start time, and above Core's last one", async () => {
  const run = fake(owner(true, 7));
  expect(await syncAccounts(run.deps)).toMatchObject({ outcome: "applied", generation: at.getTime(), skipped: snapshot.skipped });
  expect(run.write.mock.calls[0]?.[0]).toEqual({
    generation: at.getTime(),
    observedAt: at.toISOString(),
    final: true,
    accounts: [],
    groups: [],
    memberships: [],
    knownNames: ["ada"],
    idRanges: [],
  });
  expect(await syncAccounts(fake(owner(true, at.getTime() + 5)).deps)).toMatchObject({ generation: at.getTime() + 6 });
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
