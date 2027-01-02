import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import api from ".";
import {
  type Caller,
  createAccount,
  createDelegate,
  createGroup,
  createOwnAccount,
  createPerson,
  createStorageOf,
  deletePerson,
  entryOf,
  type Level,
  send,
} from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("files_permissions");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");

setDefaultTimeout(60_000);
const suite = suiteFor("database", "nats", "valkey");

type Target = { storage: string; entry: string; stranger: Caller; abandoned: string };
type Route = {
  /** What the caller needs on the storage; "anyone" needs none, "person" a My files, "administrator" the role. */
  needs: Level | "anyone" | "person" | "administrator";
  path: (target: Target) => string;
  body?: (target: Target) => unknown;
  success?: 201;
  /** The storage is deleted before the request. */
  deleted?: true;
};

/** Every route of the API. A route that is added has to say here who may use it. */
const routes: Record<string, Route> = {
  "GET /storages": { needs: "anyone", path: () => "/storages" },
  "POST /storages": { needs: "anyone", path: () => "/storages", body: () => ({ name: "Another one" }), success: 201 },
  "GET /storages/personal": { needs: "person", path: () => "/storages/personal" },
  "GET /storages/:id": { needs: "read", path: ({ storage }) => `/storages/${storage}` },
  "PATCH /storages/:id": { needs: "admin", path: ({ storage }) => `/storages/${storage}`, body: () => ({ name: "New name" }) },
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
  "GET /admin/storages": { needs: "administrator", path: () => "/admin/storages" },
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
const NO_STORAGE = { status: 404, body: { message: "Storage not found", code: "NOT_FOUND" } };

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
  test("the table names every route of the API", () => {
    const served = api.routes.filter(({ method }) => method !== "ALL").map(({ method, path }) => `${method} ${path}`);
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
          if (route.deleted) expect((await send(owner, "DELETE", `/storages/${storage}`)).status).toBe(200);
          const abandoned = name.endsWith("/handover") ? left : unmanaged;
          const target = { storage, abandoned, entry: await entryOf(storage, bystander), stranger };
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
          if (expected === 404) expect(answer).toEqual(NO_STORAGE);
        }
      });
    }
  }

  test("someone without access to the application gets nothing from any route", async () => {
    const [owner, admitted] = await Promise.all([createPerson(), createPerson("Ada Admin", { admin: true })]);
    const { id: storage } = await createStorageOf(owner);
    const entry = await entryOf(storage, owner);
    const [grant] = await sql<{ id: string }[]>`
      INSERT INTO auth.access (user_id, permission) VALUES (${admitted.id}::uuid, 'read') RETURNING id`;
    await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES ('files', now())`;
    await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES ('files', ${grant!.id}::uuid)`;
    try {
      // The list an administrator made decides now, also about the manager of a storage.
      for (const [name, route] of Object.entries(routes)) {
        const target = { storage, abandoned: storage, entry, stranger: admitted };
        const answer = await send(owner, name.split(" ")[0]!, route.path(target), route.body?.(target));
        expect({ route: name, ...answer }).toMatchObject({ route: name, status: 403, body: { code: "app_access_denied" } });
      }
      expect((await send(admitted, "GET", "/storages")).status).toBe(200);
    } finally {
      await sql`DELETE FROM auth.app_access WHERE app_id = 'files'`;
      await sql`DELETE FROM auth.app_access_state WHERE app_id = 'files'`;
    }
  });

  test("a key keeps its own limit, and the key of one resource or of a person's own account is refused", async () => {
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

    for (const caller of [await createAccount(["read"], id), await createOwnAccount(person)]) {
      for (const path of ["/storages", "/storages/personal", `/storages/${id}`]) expect((await send(caller, "GET", path)).status).toBe(403);
      expect((await send(caller, "POST", "/storages", { name: "No" })).status).toBe(403);
    }
  });
});
