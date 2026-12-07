import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import type { AccountSourceError, AccountSourceVerifyData, SourceSyncResult } from "@k2b/cloud/contracts";
import type { FreeIpaConfig } from "@k2b/cloud/services";
import type { Result } from "@k2b/stdlib";
import { changeExpiredPassword, type SignInDeps, verifySignIn } from "./sign-in";

const config: FreeIpaConfig = {
  enabled: true,
  configured: true,
  missingSettings: [],
  url: "https://ipa.example.test",
  serviceUser: "svc",
  servicePassword: "secret",
  adminGroups: ["admins"],
  groupsBaseSync: ["staff", "guests"],
  groupsBaseIpaRealm: ["staff"],
  groupsExcluded: [],
  caCert: "",
  allowInsecure: false,
  syncGuard: { maxUserChanges: 100, maxUserChangePercent: 100, maxGroupDeletions: 100, maxGroupDeletionPercent: 100 },
  accountTransitionPolicy: "demote_to_local_guest",
};
const next = { generation: 9, observedAt: "2030-01-02T03:04:05.000001Z" };
const stored: SourceSyncResult = {
  accounts: { created: 0, updated: 1, removed: 0, skipped: 0 },
  groups: { created: 0, updated: 0, deleted: 0 },
  memberships: 0,
  conflicts: [],
  protectedAdmins: [],
};
const entry = (extra: Record<string, unknown> = {}) => ({
  uid: ["ada"],
  ipauniqueid: ["e-ada"],
  givenname: ["Ada"],
  sn: ["Example"],
  mail: ["ada@example.test"],
  nsaccountlock: false,
  memberof_group: ["devs"],
  memberofindirect_group: ["staff", "admins"],
  ...extra,
});
const input = { attempt: "11111111-1111-4111-8111-111111111111", handle: "ada", externalId: "e-ada", password: "pw" };
const fake = (overrides: Partial<SignInDeps> = {}) => {
  const upsert = mock(async (_input: unknown): Promise<Result<SourceSyncResult, AccountSourceError>> => ({ ok: true, data: stored }));
  const changeExpired = mock(
    async (_params: Parameters<SignInDeps["changeExpired"]>[0]): ReturnType<SignInDeps["changeExpired"]> => ({
      ok: true,
      data: undefined,
    }),
  );
  const deps: SignInDeps = {
    config: async () => config,
    login: async () => ({ status: "success", session: "s" }),
    readEntry: async () => ({ kind: "entry", entry: entry() }),
    changeExpired,
    source: { status: async () => ({ ok: true, data: { owned: true, generation: 8, next } }), upsert },
    ...overrides,
  };
  return { deps, upsert, changeExpired };
};

beforeEach(() => setSystemTime(new Date("2030-01-02T00:00:00Z")));
afterEach(() => setSystemTime());

test("a passing check refreshes the account in Core with the reserved observation, scope and profile through nesting", async () => {
  const run = fake();
  expect(await verifySignIn(input, undefined, run.deps)).toEqual({ outcome: "ok", externalId: "e-ada" });
  expect(run.upsert.mock.calls[0]?.[0]).toEqual({
    observedAt: next.observedAt,
    account: expect.objectContaining({ externalId: "e-ada", handle: "ada", profile: "user", admin: true, locked: false }),
  });
});

test("every failure is a fixed outcome, and only a bound, in-scope, usable entry signs in", async () => {
  const cases: [Partial<SignInDeps>, Exclude<AccountSourceVerifyData["outcome"], "ok">][] = [
    [{ config: async () => null }, "unavailable"],
    [
      { source: { status: async () => ({ ok: true, data: { owned: false, generation: 8, next: null } }), upsert: fake().upsert } },
      "unavailable",
    ],
    [{ login: async () => ({ status: "failed" }) }, "invalid"],
    [{ login: async () => Promise.reject(new Error("down")) }, "unavailable"],
    [{ readEntry: async () => ({ kind: "missing" }) }, "invalid"],
    [{ readEntry: async () => ({ kind: "unavailable" }) }, "unavailable"],
    // Another directory entry under the same name never signs in to the stored account, not even to change a password.
    [
      {
        readEntry: async () => ({ kind: "entry", entry: entry({ ipauniqueid: ["e-other"] }) }),
        login: async () => ({ status: "password_expired" }),
      },
      "invalid",
    ],
    [{ login: async () => ({ status: "password_expired" }) }, "password_expired"],
    [{ readEntry: async () => ({ kind: "entry", entry: entry({ memberof_group: [], memberofindirect_group: [] }) }) }, "invalid"],
    [{ readEntry: async () => ({ kind: "entry", entry: entry({ nsaccountlock: "TRUE" }) }) }, "locked"],
    [
      { readEntry: async () => ({ kind: "entry", entry: entry({ krbprincipalexpiration: [{ __datetime__: "20300101000000Z" }] }) }) },
      "expired",
    ],
  ];
  for (const [overrides, outcome] of cases) {
    const run = fake(overrides);
    expect(await verifySignIn(input, undefined, run.deps)).toEqual({ outcome });
    expect(run.upsert).not.toHaveBeenCalled();
  }
  // Core did not store the account: no sign-in on a stale row.
  const conflict = fake();
  conflict.upsert.mockResolvedValue({
    ok: true,
    data: { ...stored, conflicts: [{ kind: "account", externalId: "e-ada", code: "email_taken" }] },
  });
  expect(await verifySignIn(input, undefined, conflict.deps)).toEqual({ outcome: "unavailable" });
  // An unbound account (no stored entry yet) binds to the entry FreeIPA verified; a guest is in scope without a realm group.
  const unbound = fake({
    readEntry: async () => ({ kind: "entry", entry: entry({ memberof_group: ["guests"], memberofindirect_group: [] }) }),
  });
  expect(await verifySignIn({ ...input, externalId: null }, undefined, unbound.deps)).toEqual({ outcome: "ok", externalId: "e-ada" });
  expect(unbound.upsert.mock.calls[0]?.[0]).toMatchObject({ account: { profile: "guest", admin: false } });
});

test("an expired password changes only for the stored entry, with fixed outcomes for the directory's answer", async () => {
  const change = { ...input, newPassword: "new-pw" };
  const run = fake();
  expect(await changeExpiredPassword(change, undefined, run.deps)).toEqual({ outcome: "ok" });
  expect(run.changeExpired.mock.calls[0]?.[0]).toEqual({ username: "ada", currentPassword: "pw", newPassword: "new-pw" });

  const other = fake({ readEntry: async () => ({ kind: "entry", entry: entry({ ipauniqueid: ["e-other"] }) }) });
  expect(await changeExpiredPassword(change, undefined, other.deps)).toEqual({ outcome: "invalid" });
  expect(other.changeExpired).not.toHaveBeenCalled();
  const locked = fake({ readEntry: async () => ({ kind: "entry", entry: entry({ nsaccountlock: "TRUE" }) }) });
  expect(await changeExpiredPassword(change, undefined, locked.deps)).toEqual({ outcome: "locked" });

  for (const [status, outcome] of [
    [401, "invalid"],
    [400, "rejected"],
    [503, "unavailable"],
  ] as const) {
    const refused = fake();
    refused.changeExpired.mockResolvedValue({ ok: false, error: "refused", status });
    expect(await changeExpiredPassword(change, undefined, refused.deps)).toEqual({ outcome });
  }
});

test("an expired password is reported or replaced only for an account that may sign in", async () => {
  const expired = { login: async () => ({ status: "password_expired" as const }) };
  const refusals: [Record<string, unknown>, "invalid" | "locked" | "expired"][] = [
    [{ memberof_group: [], memberofindirect_group: [] }, "invalid"],
    [{ nsaccountlock: "TRUE" }, "locked"],
    [{ krbprincipalexpiration: [{ __datetime__: "20300101000000Z" }] }, "expired"],
  ];
  for (const [extra, outcome] of refusals) {
    const readEntry = async () => ({ kind: "entry" as const, entry: entry(extra) });
    expect(await verifySignIn(input, undefined, fake({ ...expired, readEntry }).deps)).toEqual({ outcome });
    // Unbound accounts too: the change needs the same eligibility.
    for (const externalId of ["e-ada", null]) {
      const run = fake({ readEntry });
      expect(await changeExpiredPassword({ ...input, externalId, newPassword: "new-pw" }, undefined, run.deps)).toEqual({
        outcome: outcome === "invalid" ? "invalid" : "locked",
      });
      expect(run.changeExpired).not.toHaveBeenCalled();
    }
  }
});

test("a cancelled password change never reaches the directory, and a running one carries the cancellation", async () => {
  const change = { ...input, newPassword: "new-pw" };
  const cancelled = new AbortController();
  cancelled.abort();
  const stopped = fake();
  expect(await changeExpiredPassword(change, cancelled.signal, stopped.deps)).toEqual({ outcome: "unavailable" });
  expect(stopped.changeExpired).not.toHaveBeenCalled();

  const running = new AbortController();
  const run = fake();
  run.changeExpired.mockImplementation(async (params) => {
    running.abort();
    return params.signal?.aborted ? { ok: false, error: "cancelled", status: 503 } : { ok: true, data: undefined };
  });
  expect(await changeExpiredPassword(change, running.signal, run.deps)).toEqual({ outcome: "unavailable" });
  expect(run.changeExpired.mock.calls[0]?.[0].signal).toBe(running.signal);
});
