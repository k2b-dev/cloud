import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { SQL } from "bun";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { accountLifecycle } from "../account-lifecycle";
import { remoteAdminMutation } from "../accounts/admin-remote";
import { lockAccountEmail } from "../accounts/email-write";
import * as accountUsers from "../accounts/users";
import * as auth from "../ipa/auth";
import * as groups from "../ipa/groups";
import { addIpa, updateProfile } from "../ipa/users";
import { providers } from "../providers";
import * as localUsers from "../providers/local/users";
import * as settings from "../settings";
import { SOURCE_CALL_BUDGET_MS } from "./budget";
import { ACCOUNT_SOURCE_OWNED } from "./fence";
import {
  commitDirectoryOperation,
  DIRECTORY_OPERATION_RUNNING,
  DIRECTORY_OPERATION_SUPERSEDED,
  directoryOperation,
  discardSourceOperation,
  listSourceOperations,
  runDirectoryOperation,
} from "./operations";
import { SourceOperationsRunning, switchSourceOwner } from "./owner";

const config = {
  "freeipa.enable": true,
  "freeipa.url": "ipa.example.test",
  "freeipa.service_user": "fixture",
  "freeipa.service_password": "fictional",
  "freeipa.groups.base_sync": ["cloud"],
  "freeipa.groups.base_ipa_realm": ["people"],
};
const rpcRequest = { url: "ipa.example.test", ipaSession: "fixture", method: "user_mod", args: ["ada"], options: {} };
const done = { ok: true as const, data: undefined };

suiteFor("database", "valkey")("directory operations", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let rpc: ReturnType<typeof spyOn<typeof freeipa.client, "call">>;
  let id: string;
  beforeAll(async () => {
    database = await useMigratedDatabase("directory_operations");
  });
  afterAll(async () => {
    await database?.drop();
  });
  beforeEach(async () => {
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
    await sql`TRUNCATE auth.source_operations, auth.users, audit.events CASCADE`.simple();
    await switchSourceOwner("freeipa", false);
    id = (
      await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,provider,profile,mail,display_name)
      VALUES ('ada','freeipa','ipa','user','ada@example.test','Ada') RETURNING id`
    )[0]!.id;
    rpc = spyOn(freeipa.client, "call").mockResolvedValue({ id: 0, error: null, result: { result: {} } });
  });
  afterEach(() => {
    mock.restore();
  });

  const latch = () => {
    let open = () => {};
    const reached = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, reached };
  };
  const claims = async () =>
    (await sql<{ key: string; operation: string }[]>`SELECT key, operation FROM auth.source_operations ORDER BY key`).map(
      (row) => `${row.operation} ${row.key}`,
    );
  /** The database's side of an operation whose time ended: its claim is past its expiry. */
  const expire = () => sql`UPDATE auth.source_operations SET expires_at = clock_timestamp() - interval '1 second'`;
  const displayName = async () =>
    (await sql<{ name: string }[]>`SELECT display_name AS name FROM auth.users WHERE id=${id}::uuid`)[0]?.name;
  const switchOutcome = () =>
    switchSourceOwner("freeipa", true).then(
      () => "switched",
      (error: unknown) => (error instanceof SourceOperationsRunning ? error.operations : error),
    );
  const owned = async () => (await sql<{ owned: boolean }[]>`SELECT app_owned AS owned FROM auth.sources WHERE id='freeipa'`)[0]?.owned;

  test("the switch refuses while an operation holds a claim; the operation then commits, and none starts after the switch", async () => {
    const operation = directoryOperation({ operation: "set_expiry", keys: [`account:${id}`], calls: 1 });
    expect(await sql.begin((tx) => operation.claim(tx))).toEqual(done);

    expect(await switchOutcome()).toEqual([{ operation: "set_expiry", key: `account:${id}`, expired: false }]);
    expect(await owned()).toBe(false);

    await operation.call(rpcRequest);
    expect(
      await commitDirectoryOperation(
        operation,
        (work) => sql.begin(work),
        async (tx) => {
          await tx`UPDATE auth.users SET display_name='Committed' WHERE id=${id}::uuid`;
          return done;
        },
      ),
    ).toEqual(done);
    expect(await displayName()).toBe("Committed");
    expect(await claims()).toEqual([]);

    expect(await switchOutcome()).toBe("switched");
    const late = await runDirectoryOperation<void, void>(
      { operation: "set_expiry", keys: [`account:${id}`], calls: 1 },
      { remote: async (directory) => (await directory.call(rpcRequest), done), commit: async () => done },
    );
    expect(late).toEqual(ACCOUNT_SOURCE_OWNED);
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(await claims()).toEqual([]);
    await switchSourceOwner("freeipa", false);
  });

  test("an expired operation is taken over as a whole, even by an operation that asks for one of its keys", async () => {
    const time = new AbortController();
    const stale = directoryOperation({
      operation: "remove",
      keys: [`account:${id}`, "email:ada@example.test"],
      calls: 1,
      signal: time.signal,
    });
    expect(await sql.begin((tx) => stale.claim(tx))).toEqual(done);
    const fresh = directoryOperation({ operation: "set_expiry", keys: [`account:${id}`], calls: 1 });
    expect(await sql.begin((tx) => fresh.claim(tx))).toEqual(DIRECTORY_OPERATION_RUNNING);
    expect(await claims()).toEqual([`remove account:${id}`, "remove email:ada@example.test"]);

    time.abort();
    await expire();
    // The switch names an expired claim instead of ignoring it.
    expect(await switchOutcome()).toEqual([
      { operation: "remove", key: `account:${id}`, expired: true },
      { operation: "remove", key: "email:ada@example.test", expired: true },
    ]);
    expect(await sql.begin((tx) => fresh.claim(tx))).toEqual(done);
    expect(await claims()).toEqual([`set_expiry account:${id}`]);
  });

  test("after a takeover the old operation's commit rolls back and it makes no directory call", async () => {
    const time = new AbortController();
    const stale = directoryOperation({ operation: "remove", keys: [`account:${id}`], calls: 1, signal: time.signal });
    expect(await sql.begin((tx) => stale.claim(tx))).toEqual(done);
    time.abort();
    await expire();
    const fresh = directoryOperation({ operation: "set_expiry", keys: [`account:${id}`], calls: 1 });
    expect(await sql.begin((tx) => fresh.claim(tx))).toEqual(done);

    await expect(stale.call(rpcRequest)).rejects.toThrow();
    expect(
      await commitDirectoryOperation(
        stale,
        (work) => sql.begin(work),
        async (tx) => {
          await tx`UPDATE auth.users SET display_name='Stale' WHERE id=${id}::uuid`;
          return done;
        },
      ),
    ).toEqual(DIRECTORY_OPERATION_SUPERSEDED);
    expect(await displayName()).toBe("Ada");
    await expect(stale.call(rpcRequest)).rejects.toThrow();
    // Giving up removes only its own claim.
    await stale.release();
    expect(rpc).not.toHaveBeenCalled();
    expect(await claims()).toEqual([`set_expiry account:${id}`]);
  });

  test("a refused commit rolls back and keeps the claim, so only its own operation compensates, then releases", async () => {
    const operation = directoryOperation({ operation: "remove", keys: [`account:${id}`], calls: 2 });
    expect(await sql.begin((tx) => operation.claim(tx))).toEqual(done);
    await operation.call(rpcRequest);
    const conflict = { ok: false as const, status: 409 as const, error: "Changed meanwhile." };
    expect(
      await commitDirectoryOperation(
        operation,
        (work) => sql.begin(work),
        async (tx) => {
          await tx`UPDATE auth.users SET display_name='Lost' WHERE id=${id}::uuid`;
          return conflict;
        },
      ),
    ).toEqual(conflict);
    expect(await displayName()).toBe("Ada");
    expect(await claims()).toEqual([`remove account:${id}`]);
    // Another operation cannot change the account while the compensation is due.
    const other = directoryOperation({ operation: "set_expiry", keys: [`account:${id}`], calls: 1 });
    expect(await sql.begin((tx) => other.claim(tx))).toEqual(DIRECTORY_OPERATION_RUNNING);

    await operation.call({ ...rpcRequest, method: "user_enable" });
    await operation.release();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(await claims()).toEqual([]);
    await expect(operation.call(rpcRequest)).rejects.toThrow();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  test("a commit that rolls back after its claim was removed and answers a refusal still lets its operation compensate", async () => {
    const operation = directoryOperation({ operation: "remove", keys: [`account:${id}`], calls: 2 });
    expect(await sql.begin((tx) => operation.claim(tx))).toEqual(done);
    await operation.call(rpcRequest);
    const guarded = { ok: false as const, status: 409 as const, error: "Refused after the work." };
    // The transaction runs the commit and removes the claim, then rolls back and answers a refusal, as a guard does.
    const rollingBack = async (work: (tx: SQL) => Promise<unknown>) => {
      try {
        return await sql.begin(async (tx) => {
          await work(tx);
          throw new Error("guard");
        });
      } catch {
        return guarded;
      }
    };
    expect(
      await commitDirectoryOperation(operation, rollingBack, async (tx) => {
        await tx`UPDATE auth.users SET display_name='Lost' WHERE id=${id}::uuid`;
        return done;
      }),
    ).toEqual(guarded);
    expect(await displayName()).toBe("Ada");
    expect(await claims()).toEqual([`remove account:${id}`]);

    await operation.call({ ...rpcRequest, method: "user_enable" });
    await operation.release();
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(await claims()).toEqual([]);
  });

  test("discard removes only an expired operation, with all its keys, and records who did", async () => {
    const operation = directoryOperation({ operation: "remove", keys: [`account:${id}`, "email:ada@example.test"], calls: 1 });
    expect(await sql.begin((tx) => operation.claim(tx))).toEqual(done);
    const [listed] = await listSourceOperations("freeipa");
    expect(listed).toMatchObject({ operation: "remove", keys: [`account:${id}`, "email:ada@example.test"], expired: false });
    const actor = { userId: id, uid: "ada" };

    expect(await discardSourceOperation("freeipa", listed!.operationId, actor)).toMatchObject({
      ok: false,
      status: 409,
      code: "OPERATION_RUNNING",
    });
    expect(await claims()).toHaveLength(2);

    await expire();
    expect(await discardSourceOperation("freeipa", listed!.operationId, actor)).toEqual({
      ok: true,
      data: { operation: "remove", keys: [`account:${id}`, "email:ada@example.test"] },
    });
    expect(await claims()).toEqual([]);
    const events = await sql<{ metadata: { operationId: string } }[]>`SELECT metadata FROM audit.events
      WHERE action='accounts.source_operation.discard' AND target_id='freeipa'`;
    expect(events.map((event) => event.metadata.operationId)).toEqual([listed!.operationId]);
    expect(await discardSourceOperation("freeipa", listed!.operationId, actor)).toMatchObject({ ok: false, status: 404 });
  });

  test("a key named twice is claimed once", async () => {
    const operation = directoryOperation({ operation: "add_member", keys: [`account:${id}`, "group:team", `account:${id}`], calls: 1 });
    expect(await sql.begin((tx) => operation.claim(tx))).toEqual(done);
    expect(await claims()).toEqual([`add_member account:${id}`, "add_member group:team"]);
    expect(await sql.begin((tx) => operation.finish(tx))).toBe(true);
    expect(await claims()).toEqual([]);
  });

  test("during a profile change's directory call the account row stays free, and a second change gets 409 at once", async () => {
    const calling = latch();
    const answer = latch();
    rpc.mockImplementationOnce(async () => {
      calling.open();
      await answer.reached;
      return { id: 0, error: null, result: { result: {} } };
    });
    const first = updateProfile({ ipaSession: "fixture", id, data: { displayName: "First" } });
    await calling.reached;
    try {
      // An independent writer of the account, such as a sign-in, does not wait for the directory.
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout='100ms'`;
        await tx`SELECT id FROM auth.users WHERE id=${id}::uuid FOR UPDATE NOWAIT`;
      });
      expect(await updateProfile({ ipaSession: "fixture", id, data: { displayName: "Second" } })).toEqual(DIRECTORY_OPERATION_RUNNING);
      expect(rpc).toHaveBeenCalledTimes(1);
    } finally {
      answer.open();
    }
    expect(await first).toEqual(done);
    expect(await displayName()).toBe("First");
    expect(await claims()).toEqual([]);
  });

  const notFound = { id: 0, result: null, error: { kind: "rpc" as const, code: 4001, name: "NotFound", message: "not found" } };
  /** A local account at bo@example.test whose promotion waits in its directory lookup until `answer` opens. */
  const promotion = async () => {
    const local = (
      await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,provider,profile,mail)
      VALUES ('bo','core','local','user','bo@example.test') RETURNING id`
    )[0]!.id;
    const calling = latch();
    const answer = latch();
    rpc.mockImplementation(async ({ method }) => {
      if (method !== "user_show") return { id: 0, error: null, result: { result: { uid: ["bo"] } } };
      calling.open();
      await answer.reached;
      return notFound;
    });
    const promoted = addIpa({
      ipaSession: "fixture",
      data: { email: "bo@example.test", givenname: "Bo", sn: "Lee" },
      accountExpires: null,
    });
    await calling.reached;
    return { local, answer, promoted };
  };
  const provider = async (user: string) =>
    (await sql<{ provider: string }[]>`SELECT provider FROM auth.users WHERE id=${user}::uuid`)[0]?.provider;

  test("a promotion holds no database lock during its directory calls, and a second one gets 409 at once", async () => {
    const { local, answer, promoted } = await promotion();
    try {
      expect(await claims()).toEqual([
        `switch_provider account:${local}`,
        "switch_provider email:bo@example.test",
        "switch_provider name:bo",
      ]);
      // Neither the account's row nor its address's lock waits for the directory.
      await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout='100ms'`;
        await tx`SELECT id FROM auth.users WHERE id=${local}::uuid FOR UPDATE NOWAIT`;
        await lockAccountEmail(tx, "bo@example.test");
      });
      expect(await addIpa({ ipaSession: "fixture", data: { email: "bo@example.test", givenname: "Bo", sn: "Lee" } })).toEqual(
        DIRECTORY_OPERATION_RUNNING,
      );
      expect(rpc).toHaveBeenCalledTimes(1);
    } finally {
      answer.open();
    }
    expect(await promoted).toMatchObject({ ok: true, data: { id: local, uid: "bo", reactivated: false } });
    expect(rpc.mock.calls.map(([call]) => call.method)).toEqual(["user_show", "user_add"]);
    expect(await provider(local)).toBe("ipa");
    expect(await claims()).toEqual([]);
  });

  test.each([
    ["address", () => sql`UPDATE auth.users SET mail='bo.new@example.test' WHERE uid='bo'`],
    ["profile", () => sql`UPDATE auth.users SET profile='guest' WHERE uid='bo'`],
    ["expiry", () => sql`UPDATE auth.users SET account_expires=now() + interval '1 day' WHERE uid='bo'`],
  ])("a promotion whose account's %s changed during its directory calls deletes its new entry; a retry succeeds", async (_, change) => {
    const { local, answer, promoted } = await promotion();
    await change();
    answer.open();
    expect(await promoted).toMatchObject({ ok: false, status: 409, code: "ACCOUNT_CHANGED" });
    expect(rpc.mock.calls.map(([call]) => call.method)).toEqual(["user_show", "user_add", "user_del"]);
    expect(await provider(local)).toBe("local");
    expect(await claims()).toEqual([]);
    const [current] = await sql<{ mail: string }[]>`SELECT mail FROM auth.users WHERE id=${local}::uuid`;
    expect(await addIpa({ ipaSession: "fixture", data: { email: current!.mail, givenname: "Bo", sn: "Lee" } })).toMatchObject({
      ok: true,
      data: { id: local },
    });
    expect(await provider(local)).toBe("ipa");
  });

  /** A new address whose creation waits in its directory lookup until `answer` opens; `create` answers the creation. */
  const creation = async (create: () => ReturnType<typeof freeipa.client.call>) => {
    const calling = latch();
    const answer = latch();
    rpc.mockImplementation(async ({ method }) => {
      if (method === "user_add") return create();
      if (method !== "user_show") return { id: 0, error: null, result: { result: {} } };
      calling.open();
      await answer.reached;
      return notFound;
    });
    const created = addIpa({ ipaSession: "fixture", data: { email: "cy@example.test", givenname: "Cy", sn: "Lee" }, accountExpires: null });
    await calling.reached;
    return { answer, created };
  };
  const createdClaims = async () => (await claims()).map((claim) => claim.replace(/name:.*/, "name"));

  test("two creations of the same new address: the second gets 409 at once", async () => {
    const { answer, created } = await creation(async () => ({ id: 0, error: null, result: { result: { uid: ["cy"] } } }));
    try {
      expect(await createdClaims()).toEqual(["add_ipa email:cy@example.test", "add_ipa name"]);
      expect(await addIpa({ ipaSession: "fixture", data: { email: "Cy@example.test", givenname: "Cy", sn: "Lee" } })).toEqual(
        DIRECTORY_OPERATION_RUNNING,
      );
    } finally {
      answer.open();
    }
    expect(await created).toMatchObject({ ok: true });
    expect(rpc.mock.calls.map(([call]) => call.method)).toEqual(["user_show", "user_add"]);
    expect(await claims()).toEqual([]);
  });

  test("a creation without a clear answer keeps its claim; FreeIPA's own refusal releases it", async () => {
    const unclear = await creation(async () => {
      throw new Error("connection reset");
    });
    unclear.answer.open();
    await expect(unclear.created).rejects.toThrow("connection reset");
    expect(await createdClaims()).toEqual(["add_ipa email:cy@example.test", "add_ipa name"]);
    await sql`TRUNCATE auth.source_operations`;
    const refused = await creation(async () => ({
      id: 0,
      result: null,
      error: { kind: "rpc", code: 4301, name: "ACIError", message: "denied" },
    }));
    refused.answer.open();
    expect(await refused.created).toMatchObject({ ok: false, status: 403 });
    expect(await claims()).toEqual([]);
  });

  const compensations = async () =>
    (
      await sql<
        { outcome: string; entry: string; reason: string }[]
      >`SELECT outcome, metadata->>'entry' AS entry, metadata->>'reason' AS reason FROM audit.events
        WHERE action = 'accounts.user.directory_compensation' ORDER BY id`
    ).map((row) => `${row.outcome} ${row.entry} ${row.reason}`);

  test("a creation whose commit went through although its answer got lost deletes nothing", async () => {
    const { answer, created } = await creation(async () => ({ id: 0, error: null, result: { result: { uid: ["cy"] } } }));
    const begin = sql.begin.bind(sql);
    let lose = true;
    // The commit transaction commits, then its caller sees an error, as when the connection drops after COMMIT.
    const losing = async (work: SQL.TransactionContextCallback<unknown>) => {
      const result = await begin(work);
      if (!lose) return result;
      lose = false;
      throw new Error("answer lost");
    };
    spyOn(sql, "begin").mockImplementation(losing as typeof sql.begin);
    answer.open();
    await expect(created).rejects.toThrow("answer lost");
    expect(rpc.mock.calls.map(([call]) => call.method)).toEqual(["user_show", "user_add"]);
    expect((await sql<{ provider: string }[]>`SELECT provider FROM auth.users WHERE mail = 'cy@example.test'`)[0]?.provider).toBe("ipa");
    expect(await claims()).toEqual([]);
    expect(await compensations()).toEqual([]);
  });

  const added = async () => ({ id: 0, error: null, result: { result: { uid: ["cy"] } } });
  const methods = () => rpc.mock.calls.map(([call]) => call.method);
  /** The next transaction runs its work, removing the claim included, then fails before COMMIT, so it rolls back. */
  const failNextCommit = () => {
    const begin = sql.begin.bind(sql);
    let fail = true;
    const failing = async (work: SQL.TransactionContextCallback<unknown>) =>
      begin(async (tx) => {
        const result = await work(tx);
        if (!fail) return result;
        fail = false;
        throw new Error("commit failed");
      });
    spyOn(sql, "begin").mockImplementation(failing as typeof sql.begin);
  };

  test("a commit that rolls back after removing its claim still deletes the entry it created", async () => {
    const { answer, created } = await creation(added);
    failNextCommit();
    answer.open();
    await expect(created).rejects.toThrow("commit failed");
    expect(methods()).toEqual(["user_show", "user_add", "user_del"]);
    expect(await sql`SELECT 1 FROM auth.users WHERE mail = 'cy@example.test'`).toHaveLength(0);
    expect(await claims()).toEqual([]);
    expect(await compensations()).toEqual([]);
  });

  test("a commit whose outcome stays unknown keeps its claim, deletes nothing and is audited", async () => {
    const { answer, created } = await creation(added);
    const holding = latch();
    const release = latch();
    // Another session holds the claim rows past the lock budget: neither the commit nor the check after it gets them.
    const holder = sql.begin(async (tx) => {
      await tx`SELECT key FROM auth.source_operations FOR UPDATE`;
      holding.open();
      await release.reached;
    });
    await holding.reached;
    let failure: unknown;
    try {
      answer.open();
      failure = await created.then(
        () => undefined,
        (error: unknown) => error,
      );
    } finally {
      release.open();
      await holder;
    }
    expect(failure).toMatchObject({ errno: "55P03" });
    expect(methods()).toEqual(["user_show", "user_add"]);
    expect(await compensations()).toEqual(["failed created outcome_unknown"]);
    expect(await createdClaims()).toEqual(["add_ipa email:cy@example.test", "add_ipa name"]);
  });

  test("a creation whose claim a newer operation took over deletes nothing and is audited", async () => {
    const { answer, created } = await creation(added);
    await expire();
    await hold("email:cy@example.test");
    answer.open();
    expect(await created).toEqual(DIRECTORY_OPERATION_SUPERSEDED);
    expect(methods()).toEqual(["user_show", "user_add"]);
    expect(await compensations()).toEqual(["failed created superseded"]);
    expect(await claims()).toEqual(["set_expiry email:cy@example.test"]);
  });

  test("a creation whose commit refuses deletes the entry it created", async () => {
    const { answer, created } = await creation(async () => ({ id: 0, error: null, result: { result: { uid: ["cy"] } } }));
    await sql`INSERT INTO auth.users(uid,source,provider,profile,mail) VALUES ('cy-local','core','local','user','cy@example.test')`;
    answer.open();
    expect(await created).toMatchObject({ ok: false, code: "ACCOUNT_CHANGED" });
    expect(rpc.mock.calls.map(([call]) => call.method)).toEqual(["user_show", "user_add", "user_del"]);
    expect(await claims()).toEqual([]);
  });

  test.each([
    [
      "FreeIPA refuses",
      async () => ({ id: 0, result: null, error: { kind: "rpc" as const, code: 4301, name: "ACIError", message: "denied" } }),
    ],
    [
      "the request fails",
      async () => {
        throw new Error("connection reset");
      },
    ],
  ])("when deleting the new entry fails (%s), the claim stays and the audit log records it", async (_, deleteAnswer) => {
    const { local, answer, promoted } = await promotion();
    rpc.mockImplementation(async ({ method }) =>
      method === "user_del" ? deleteAnswer() : { id: 0, error: null, result: { result: { uid: ["bo"] } } },
    );
    await sql`UPDATE auth.users SET mail='bo.new@example.test' WHERE id=${local}::uuid`;
    answer.open();
    expect(await promoted).toMatchObject({ ok: false, code: "ACCOUNT_CHANGED" });
    expect(await compensations()).toEqual(["failed created delete_failed"]);
    expect(await claims()).toEqual([
      `switch_provider account:${local}`,
      "switch_provider email:bo@example.test",
      "switch_provider name:bo",
    ]);
  });

  test.each([
    ["profile", () => sql`UPDATE auth.users SET profile='guest' WHERE uid='bo'`],
    ["expiry", () => sql`UPDATE auth.users SET account_expires=now() + interval '1 day' WHERE uid='bo'`],
    ["name", () => sql`UPDATE auth.users SET display_name='Someone else' WHERE uid='bo'`],
  ])("a provider switch refuses an account whose %s changed after it was read, before any directory call", async (_, change) => {
    const local = (
      await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,provider,profile,mail,given_name,sn,display_name)
      VALUES ('bo','core','local','user','bo@example.test','Bo','Lee','Bo Lee') RETURNING id`
    )[0]!.id;
    spyOn(providers.ipa.auth, "getServiceSession").mockImplementation(async () => {
      await change();
      return "fixture";
    });
    expect(await accountUsers.switchProvider({ id: local, provider: "ipa" })).toMatchObject({ ok: false, code: "ACCOUNT_CHANGED" });
    expect(rpc).not.toHaveBeenCalled();
    expect(await claims()).toEqual([]);
  });

  /** Holds `keys` with another running operation, as a concurrent change would. */
  const hold = async (...keys: string[]) => {
    const other = directoryOperation({ operation: "set_expiry", keys, calls: 1 });
    expect(await sql.begin((tx) => other.claim(tx))).toEqual(done);
    return other;
  };
  const passwordAnswer = () => new Response("", { status: 200, headers: { "X-IPA-Pwchange-Result": "ok" } });
  const passwordChange = { username: "ada", currentPassword: "expired-fixture", newPassword: "new-fixture-password" };

  test("a new FreeIPA account and a local account are refused an address a directory change claims", async () => {
    await hold("email:taken@example.test");
    expect(await addIpa({ ipaSession: "fixture", data: { email: "Taken@example.test", givenname: "Bo", sn: "Lee" } })).toMatchObject({
      ok: false,
      status: 409,
    });
    const local = (
      await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,provider,profile,mail)
      VALUES ('bo','core','local','user','bo@example.test') RETURNING id`
    )[0]!.id;
    expect(await localUsers.update({ id: local, data: { mail: "taken@example.test" } })).toMatchObject({ ok: false, status: 409 });
    expect(rpc).not.toHaveBeenCalled();
    // The same through the profile change, which handles local accounts too.
    expect(await updateProfile({ id: local, data: { mail: "taken@example.test" } })).toMatchObject({ ok: false, status: 409 });
    expect((await sql<{ mail: string }[]>`SELECT mail FROM auth.users WHERE id=${local}::uuid`)[0]?.mail).toBe("bo@example.test");
  });

  test("a request without a clear answer keeps the claim; FreeIPA's own refusal releases it", async () => {
    const attempt = () =>
      runDirectoryOperation<void, void>(
        { operation: "set_expiry", keys: [`account:${id}`], calls: 1 },
        {
          remote: async (directory) => {
            const response = await directory.call(rpcRequest);
            return response.error ? { ok: false, status: 503, error: response.error.message } : done;
          },
          commit: async () => done,
        },
      );
    const answer = (kind: "rpc" | "upstream") => ({
      id: 0,
      result: null,
      error: { code: 4001, message: "Refused.", name: "Fixture", kind },
    });

    rpc.mockResolvedValueOnce(answer("rpc"));
    expect(await attempt()).toMatchObject({ ok: false, status: 503 });
    expect(await claims()).toEqual([]);

    rpc.mockResolvedValueOnce(answer("upstream"));
    expect(await attempt()).toMatchObject({ ok: false, status: 503 });
    expect(await claims()).toEqual([`set_expiry account:${id}`]);

    await sql`TRUNCATE auth.source_operations`;
    rpc.mockRejectedValueOnce(new Error("The connection broke after the request was sent"));
    await expect(attempt()).rejects.toThrow("connection broke");
    expect(await claims()).toEqual([`set_expiry account:${id}`]);
  });

  test("the operation's time comes from the expiry the database returns, not from its own budget", async () => {
    // The database grants only a moment beyond the lock budget; locally, one call would allow 30 seconds.
    const grantedMs = 300;
    await sql
      .unsafe(`
      CREATE FUNCTION public.fixture_short_claim() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.expires_at := clock_timestamp() + ${SOURCE_CALL_BUDGET_MS + grantedMs} * interval '1 millisecond';
        RETURN NEW;
      END $$;
      CREATE TRIGGER fixture_short_claim BEFORE INSERT ON auth.source_operations
        FOR EACH ROW EXECUTE FUNCTION public.fixture_short_claim();
    `)
      .simple();
    try {
      const operation = directoryOperation({ operation: "set_expiry", keys: [`account:${id}`], calls: 1 });
      expect(await sql.begin((tx) => operation.claim(tx))).toEqual(done);
      await operation.call(rpcRequest);
      expect(rpc).toHaveBeenCalledTimes(1);
      await Bun.sleep(grantedMs + 200);
      await expect(operation.call(rpcRequest)).rejects.toThrow();
      expect(rpc).toHaveBeenCalledTimes(1);
      // The claim itself is still valid for the lock budget: the operation's time ends first.
      expect(await claims()).toEqual([`set_expiry account:${id}`]);
    } finally {
      await sql
        .unsafe(`
        DROP TRIGGER fixture_short_claim ON auth.source_operations;
        DROP FUNCTION public.fixture_short_claim();
      `)
        .simple();
    }
  });

  test("a prepare that waits past its lock budget for another change of the account answers 409", async () => {
    const holding = latch();
    const release = latch();
    // Another writer holds the new address's lock, as a promotion to FreeIPA does during its directory calls.
    const other = sql.begin(async (tx) => {
      await lockAccountEmail(tx, "busy@example.test");
      holding.open();
      await release.reached;
    });
    await holding.reached;
    try {
      const started = performance.now();
      expect(await updateProfile({ ipaSession: "fixture", id, data: { mail: "busy@example.test" } })).toEqual(DIRECTORY_OPERATION_RUNNING);
      expect(performance.now() - started).toBeGreaterThanOrEqual(SOURCE_CALL_BUDGET_MS - 100);
      expect(rpc).not.toHaveBeenCalled();
      expect(await claims()).toEqual([]);
    } finally {
      release.open();
      await other;
    }
  });

  test("an administrator's remote change keeps the switch out until it commits; after the switch none starts", async () => {
    let switched: unknown;
    const result = await remoteAdminMutation(
      { id, source: "freeipa", operation: "set_expiry", rejectAdmin: false, removesUsable: false, calls: 1 },
      async (directory) => {
        await directory.call(rpcRequest);
        switched = await switchOutcome();
        return done;
      },
      async (tx) => {
        await tx`UPDATE auth.users SET display_name='Expiring' WHERE id=${id}::uuid`;
        return done;
      },
    );
    expect(result).toEqual(done);
    expect(switched).toEqual([{ operation: "set_expiry", key: `account:${id}`, expired: false }]);
    expect(await displayName()).toBe("Expiring");
    expect(await claims()).toEqual([]);

    expect(await switchOutcome()).toBe("switched");
    let called = false;
    expect(
      await remoteAdminMutation(
        { id, source: "freeipa", operation: "set_expiry", rejectAdmin: false, removesUsable: false, calls: 1 },
        async () => {
          called = true;
          return done;
        },
        async () => done,
      ),
    ).toEqual(ACCOUNT_SOURCE_OWNED);
    expect(called).toBe(false);
    await switchSourceOwner("freeipa", false);
  });

  test("group changes claim the group, its members and a new group's name", async () => {
    const group = (await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,name,provider) VALUES('team','team','ipa') RETURNING id`)[0]!.id;
    const member = await hold(`account:${id}`);
    expect(await groups.addMember({ ipaSession: "fixture", id: group, user: id })).toEqual(DIRECTORY_OPERATION_RUNNING);
    await member.release();
    const team = await hold(`group:${group}`);
    expect(await groups.removeMember({ ipaSession: "fixture", id: group, user: id })).toEqual(DIRECTORY_OPERATION_RUNNING);
    await team.release();
    // Accounts and groups share one name space: a new group cannot take a name a directory change holds.
    await hold("name:ada");
    expect(await groups.add({ ipaSession: "fixture", cn: "ada" })).toEqual(DIRECTORY_OPERATION_RUNNING);
    expect(rpc).not.toHaveBeenCalled();

    expect(await groups.addMember({ ipaSession: "fixture", id: group, user: id })).toMatchObject({ ok: true });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(await claims()).toEqual(["set_expiry name:ada"]);
  });

  test("password changes claim the account they change, and after the switch only the application changes one", async () => {
    let claimed: string[] = [];
    const fetch = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async () => {
          claimed = await claims();
          return passwordAnswer();
        },
        { preconnect: globalThis.fetch.preconnect },
      ),
    );
    try {
      expect(await auth.changeExpiredPassword(passwordChange)).toEqual(done);
      expect(claimed).toEqual([`change_expired_password account:${id}`]);
      // A name Cloud does not know yet is held as a name until FreeIPA answered.
      expect(await auth.changeExpiredPassword({ ...passwordChange, username: "newcomer" })).toEqual(done);
      expect(claimed).toEqual(["change_expired_password name:newcomer"]);
      expect(await claims()).toEqual([]);
      // While Core owns the source, the application's path is refused before any request.
      expect(await auth.changeExpiredPasswordAsOwner(passwordChange)).toMatchObject({ ok: false, status: 409 });
      expect(fetch).toHaveBeenCalledTimes(2);

      expect(await switchOutcome()).toBe("switched");
      expect(await auth.changeExpiredPassword(passwordChange)).toEqual(ACCOUNT_SOURCE_OWNED);
      expect(await auth.changePassword({ ipaSession: "fixture", id, uid: "ada", newPassword: "new-fixture-password" })).toEqual(
        ACCOUNT_SOURCE_OWNED,
      );
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(rpc).not.toHaveBeenCalled();
      expect(await auth.changeExpiredPasswordAsOwner(passwordChange)).toEqual(done);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(await claims()).toEqual([]);
    } finally {
      fetch.mockRestore();
      await switchSourceOwner("freeipa", false);
    }
  });

  test("the expiry job leaves an account another directory change holds for its next run", async () => {
    const session = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fixture");
    try {
      await sql`UPDATE auth.users SET account_expires = clock_timestamp() - interval '1 day' WHERE id=${id}::uuid`;
      const other = await hold(`account:${id}`);
      expect(await accountLifecycle.demoteExpiredIpaUsers()).toMatchObject({ scanned: 1, changed: 0, skipped: 1, failed: 0 });
      expect(rpc).not.toHaveBeenCalled();
      expect(await claims()).toEqual([`set_expiry account:${id}`]);

      await other.release();
      const next = await accountLifecycle.demoteExpiredIpaUsers();
      expect(next).toMatchObject({ scanned: 1, failed: 0 });
      expect(rpc.mock.calls.map(([request]) => request.method)).toEqual(["user_del"]);
      expect(await claims()).toEqual([]);
    } finally {
      session.mockRestore();
    }
  });
});
