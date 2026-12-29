import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { inLockOrder } from "../../../../../../scripts/fixtures/lock-order";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { sweepContents } from "../service/contents";
import { contentsOf, incomingOf, memoryStore } from "../service/contents.test-fixture";
import { createFolder as addFolder, changeEntry as change, copyEntry as copy } from "../service/entries";
import { createFile as addFile, replaceFile as replace } from "../service/files";
import { brokenEntries, changeEntry, createFile, createFolder, namesIn, useObjectStorage } from "./entries.test-fixture";
import {
  type Caller,
  createAccount,
  createDelegate,
  createGroup,
  createPerson,
  createStorageOf,
  expirePerson,
  identify,
  lockPerson,
  send,
} from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey && testInfra.s3) {
  const database = await useMigratedDatabase("files_entries_races");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(120_000);
const suite = suiteFor("s3", "database", "nats", "valkey");

const setUp = async (count = 1) => {
  const owner = await createPerson();
  const storages: string[] = [];
  for (let index = 0; index < count; index++) storages.push((await createStorageOf(owner)).id);
  return { owner, storages, storage: storages[0]! };
};
const move = (caller: Caller, id: string, folderId: string) => () => send(caller, "PATCH", `/entries/${id}`, { folderId });
/** Holds the storages and the entries in them, so that a change that forgot its lock would decide on what it read before. */
const holding = (storages: readonly string[]) => async (holder: typeof sql) => {
  const ids = sql.array([...storages], "uuid");
  await holder`SELECT 1 FROM files.storages WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
  await holder`SELECT 1 FROM files.entries WHERE storage_id = ANY(${ids}::uuid[]) FOR UPDATE`;
};

suite("Files and folders that change at the same time", () => {
  useObjectStorage();

  for (const [place, storageOfB] of [
    ["in one storage", 0],
    ["between two storages", 1],
  ] as const) {
    test(`two folders that move into each other ${place}: exactly one does`, async () => {
      const { owner, storages } = await setUp(2);
      for (const swapped of [false, true]) {
        for (const deep of [false, true]) {
          const name = `${swapped} ${deep}`;
          const a = await createFolder(owner, storages[0]!, `A ${name}`);
          const b = await createFolder(owner, storages[storageOfB]!, `B ${name}`);
          // Directly, or by way of a third folder that is in the other one.
          const target = deep ? await createFolder(owner, b.id, "C") : b;
          const moves = [move(owner, a.id, target.id), move(owner, b.id, a.id)];
          const results = await inLockOrder(holding(storages), swapped ? moves.reverse() : moves);
          expect(results.map((result) => [result.status, result.body.code])).toEqual([
            [200, undefined],
            [409, "INTO_ITSELF"],
          ]);
          expect(await brokenEntries(storages)).toEqual([]);
        }
      }
    });
  }

  test("a folder follows its target when that moves to another storage at the same moment", async () => {
    const { owner, storages } = await setUp(3);
    for (const swapped of [false, true]) {
      const a = await createFolder(owner, storages[0]!, `A ${swapped}`);
      const file = await createFile(owner, a.id, "a.txt");
      const b = await createFolder(owner, storages[1]!, `B ${swapped}`);
      const moves = [move(owner, a.id, b.id), move(owner, b.id, storages[2]!)];
      const results = await inLockOrder(holding(storages), swapped ? moves.reverse() : moves);
      expect(results.map((result) => result.status)).toEqual([200, 200]);
      expect((await send(owner, "GET", `/entries/${file.id}`)).body).toEqual({ ...file, storageId: storages[2]! });
      expect(await brokenEntries(storages)).toEqual([]);
    }
  });

  test("of two that want one name, exactly one gets it", async () => {
    const { owner, storage } = await setUp();
    const [a, b] = [await createFile(owner, storage, "a"), await createFile(owner, storage, "b")];
    for (const [name, requests] of [
      ["folder", [1, 2].map(() => () => send(owner, "POST", `/entries/${storage}/folders`, { name: "folder" }))],
      ["file", [1, 2].map(() => () => send(owner, "POST", `/entries/${storage}/files?name=file`, new Uint8Array(5)))],
      [
        "renamed",
        [a, b].map(
          ({ id }) =>
            () =>
              send(owner, "PATCH", `/entries/${id}`, { name: "renamed" }),
        ),
      ],
      ["copy", [1, 2].map(() => () => send(owner, "POST", `/entries/${a.id}/copy`, { folderId: storage, name: "copy" }))],
    ] as const) {
      const results = await Promise.all(requests.map((request) => request()));
      expect({ name, codes: results.map((result) => result.body.code ?? "done").sort() }).toEqual({ name, codes: ["NAME_TAKEN", "done"] });
      expect((await namesIn(owner, storage)).filter((entry) => entry === name)).toHaveLength(1);
    }
  });

  test("a permission that goes while a change waits or works ends it without a trace", async () => {
    const { owner, storages } = await setUp(2);
    const [from, to] = storages as [string, string];
    const folder = await createFolder(owner, from, "Folder");
    const file = await createFile(owner, folder.id, "a.txt");
    const target = await createFolder(owner, to, "Target");
    const waits: Record<string, (holder: typeof sql) => Promise<unknown>> = {
      // Before the change has its lock.
      storage: (holder) => holder`SELECT 1 FROM files.storages WHERE id = ${from}::uuid FOR UPDATE`,
      // After it has read everything, in the middle of writing.
      entry: (holder) => holder`SELECT 1 FROM files.entries WHERE id = ANY(${sql.array([folder.id, file.id], "uuid")}::uuid[]) FOR UPDATE`,
    };
    for (const [name, lock] of Object.entries(waits)) {
      for (const body of [{ name: "New name" }, { folderId: target.id }]) {
        const writer = await createPerson();
        const team = await createGroup([writer]);
        for (const storage of storages)
          expect(
            (await send(owner, "POST", `/storages/${storage}/access`, { principal: team.principal, permission: "write" })).status,
          ).toBe(201);
        // Leaving a group locks no storage.
        const leave = async () => {
          await sql`DELETE FROM auth.user_groups_v2 WHERE group_id = ${team.id}::uuid`;
          return { status: 0, body: {} };
        };
        const [changed] = await inLockOrder(lock, [() => send(writer, "PATCH", `/entries/${folder.id}`, body), leave]);
        expect({ name, body, status: changed!.status }).toEqual({ name, body, status: 404 });
        expect((await send(owner, "GET", `/entries/${folder.id}`)).body).toEqual(folder);
        expect((await send(owner, "GET", `/entries/${file.id}`)).body).toEqual(file);
        expect(await sql`SELECT 1 FROM files.activity WHERE entry_id = ${folder.id}::uuid`).toHaveLength(1);
      }
    }
  });

  describe("what lets an account in goes while its change is being written, and nothing of the change stays", () => {
    /** Each way in which a new request is not let in any more, and the answer to it. */
    const ends: Record<string, { code: string; caller: () => Promise<Caller>; end: (caller: Caller) => Promise<unknown> }> = {
      "the person is locked": { code: "SIGNED_OUT", caller: () => createPerson(), end: lockPerson },
      "the account of the person ends": { code: "SIGNED_OUT", caller: () => createPerson(), end: expirePerson },
      "the person signs out": {
        code: "SIGNED_OUT",
        caller: () => createPerson(),
        end: ({ id }) => sql`UPDATE auth.session_families SET revoked_at = now() WHERE user_id = ${id}::uuid`,
      },
      "the service account is disabled": {
        code: "SIGNED_OUT",
        caller: () => createAccount(),
        end: ({ id }) => sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${id}::uuid`,
      },
      "the key is revoked": {
        code: "SIGNED_OUT",
        caller: () => createAccount(),
        end: ({ id }) =>
          sql`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE service_account_id = ${id}::uuid`,
      },
      "the person behind a personal key is locked": {
        code: "SIGNED_OUT",
        caller: async () => createDelegate(await createPerson()),
        end: lockPerson,
      },
      "the access to the application is withdrawn": {
        code: "NO_ACCESS",
        caller: () => createPerson(),
        end: () => sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES ('files', now())`,
      },
    };
    afterEach(() => sql`DELETE FROM auth.app_access_state WHERE app_id = 'files'`);

    for (const [name, { code, caller, end }] of Object.entries(ends)) {
      test(name, async () => {
        const { owner, storages } = await setUp(2);
        const [from, to] = storages as [string, string];
        const [folder, target] = [await createFolder(owner, from, "Folder"), await createFolder(owner, to, "Target")];
        const near = await createFolder(owner, from, "Near");
        const file = await createFile(owner, folder.id, "a.txt");
        const ids = sql.array([folder.id, target.id, near.id, file.id], "uuid");
        const actions: Record<string, (writer: Caller) => ReturnType<typeof send>> = {
          upload: (writer) => send(writer, "POST", `/entries/${folder.id}/files?name=new.txt`, new Uint8Array(5)),
          replace: (writer) => send(writer, "PUT", `/entries/${file.id}/content?version=${file.version!.id}`, new Uint8Array(5)),
          "create a folder": (writer) => send(writer, "POST", `/entries/${folder.id}/folders`, { name: "New" }),
          rename: (writer) => send(writer, "PATCH", `/entries/${folder.id}`, { name: "New name" }),
          "move within the storage": (writer) => send(writer, "PATCH", `/entries/${folder.id}`, { folderId: near.id }),
          "move to another storage": (writer) => send(writer, "PATCH", `/entries/${folder.id}`, { folderId: target.id }),
          copy: (writer) => send(writer, "POST", `/entries/${folder.id}/copy`, { folderId: target.id }),
        };
        const state = () => sql`
          SELECT entry.*, (SELECT COUNT(*)::int FROM files.versions) AS versions, (SELECT COUNT(*)::int FROM files.activity) AS activity
          FROM files.entries entry WHERE storage_id = ANY(${sql.array(storages, "uuid")}::uuid[]) ORDER BY id`;
        const writers = await Promise.all(Object.keys(actions).map(caller));
        for (const { principal } of writers)
          for (const storage of storages)
            expect((await send(owner, "POST", `/storages/${storage}/access`, { principal, permission: "write" })).status).toBe(201);
        const before = [...(await state())];
        for (const [index, [action, run]] of Object.entries(actions).entries()) {
          const writer = writers[index]!;
          // The change has asked for every permission and waits in the middle of writing.
          const [answer] = await inLockOrder(
            (holder) => holder`SELECT 1 FROM files.entries WHERE id = ANY(${ids}::uuid[]) FOR UPDATE`,
            [
              () => run(writer),
              async () => {
                await end(writer);
                return { status: 0, body: {} };
              },
            ],
          );
          expect({ action, status: answer!.status, code: answer!.body.code }).toEqual({
            action,
            status: code === "NO_ACCESS" ? 403 : 401,
            code,
          });
          expect([...(await state())]).toEqual(before);
          await sql`DELETE FROM auth.app_access_state WHERE app_id = 'files'`;
        }
      });
    }
  });

  test("a copy to another storage does not hold up the storage it reads", async () => {
    const { owner, storages } = await setUp(3);
    const [from, to, third] = storages as [string, string, string];
    const folder = await createFolder(owner, from, "Large");
    const file = await createFile(owner, folder.id, "a.txt", "one");
    const blocker = await sql.reserve();
    try {
      // The copy gets as far as its name in the other storage and waits there with everything it holds.
      await blocker`BEGIN`;
      await blocker`INSERT INTO files.entries (id, storage_id, parent_id, name) VALUES (gen_random_uuid(), ${to}::uuid, ${to}::uuid, 'Large')`;
      let finished = false;
      const copied = send(owner, "POST", `/entries/${folder.id}/copy`, { folderId: to }).finally(() => {
        finished = true;
      });
      const [backend] = await blocker<{ pid: number }[]>`SELECT pg_backend_pid()::int AS pid`;
      const waiting = () => sql`SELECT 1 FROM pg_stat_activity WHERE ${backend!.pid}::int = ANY(pg_blocking_pids(pid))`;
      const deadline = performance.now() + 5000;
      while ((await waiting()).length === 0) {
        if (performance.now() > deadline) throw new Error("The copy did not get to its name");
        await Bun.sleep(10);
      }

      await createFile(owner, folder.id, "new.txt");
      await createFolder(owner, from, "New folder");
      await send(owner, "PUT", `/entries/${file.id}/content?version=${file.version!.id}`, new Uint8Array(9));
      await changeEntry(owner, file.id, { name: "renamed.txt" });
      await changeEntry(owner, folder.id, { folderId: third });
      expect(finished).toBeFalse();
      await blocker`ROLLBACK`;
      const { status, body } = await copied;
      expect(status).toBe(201);
      // What was in the folder when the copy began.
      expect(await namesIn(owner, body.id)).toEqual(["a.txt"]);
      expect(await brokenEntries(storages)).toEqual([]);
    } finally {
      blocker.release();
    }
  });

  test("a version that goes while somebody copies it waits for the copy, and the copy keeps its content", async () => {
    const { owner, storage } = await setUp();
    const caller = await identify(owner);
    const { store, has } = memoryStore();
    const target = await createFolder(owner, storage, "Target");
    const original = await addFile(caller, storage, { name: "a.txt" }, incomingOf("content"), store);
    if (!original.ok) throw new Error(original.error.message);
    const { id } = original.data;
    const [content] = await contentsOf(id);
    // The copy has read the version and waits, still open, for the folder it goes to. Only then the original goes.
    const [copied] = await inLockOrder(
      (holder) => holder`SELECT 1 FROM files.entries WHERE id = ${target.id}::uuid FOR UPDATE`,
      [
        () => copy(caller, id, { folderId: target.id }),
        async () => {
          await sql`DELETE FROM files.entries WHERE id = ${id}::uuid`;
          // It waited for the copy, so the version of the copy is there already.
          const [row] = await sql<
            { versions: number }[]
          >`SELECT COUNT(*)::int AS versions FROM files.versions WHERE content_id = ${content!}::uuid`;
          expect(row?.versions).toBe(1);
          // As if the delay were over at once, which is the hardest case.
          await sql`UPDATE files.content_deletions SET due_at = now()`;
          await sweepContents({ signal: new AbortController().signal }, store);
          return null;
        },
      ],
    );
    if (!copied?.ok) throw new Error("The copy was refused");
    expect(await contentsOf(copied.data.id)).toEqual([content!]);
    expect(has(content!)).toBeTrue();
  });

  test("a version that is going while somebody copies it is not copied", async () => {
    const { owner, storage } = await setUp();
    const caller = await identify(owner);
    const target = await createFolder(owner, storage, "Target");
    const folder = await createFolder(owner, storage, "Folder");
    const [first, second] = [await createFile(owner, folder.id, "a.txt"), await createFile(owner, folder.id, "b.txt")];
    // The copy still sees the file and waits for its version, which then is gone.
    const removing = (id: string) => (holder: typeof sql) => holder`DELETE FROM files.entries WHERE id = ${id}::uuid`;
    const [whole] = await inLockOrder(removing(first.id), [() => copy(caller, folder.id, { folderId: target.id })]);
    if (!whole?.ok) throw new Error("The copy was refused");
    expect(await namesIn(owner, whole.data.id)).toEqual(["b.txt"]);
    const [alone] = await inLockOrder(removing(second.id), [() => copy(caller, second.id, { folderId: target.id })]);
    expect(alone).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await namesIn(owner, target.id)).toEqual(["Folder"]);
  });

  test("many random actions in three storages at once: no deadlock, and the tree is whole at the end", async () => {
    const { owner, storages } = await setUp(3);
    const [caller, bystander] = [await identify(owner), await createPerson()];
    const { store, objects } = memoryStore();
    // The same actions in every run; only how they meet differs.
    let state = 7039;
    const random = (below: number) => {
      state = (state + 0x6d2b79f5) | 0;
      let value = Math.imul(state ^ (state >>> 15), 1 | state);
      value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
      return ((value ^ (value >>> 14)) >>> 0) % below;
    };
    const known = [...storages];
    const any = () => known[random(known.length)]!;
    const name = () => `name ${random(12)}`;
    const refusals = new Map<string, number>();
    let done = 0;
    type Outcome = Awaited<ReturnType<typeof change>>;
    const actions: (() => Promise<Outcome>)[] = [
      () => addFolder(caller, any(), { name: name() }),
      () => addFolder(caller, any(), { name: name() }),
      () => addFile(caller, any(), { name: name() }, incomingOf(name()), store),
      () => addFile(caller, any(), { name: name() }, incomingOf(name()), store),
      () => change(caller, any(), { name: name() }),
      () => change(caller, any(), { folderId: any() }),
      () => change(caller, any(), { folderId: any(), name: name() }),
      () => change(caller, any(), { folderId: storages[random(3)]! }),
      () => copy(caller, any(), { folderId: any(), name: name() }),
      async () => {
        const id = any();
        const [entry] = await sql<{ version_id: string | null }[]>`SELECT version_id FROM files.entries WHERE id = ${id}::uuid`;
        return replace(caller, id, { version: entry?.version_id ?? crypto.randomUUID() }, incomingOf(name()), store);
      },
    ];
    const share = async () => {
      const path = `/storages/${storages[random(3)]!}/access`;
      const granted = await send(owner, "POST", path, { principal: bystander.principal, permission: "write" });
      if (granted.status === 201) expect((await send(owner, "DELETE", `${path}/${granted.body.id}`)).status).toBe(200);
    };
    const worker = async () => {
      for (let step = 0; step < 90; step++) {
        if (step % 15 === 0) await share();
        const result = await actions[random(actions.length)]!();
        if (result.ok) {
          done++;
          if (!known.includes(result.data.id)) known.push(result.data.id);
        } else refusals.set(result.error.code, (refusals.get(result.error.code) ?? 0) + 1);
      }
    };
    // A deadlock ends one of its actions with an error, which fails the test here.
    await Promise.all(Array.from({ length: 8 }, worker));

    expect(done).toBeGreaterThan(200);
    const allowed = [
      "NAME_TAKEN",
      "INTO_ITSELF",
      "TOP_FOLDER",
      "NOT_A_FOLDER",
      "NOT_A_FILE",
      "VERSION_CONFLICT",
      "TOO_MANY_LEVELS",
      "TOO_MANY_TO_COPY",
    ];
    expect([...refusals.keys()].filter((code) => !allowed.includes(code))).toEqual([]);
    expect(await brokenEntries(storages)).toEqual([]);
    const ids = sql.array(storages, "uuid");
    expect(
      await sql`SELECT parent_id, name FROM files.entries WHERE storage_id = ANY(${ids}::uuid[]) AND name IS NOT NULL GROUP BY 1, 2 HAVING COUNT(*) > 1`,
    ).toHaveLength(0);
    // Every version still has its content, in the size that is written down.
    const versions = await sql<{ content_id: string; size: number }[]>`
      SELECT version.content_id, version.size::int AS size FROM files.versions version JOIN files.entries entry ON entry.id = version.entry_id
      WHERE entry.storage_id = ANY(${ids}::uuid[])`;
    expect(versions.length).toBeGreaterThan(0);
    for (const { content_id, size } of versions) expect(objects.get(`contents/${content_id}`)?.byteLength).toBe(size);
    // The last thing written down about each entry is what it is.
    const [differs] = await sql<{ count: number }[]>`
      SELECT COUNT(*)::int AS count FROM files.entries entry
      LEFT JOIN LATERAL (SELECT after FROM files.activity WHERE entry_id = entry.id ORDER BY id DESC LIMIT 1) last ON true
      WHERE entry.storage_id = ANY(${ids}::uuid[]) AND entry.parent_id IS NOT NULL AND last.after IS DISTINCT FROM
        jsonb_build_object('storageId', entry.storage_id, 'folderId', entry.parent_id, 'name', entry.name, 'versionId', entry.version_id)`;
    expect(differs?.count).toBe(0);
  });
});
