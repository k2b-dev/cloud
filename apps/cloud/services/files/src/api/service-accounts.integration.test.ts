import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { sql } from "@k2b/cloud";
import type { Principal } from "@k2b/cloud/server";
import { bindConnections, connections, hasConnections } from "../../../../../../packages/cloud/src/runtime/connections";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";
import {
  addClient,
  addKey,
  addModelsKey,
  type Caller,
  createAccount,
  createGroup,
  createPerson,
  createStorageOf,
  entryOf,
  expireKeys,
  lockPerson,
  send,
} from "./storages.test-fixture";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("files_service_accounts");
  afterAll(() => database.drop());
}
await import("../../../../../../scripts/fixtures/authorization-preload");
// The process of the running application is Files, and a key for Files alone counts there only.
if (hasConnections()) bindConnections({ ...connections(), appId: "files" });

setDefaultTimeout(30_000);
const suite = suiteFor("database", "nats", "valkey");

const everything = ["read", "write", "admin"];
const disable = ({ id }: Caller) => sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${id}::uuid`;
const revokeKeys = ({ id }: Caller) =>
  sql`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE service_account_id = ${id}::uuid`;

/** How a service account signs in, and whether it can manage a storage that way. */
const signIns: Record<string, { manages: boolean; prepare: (account: Caller) => Promise<unknown> }> = {
  "no key and no client": { manages: false, prepare: async () => {} },
  "a key that may read": { manages: false, prepare: (account) => addKey(account, ["read"]) },
  "a key that may read and write": { manages: false, prepare: (account) => addKey(account, ["read", "write"]) },
  "a key that may do everything": { manages: true, prepare: (account) => addKey(account, everything) },
  "a key that may do everything in Files": { manages: true, prepare: (account) => addKey(account, ["files:admin"]) },
  "a key that may do everything in another application": { manages: false, prepare: (account) => addKey(account, ["mail:admin"]) },
  "a key for AI models only": { manages: false, prepare: addModelsKey },
  "a key that has run out": {
    manages: false,
    prepare: async (account) => {
      await addKey(account, everything);
      await expireKeys(account);
    },
  },
  "a key that was withdrawn": {
    manages: false,
    prepare: async (account) => {
      await addKey(account, everything);
      await revokeKeys(account);
    },
  },
  "a key that ran out and one that may do everything": {
    manages: true,
    prepare: async (account) => {
      await addKey(account, everything);
      await expireKeys(account);
      await addKey(account, everything);
    },
  },
  "an OAuth client": { manages: true, prepare: (account) => addClient(account, everything) },
  "an OAuth client that may read and write": { manages: false, prepare: (account) => addClient(account, ["read", "write"]) },
  "an OAuth client that may only say who it is": { manages: false, prepare: (account) => addClient(account, ["openid", "profile"]) },
  "an OAuth client without a secret": { manages: false, prepare: (account) => addClient(account, everything, "no secret") },
  "a public OAuth client": { manages: false, prepare: (account) => addClient(account, everything, "public") },
  "an OAuth client of a locked account": {
    manages: false,
    prepare: async (account) => {
      await addClient(account, everything);
      await disable(account);
    },
  },
  "a key that may read, and an OAuth client that may do everything": {
    manages: true,
    prepare: async (account) => {
      await addKey(account, ["read"]);
      await addClient(account, everything);
    },
  },
};

const ways: Record<string, (account: Caller) => Promise<Principal>> = {
  itself: async (account) => account.principal,
  "through a group": async (account) => {
    const { id, principal } = await createGroup([]);
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${account.id}::uuid, ${id}::uuid)`;
    return principal;
  },
};

suite("A service account counts as a manager exactly when it can manage", () => {
  for (const [signIn, { manages, prepare }] of Object.entries(signIns))
    for (const [way, share] of Object.entries(ways))
      test(`${signIn}, ${way}`, async () => {
        const account = await createAccount(null);
        const principal = await share(account);
        const [admin, owner, locked, heir] = [
          await createPerson("Ada Admin", { admin: true }),
          await createPerson(),
          await createPerson(),
          await createPerson(),
        ];
        const shared = [{ principal, permission: "admin" as const }];
        const [{ id }, beside, alone] = [
          await createStorageOf(owner, shared),
          await createStorageOf(locked, shared),
          await createStorageOf(locked),
        ];
        await prepare(account);

        // What the account can really do, asked with a request of its own.
        const renamed = await send(account, "PATCH", `/storages/${id}`, { name: "Renamed by the account" });
        expect(renamed.status === 200).toBe(manages);

        // A manager leaves, and the account stays behind.
        const left = await send(owner, "DELETE", `/storages/${id}/access/${await entryOf(id, owner)}`);
        expect(left).toMatchObject(manages ? { status: 200 } : { status: 409, body: { code: "LAST_MANAGER" } });

        // An administrator names somebody beside it, or the account itself.
        await lockPerson(locked);
        const name = (storage: string, manager: Principal) =>
          send(admin, "POST", `/admin/storages/${storage}/manager`, { principal: manager });
        expect(await name(beside.id, heir.principal)).toMatchObject(
          manages ? { status: 409, body: { code: "HAS_MANAGER" } } : { status: 200 },
        );
        expect((await name(alone.id, principal)).status === 200).toBe(manages);
      });
});
