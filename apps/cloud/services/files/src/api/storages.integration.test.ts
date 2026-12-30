import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { storagesService } from "../service";
import { pageStatement } from "../service/storages";
import {
  accessOf,
  activityOf,
  type Caller,
  createAccount,
  createDelegate,
  createGroup,
  createPerson,
  createStorageOf,
  deadEntries,
  deletePerson,
  entryOf,
  expirePerson,
  identify,
  inUpperCase,
  kinds,
  leftovers,
  lockPerson,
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

  test("a change answers what it replaced, and one that names what it replaces leaves a newer name or icon alone", async () => {
    const [first, second] = [await createPerson(), await createPerson()];
    const { id } = await createStorageOf(first, [{ principal: second.principal, permission: "admin" }], "Garden");
    const change = async (by: typeof first, body: object) => {
      const { status, body: answer } = await send(by, "PATCH", `/storages/${id}`, body);
      return { status, before: answer.before };
    };
    const looks = async () => {
      const { name, icon } = (await send(first, "GET", `/storages/${id}`)).body;
      return { name, icon };
    };
    const old = await looks();
    expect(old.name).toBe("Garden");
    expect(await change(second, { name: "School garden" })).toEqual({ status: 200, before: old });
    const mine = { name: "Our garden", icon: "plant-2" };
    expect(await change(first, mine)).toEqual({ status: 200, before: { ...old, name: "School garden" } });
    expect(await change(first, mine)).toEqual({ status: 200, before: mine });

    // Taking it back while another manager has changed the icon again.
    await change(second, { icon: "hammer" });
    const back = { ...old, name: "School garden", replaces: mine };
    expect(await change(first, back)).toEqual({ status: 200, before: { ...mine, icon: "hammer" } });
    expect(await looks()).toEqual({ name: "School garden", icon: "hammer" });
    const recorded = (await activityOf(id)).length;
    expect(await change(first, back)).toEqual({ status: 200, before: { name: "School garden", icon: "hammer" } });
    expect((await activityOf(id)).length).toBe(recorded);
    expect((await change(first, { replaces: mine })).status).toBe(400);

    // Two at the same moment: each hears what it really replaced.
    const both = await Promise.all([change(first, { name: "A" }), change(second, { name: "B" })]);
    const names = both.map(({ before }) => before.name).sort();
    expect(names).toEqual([(await looks()).name === "A" ? "B" : "A", "School garden"]);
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
          expect(seen[0]!.answer).toEqual({
            status: 404,
            body: { message: "This storage does not exist, or you have no access to it.", code: "STORAGE_NOT_FOUND" },
          });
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

  for (const [kind, create] of Object.entries(deadEntries)) {
    test(`${kind} does not count as the last manager`, async () => {
      const [owner, second] = [await createPerson(), await createPerson()];
      const dead = await create();
      const { id } = await createStorageOf(owner, [{ principal: dead.principal, permission: "admin" }]);
      await dead.end();
      const own = await entryOf(id, owner);
      const attempts = [["DELETE"], ["PATCH", { permission: "write" }]] as const;
      for (const [method, body] of attempts)
        expect(await send(owner, method, `/storages/${id}/access/${own}`, body)).toMatchObject({
          status: 409,
          body: { code: "LAST_MANAGER" },
        });
      // Beside a manager who can act, everyone may go, also the entry that nobody can use.
      await send(owner, "POST", `/storages/${id}/access`, { principal: second.principal, permission: "admin" });
      expect((await send(owner, "DELETE", `/storages/${id}/access/${own}`)).status).toBe(200);
      const [unused] = (await accessOf(id)).filter((entry) => entry.user_id !== second.id);
      expect((await send(second, "DELETE", `/storages/${id}/access/${unused!.id}`)).status).toBe(200);
    });
  }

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
      expect(answer).toEqual({ status: 404, body: { message: expect.stringContaining("removed already"), code: "ENTRY_GONE" } });
    }
    expect((await send(other, "GET", `/storages/${id}`)).status).toBe(200);
  });

  for (const [kind, create] of Object.entries(kinds))
    test(`an ID in upper case is the same ${kind}, so removing the one entry ends the access`, async () => {
      const [owner, { principal, actor }] = [await createPerson(), await create()];
      const { id, entries } = await createStorageOf(owner, [{ principal, permission: "read" }]);
      for (const written of [principal, inUpperCase(principal)])
        expect((await send(owner, "POST", `/storages/${id}/access`, { principal: written, permission: "write" })).status).toBe(409);
      expect(await accessOf(id)).toHaveLength(2);
      const path = `/storages/${id.toUpperCase()}`;
      expect((await send(actor, "GET", path)).body).toMatchObject({ id, permission: "read" });
      expect((await send(owner, "DELETE", `${path}/access/${entries[0]!.toUpperCase()}`)).status).toBe(200);
      expect((await send(actor, "GET", path)).status).toBe(404);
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

  test("reads only what leads to the caller, however many entries other applications have", async () => {
    const [owner, person, account] = [await createPerson(), await createPerson(), await createAccount()];
    const outer = await createGroup([]);
    await createGroup([person], outer.id);
    await createStorageOf(owner, [
      { principal: person.principal, permission: "read" },
      { principal: outer.principal, permission: "read" },
      { principal: account.principal, permission: "read" },
    ]);
    const elsewhere = Array.from({ length: 200 }, () => crypto.randomUUID());
    // Only the number of rows matters here. Their triggers and references would take most of the test's time.
    const fill = (run: (tx: typeof sql) => Promise<unknown>) =>
      sql.begin(async (tx) => {
        await tx`SET LOCAL session_replication_role = replica`;
        await run(tx);
      });
    const owners = sql`unnest(${sql.array(elsewhere, "uuid")}) AS owner(id)`;
    try {
      await fill(async (tx) => {
        await tx`INSERT INTO auth.access (user_id, permission) SELECT id, 'read' FROM ${owners} CROSS JOIN generate_series(1, 100)`;
        await tx`INSERT INTO auth.access (group_id, permission) SELECT id, 'read' FROM ${owners} CROSS JOIN generate_series(1, 100)`;
      });
      await sql`ANALYZE auth.access, auth.groups, files.storages, files.storage_access`;

      type Node = { "Node Type": string; "Relation Name"?: string; Plans?: Node[] };
      const nodes = (node: Node): Node[] => [node, ...(node.Plans ?? []).flatMap(nodes)];
      for (const caller of [person, account])
        for (const state of ["active", "deleted"] as const) {
          const statement = pageStatement(await identify(caller), { state, limit: 50 });
          const [explained] = await sql<{ "QUERY PLAN": [{ Plan: Node }] }[]>`EXPLAIN (FORMAT JSON) ${statement}`;
          const whole = nodes(explained!["QUERY PLAN"][0].Plan).filter(
            (node) => node["Node Type"] === "Seq Scan" && node["Relation Name"] === "access",
          );
          expect({ caller: caller.name, state, whole }).toEqual({ caller: caller.name, state, whole: [] });
        }
      expect((await send(account, "GET", "/storages")).body.items).toHaveLength(1);
      expect((await send(person, "GET", "/storages")).body.items).toHaveLength(2);
    } finally {
      await fill((tx) => tx`DELETE FROM auth.access WHERE user_id IN (SELECT id FROM ${owners}) OR group_id IN (SELECT id FROM ${owners})`);
    }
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
      managers: [
        { principal: owner.principal, name: "Mara Lind", canAct: true },
        { principal: team.principal, canAct: false },
      ],
    });
    const personal = (await send(owner, "GET", "/storages/personal")).body.id;
    expect(await overview(admin, personal)).toMatchObject({ name: null, owner: { id: owner.id, name: "Mara Lind", exists: true } });
    for (const storage of [id, personal]) expect((await send(admin, "GET", `/storages/${storage}`)).status).toBe(404);
    expect(await activityOf(id)).toEqual(before);
    expect(await audited(id)).toEqual([]);
  });

  test("the services refuse on their own, whatever route leads to them", async () => {
    const [admin, person, account] = [await createPerson("Ada Admin", { admin: true }), await createPerson(), await createAccount()];
    const page = { limit: 5 };
    expect((await storagesService.administration.list(await identify(admin), page)).ok).toBe(true);
    for (const caller of [person, account, await createDelegate(person)])
      expect(await storagesService.administration.list(await identify(caller), page)).toMatchObject({ ok: false, error: { status: 403 } });
    const bound = await identify(await createAccount(["read"], crypto.randomUUID()));
    expect(await storagesService.list(bound, { state: "active", ...page })).toMatchObject({ ok: false, error: { status: 403 } });
  });

  for (const [kind, create] of Object.entries(deadEntries)) {
    test(`names a manager beside ${kind}, whose entry stays`, async () => {
      const [admin, former, heir] = [
        await createPerson("Ada Admin", { admin: true }),
        await createPerson(),
        await createPerson("Nora Fell"),
      ];
      const dead = await create();
      const { id } = await createStorageOf(former, [{ principal: dead.principal, permission: "admin" }]);
      const name = (principal: unknown) => send(admin, "POST", `/admin/storages/${id}/manager`, { principal });
      await dead.end();
      // A manager who can act is still there.
      expect((await name(heir.principal)).status).toBe(409);
      await deletePerson(former);

      expect((await overview(admin, id)).managers).toMatchObject([{ principal: dead.principal, canAct: false }]);
      expect((await name(dead.principal)).status).toBe(400);
      const own = await createGroup([admin]);
      for (const principal of [admin.principal, own.principal]) expect((await name(principal)).body.code).toBe("OWN_ACCESS");
      expect((await name(heir.principal)).status).toBe(200);
      expect((await name((await createPerson()).principal)).status).toBe(409);
      expect((await overview(admin, id)).managers).toMatchObject([
        { principal: dead.principal, canAct: false },
        { principal: heir.principal, canAct: true },
      ]);
      expect((await send(heir, "PATCH", `/storages/${id}`, { name: "Rescued" })).status).toBe(200);
      expect((await send(admin, "GET", `/storages/${id}`)).status).toBe(404);
      const named = (await activityOf(id)).filter((entry) => entry.action === "manager.named");
      expect(named).toMatchObject([{ actor_id: admin.id, after: { name: "Nora Fell", couldNotAct: [{ principal: dead.principal }] } }]);
      const [event] = await sql<{ metadata: unknown }[]>`SELECT metadata FROM audit.events WHERE target_id = ${id}`;
      expect(event!.metadata).toMatchObject({ manager: { name: "Nora Fell" }, couldNotAct: [{ principal: dead.principal }] });
    });
  }

  test("a manager who can act again manages beside the one who was named", async () => {
    const [admin, locked, heir] = [await createPerson("Ada Admin", { admin: true }), await createPerson(), await createPerson()];
    const { id } = await createStorageOf(locked);
    await lockPerson(locked);
    expect((await send(admin, "POST", `/admin/storages/${id}/manager`, { principal: heir.principal })).status).toBe(200);
    await sql`UPDATE auth.users SET status = 'active' WHERE id = ${locked.id}::uuid`;
    for (const manager of [locked, heir]) expect((await send(manager, "GET", `/storages/${id}`)).body.permission).toBe("admin");
  });

  for (const [state, end] of [
    ["locked", lockPerson],
    ["expired", expirePerson],
  ] as const) {
    test(`My files of a ${state} account gets no manager and is not handed over`, async () => {
      const [admin, person, other] = [await createPerson("Ada Admin", { admin: true }), await createPerson(), await createPerson()];
      const { id } = (await send(person, "GET", "/storages/personal")).body;
      await end(person);
      expect(await overview(admin, id)).toMatchObject({ owner: { exists: true }, managers: [{ canAct: false }] });
      expect(await send(admin, "POST", `/admin/storages/${id}/manager`, { principal: other.principal })).toMatchObject({
        status: 409,
        body: { code: "PERSONAL_STORAGE" },
      });
      expect(await send(admin, "POST", `/admin/storages/${id}/handover`, { userId: other.id, name: "Taken" })).toMatchObject({
        status: 409,
        body: { code: "NOT_ABANDONED" },
      });
      expect(await accessOf(id)).toMatchObject([{ user_id: person.id, permission: "admin" }]);
      expect(await activityOf(id)).toEqual([]);
      expect(await audited(id)).toEqual([]);
    });
  }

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

  for (const [kind, create] of Object.entries(kinds))
    test(`names a ${kind} whose ID is in upper case`, async () => {
      const [admin, former] = [await createPerson("Ada Admin", { admin: true }), await createPerson()];
      const { principal, actor } = await create();
      const { id } = await createStorageOf(former, [{ principal, permission: "read" }]);
      await deletePerson(former);
      expect((await send(admin, "POST", `/admin/storages/${id}/manager`, { principal: inUpperCase(principal) })).status).toBe(200);
      expect((await overview(admin, id)).managers).toMatchObject([{ principal, canAct: true }]);
      expect(await accessOf(id)).toHaveLength(1);
      expect((await send(actor, "GET", `/storages/${id}`)).body).toMatchObject({ permission: "admin" });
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
    const locked = await createPerson();
    await lockPerson(locked);
    expect((await handOver(locked.id)).status).toBe(400);
    expect((await handOver(heir.id.toUpperCase())).status).toBe(200);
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
