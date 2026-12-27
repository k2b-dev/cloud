import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import {
  accessOf,
  activityOf,
  type Caller,
  createAccount,
  createDelegate,
  createGroup,
  createPerson,
  createStorageOf,
  deletePerson,
  entryOf,
  leftovers,
  send,
} from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("files_storages");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(30_000);
const suite = suiteFor("database", "nats", "valkey");

type Item = { id: string; name: string | null; personal: boolean; permission: string };
const everyPage = async (caller: Caller, limit: number, between: (page: number) => Promise<unknown> = async () => {}) => {
  const items: Item[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const page: Awaited<ReturnType<typeof send>> = await send(
      caller,
      "GET",
      `/storages?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`,
    );
    expect(page.status).toBe(200);
    items.push(...page.body.items);
    cursor = page.body.nextCursor;
    await between(++pages);
  } while (cursor);
  return { items, pages };
};

suite("Storages", () => {
  test("a creator names a storage and manages it, a person as well as a service account", async () => {
    for (const creator of [await createPerson("Mara Lind"), await createAccount()]) {
      const created = await send(creator, "POST", "/storages", { name: "  Cafe\u0301 plans " });
      expect(created.status).toBe(201);
      expect(created.body).toMatchObject({ name: "Café plans", personal: false, permission: "admin", deletedAt: null, removedAt: null });
      const { id } = created.body;
      expect((await send(creator, "GET", `/storages/${id}`)).body).toEqual(created.body);
      expect((await send(creator, "PATCH", `/storages/${id}`, { name: "Plans" })).status).toBe(200);

      const activity = await activityOf(id);
      expect(activity.map((row) => row.action)).toEqual(["storage.created", "access.granted", "storage.renamed"]);
      expect(activity[0]!.operation_id).toBe(activity[1]!.operation_id);
      expect(activity[2]!.operation_id).not.toBe(activity[1]!.operation_id);
      expect(activity[2]).toMatchObject({
        actor_type: creator.principal.type,
        actor_id: creator.id,
        actor_name: creator.name,
        before: { name: "Café plans" },
        after: { name: "Plans" },
      });
    }
  });

  test("two storages may share a name, and a name nobody can read is refused", async () => {
    const person = await createPerson();
    const first = await createStorageOf(person, [], "Photos");
    const second = await createStorageOf(person, [], "Photos");
    expect(first.id).not.toBe(second.id);
    for (const name of ["", "   ", "\u200b", "a\u0000b", "two\nlines", "x".repeat(121)]) {
      expect((await send(person, "POST", "/storages", { name })).status).toBe(400);
      expect((await send(person, "PATCH", `/storages/${first.id}`, { name })).status).toBe(400);
    }
    expect((await send(person, "PATCH", `/storages/${first.id}`, { name: "🗂".repeat(120) })).status).toBe(200);
  });

  test("everything a caller may not know about gets one answer for the same work", async () => {
    const [owner, reader, stranger] = [await createPerson(), await createPerson(), await createPerson()];
    const { id: closed } = await createStorageOf(owner);
    const { id: deleted } = await createStorageOf(owner, [{ principal: reader.principal, permission: "write" }]);
    expect((await send(owner, "DELETE", `/storages/${deleted}`)).status).toBe(200);
    const personal = (await send(owner, "GET", "/storages/personal")).body.id;
    const targets = [closed, deleted, personal, crypto.randomUUID(), "no-such-id", `${closed}'`];
    const requests: [string, (id: string) => string, unknown?][] = [
      ["GET", (id) => `/storages/${id}`],
      ["PATCH", (id) => `/storages/${id}`, { name: "Mine" }],
      ["DELETE", (id) => `/storages/${id}`],
      ["POST", (id) => `/storages/${id}/restore`],
      ["GET", (id) => `/storages/${id}/access`],
      ["POST", (id) => `/storages/${id}/access`, { principal: stranger.principal, permission: "admin" }],
      ["PATCH", (id) => `/storages/${id}/access/${crypto.randomUUID()}`, { permission: "admin" }],
      ["DELETE", (id) => `/storages/${id}/access/${crypto.randomUUID()}`],
    ];
    const meter = await meterSql();
    try {
      for (const caller of [reader, stranger]) {
        await send(caller, "GET", "/storages");
        for (const [method, path, body] of requests) {
          const seen = [];
          for (const id of targets) {
            let answer: unknown;
            const statements = await meter.during(async () => {
              answer = await send(caller, method, path(encodeURIComponent(id)), body);
            });
            seen.push({ answer, statements });
          }
          expect(seen[0]!.answer).toEqual({ status: 404, body: { message: "Storage not found", code: "NOT_FOUND" } });
          // One question about the permission, and nothing after it.
          expect(seen[0]!.statements.filter((statement) => statement.includes("s.position"))).toHaveLength(1);
          expect(seen[0]!.statements.at(-1)).toContain("s.position");
          for (const other of seen) expect(other).toEqual(seen[0]!);
        }
      }
    } finally {
      await meter.close();
    }
  });

  test("withdrawing a permission counts from the next request on, whichever way it goes", async () => {
    const [owner, direct, member, orphaned] = [await createPerson(), await createPerson(), await createPerson(), await createPerson()];
    const [team, gone] = [await createGroup([member]), await createGroup([orphaned])];
    const { id, entries } = await createStorageOf(owner, [
      { principal: direct.principal, permission: "write" },
      { principal: team.principal, permission: "read" },
      { principal: gone.principal, permission: "read" },
    ]);
    const status = async (caller: Caller) => {
      const listed = (await send(caller, "GET", "/storages")).body.items.some((item: Item) => item.id === id);
      const read = await send(caller, "GET", `/storages/${id}`);
      expect(listed).toBe(read.status === 200);
      return read.status;
    };
    for (const caller of [direct, member, orphaned]) expect(await status(caller)).toBe(200);
    expect((await send(owner, "DELETE", `/storages/${id}/access/${entries[0]}`)).status).toBe(200);
    expect(await status(direct)).toBe(404);
    await sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${member.id}::uuid`;
    expect(await status(member)).toBe(404);
    await sql`DELETE FROM auth.groups WHERE id = ${gone.id}::uuid`;
    expect(await status(orphaned)).toBe(404);
    expect(await leftovers()).toBe(0);
  });

  test("the last manager neither leaves nor is lowered, and one of two can", async () => {
    const [first, second] = [await createPerson(), await createPerson()];
    const { id } = await createStorageOf(first, [{ principal: second.principal, permission: "write" }]);
    const own = await entryOf(id, first);
    for (const [method, body] of [["DELETE"], ["PATCH", { permission: "write" }]] as const) {
      const refused = await send(first, method, `/storages/${id}/access/${own}`, body);
      expect(refused).toMatchObject({ status: 409, body: { code: "LAST_MANAGER" } });
    }
    expect((await send(first, "PATCH", `/storages/${id}/access/${await entryOf(id, second)}`, { permission: "admin" })).status).toBe(200);
    expect((await send(first, "DELETE", `/storages/${id}/access/${own}`)).status).toBe(200);
    expect((await send(first, "GET", `/storages/${id}`)).status).toBe(404);
    expect((await activityOf(id)).slice(-2)).toMatchObject([
      { action: "access.changed", before: { permission: "write" }, after: { name: second.name, permission: "admin" } },
      { action: "access.revoked", before: { principal: first.principal, name: first.name, permission: "admin" } },
    ]);
  });

  test("one entry for each account, and only entries of this storage", async () => {
    const [owner, other] = [await createPerson(), await createPerson()];
    const { id, entries } = await createStorageOf(owner, [{ principal: other.principal, permission: "read" }]);
    const again = { principal: other.principal, permission: "admin" };
    expect((await send(owner, "POST", `/storages/${id}/access`, again)).status).toBe(409);
    for (const principal of [{ type: "authenticated" }, { type: "public" }])
      expect((await send(owner, "POST", `/storages/${id}/access`, { principal, permission: "read" })).status).toBe(400);
    expect((await send(owner, "POST", `/storages/${id}/access`, { ...again, permission: "none" })).status).toBe(400);

    const { id: elsewhere } = await createStorageOf(owner);
    for (const accessId of [entries[0], crypto.randomUUID(), "no-such-id"]) {
      const answer = await send(owner, "DELETE", `/storages/${elsewhere}/access/${accessId}`);
      expect(answer).toEqual({ status: 404, body: { message: "Access entry not found", code: "NOT_FOUND" } });
    }
    expect((await send(other, "GET", `/storages/${id}`)).status).toBe(200);
  });

  test("a deleted storage comes back with the same people, except those who are gone", async () => {
    const [owner, writer, removed, former] = [await createPerson(), await createPerson(), await createPerson(), await createPerson()];
    const { id } = await createStorageOf(owner, [
      { principal: writer.principal, permission: "write" },
      { principal: removed.principal, permission: "read" },
      { principal: former.principal, permission: "read" },
    ]);
    expect((await send(owner, "DELETE", `/storages/${id}/access/${await entryOf(id, removed)}`)).status).toBe(200);
    expect((await send(owner, "DELETE", `/storages/${id}`)).status).toBe(200);
    expect((await send(writer, "GET", `/storages/${id}`)).status).toBe(404);
    expect((await send(writer, "GET", "/storages?state=deleted")).body.items).toEqual([]);
    expect((await send(owner, "GET", "/storages")).body.items.map((item: Item) => item.id)).not.toContain(id);
    const [listed] = (await send(owner, "GET", "/storages?state=deleted")).body.items;
    expect(listed).toMatchObject({ id, permission: "admin" });
    expect(Date.parse(listed.removedAt) - Date.parse(listed.deletedAt)).toBe(30 * 24 * 60 * 60 * 1000);

    // While it is deleted, bringing it back is the only change.
    const entry = `/storages/${id}/access/${await entryOf(id, writer)}`;
    for (const [method, path, body] of [
      ["PATCH", `/storages/${id}`, { name: "Other" }],
      ["DELETE", `/storages/${id}`, undefined],
      ["PATCH", entry, { permission: "admin" }],
      ["DELETE", entry, undefined],
      ["POST", `/storages/${id}/access`, { principal: removed.principal, permission: "read" }],
    ] as const)
      expect(await send(owner, method, path, body)).toMatchObject({ status: 409, body: { code: "STORAGE_DELETED" } });

    await deletePerson(former);
    expect((await send(owner, "POST", `/storages/${id}/restore`)).status).toBe(200);
    expect((await send(owner, "POST", `/storages/${id}/restore`)).status).toBe(409);
    expect((await accessOf(id)).map((row) => [row.user_id, row.permission])).toEqual([
      [owner.id, "admin"],
      [writer.id, "write"],
    ]);
    expect((await send(writer, "GET", `/storages/${id}`)).body.permission).toBe("write");
    expect((await activityOf(id)).slice(-2).map((row) => row.action)).toEqual(["storage.deleted", "storage.restored"]);
  });
});

suite("The access list of a storage", () => {
  test("leaves nothing over on either side, whichever row goes first", async () => {
    const [owner, reader] = [await createPerson(), await createPerson()];
    const shared = [{ principal: reader.principal, permission: "read" as const }];
    const [first, second, third] = [
      await createStorageOf(owner, shared),
      await createStorageOf(owner, shared),
      await createStorageOf(owner, shared),
    ];
    await sql`DELETE FROM files.storages WHERE id = ${first.id}::uuid`;
    await sql`DELETE FROM files.storage_access WHERE storage_id = ${second.id}::uuid AND access_id = ${second.entries[0]}::uuid`;
    await sql`DELETE FROM auth.access WHERE id = ${third.entries[0]}::uuid`;
    expect(await leftovers()).toBe(0);
    expect(await sql`SELECT 1 FROM auth.access WHERE id = ${first.entries[0]}::uuid`).toHaveLength(0);
    for (const { id } of [second, third]) expect((await accessOf(id)).map((entry) => entry.user_id)).toEqual([owner.id]);
  });
});

suite("My files", () => {
  test("appears when first needed, once, for the person and for whoever acts on their behalf", async () => {
    const person = await createPerson("Mara Lind");
    const delegate = await createDelegate(person, ["read"]);
    const first = await send(delegate, "GET", "/storages/personal");
    expect(first).toMatchObject({ status: 200, body: { name: null, personal: true, permission: "read" } });
    const { id } = first.body;
    expect((await send(person, "GET", "/storages/personal")).body).toMatchObject({ id, permission: "admin" });
    expect((await send(person, "GET", "/storages")).body.items).toMatchObject([{ id, personal: true }]);
    expect((await send(delegate, "GET", "/storages")).body.items).toMatchObject([{ id, personal: true }]);
    expect((await accessOf(id)).map((row) => [row.user_id, row.permission])).toEqual([[person.id, "admin"]]);

    const lister = await createPerson();
    expect((await send(lister, "GET", "/storages")).body.items).toMatchObject([{ personal: true, permission: "admin" }]);
    const account = await createAccount();
    expect((await send(account, "GET", "/storages")).body.items).toEqual([]);
    expect((await send(account, "GET", "/storages/personal")).status).toBe(404);
  });

  test("refuses every change, also from an administrator and also by the ID of its entry", async () => {
    const admin = await createPerson("Ada Admin", { admin: true });
    const [person, other] = [await createPerson(), await createPerson()];
    for (const owner of [person, admin]) {
      const { id } = (await send(owner, "GET", "/storages/personal")).body;
      const entry = await entryOf(id, owner);
      const changes: [string, string, unknown?][] = [
        ["PATCH", `/storages/${id}`, { name: "Mine" }],
        ["DELETE", `/storages/${id}`],
        ["POST", `/storages/${id}/restore`],
        ["POST", `/storages/${id}/access`, { principal: other.principal, permission: "read" }],
        ["PATCH", `/storages/${id}/access/${entry}`, { permission: "read" }],
        ["DELETE", `/storages/${id}/access/${entry}`],
      ];
      for (const [method, path, body] of changes)
        expect(await send(owner, method, path, body)).toMatchObject({ status: 409, body: { code: "PERSONAL_STORAGE" } });
      expect(await send(admin, "POST", `/admin/storages/${id}/manager`, { principal: other.principal })).toMatchObject({
        status: 409,
        body: { code: "PERSONAL_STORAGE" },
      });
      expect(await send(admin, "POST", `/admin/storages/${id}/handover`, { userId: other.id, name: "Taken" })).toMatchObject({
        status: 409,
        body: { code: "NOT_ABANDONED" },
      });
      // Through a storage of one's own, the entry of My files is unknown.
      const { id: normal } = await createStorageOf(owner);
      expect((await send(owner, "DELETE", `/storages/${normal}/access/${entry}`)).status).toBe(404);
      expect(await accessOf(id)).toMatchObject([{ id: entry, user_id: owner.id, permission: "admin" }]);
      expect(await activityOf(id)).toEqual([]);
    }
  });

  test("the database allows one for each person, and keeps names and owners apart", async () => {
    const person = await createPerson();
    await send(person, "GET", "/storages/personal");
    const insert = (values: { personal: boolean; name: string | null; owner: string | null }) => sql`
      INSERT INTO files.storages (id, personal, name, owner_id, owner_name, owner_uid)
      VALUES (${crypto.randomUUID()}::uuid, ${values.personal}, ${values.name}, ${values.owner}::uuid, ${values.owner && "Name"}, ${values.owner && "uid"})`;
    const failing = [
      { personal: true, name: null, owner: person.id },
      { personal: true, name: "Named", owner: crypto.randomUUID() },
      { personal: true, name: null, owner: null },
      { personal: false, name: "Owned", owner: crypto.randomUUID() },
      { personal: false, name: null, owner: null },
      { personal: false, name: "", owner: null },
    ];
    for (const values of failing)
      expect(
        await insert(values).then(
          () => "stored",
          () => "refused",
        ),
      ).toBe("refused");
  });
});

suite("The list of storages", () => {
  test("shows a storage reached in three ways once, with the highest permission", async () => {
    const [owner, person] = [await createPerson(), await createPerson()];
    const outer = await createGroup([]);
    const inner = await createGroup([person], outer.id);
    const { id } = await createStorageOf(owner, [
      { principal: person.principal, permission: "read" },
      { principal: inner.principal, permission: "write" },
      { principal: outer.principal, permission: "read" },
    ]);
    const { items } = await everyPage(person, 50);
    expect(items.filter((item) => item.id === id)).toMatchObject([{ permission: "write" }]);
  });

  test("loses and repeats nothing while storages change between two pages", async () => {
    const person = await createPerson();
    const kept: string[] = [];
    for (let index = 0; index < 7; index++) kept.push((await createStorageOf(person, [], `Storage ${index}`)).id);
    const { id: doomed } = await createStorageOf(person);
    const { items, pages } = await everyPage(person, 3, async (page) => {
      if (page !== 1) return;
      // The first page held My files and two storages. One of those goes, one ahead is renamed, one is new.
      await send(person, "DELETE", `/storages/${kept[0]}`);
      await send(person, "PATCH", `/storages/${kept[4]}`, { name: "A new name" });
      await send(person, "DELETE", `/storages/${doomed}`);
      kept.push((await createStorageOf(person)).id);
    });
    expect(pages).toBe(3);
    expect(items[0]!.personal).toBe(true);
    expect(items.slice(1).map((item) => item.id)).toEqual(kept);
    // A page of one ends with My files and still leads to the rest.
    expect((await everyPage(person, 1)).items.map((item) => item.id).slice(1)).toEqual(kept.slice(1));
  });

  test("costs one statement however many storages there are", async () => {
    const person = await createPerson();
    await send(person, "GET", "/storages");
    const meter = await meterSql();
    try {
      const costs: string[][] = [];
      for (const more of [0, 30]) {
        for (let index = 0; index < more; index++) await createStorageOf(person);
        costs.push(await meter.during(() => send(person, "GET", "/storages")));
      }
      expect(costs[1]).toEqual(costs[0]!);
      expect(costs[0]!.filter((statement) => statement.startsWith("SELECT storage.id"))).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });
});

suite("Administration", () => {
  const overview = async (admin: Caller, id: string) => {
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof send>> = await send(
        admin,
        "GET",
        `/admin/storages?limit=5${cursor ? `&cursor=${cursor}` : ""}`,
      );
      const found = page.body.items.find((item: { id: string }) => item.id === id);
      if (found) return found;
      cursor = page.body.nextCursor;
    } while (cursor);
    return null;
  };
  const audited = async (id: string) => [
    ...(await sql<{ action: string; actor_user_id: string }[]>`
      SELECT action, actor_user_id FROM audit.events WHERE target_id = ${id} ORDER BY id`),
  ];

  test("shows name and managers of every storage, opens none, and is not recorded", async () => {
    const [admin, owner] = [await createPerson("Ada Admin", { admin: true }), await createPerson("Mara Lind")];
    const team = await createGroup([]);
    const { id } = await createStorageOf(owner, [
      { principal: team.principal, permission: "admin" },
      { principal: (await createPerson()).principal, permission: "write" },
    ]);
    const before = await activityOf(id);
    expect(await overview(admin, id)).toMatchObject({
      name: "Shared work",
      owner: null,
      managers: [{ principal: owner.principal, name: "Mara Lind" }, { principal: team.principal }],
    });
    const personal = (await send(owner, "GET", "/storages/personal")).body.id;
    expect(await overview(admin, personal)).toMatchObject({ name: null, owner: { id: owner.id, name: "Mara Lind", exists: true } });
    for (const storage of [id, personal]) expect((await send(admin, "GET", `/storages/${storage}`)).status).toBe(404);
    expect(await activityOf(id)).toEqual(before);
    expect(await audited(id)).toEqual([]);
  });

  test("names a manager only where there is none, never themselves, and records it", async () => {
    const [admin, former, reader] = [
      await createPerson("Ada Admin", { admin: true }),
      await createPerson(),
      await createPerson("Nora Fell"),
    ];
    const { id } = await createStorageOf(former, [{ principal: reader.principal, permission: "read" }]);
    const name = (principal: unknown) => send(admin, "POST", `/admin/storages/${id}/manager`, { principal });
    expect((await name(reader.principal)).status).toBe(409);
    await deletePerson(former);
    expect((await overview(admin, id)).managers).toEqual([]);

    const own = await createGroup([admin]);
    for (const principal of [admin.principal, own.principal])
      expect(await name(principal)).toMatchObject({ status: 409, body: { code: "OWN_ACCESS" } });
    const bound = await createAccount(["read"], id);
    expect((await name(bound.principal)).status).toBe(400);
    expect((await name({ type: "user", userId: crypto.randomUUID() })).status).toBe(404);
    expect(await audited(id)).toEqual([]);
    expect(await accessOf(id)).toHaveLength(1);

    // The entry the new manager already has is raised; there is no second one.
    expect((await name(reader.principal)).status).toBe(200);
    expect(await accessOf(id)).toMatchObject([{ user_id: reader.id, permission: "admin" }]);
    expect((await send(admin, "GET", `/storages/${id}`)).status).toBe(404);
    expect((await activityOf(id)).at(-1)).toMatchObject({
      action: "manager.named",
      actor_id: admin.id,
      before: { permission: "read" },
      after: { name: "Nora Fell", permission: "admin" },
    });
    expect(await audited(id)).toEqual([{ action: "files.storage.manager", actor_user_id: admin.id }]);
  });

  test("hands My files of a deleted account over to one person, and records it", async () => {
    const [admin, former, heir] = [await createPerson("Ada Admin", { admin: true }), await createPerson("Mara Lind"), await createPerson()];
    const { id } = (await send(former, "GET", "/storages/personal")).body;
    const handOver = (userId: string, name = "Files of Mara") => send(admin, "POST", `/admin/storages/${id}/handover`, { userId, name });
    expect(await handOver(heir.id)).toMatchObject({ status: 409, body: { code: "NOT_ABANDONED" } });
    await sql`UPDATE auth.users SET account_expires = now() - interval '1 day' WHERE id = ${former.id}::uuid`;
    expect((await handOver(heir.id)).status).toBe(409);

    await deletePerson(former);
    expect(await overview(admin, id)).toMatchObject({ owner: { id: former.id, name: "Mara Lind", exists: false }, managers: [] });
    expect((await handOver(admin.id)).body.code).toBe("OWN_ACCESS");
    expect((await handOver(heir.id, " ")).status).toBe(400);
    expect((await handOver(heir.id)).status).toBe(200);
    expect(await overview(admin, id)).toMatchObject({ name: "Files of Mara", owner: null, managers: [{ principal: heir.principal }] });
    expect((await send(heir, "GET", `/storages/${id}`)).body).toMatchObject({ personal: false, permission: "admin", deletedAt: null });
    expect((await send(heir, "PATCH", `/storages/${id}`, { name: "Archive" })).status).toBe(200);
    expect((await send(admin, "GET", `/storages/${id}`)).status).toBe(404);
    expect((await handOver(heir.id)).status).toBe(409);
    const [handed, granted] = await activityOf(id);
    expect(handed).toMatchObject({
      action: "storage.handed_over",
      actor_id: admin.id,
      before: { owner: { id: former.id, name: "Mara Lind" } },
    });
    expect(granted).toMatchObject({ action: "access.granted", operation_id: handed!.operation_id, after: { principal: heir.principal } });
    expect(await audited(id)).toEqual([{ action: "files.storage.handover", actor_user_id: admin.id }]);
  });
});
