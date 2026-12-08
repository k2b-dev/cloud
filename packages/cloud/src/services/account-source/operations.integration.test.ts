import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { updateProfile } from "../ipa/users";
import * as settings from "../settings";
import { preserveTestSettings } from "../settings/settings.test-fixture";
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
  preserveTestSettings(Object.keys(config));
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
    rpc.mockRestore();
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
});
