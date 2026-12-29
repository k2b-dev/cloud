import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { settings } from "@k2b/cloud/services";
import { inLockOrder } from "../../../../../../scripts/fixtures/lock-order";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { FIRST_ACCESS_LIMIT, KEPT_DAYS, STORAGE_ICONS } from "../contracts";
import {
  accessOf,
  activityOf,
  type Caller,
  createAccount,
  createDelegate,
  createGroup,
  createPerson,
  createStorageOf,
  entryOf,
  expirePerson,
  leftovers,
  send,
  whileChanging,
} from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("files_sharing");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(60_000);
const suite = suiteFor("database", "nats", "valkey");

const stored = async () => {
  const [row] = await sql<{ storages: number; access: number; activity: number }[]>`
    SELECT (SELECT COUNT(*)::int FROM files.storages) AS storages, (SELECT COUNT(*)::int FROM auth.access) AS access,
      (SELECT COUNT(*)::int FROM files.activity) AS activity`;
  return row!;
};
const addFile = (storage: string, folder = storage, name = crypto.randomUUID()) => sql`
  WITH file AS (SELECT gen_random_uuid() AS id, gen_random_uuid() AS version_id),
  entry AS (
    INSERT INTO files.entries (id, storage_id, parent_id, name, version_id)
    SELECT id, ${storage}::uuid, ${folder}::uuid, ${name}, version_id FROM file
  )
  INSERT INTO files.versions (entry_id, id, content_id, size, fingerprint)
  SELECT id, version_id, gen_random_uuid(), 3, sha256('') FROM file`;

suite("Creating a storage", () => {
  test("stores the name, the icon and the whole access list as one action", async () => {
    const [owner, member, manager, account] = [
      await createPerson("Mara Lind"),
      await createPerson(),
      await createPerson("Nora Fell"),
      await createAccount(),
    ];
    const team = await createGroup([member]);
    const created = await send(owner, "POST", "/storages", {
      name: "Assembly",
      icon: "hammer",
      access: [
        { principal: team.principal, permission: "write" },
        { principal: manager.principal, permission: "admin" },
        { principal: account.principal, permission: "read" },
      ],
    });
    expect(created).toMatchObject({ status: 201, body: { name: "Assembly", icon: "hammer", permission: "admin" } });
    const { id } = created.body;
    expect((await accessOf(id)).map((row) => row.permission)).toEqual(expect.arrayContaining(["admin", "write", "admin", "read"]));
    for (const [caller, permission] of [
      [owner, "admin"],
      [member, "write"],
      [manager, "admin"],
      [account, "read"],
    ] as const)
      expect((await send(caller, "GET", `/storages/${id}`)).body).toMatchObject({ icon: "hammer", permission });
    const activity = await activityOf(id);
    expect(activity.map((row) => row.action)).toEqual(["storage.created", ...Array(4).fill("access.granted")]);
    expect(new Set(activity.map((row) => row.operation_id)).size).toBe(1);
    expect(activity[0]).toMatchObject({ actor_id: owner.id, after: { name: "Assembly", icon: "hammer" } });
  });

  test("leaves nothing behind when one part of it is refused", async () => {
    const [owner, other, expired] = [await createPerson(), await createPerson(), await createPerson()];
    await expirePerson(expired);
    const entry = (principal: unknown, permission: unknown = "write") => ({ principal, permission });
    const before = await stored();
    for (const [code, status, access, icon] of [
      // The last entry is the one that fails, so everything before it was written already.
      ["ACCESS_GONE", 404, [entry(other.principal), entry({ type: "user", userId: crypto.randomUUID() })]],
      ["ACCESS_GONE", 404, [entry({ type: "group", groupId: crypto.randomUUID() })]],
      ["ACCESS_GONE", 404, [entry({ type: "service_account", serviceAccountId: crypto.randomUUID() })]],
      ["ACCESS_TWICE", 400, [entry(other.principal), entry(other.principal, "read")]],
      ["ACCESS_TWICE", 400, [entry({ type: "user", userId: owner.id.toUpperCase() }, "read")]],
      [null, 400, [entry({ type: "authenticated" }, "read")]],
      [null, 400, [entry({ type: "public" }, "read")]],
      [null, 400, [entry(other.principal, "none")]],
      [null, 400, Array(FIRST_ACCESS_LIMIT + 1).fill(entry(other.principal))],
      [null, 400, [], "skull"],
      [null, 400, [], "folders<script>"],
    ] as [string | null, number, unknown[], string?][]) {
      const refused = await send(owner, "POST", "/storages", { name: "No", access, ...(icon ? { icon } : {}) });
      expect({ status: refused.status, ...(code ? { code: refused.body.code } : {}) }).toEqual({ status, ...(code ? { code } : {}) });
    }
    expect((await send(expired, "POST", "/storages", { name: "No" })).status).toBe(401);
    expect(await stored()).toEqual(before);
    expect(await leftovers()).toBe(0);
  });

  test("with the same key finds the storage of the first request, also when both run at once", async () => {
    const [owner, other] = [await createPerson(), await createPerson()];
    const key = crypto.randomUUID();
    const input = { name: "Assembly", icon: "tool", access: [{ principal: other.principal, permission: "read" }], key };
    const first = await send(owner, "POST", "/storages", input);
    const before = await stored();
    expect(await send(owner, "POST", "/storages", { ...input, key: key.toUpperCase() })).toEqual(first);
    // Asking for something else with it changes nothing, and is no success: the answer names the storage there is.
    for (const other of [{ name: "Other" }, { icon: "truck" }, { access: [] }, { access: [{ ...input.access[0], permission: "write" }] }])
      expect(await send(owner, "POST", "/storages", { ...input, ...other })).toEqual({
        status: 409,
        body: { code: "CREATED_BEFORE", message: expect.stringContaining("“Assembly”"), storage: first.body.id },
      });
    expect(await stored()).toEqual(before);
    // The key belongs to the account: with somebody else it is another one, and it tells nothing about the first.
    const theirs = await send(other, "POST", "/storages", { name: "Mine", key });
    expect(theirs).toMatchObject({ status: 201, body: { name: "Mine" } });
    expect(theirs.body.id).not.toBe(first.body.id);
    // Without a key two requests are two storages, which may share a name.
    const twice = [
      await send(owner, "POST", "/storages", { name: "Assembly" }),
      await send(owner, "POST", "/storages", { name: "Assembly" }),
    ];
    expect(new Set([...twice, first].map(({ body }) => body.id)).size).toBe(3);

    for (let round = 0; round < 4; round++) {
      const together = { ...input, key: crypto.randomUUID() };
      const answers = await inLockOrder(
        (holder) => holder`LOCK TABLE files.storages IN SHARE MODE`,
        [() => send(owner, "POST", "/storages", together), () => send(owner, "POST", "/storages", together)],
      );
      expect(answers.map(({ status }) => status)).toEqual([201, 201]);
      expect(answers[0]!.body.id).toBe(answers[1]!.body.id);
      expect(await accessOf(answers[0]!.body.id)).toHaveLength(2);
    }
  });

  test("whatever a later request with the key is told, it never says that somebody taken out of the list has no access", async () => {
    const [owner, kept, takenOut] = [await createPerson(), await createPerson(), await createPerson()];
    const [reads, leaves] = [kept, takenOut].map(({ principal }) => ({ principal, permission: "read" }));
    const input = { name: "Assembly", icon: "tool", access: [reads, leaves], key: crypto.randomUUID() };
    const again = (caller = owner) => send(caller, "POST", "/storages", input);
    const { id } = (await again()).body; // Nobody saw this answer.
    const before = await stored();

    const limit = await settings.get<number>("security.rate_limit_per_second");
    const refusals: Record<string, () => Promise<number>> = {
      "accounts being changed": async () => (await whileChanging(kept, again)).status,
      "an ended sign-in": async () => (await again({ ...owner, headers: {} })).status,
      "an error inside": async () => {
        await sql`ALTER TABLE files.storages RENAME COLUMN creation_wish TO away`;
        try {
          return (await again()).status;
        } finally {
          await sql`ALTER TABLE files.storages RENAME COLUMN away TO creation_wish`;
        }
      },
      "too many requests": async () => {
        await settings.set("security.rate_limit_per_second", 1);
        try {
          for (let count = 0; count < 50; count++) {
            const { status, body } = await again();
            if (status !== 201) return status;
            expect(body.id).toBe(id);
          }
          throw new Error("The limit of requests was never reached");
        } finally {
          // Each limit has a count of its own, so the requests after this one start anew.
          await settings.set("security.rate_limit_per_second", limit);
        }
      },
    };
    const expected = { "accounts being changed": 409, "an ended sign-in": 401, "an error inside": 500, "too many requests": 429 };
    for (const [what, refuse] of Object.entries(refusals)) {
      expect({ what, status: await refuse() }).toEqual({ what, status: expected[what as keyof typeof expected] });
      // The corrected list is refused and leads to the storage there is; the first list still finds it.
      expect(await send(owner, "POST", "/storages", { ...input, access: [reads] })).toMatchObject({
        status: 409,
        body: { code: "CREATED_BEFORE", storage: id },
      });
      expect(await again()).toMatchObject({ status: 201, body: { id } });
      expect(await stored()).toEqual(before);
    }
    expect((await send(takenOut, "GET", `/storages/${id}`)).status).toBe(200);
    // The same people in another order are the same wish.
    expect(await send(owner, "POST", "/storages", { ...input, access: [leaves, reads] })).toMatchObject({ status: 201, body: { id } });
  });

  test("a creator who lost the storage does not get it back with the key", async () => {
    const [owner, heir] = [await createPerson(), await createPerson()];
    const input = { name: "Assembly", access: [{ principal: heir.principal, permission: "admin" }], key: crypto.randomUUID() };
    const { id } = (await send(owner, "POST", "/storages", input)).body;
    expect((await send(heir, "DELETE", `/storages/${id}/access/${await entryOf(id, owner)}`)).status).toBe(200);
    expect((await send(owner, "POST", "/storages", input)).status).toBe(404);
    expect(await accessOf(id)).toHaveLength(1);
  });
});

suite("Name and icon", () => {
  test("change alone or together, only to an icon of the set, and a change to the same is none", async () => {
    const owner = await createPerson();
    const { id } = await createStorageOf(owner, [], "Assembly");
    const change = async (body: unknown) => (await send(owner, "PATCH", `/storages/${id}`, body)).status;
    expect((await send(owner, "GET", `/storages/${id}`)).body.icon).toBe("folders");
    for (const icon of STORAGE_ICONS) expect(await change({ icon })).toBe(200);
    expect(await change({ icon: "coffee", name: "Assembly" })).toBe(200);
    expect(await change({ icon: "truck", name: "Delivery" })).toBe(200);
    for (const body of [{}, { icon: "skull" }, { icon: null }, { icon: "ti ti-truck" }, { icon: "truck", name: " " }])
      expect(await change(body)).toBe(400);
    expect((await send(owner, "GET", `/storages/${id}`)).body).toMatchObject({ name: "Delivery", icon: "truck" });
    const last = (await activityOf(id)).slice(-2);
    expect(last).toMatchObject([
      { action: "storage.renamed", before: { name: "Assembly" }, after: { name: "Delivery" } },
      { action: "storage.icon_changed", before: { icon: "coffee" }, after: { icon: "truck" } },
    ]);
    expect(last[0]!.operation_id).toBe(last[1]!.operation_id);
    // The first of the set was there already, and "coffee" the second time too.
    expect((await activityOf(id)).filter((row) => row.action === "storage.icon_changed")).toHaveLength(STORAGE_ICONS.length);
  });
});

/** Everybody the server has to refuse, each with a storage that was shared as `level` says. */
const refusedCallers: Record<string, (owner: Caller) => Promise<{ caller: Caller; id: string }>> = {
  "person with Write": async (owner) => {
    const caller = await createPerson();
    return { caller, id: (await createStorageOf(owner, [{ principal: caller.principal, permission: "write" }])).id };
  },
  "person with View": async (owner) => {
    const caller = await createPerson();
    return { caller, id: (await createStorageOf(owner, [{ principal: caller.principal, permission: "read" }])).id };
  },
  "member of a group with Write": async (owner) => {
    const caller = await createPerson();
    const team = await createGroup([caller]);
    return { caller, id: (await createStorageOf(owner, [{ principal: team.principal, permission: "write" }])).id };
  },
  "person without access": async (owner) => ({ caller: await createPerson(), id: (await createStorageOf(owner)).id }),
  "administrator without access": async (owner) => ({
    caller: await createPerson("Ada Admin", { admin: true }),
    id: (await createStorageOf(owner)).id,
  }),
  "service account with Write": async (owner) => {
    const caller = await createAccount();
    return { caller, id: (await createStorageOf(owner, [{ principal: caller.principal, permission: "write" }])).id };
  },
  "service account with Manage, key without it": async (owner) => {
    const caller = await createAccount(["read", "write"]);
    return { caller, id: (await createStorageOf(owner, [{ principal: caller.principal, permission: "admin" }])).id };
  },
  "key of a manager without Manage": async (owner) => ({
    caller: await createDelegate(owner, ["read", "write"]),
    id: (await createStorageOf(owner)).id,
  }),
  "person who has just lost Manage": async (owner) => {
    const caller = await createPerson();
    const { id, entries } = await createStorageOf(owner, [{ principal: caller.principal, permission: "admin" }]);
    expect((await send(caller, "GET", `/storages/${id}/access`)).status).toBe(200);
    expect((await send(owner, "PATCH", `/storages/${id}/access/${entries[0]}`, { permission: "write" })).status).toBe(200);
    return { caller, id };
  },
  "person who has just lost all access": async (owner) => {
    const caller = await createPerson();
    const { id, entries } = await createStorageOf(owner, [{ principal: caller.principal, permission: "admin" }]);
    expect((await send(caller, "GET", `/storages/${id}/access`)).status).toBe(200);
    expect((await send(owner, "DELETE", `/storages/${id}/access/${entries[0]}`)).status).toBe(200);
    return { caller, id };
  },
};

suite("Everything that needs Manage", () => {
  test("is refused to everyone else, and changes nothing", async () => {
    const table: Record<string, string> = {};
    for (const [kind, create] of Object.entries(refusedCallers)) {
      const [owner, reader, stranger] = [await createPerson(), await createPerson(), await createPerson()];
      const { caller, id } = await create(owner);
      const shared = await send(owner, "POST", `/storages/${id}/access`, { principal: reader.principal, permission: "read" });
      const entry = `/storages/${id}/access/${shared.body.id}`;
      const grant = { principal: stranger.principal, permission: "read" };
      const own = (await accessOf(id)).find((row) => row.user_id === caller.id || row.service_account_id === caller.id)?.id;
      const state = async () => [
        await accessOf(id),
        (await send(owner, "GET", `/storages/${id}`)).body,
        await activityOf(id),
        await sql`SELECT COUNT(*)::int AS count FROM files.storages`.then(([row]) => row),
      ];
      const attempts: [string, string, string, unknown?][] = [
        ["rename", "PATCH", `/storages/${id}`, { name: "Mine" }],
        ["icon", "PATCH", `/storages/${id}`, { icon: "truck" }],
        ["read list", "GET", `/storages/${id}/access`],
        ["share", "POST", `/storages/${id}/access`, grant],
        ["change", "PATCH", entry, { permission: "admin" }],
        ["raise self", "PATCH", `/storages/${id}/access/${own ?? shared.body.id}`, { permission: "admin" }],
        ["remove", "DELETE", entry],
        ["preview", "GET", `/storages/${id}/deletion-preview`],
        ["delete", "DELETE", `/storages/${id}`],
      ];
      const before = await state();
      const statuses: string[] = [];
      for (const [name, method, path, body] of attempts) statuses.push(`${name} ${(await send(caller, method, path, body)).status}`);
      expect(await state()).toEqual(before);
      const limited = kind.includes("ey ");
      const forOthers = await send(caller, "POST", "/storages", { name: "For others", access: [grant] });
      statuses.push(`create for others ${forOthers.status}`);
      // Whoever may use Files may share what is their own. A key without Manage may not.
      expect({ kind, status: forOthers.status }).toEqual({ kind, status: limited ? 403 : 201 });
      expect((await send(owner, "DELETE", `/storages/${id}`)).status).toBe(200);
      statuses.push(`restore ${(await send(caller, "POST", `/storages/${id}/restore`)).status}`);
      expect((await send(owner, "GET", `/storages/${id}`)).body.deletedAt).not.toBeNull();
      table[kind] = statuses.join(", ");
    }
    const answers = (status: number, others: number, restore: number) =>
      ["rename", "icon", "read list", "share", "change", "raise self", "remove", "preview", "delete"]
        .map((name) => `${name} ${status}`)
        .concat(`create for others ${others}`, `restore ${restore}`)
        .join(", ");
    expect(table).toEqual({
      "person with Write": answers(403, 201, 404),
      "person with View": answers(403, 201, 404),
      "member of a group with Write": answers(403, 201, 404),
      "person without access": answers(404, 201, 404),
      "administrator without access": answers(404, 201, 404),
      "service account with Write": answers(403, 201, 404),
      "service account with Manage, key without it": answers(403, 403, 403),
      "key of a manager without Manage": answers(403, 403, 403),
      "person who has just lost Manage": answers(403, 201, 404),
      "person who has just lost all access": answers(404, 201, 404),
    });
  });
});

suite("Who else has access", () => {
  test("is in the view of a folder for its managers, and for nobody else, whatever the list holds", async () => {
    const [owner, second, writer, reader] = [
      await createPerson("Mara Lind"),
      await createPerson(),
      await createPerson(),
      await createPerson(),
    ];
    const account = await createAccount(["read", "write"]);
    const base = [
      { principal: second.principal, permission: "admin" as const },
      { principal: writer.principal, permission: "write" as const },
      { principal: reader.principal, permission: "read" as const },
      { principal: account.principal, permission: "admin" as const },
    ];
    const alone = await createStorageOf(owner, base);
    const others = await Promise.all(Array.from({ length: 30 }, () => createPerson()));
    const crowded = await createStorageOf(owner, [...base, ...others.map(({ principal }) => ({ principal, permission: "read" as const }))]);
    const meter = await meterSql();
    try {
      const look = async (caller: Caller, id: string) => {
        let answer: Awaited<ReturnType<typeof send>> | undefined;
        const statements = await meter.during(async () => {
          answer = await send(caller, "GET", `/entries/${id}/view`);
        });
        return { answer: answer!, statements };
      };
      for (const caller of [writer, reader, account]) {
        await look(caller, alone.id);
        const [few, many] = [await look(caller, alone.id), await look(caller, crowded.id)];
        expect(few.answer.body.storage.access).toBeNull();
        expect(many.answer).toEqual({
          ...few.answer,
          body: { ...few.answer.body, storage: { ...few.answer.body.storage, id: crowded.id }, path: [{ id: crowded.id, name: null }] },
        });
        // The same work, and none of it reads the list.
        expect(many.statements).toEqual(few.statements);
        expect(few.statements.join("\n")).not.toContain("entry.created_at, entry.id");
      }
      for (const caller of [owner, second]) {
        await look(caller, alone.id);
        const [few, many] = [await look(caller, alone.id), await look(caller, crowded.id)];
        expect(few.answer.body.storage.access).toHaveLength(5);
        expect(many.answer.body.storage.access).toHaveLength(35);
        expect(few.answer.body.storage.access[0]).toMatchObject({
          principal: owner.principal,
          permission: "admin",
          displayName: "Mara Lind",
        });
        expect(few.answer.body.storage.access).toEqual((await send(caller, "GET", `/storages/${alone.id}/access`)).body);
        // One answer, however long the list is.
        expect(many.statements).toHaveLength(few.statements.length);
      }
    } finally {
      await meter.close();
    }
    const mine = (await send(owner, "GET", "/storages/personal")).body.id;
    expect((await send(owner, "GET", `/entries/${mine}/view`)).body.storage).toMatchObject({ personal: true, access: null });
    // Whoever loses Manage reads nothing about the others with the next request.
    expect(
      (await send(owner, "PATCH", `/storages/${alone.id}/access/${await entryOf(alone.id, second)}`, { permission: "read" })).status,
    ).toBe(200);
    expect((await send(second, "GET", `/entries/${alone.id}/view`)).body.storage).toMatchObject({ permission: "read", access: null });
  });
});

suite("Deleting a storage", () => {
  test("tells its managers how many files go with it, counted at that moment", async () => {
    const owner = await createPerson();
    const { id } = await createStorageOf(owner);
    const count = async () => (await send(owner, "GET", `/storages/${id}/deletion-preview`)).body;
    expect(await count()).toEqual({ files: 0 });
    const folder = (await send(owner, "POST", `/entries/${id}/folders`, { name: "Plans" })).body.id;
    await addFile(id);
    await addFile(id, folder);
    expect(await count()).toEqual({ files: 2 });
    expect((await send(owner, "DELETE", `/storages/${id}`)).status).toBe(200);
    expect(await send(owner, "GET", `/storages/${id}/deletion-preview`)).toMatchObject({ status: 409, body: { code: "STORAGE_DELETED" } });
    const mine = (await send(owner, "GET", "/storages/personal")).body.id;
    expect(await send(owner, "GET", `/storages/${mine}/deletion-preview`)).toMatchObject({
      status: 409,
      body: { code: "PERSONAL_STORAGE" },
    });
  });

  test("can be taken back for 30 days and not a moment longer, also while the storage still waits for its removal", async () => {
    const owner = await createPerson();
    const { id } = await createStorageOf(owner);
    expect((await send(owner, "DELETE", `/storages/${id}`)).status).toBe(200);
    const deletedBefore = (ms: number) =>
      sql`UPDATE files.storages SET deleted_at = now() - make_interval(days => ${KEPT_DAYS}::int) + make_interval(secs => ${-ms / 1000}::float8) WHERE id = ${id}::uuid`;
    const listed = async () => (await send(owner, "GET", "/storages?state=deleted")).body.items.length;
    await deletedBefore(0);
    expect(await listed()).toBe(0);
    for (const [method, path] of [
      ["GET", `/storages/${id}`],
      ["POST", `/storages/${id}/restore`],
      ["GET", `/storages/${id}/access`],
    ] as const)
      expect(await send(owner, method, path)).toEqual({
        status: 404,
        body: { message: "This storage does not exist, or you have no access to it.", code: "STORAGE_NOT_FOUND" },
      });
    expect(await sql`SELECT 1 FROM files.storages WHERE id = ${id}::uuid AND deleted_at IS NOT NULL`).toHaveLength(1);
    await deletedBefore(-60_000);
    expect(await listed()).toBe(1);
    expect((await send(owner, "POST", `/storages/${id}/restore`)).status).toBe(200);
    expect((await send(owner, "GET", `/storages/${id}`)).body.deletedAt).toBeNull();
  });

  test("cannot be taken back by somebody who lost Manage before or after it", async () => {
    const [owner, second] = [await createPerson(), await createPerson()];
    const { id, entries } = await createStorageOf(owner, [{ principal: second.principal, permission: "admin" }]);
    expect((await send(second, "DELETE", `/storages/${id}`)).status).toBe(200);
    // While it is deleted the list stays as it is, so Manage ends only with the group or the account behind it.
    await sql`UPDATE auth.access SET permission = 'write' WHERE id = ${entries[0]}::uuid`;
    expect((await send(second, "POST", `/storages/${id}/restore`)).status).toBe(404);
    expect((await send(second, "GET", "/storages?state=deleted")).body.items).toEqual([]);
    expect((await send(owner, "POST", `/storages/${id}/restore`)).status).toBe(200);
  });
});
