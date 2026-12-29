import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import { filesLiveChannels } from "../service/live-channels";
import api from ".";
import { createFile, createFolder, useObjectStorage } from "./entries.test-fixture";
import {
  type Caller,
  createAccount,
  createDelegate,
  createGroup,
  createPerson,
  createStorageOf,
  deletePerson,
  entryOf,
  identify,
  type Level,
  send,
} from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("files_permissions");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(60_000);
const suite = suiteFor("s3", "database", "nats", "valkey");

type Target = {
  storage: string;
  entry: string;
  stranger: Caller;
  abandoned: string;
  /** A folder with a file, and an empty one, in the storage. */
  folder: string;
  file: { id: string; version: string };
  empty: string;
};
type Route = {
  /** What the caller needs on the storage; "anyone" needs none, "person" a My files, "administrator" the role. */
  needs: Level | "anyone" | "person" | "administrator";
  path: (target: Target) => string;
  body?: (target: Target) => unknown;
  success?: 201;
  /** The storage is deleted before the request. */
  deleted?: true;
  /** The route is about a file or folder, which has an answer of its own when the caller may not know about it. */
  about?: "entry";
};
const content = () => new TextEncoder().encode("some content");

/** Every route of the API. A route that is added has to say here who may use it. The socket of the live updates is asked by its channels. */
const routes: Record<string, Route> = {
  "GET /storages": { needs: "anyone", path: () => "/storages" },
  "POST /storages": { needs: "anyone", path: () => "/storages", body: () => ({ name: "Another one" }), success: 201 },
  "GET /storages/personal": { needs: "person", path: () => "/storages/personal" },
  "GET /storages/:id": { needs: "read", path: ({ storage }) => `/storages/${storage}` },
  "PATCH /storages/:id": { needs: "admin", path: ({ storage }) => `/storages/${storage}`, body: () => ({ name: "New name" }) },
  "GET /storages/:id/deletion-preview": { needs: "admin", path: ({ storage }) => `/storages/${storage}/deletion-preview` },
  "DELETE /storages/:id": { needs: "admin", path: ({ storage }) => `/storages/${storage}` },
  "POST /storages/:id/restore": { needs: "admin", path: ({ storage }) => `/storages/${storage}/restore`, deleted: true },
  "GET /storages/:id/access": { needs: "admin", path: ({ storage }) => `/storages/${storage}/access` },
  "POST /storages/:id/access": {
    needs: "admin",
    path: ({ storage }) => `/storages/${storage}/access`,
    body: ({ stranger }) => ({ principal: stranger.principal, permission: "read" }),
    success: 201,
  },
  "PATCH /storages/:id/access/:accessId": {
    needs: "admin",
    path: ({ storage, entry }) => `/storages/${storage}/access/${entry}`,
    body: () => ({ permission: "read" }),
  },
  "DELETE /storages/:id/access/:accessId": { needs: "admin", path: ({ storage, entry }) => `/storages/${storage}/access/${entry}` },
  "GET /entries/:id": { needs: "read", about: "entry", path: ({ file }) => `/entries/${file.id}` },
  "GET /entries/:id/children": { needs: "read", about: "entry", path: ({ folder }) => `/entries/${folder}/children` },
  "GET /entries/:id/view": { needs: "read", about: "entry", path: ({ folder }) => `/entries/${folder}/view` },
  "GET /entries/:id/free-name": { needs: "write", about: "entry", path: ({ folder }) => `/entries/${folder}/free-name?name=Plan.docx` },
  "POST /entries/:id/blank-files": {
    needs: "write",
    about: "entry",
    path: ({ folder }) => `/entries/${folder}/blank-files`,
    body: () => ({ name: "Notes.md", type: "note" }),
    success: 201,
  },
  "POST /entries/:id/folders": {
    needs: "write",
    about: "entry",
    path: ({ folder }) => `/entries/${folder}/folders`,
    body: () => ({ name: "Drafts" }),
    success: 201,
  },
  "POST /entries/:id/files": {
    needs: "write",
    about: "entry",
    path: ({ folder }) => `/entries/${folder}/files?name=new.txt`,
    body: content,
    success: 201,
  },
  "GET /entries/:id/content": { needs: "read", about: "entry", path: ({ file }) => `/entries/${file.id}/content` },
  "PUT /entries/:id/content": {
    needs: "write",
    about: "entry",
    path: ({ file }) => `/entries/${file.id}/content?version=${file.version}`,
    body: content,
  },
  "PATCH /entries/:id": {
    needs: "write",
    about: "entry",
    path: ({ file }) => `/entries/${file.id}`,
    body: ({ empty }) => ({ folderId: empty, name: "moved.txt" }),
  },
  "POST /entries/:id/copy": {
    needs: "write",
    about: "entry",
    path: ({ folder }) => `/entries/${folder}/copy`,
    body: ({ empty }) => ({ folderId: empty }),
    success: 201,
  },
  "GET /entries/:id/move-preview": {
    needs: "write",
    about: "entry",
    path: ({ file, empty }) => `/entries/${file.id}/move-preview?folderId=${empty}`,
  },
  "GET /admin/storages": { needs: "administrator", path: () => "/admin/storages" },
  "GET /admin/storages/:id/usage": { needs: "administrator", path: ({ storage }) => `/admin/storages/${storage}/usage` },
  "POST /admin/storages/:id/manager": {
    needs: "administrator",
    path: ({ abandoned }) => `/admin/storages/${abandoned}/manager`,
    body: ({ stranger }) => ({ principal: stranger.principal }),
  },
  "POST /admin/storages/:id/handover": {
    needs: "administrator",
    path: ({ abandoned }) => `/admin/storages/${abandoned}/handover`,
    body: ({ stranger }) => ({ userId: stranger.id, name: "Handed over" }),
  },
};

const levels = ["none", "read", "write", "admin"] as const;
const rank = (level: string) => levels.indexOf(level as Level);
const NO_STORAGE = {
  status: 404,
  body: { message: "This storage does not exist, or you have no access to it.", code: "STORAGE_NOT_FOUND" },
};
const NO_ENTRY = {
  status: 404,
  body: { message: "This file or folder does not exist, or you have no access to it.", code: "NOT_FOUND" },
};
/** A folder with a file in it, and an empty folder. */
const fill = async (owner: Caller, storage: string) => {
  const folder = await createFolder(owner, storage, "Reports");
  const file = await createFile(owner, folder.id, "report.txt", "a report");
  return { folder: folder.id, file: { id: file.id, version: file.version!.id }, empty: (await createFolder(owner, storage, "Empty")).id };
};

/** Each kind of caller, with the account or group whose entry gives it its permission. */
const kinds = {
  person: async () => {
    const caller = await createPerson();
    return { caller, principal: caller.principal };
  },
  "group member": async () => {
    const caller = await createPerson();
    return { caller, principal: (await createGroup([caller])).principal };
  },
  "member of a nested group": async () => {
    const caller = await createPerson();
    const outer = await createGroup([]);
    await createGroup([caller], (await createGroup([], outer.id)).id);
    return { caller, principal: outer.principal };
  },
  "service account": async () => {
    const caller = await createAccount();
    return { caller, principal: caller.principal };
  },
  "key of a person": async () => {
    const person = await createPerson();
    return { caller: await createDelegate(person), principal: person.principal };
  },
  administrator: async () => {
    const caller = await createPerson("Ada Admin", { admin: true });
    return { caller, principal: caller.principal };
  },
};

suite("Who may do what with a storage", () => {
  useObjectStorage();
  test("the table names every route of the API", () => {
    const served = api.routes
      .filter(({ method, path }) => method !== "ALL" && path !== "/live")
      .map(({ method, path }) => `${method} ${path}`);
    expect([...new Set(served)].sort()).toEqual(Object.keys(routes).sort());
  });

  for (const [kind, create] of Object.entries(kinds)) {
    // An administrator is tried without a permission: the role alone opens no storage.
    for (const level of kind === "administrator" ? (["none"] as const) : levels) {
      test(`${kind} with ${level}`, async () => {
        const [owner, bystander, stranger, former, { caller, principal }] = await Promise.all([
          createPerson(),
          createPerson(),
          createPerson(),
          createPerson(),
          create(),
        ]);
        // What the account of a deleted person leaves: My files, and a storage without a manager.
        const left = (await send(former, "GET", "/storages/personal")).body.id;
        const unmanaged = (await createStorageOf(former)).id;
        await deletePerson(former);
        for (const [name, route] of Object.entries(routes)) {
          const { id: storage } = await createStorageOf(owner, [
            { principal: bystander.principal, permission: "write" },
            ...(level === "none" ? [] : [{ principal, permission: level }]),
          ]);
          const filled = await fill(owner, storage);
          if (route.deleted) expect((await send(owner, "DELETE", `/storages/${storage}`)).status).toBe(200);
          const abandoned = name.endsWith("/handover") ? left : unmanaged;
          const target = { storage, abandoned, entry: await entryOf(storage, bystander), stranger, ...filled };
          const answer = await send(caller, name.split(" ")[0]!, route.path(target), route.body?.(target));

          const success = route.success ?? 200;
          const expected =
            route.needs === "anyone"
              ? success
              : route.needs === "person"
                ? kind === "service account"
                  ? 404
                  : 200
                : route.needs === "administrator"
                  ? kind === "administrator"
                    ? 200
                    : 403
                  : rank(level) >= rank(route.needs)
                    ? success
                    : // Below Manage, a deleted storage does not exist either.
                      level === "none" || route.deleted
                      ? 404
                      : 403;
          expect({ route: name, status: answer.status }).toEqual({ route: name, status: expected });
          if (expected === 404) expect(answer).toEqual(route.about === "entry" ? NO_ENTRY : NO_STORAGE);
        }

        // Whoever may read a storage hears of its changes, and nobody else. Without access it is silent, and in Trash too.
        const { id: storage } = await createStorageOf(owner, level === "none" ? [] : [{ principal, permission: level }]);
        const hears = async (who: Caller) => {
          const viewer = { ...(await identify(who)).authority, id: who.id };
          return {
            one: (await filesLiveChannels.storage.authorize(storage, [viewer])).has(viewer.id),
            all: (await filesLiveChannels.all.keys({}, viewer)).includes(storage),
          };
        };
        expect(await hears(caller)).toEqual({ one: level !== "none", all: level !== "none" });
        const others = await sql<{ id: string }[]>`
          SELECT access_id AS id FROM files.storage_access
          WHERE storage_id = ${storage}::uuid AND access_id <> ${await entryOf(storage, owner)}::uuid`;
        for (const { id } of others) expect((await send(owner, "DELETE", `/storages/${storage}/access/${id}`)).status).toBe(200);
        expect(await hears(caller)).toEqual({ one: false, all: false });
        expect(await hears(owner)).toEqual({ one: true, all: true });
        expect((await send(owner, "DELETE", `/storages/${storage}`)).status).toBe(200);
        expect(await hears(owner)).toEqual({ one: false, all: false });
      });
    }
  }

  test("someone without access to the application gets nothing from any route", async () => {
    const [owner, admitted] = await Promise.all([createPerson(), createPerson("Ada Admin", { admin: true })]);
    const { id: storage } = await createStorageOf(owner);
    const entry = await entryOf(storage, owner);
    const filled = await fill(owner, storage);
    const [grant] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${admitted.id}::uuid, 'read') RETURNING id`;
    await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES ('files', now())`;
    await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES ('files', ${grant!.id}::uuid)`;
    try {
      // The list an administrator made decides now, also about the manager of a storage.
      for (const [name, route] of Object.entries(routes)) {
        const target = { storage, abandoned: storage, entry, stranger: admitted, ...filled };
        const answer = await send(owner, name.split(" ")[0]!, route.path(target), route.body?.(target));
        expect({ route: name, ...answer }).toMatchObject({ route: name, status: 403, body: { code: "app_access_denied" } });
      }
      expect((await send(admitted, "GET", "/storages")).status).toBe(200);
    } finally {
      await sql`DELETE FROM auth.app_access WHERE app_id = 'files'`;
      await sql`DELETE FROM auth.app_access_state WHERE app_id = 'files'`;
    }
  });

  test("a key keeps its own limit, and a key bound to one resource is refused", async () => {
    const person = await createPerson();
    const { id } = await createStorageOf(person);
    const reader = await createDelegate(person, ["read"]);
    expect((await send(reader, "GET", `/storages/${id}`)).body).toMatchObject({ id, permission: "read" });
    expect((await send(reader, "GET", "/storages")).body.items.map((item: { permission: string }) => item.permission)).toEqual([
      "read",
      "read",
    ]);
    for (const [method, path, body] of [
      ["POST", "/storages", { name: "No" }],
      ["PATCH", `/storages/${id}`, { name: "No" }],
      ["DELETE", `/storages/${id}`, undefined],
      ["GET", `/storages/${id}/access`, undefined],
    ] as const)
      expect((await send(reader, method, path, body)).status).toBe(403);

    // An administrator's key without the scope administers nothing.
    const admin = await createPerson("Ada Admin", { admin: true });
    const writer = await createDelegate(admin, ["read", "write"]);
    const former = await createPerson();
    const { id: abandoned } = await createStorageOf(former);
    await deletePerson(former);
    const manager = { principal: person.principal };
    expect((await send(writer, "POST", `/admin/storages/${abandoned}/manager`, manager)).status).toBe(403);
    expect((await send(await createDelegate(admin), "POST", `/admin/storages/${abandoned}/manager`, manager)).status).toBe(200);

    const bound = await createAccount(["read"], id);
    expect((await send(bound, "GET", "/storages")).status).toBe(403);
    expect((await send(bound, "GET", `/storages/${id}`)).status).toBe(403);
  });

  test("a file or folder the caller cannot read answers like one that does not exist, on every route and in every place", async () => {
    const [owner, stranger, manager] = await Promise.all([createPerson(), createPerson(), createPerson()]);
    const { id: storage } = await createStorageOf(owner);
    const { id: gone } = await createStorageOf(manager);
    const { id: own } = await createStorageOf(stranger);
    const [hidden, deleted, mine] = await Promise.all([fill(owner, storage), fill(manager, gone), fill(stranger, own)]);
    expect((await send(manager, "DELETE", `/storages/${gone}`)).status).toBe(200);
    const nothing = {
      folder: crypto.randomUUID(),
      file: { id: crypto.randomUUID(), version: crypto.randomUUID() },
      empty: crypto.randomUUID(),
    };

    for (const [name, route] of Object.entries(routes)) {
      if (route.about !== "entry") continue;
      for (const [caller, unknown] of [
        [stranger, hidden],
        // Not even the person who manages the deleted storage finds something in it.
        [manager, deleted],
        [stranger, nothing],
      ] as const) {
        const target = { storage, entry: "", stranger, abandoned: "", ...unknown };
        expect({ name, ...(await send(caller, name.split(" ")[0]!, route.path(target), route.body?.(target))) }).toEqual({
          name,
          ...NO_ENTRY,
        });
      }
    }
    // The second place of a request: the target of a move, a copy, and a preview.
    for (const folderId of [hidden.empty, deleted.empty, crypto.randomUUID(), hidden.file.id]) {
      expect(await send(stranger, "PATCH", `/entries/${mine.file.id}`, { folderId })).toEqual(NO_ENTRY);
      expect(await send(stranger, "POST", `/entries/${mine.file.id}/copy`, { folderId })).toEqual(NO_ENTRY);
      expect(await send(stranger, "GET", `/entries/${mine.file.id}/move-preview?folderId=${folderId}`)).toEqual(NO_ENTRY);
    }
  });

  test("taking something out of a storage needs Write there, and copying out of it needs Read", async () => {
    const [owner, reader] = await Promise.all([createPerson(), createPerson()]);
    const { id: storage } = await createStorageOf(owner, [{ principal: reader.principal, permission: "read" }]);
    const { id: own } = await createStorageOf(reader);
    const { file } = await fill(owner, storage);
    expect((await send(reader, "PATCH", `/entries/${file.id}`, { folderId: own })).status).toBe(403);
    expect((await send(reader, "GET", `/entries/${file.id}/move-preview?folderId=${own}`)).status).toBe(403);
    expect((await send(reader, "POST", `/entries/${file.id}/copy`, { folderId: own })).status).toBe(201);
    // Nothing gets into a storage that the account may only read.
    const mine = await createFile(reader, own, "mine.txt", "mine");
    expect((await send(reader, "PATCH", `/entries/${mine.id}`, { folderId: storage })).status).toBe(403);
    expect((await send(reader, "POST", `/entries/${mine.id}/copy`, { folderId: storage })).status).toBe(403);
    expect((await send(reader, "GET", `/entries/${mine.id}/move-preview?folderId=${storage}`)).status).toBe(403);
  });
});
