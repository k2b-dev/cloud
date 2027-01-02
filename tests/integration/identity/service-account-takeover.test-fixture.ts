/**
 * Two small applications that nothing in Cloud names, as they are after their update. The library keeps grants in a table
 * of its own, for the meters belonging to the object is the whole right. Both give their objects another type and another
 * id in public than the one with which they created accounts before.
 *
 * As a program it takes over the accounts of the library, and stops before the nth call of this function of the application:
 *   bun service-account-takeover.test-fixture.ts <objects|write> <n>
 *   bun service-account-takeover.test-fixture.ts <objects|write> <n> start [<ms>]   as a whole start of the application, and
 *     then with accounts that end after this time instead of ten minutes
 */
import { ok } from "@k2b/stdlib";
import type { TransactionSQL } from "bun";
import { CAPABILITY_PROTOCOL_VERSION, type CapabilityDefinitions } from "../../../packages/cloud/src/contracts/capabilities";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import { createAccess, deleteAccess, getEffectivePermission, updateAccess } from "../../../packages/cloud/src/server";
import { startEndingServiceAccounts } from "../../../packages/cloud/src/services/service-account-end";
import { type ServiceAccountsBefore, takeOverServiceAccounts } from "../../../packages/cloud/src/services/service-account-takeover";

export const LIBRARY = "library";
export const METERS = "meters";

/** Runs before each call of a function of the application. A test fails or waits there. */
export const hooks: { before?: (what: "objects" | "write", id: string) => unknown } = {};

export const shelfAccess = async (tx: TransactionSQL | typeof sql, id: string) =>
  (await tx<{ access_id: string }[]>`SELECT access_id FROM library_access WHERE shelf_id = ${id}`).map((row) => row.access_id);

export const library = {
  protocolVersion: CAPABILITY_PROTOCOL_VERSION,
  types: {
    shelf: {
      title: "Shelf",
      description: "A shelf of the library",
      serviceAccounts: {
        levels: ["read", "write", "admin"],
        authorize: async (tx, { id }, { authority }) => {
          const [shelf] = await tx<{ id: string }[]>`SELECT id FROM library_shelves WHERE id = ${id} FOR UPDATE`;
          if (!shelf) return ok(null);
          return ok({
            id: shelf.id,
            level: await getEffectivePermission({ accessIds: await shelfAccess(tx, id), subject: authority.accessSubject }, tx),
          });
        },
        grants: {
          read: (tx, { id }, accountIds) =>
            tx<{ serviceAccountId: string; level: "read" | "write" | "admin" }[]>`
              SELECT a.service_account_id AS "serviceAccountId", a.permission AS level FROM library_access s
              JOIN auth.access a ON a.id = s.access_id
              WHERE s.shelf_id = ${id} AND a.service_account_id IN ${tx(accountIds)} AND a.permission <> 'none'`,
          write: async (tx, { id, ref }, { serviceAccountId, level }) => {
            await hooks.before?.("write", id);
            const [known] = await tx<{ id: string }[]>`SELECT a.id FROM library_access s JOIN auth.access a ON a.id = s.access_id
              WHERE s.shelf_id = ${id} AND a.service_account_id = ${serviceAccountId}::uuid`;
            if (known) return updateAccess({ id: known.id, permission: level, object: ref }, tx);
            const created = await createAccess(
              { principal: { type: "service_account", serviceAccountId }, permission: level, object: ref },
              tx,
            );
            if (created.ok) await tx`INSERT INTO library_access (shelf_id, access_id) VALUES (${id}, ${created.data.id}::uuid)`;
            return created;
          },
          remove: async (tx, { id }, serviceAccountId) => {
            const [known] = await tx<{ id: string }[]>`SELECT a.id FROM library_access s JOIN auth.access a ON a.id = s.access_id
              WHERE s.shelf_id = ${id} AND a.service_account_id = ${serviceAccountId}::uuid`;
            return known ? deleteAccess({ id: known.id }, tx) : ok();
          },
        },
      },
    },
  },
} satisfies CapabilityDefinitions;

export const meters = {
  protocolVersion: CAPABILITY_PROTOCOL_VERSION,
  types: {
    sensor: {
      title: "Sensor",
      description: "A sensor that sends values",
      serviceAccounts: {
        levels: ["write"],
        authorize: async (tx, { id }) => {
          const [sensor] = await tx<{ id: string }[]>`SELECT id FROM meters_sensors WHERE id = ${id} FOR UPDATE`;
          return ok(sensor ? { id: sensor.id, level: "admin" } : null);
        },
      },
    },
  },
} satisfies CapabilityDefinitions;

/** The table still knows the old id, as after a migration of the application. */
const idsIn = (table: "library_shelves" | "meters_sensors") => async (tx: TransactionSQL, ids: readonly string[]) => {
  await hooks.before?.("objects", ids[0]!);
  const rows = await tx<
    { id: string; old_id: string }[]
  >`SELECT id, old_id FROM ${tx(table)} WHERE old_id IN ${tx(ids)} ORDER BY id FOR SHARE`;
  const today = new Map(rows.map((row) => [row.old_id, row.id]));
  return ids.map((before) => ({ before, id: today.get(before) ?? null }));
};
/** The library also accepted scopes with its own name in front, so it names them. */
export const shelvesBefore: ServiceAccountsBefore = {
  type: "bookcase",
  objects: idsIn("library_shelves"),
  scopes: { "library:read": "read", "library:write": "write", "library:admin": "admin", "library:*": "admin" },
};
export const sensorsBefore: ServiceAccountsBefore = {
  type: "meters_probe",
  objects: idsIn("meters_sensors"),
  scopes: { "meters:send": "write", write: "write", admin: "write" },
};

/** Without the time limit of a hanging application, for a test that works beside an open package. */
export const withoutIdleLimit = (before: ServiceAccountsBefore): ServiceAccountsBefore => ({
  ...before,
  objects: async (tx, ids) => {
    await tx`SET LOCAL idle_in_transaction_session_timeout = 0`;
    return before.objects(tx, ids);
  },
});

export const createTables = async () => {
  await sql`CREATE TABLE library_shelves (id text PRIMARY KEY, old_id text NOT NULL UNIQUE)`;
  await sql`CREATE TABLE library_access (shelf_id text NOT NULL REFERENCES library_shelves(id) ON DELETE CASCADE,
    access_id uuid NOT NULL REFERENCES auth.access(id) ON DELETE CASCADE)`;
  await sql`CREATE TABLE meters_sensors (id text PRIMARY KEY, old_id text NOT NULL UNIQUE)`;
};

/** The library in a process of its own, with these arguments, until it says all of `said`. */
export const libraryProcess = async (env: Record<string, string | undefined>, args: string[], said: string[]) => {
  const child = Bun.spawn({
    cmd: [process.execPath, "--no-env-file", import.meta.path, ...args],
    env: { ...process.env, BUN_OPTIONS: "", ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "inherit",
  });
  const stop = async () => {
    child.kill("SIGKILL");
    await child.exited;
  };
  const kill = async () => {
    await stop();
    // PostgreSQL ends the transaction when it notices.
    for (let open = 1; open; await Bun.sleep(20)) {
      const [row] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'`;
      open = row!.n;
    }
  };
  let output = "";
  const reader = child.stdout.getReader();
  const decoder = new TextDecoder();
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    output += decoder.decode(part.value, { stream: true });
    if (!said.every((text) => output.includes(text))) continue;
    // Nobody reads what it says from here on, but its pipe must not fill up.
    void (async () => {
      while (!(await reader.read()).done);
    })().catch(() => {});
    return { kill, stop, output };
  }
  await kill();
  throw new Error(`The library did not say ${said.join(" and ")}: ${output}`);
};

if (import.meta.main) {
  const [what, nth, start, endAfterMs] = process.argv.slice(2);
  const { initializePlatform } = await import("../../../packages/cloud/src/start");
  await initializePlatform({ appId: LIBRARY, source: "env" });
  // The test reads only what comes out here.
  console.warn = console.log;
  let calls = 0;
  hooks.before = async (called) => {
    if (called !== what || ++calls !== Number(nth)) return;
    console.log("stopped here");
    await new Promise<void>(() => {});
  };
  // Nothing may depend on PostgreSQL ending it.
  const takeOver = () => takeOverServiceAccounts(library, "shelf", withoutIdleLimit(shelvesBefore));
  if (!start) {
    await takeOver();
    process.exit(0);
  }
  const { defineApp } = await import("../../../packages/cloud/src/_internal/define-app");
  const app = defineApp({
    id: LIBRARY,
    name: "Library",
    icon: "ti ti-books",
    description: "Lends books",
    baseUrl: "http://library.test:3000",
    routes: [`/api/${LIBRARY}`],
  });
  await app.start({ fetch: () => new Response("library"), lifecycle: { setup: takeOver } });
  console.log("ready");
  if (endAfterMs) startEndingServiceAccounts(Number(endAfterMs));
}
