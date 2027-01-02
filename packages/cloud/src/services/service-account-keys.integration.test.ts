import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId } from "../_internal/process-identity";
import type { StoredServiceAccount } from "../_internal/stored-service-account";
import { createAccountsEntitiesRoutes } from "../api/accounts-entities";
import { AI_INFERENCE_SCOPE, EntityListItemSchema, type User } from "../contracts/shared";
import { sql } from "../runtime/clients";
import { getEffectivePermission } from "../server/services/access";
import { accountsAppService } from "./accounts/app";
import * as entities from "./accounts/entities";
import { audit } from "./audit";
import { makeModelsOnlyKey } from "./models-only-key.test-fixture";
import { type NewServiceAccountOwner, type ServiceAccountKeyOwner, serviceAccountCredentials } from "./service-account-credentials";
import { type ServiceAccount, serviceAccounts } from "./service-accounts";
import { createTestBrowserSignIn } from "./session/session.test-fixture";
import { loadCurrentUser } from "./session/user";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("account_keys");
  afterAll(() => database.drop());
}
await import("../../../../scripts/fixtures/authorization-preload");

const PageSchema = z.object({ items: z.array(EntityListItemSchema), pagination: z.object({ total: z.number() }) });
const { authenticateApiToken, createApiToken, createServiceAccountWithKey, createUserApiToken, replaceApiKey } = serviceAccountCredentials;
const APP = "boxes";
const forbidden = () => fail({ code: "FORBIDDEN", status: 403, message: "You cannot manage this box" });

const valueOf = <T>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.error.message);
  return result.data;
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("an account and its API key", () => {
  let number = 0;
  const person = async (admin = false): Promise<User> => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`key-person-${++number}`}, 'local', 'user', 'Mia Muster', ${admin}) RETURNING id`;
    const user = await loadCurrentUser({ userId: row!.id });
    if (!user) throw new Error("Missing person");
    return user;
  };
  const box = async (manager: User) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO boxes (manager) VALUES (${manager.id}::uuid) RETURNING id`;
    return row!.id;
  };

  // The three owners, each with what proves the right to give out a key.
  const ofPerson = async (user: User) =>
    ({ type: "person", user, browserSignIn: await createTestBrowserSignIn(user.id), access: "owner" }) as const;
  const ofObject = (actor: User, resourceId: string) =>
    ({
      type: "resource",
      appId: APP,
      resourceType: "box",
      resourceId,
      actor,
      accessSubject: { type: "user", userId: actor.id },
      authorize: async (db: SQL): Promise<Result<unknown>> => {
        const [managed] = await db`SELECT 1 FROM boxes WHERE id = ${resourceId}::uuid AND manager = ${actor.id}::uuid FOR UPDATE`;
        return managed ? ok() : forbidden();
      },
      grant: async (db: SQL, account: ServiceAccount): Promise<Result<unknown>> => {
        const [access] = await db<{ id: string }[]>`
          INSERT INTO auth.access (service_account_id, permission) VALUES (${account.id}::uuid, 'write') RETURNING id`;
        await db`INSERT INTO box_access (box_id, access_id) VALUES (${resourceId}::uuid, ${access!.id}::uuid)`;
        return ok();
      },
    }) as const;
  const ofOrganization = (actor: User) => ({ type: "organization", actor }) as const;

  /** Everything that a creation or a replacement writes, apart from refusals in the audit log. */
  const written = async () => {
    const [row] = await sql<Record<string, number>[]>`
      SELECT (SELECT count(*)::int FROM auth.service_accounts) AS accounts,
        (SELECT count(*)::int FROM auth.service_account_credentials) AS keys,
        (SELECT count(*)::int FROM auth.service_account_credentials WHERE status = 'active') AS active,
        (SELECT count(*)::int FROM auth.access) AS access,
        (SELECT count(*)::int FROM box_access) AS grants,
        (SELECT count(*)::int FROM audit.events WHERE outcome = 'allowed' AND action IN
          ('service_account_credential.create', 'service_account_credential.replace')) AS successes`;
    return row;
  };
  const activeKeys = async (serviceAccountId: string) =>
    (
      await sql<{ id: string }[]>`SELECT id FROM auth.service_account_credentials
        WHERE service_account_id = ${serviceAccountId}::uuid AND status = 'active'`
    ).map((key) => key.id);
  const statusOf = async (serviceAccountId: string) => (await serviceAccounts.get({ id: serviceAccountId }))?.status;
  const boxPermission = async (boxId: string, serviceAccountId: string) =>
    getEffectivePermission({
      accessIds: (await sql<{ access_id: string }[]>`SELECT access_id FROM box_access WHERE box_id = ${boxId}::uuid`).map(
        (row) => row.access_id,
      ),
      subject: { type: "service_account", serviceAccountId },
    });

  beforeAll(async () => {
    await sql`CREATE TABLE boxes (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), manager uuid NOT NULL)`;
    await sql`CREATE TABLE box_access (box_id uuid NOT NULL REFERENCES boxes(id), access_id uuid NOT NULL REFERENCES auth.access(id))`;
  });

  test("each owner gets an account with the name of the key, a key without scopes and its first access", async () => {
    const admin = await person(true);
    const boxId = await box(admin);
    const personal = await ofPerson(admin);
    const owners: [NewServiceAccountOwner, Partial<StoredServiceAccount>][] = [
      [personal, { owner: { kind: "person", userId: admin.id }, access: "owner" }],
      [
        { ...personal, access: "own" },
        { owner: { kind: "person", userId: admin.id }, access: "own", kind: null, delegatedUserId: null },
      ],
      [ofObject(admin, boxId), { owner: { kind: "resource", ref: { type: "boxes.box", id: boxId } }, access: "own" }],
      [ofOrganization(admin), { owner: { kind: "organization" }, access: "own" }],
    ];
    for (const [owner, facts] of owners) {
      const before = await written();
      const { credential, token } = valueOf(await createServiceAccountWithKey({ owner, name: `Import ${owner.type}` }));
      expect(credential).toMatchObject({ name: `Import ${owner.type}`, scopes: null, status: "active", expiresAt: null });
      expect((await authenticateApiToken(token))?.serviceAccount).toMatchObject({
        name: `Import ${owner.type}`,
        managedBy: null,
        ...facts,
      });
      const grants = owner.type === "resource" ? 1 : 0;
      expect(await written()).toEqual({
        accounts: before!.accounts! + 1,
        keys: before!.keys! + 1,
        active: before!.active! + 1,
        access: before!.access! + grants,
        grants: before!.grants! + grants,
        successes: before!.successes! + 1,
      });
      if (owner.type === "resource") expect(await boxPermission(boxId, credential.serviceAccountId)).toBe("write");
      const [entry] = await sql`SELECT metadata->>'access' AS access FROM audit.events
        WHERE action = 'service_account_credential.create' AND target_id = ${credential.id}`;
      expect(entry?.access).toBe(owner.type === "person" && owner.access === "own" ? "own" : "full");
      // The raw key stands nowhere in the database.
      const secret = token.split("_")[2]!;
      expect(await sql`SELECT 1 FROM audit.events WHERE events::text LIKE ${`%${secret}%`}`).toHaveLength(0);
      expect(await sql`SELECT 1 FROM auth.service_account_credentials c WHERE c::text LIKE ${`%${secret}%`}`).toHaveLength(0);
    }
  });

  test("an object whose ownership is the right needs no grant", async () => {
    const manager = await person();
    const boxId = await box(manager);
    const { grant: _grant, ...owner } = ofObject(manager, boxId);
    const { credential } = valueOf(await createServiceAccountWithKey({ owner, name: "Sensor" }));
    expect(await boxPermission(boxId, credential.serviceAccountId)).toBe("none");
    expect((await serviceAccounts.get({ id: credential.serviceAccountId }))?.owner).toEqual({
      kind: "resource",
      ref: { type: "boxes.box", id: boxId },
    });
  });

  test("a step that fails leaves no account, no key, no grant and no success in the audit log", async () => {
    const admin = await person(true);
    const stranger = await person();
    const boxId = await box(admin);
    const object = ofObject(admin, boxId);
    const personal = await ofPerson(admin);
    const ownRights = { ...personal, access: "own" } as const;
    valueOf(await createServiceAccountWithKey({ owner: ofOrganization(admin), name: "Taken" }));
    const thrown = async () => {
      throw new Error("The app failed");
    };
    /** What a network that breaks before the commit looks like: the server ends the session of the transaction. */
    const disconnected = async (db: SQL, account: ServiceAccount) => {
      await object.grant(db, account);
      const [own] = await db<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      await sql`SELECT pg_terminate_backend(${own!.pid})`;
      return ok();
    };
    const refusals: [string, NewServiceAccountOwner, string, string?, (string | null)?][] = [
      [
        "a person's browser signed in long ago",
        { ...personal, browserSignIn: { userId: admin.id, sid: crypto.randomUUID() } },
        "REAUTHENTICATE",
      ],
      ["the sign-in of somebody else", { ...personal, browserSignIn: await createTestBrowserSignIn(stranger.id) }, "FORBIDDEN"],
      ["an object that the caller does not manage", ofObject(stranger, boxId), "FORBIDDEN"],
      ["the grant", { ...object, grant: async () => forbidden() }, "FORBIDDEN"],
      ["the app itself as object", { ...object, resourceType: "cloud.app", resourceId: APP }, "BAD_INPUT"],
      ["somebody who is no administrator", ofOrganization(stranger), "FORBIDDEN"],
      ["a name that is taken", ofOrganization(admin), "CONFLICT", "Taken"],
      ["the key, after the account was written", personal, "API_KEY_END_IN_PAST", "Past", "2020-01-01T00:00:00Z"],
      ["the key of an account with rights of its own", ownRights, "API_KEY_END_IN_PAST", "Past", "2020-01-01T00:00:00Z"],
      ["the key of an object", object, "API_KEY_END_IN_PAST", "Past", "2020-01-01T00:00:00Z"],
      ["the key of the organization", ofOrganization(admin), "API_KEY_END_IN_PAST", "Past", "2020-01-01T00:00:00Z"],
    ];
    const before = await written();
    for (const [step, owner, code, name = "New", expiresAt] of refusals) {
      const result = await createServiceAccountWithKey({ owner, name, expiresAt });
      expect(result, step).toMatchObject({ ok: false, error: { code } });
      expect(await written(), step).toEqual(before);
    }
    await expect(createServiceAccountWithKey({ owner: { ...object, authorize: thrown }, name: "New" })).rejects.toThrow("The app failed");
    await expect(createServiceAccountWithKey({ owner: { ...object, grant: thrown }, name: "New" })).rejects.toThrow("The app failed");
    await expect(createServiceAccountWithKey({ owner: { ...object, grant: disconnected }, name: "New" })).rejects.toThrow();
    expect(await written()).toEqual(before);

    // The last step is the entry in the audit log.
    for (const owner of [personal, ownRights, object, ofOrganization(admin)]) {
      const failing = spyOn(audit, "recordResult").mockImplementationOnce(async (params) => {
        await params.db!`SELECT 1 / 0`;
        return params.result;
      });
      try {
        await expect(createServiceAccountWithKey({ owner, name: "Unlogged" })).rejects.toThrow();
      } finally {
        failing.mockRestore();
      }
      expect(await written(), owner.type).toEqual(before);
    }
  });

  test("replacing refuses the old key at once and keeps name, end and access", async () => {
    const admin = await person(true);
    const boxId = await box(admin);
    const end = new Date(Date.now() + 3_600_000).toISOString();
    const owners: (NewServiceAccountOwner & ServiceAccountKeyOwner)[] = [
      await ofPerson(admin),
      ofObject(admin, boxId),
      ofOrganization(admin),
    ];
    for (const owner of owners) {
      const old = valueOf(await createServiceAccountWithKey({ owner, name: `Replaced ${owner.type}`, expiresAt: end }));
      expect(await authenticateApiToken(old.token)).not.toBeNull();
      const before = await written();
      const replaced = valueOf(await replaceApiKey({ credentialId: old.credential.id, owner }));
      expect(replaced.token).not.toBe(old.token);
      expect(await authenticateApiToken(old.token)).toBeNull();
      expect((await authenticateApiToken(replaced.token))?.serviceAccount.id).toBe(old.credential.serviceAccountId);
      expect(replaced.credential).toMatchObject({ name: old.credential.name, scopes: null, expiresAt: end });
      expect(await written()).toEqual({ ...before, keys: before!.keys! + 1, successes: before!.successes! + 1 });
      if (owner.type === "resource") expect(await boxPermission(boxId, old.credential.serviceAccountId)).toBe("write");

      const endless = valueOf(await replaceApiKey({ credentialId: replaced.credential.id, owner, expiresAt: null }));
      expect(endless.credential.expiresAt).toBeNull();
      expect(await activeKeys(old.credential.serviceAccountId)).toEqual([endless.credential.id]);
    }
  });

  test("a key that has ended can be replaced, with a new end", async () => {
    const owner = await ofPerson(await person());
    const { credential } = valueOf(await createServiceAccountWithKey({ owner, name: "Ended" }));
    await sql`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 hour' WHERE id = ${credential.id}::uuid`;
    expect(await replaceApiKey({ credentialId: credential.id, owner })).toMatchObject({
      ok: false,
      error: { code: "API_KEY_END_IN_PAST" },
    });
    expect(await activeKeys(credential.serviceAccountId)).toEqual([credential.id]);
    const { token } = valueOf(await replaceApiKey({ credentialId: credential.id, owner, expiresAt: null }));
    expect(await authenticateApiToken(token)).not.toBeNull();
  });

  test("two replacements at the same time leave exactly one valid key", async () => {
    const admin = await person(true);
    const owners: (NewServiceAccountOwner & ServiceAccountKeyOwner)[] = [
      await ofPerson(admin),
      ofObject(admin, await box(admin)),
      ofOrganization(admin),
    ];
    for (const owner of owners) {
      const old = valueOf(await createServiceAccountWithKey({ owner, name: `Race ${owner.type}` }));
      const results = await Promise.all([1, 2].map(() => replaceApiKey({ credentialId: old.credential.id, owner })));
      const [winner, ...others] = results.filter((result) => result.ok);
      expect(others).toEqual([]);
      expect(results.find((result) => !result.ok)).toMatchObject({ ok: false, error: { code: "CONFLICT" } });
      const { credential, token } = valueOf(winner!);
      expect(await activeKeys(old.credential.serviceAccountId)).toEqual([credential.id]);
      expect(await authenticateApiToken(token)).not.toBeNull();
      expect(await authenticateApiToken(old.token)).toBeNull();
    }
  });

  test("a replacement ends without a key when the account is disabled or its owner deleted meanwhile", async () => {
    const admin = await person(true);
    const boxId = await box(admin);
    const { credential } = valueOf(await createServiceAccountWithKey({ owner: ofObject(admin, boxId), name: "Disabled" }));
    await serviceAccounts.setStatus({ id: credential.serviceAccountId, status: "disabled" });
    const before = await written();
    expect(await replaceApiKey({ credentialId: credential.id, owner: ofObject(admin, boxId) })).toMatchObject({
      ok: false,
      error: { code: "SERVICE_ACCOUNT_NOT_ACTIVE" },
    });
    expect(await written()).toEqual(before);

    const leaving = await person();
    const owner = await ofPerson(leaving);
    const own = valueOf(await createServiceAccountWithKey({ owner, name: "Leaving" }));
    // The deletion holds the person and the account while the replacement starts, and commits first.
    let replacement: Promise<Result<unknown>> | undefined;
    await sql.begin(async (tx) => {
      await tx`DELETE FROM auth.users WHERE id = ${leaving.id}::uuid`;
      replacement = replaceApiKey({ credentialId: own.credential.id, owner });
      replacement.catch(() => {});
      await Bun.sleep(300);
    });
    expect((await replacement!.catch(() => fail({ code: "BUSY", status: 409, message: "busy" }))).ok).toBe(false);
    expect(await activeKeys(own.credential.serviceAccountId)).toEqual([]);
    expect(await authenticateApiToken(own.token)).toBeNull();
    expect(await replaceApiKey({ credentialId: own.credential.id, owner })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });

  test("only the owner replaces a key, and an ended one stays ended", async () => {
    const [mia, other] = [await person(true), await person(true)];
    const own = valueOf(await createServiceAccountWithKey({ owner: await ofPerson(mia), name: "Mine" }));
    const [box1, box2] = [await box(mia), await box(mia)];
    const objects = valueOf(await createServiceAccountWithKey({ owner: ofObject(mia, box1), name: "Box" }));
    const attempts: [string, ServiceAccountKeyOwner][] = [
      [own.credential.id, await ofPerson(other)],
      [own.credential.id, ofOrganization(mia)],
      [own.credential.id, ofObject(mia, box1)],
      [objects.credential.id, ofObject(mia, box2)],
      [objects.credential.id, ofOrganization(mia)],
      [objects.credential.id, await ofPerson(mia)],
    ];
    for (const [credentialId, owner] of attempts)
      expect(await replaceApiKey({ credentialId, owner })).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(await replaceApiKey({ credentialId: objects.credential.id, owner: ofObject(other, box1) })).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    expect(await authenticateApiToken(own.token)).not.toBeNull();
    expect(await authenticateApiToken(objects.token)).not.toBeNull();
    valueOf(await serviceAccountCredentials.revoke({ credentialId: objects.credential.id, actor: mia }));
    expect(await replaceApiKey({ credentialId: objects.credential.id, owner: ofObject(mia, box1) })).toMatchObject({
      ok: false,
      error: { code: "CONFLICT" },
    });
  });

  test("a second key is refused for a person and an object, also at the same time, and works for the organization", async () => {
    const admin = await person(true);
    for (const owner of [await ofPerson(admin), ofObject(admin, await box(admin))]) {
      const { credential } = valueOf(await createServiceAccountWithKey({ owner, name: "First" }));
      const serviceAccountId = credential.serviceAccountId;
      for (const scopes of [null, [], ["read"]])
        expect(await createApiToken({ serviceAccountId, name: "Second", scopes })).toMatchObject({
          ok: false,
          error: { code: "CONFLICT" },
        });
      if (owner.type === "resource")
        expect(await serviceAccountCredentials.createResourceApiToken({ serviceAccountId, actor: admin, name: "Second" })).toMatchObject({
          ok: false,
          error: { code: "CONFLICT" },
        });
      expect(await activeKeys(serviceAccountId)).toEqual([credential.id]);

      await sql`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE id = ${credential.id}::uuid`;
      const both = await Promise.all([1, 2, 3].map((n) => createApiToken({ serviceAccountId, name: `Race ${n}`, scopes: null })));
      expect(both.filter((result) => result.ok)).toHaveLength(1);
      expect(await activeKeys(serviceAccountId)).toHaveLength(1);
    }
    const { credential } = valueOf(await createServiceAccountWithKey({ owner: ofOrganization(admin), name: "Several" }));
    const second = await serviceAccountCredentials.createStandaloneApiToken({
      serviceAccountId: credential.serviceAccountId,
      actor: admin,
      name: "Second",
    });
    expect(valueOf(second).credential.scopes).toBeNull();
    expect(await authenticateApiToken(valueOf(second).token)).not.toBeNull();
    expect(await activeKeys(credential.serviceAccountId)).toHaveLength(2);
  });

  test("a transaction that keeps an older view of the data gets no key where an account has at most one", async () => {
    const admin = await person(true);
    const account = async (owner: NewServiceAccountOwner) => {
      const { credential } = valueOf(await createServiceAccountWithKey({ owner, name: `Isolation ${++number}` }));
      await sql`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE id = ${credential.id}::uuid`;
      return credential.serviceAccountId;
    };
    const boxId = await box(admin);
    const ofApp = valueOf(
      await serviceAccounts.createResourceBound({ name: "App", appId: "isolated", resourceType: "cloud.app", resourceId: "isolated" }),
    );
    const several = [
      { serviceAccountId: await account(ofOrganization(admin)), scopes: null },
      { serviceAccountId: ofApp.id, scopes: ["read"] },
    ];
    for (const level of ["REPEATABLE READ", "SERIALIZABLE"]) {
      for (const owner of [await ofPerson(admin), ofObject(admin, boxId)]) {
        const serviceAccountId = await account(owner);
        const before = await written();
        let first: Result<unknown> | undefined;
        const late = sql.begin(`ISOLATION LEVEL ${level}`, async (db) => {
          // The view of this transaction begins here, before the other key exists.
          await db`SELECT count(*) FROM auth.service_account_credentials`;
          first = await createApiToken({ serviceAccountId, name: "First", scopes: null });
          return createApiToken({ serviceAccountId, name: "Second", scopes: null }, { db });
        });
        await expect(late, level).rejects.toThrow("needs a READ COMMITTED transaction");
        expect(first).toMatchObject({ ok: true });
        expect(await activeKeys(serviceAccountId)).toHaveLength(1);
        expect(await written()).toEqual({ ...before, keys: before!.keys! + 1, active: before!.active! + 1 });
      }
      for (const { serviceAccountId, scopes } of several)
        valueOf(
          await sql.begin(`ISOLATION LEVEL ${level}`, (db) => createApiToken({ serviceAccountId, name: `Key ${level}`, scopes }, { db })),
        );
    }
  });

  test("the key of a person's account with rights of its own has no scopes; other accounts keep the choice", async () => {
    const admin = await person(true);
    const own = valueOf(await serviceAccounts.createOwnOfPerson({ name: "Own", userId: admin.id })).id;
    for (const scopes of [[], ["read"], ["read", "write"]])
      expect(await createApiToken({ serviceAccountId: own, name: "Limited", scopes })).toMatchObject({
        ok: false,
        error: { code: "BAD_INPUT", message: "The key of a person's account with rights of its own has no scopes" },
      });
    expect(await activeKeys(own)).toEqual([]);
    valueOf(await createApiToken({ serviceAccountId: own, name: "Key", scopes: null }));

    const others = [
      valueOf(await serviceAccounts.createUserDelegated({ name: "Personal", delegatedUserId: admin.id })),
      valueOf(await serviceAccounts.createStandalone({ name: "Agent with scopes" })),
      valueOf(await serviceAccounts.createResourceBound({ name: "Box", appId: APP, resourceType: "box", resourceId: "scopes" })),
    ];
    for (const { id } of others) valueOf(await createApiToken({ serviceAccountId: id, name: "Limited", scopes: ["read"] }));
  });

  test("an account that an app manages gets no key, by function and by SQL; only the account of an app itself does", async () => {
    const admin = await person(true);
    const insertKey = (serviceAccountId: string) =>
      sql`INSERT INTO auth.service_account_credentials (service_account_id, name, token_prefix, secret_hash, scopes)
        VALUES (${serviceAccountId}::uuid, 'By hand', ${crypto.randomUUID()}, 'hash', NULL)`.execute();
    const [code] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts
      (name, kind, owned_by_type, owned_by_id, account_access, managed_by_app, managed_for_type, managed_for_id)
      VALUES (${`code:${APP}.box:1`}, 'code', ${`${APP}.box`}, '1', 'own', 'core', 'core.code', 'code-1') RETURNING id`;
    const [managed] = await sql<{ id: string }[]>`INSERT INTO auth.service_accounts
      (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id, account_access, managed_by_app, managed_for_type, managed_for_id)
      VALUES ('Sync', 'resource_bound', ${APP}, 'box', '1', ${`${APP}.box`}, '1', 'own', ${APP}, ${`${APP}.sync`}, '1') RETURNING id`;
    for (const { id } of [code!, managed!]) {
      for (const scopes of [null, [], ["read"]])
        expect((await createApiToken({ serviceAccountId: id, name: "No", scopes })).ok).toBe(false);
      expect((await serviceAccountCredentials.createResourceApiToken({ serviceAccountId: id, actor: admin, name: "No" })).ok).toBe(false);
      await expect(insertKey(id)).rejects.toMatchObject({ errno: "23514" });
      expect(await activeKeys(id)).toEqual([]);
    }

    const app = valueOf(
      await serviceAccounts.getOrCreateResourceBound({ name: "Boxes", appId: APP, resourceType: "cloud.app", resourceId: APP }),
    );
    expect(app.managedBy).toEqual({ appId: APP, for: null });
    // Its keys keep their scopes and may overlap while one replaces the other.
    for (const name of ["Old runtime", "New runtime"])
      valueOf(await createApiToken({ serviceAccountId: app.id, name, scopes: ["identity:invoke"] }));
    expect(await activeKeys(app.id)).toHaveLength(2);
    expect((await createApiToken({ serviceAccountId: app.id, name: "Without scopes", scopes: null })).ok).toBe(false);
    await insertKey(app.id);

    // An account with a key cannot come under an app either.
    const { credential } = valueOf(await createServiceAccountWithKey({ owner: ofObject(admin, await box(admin)), name: "By hand" }));
    await expect(
      sql`UPDATE auth.service_accounts SET managed_by_app = ${APP} WHERE id = ${credential.serviceAccountId}::uuid`.execute(),
    ).rejects.toMatchObject({ errno: "23514" });
  });

  test("the functions create no account of a person outside Core, whatever an application passes", async () => {
    const user = await person(true);
    const owner = await ofPerson(user);
    const before = await written();
    clearProcessApplicationId();
    bindProcessApplicationId(APP);
    try {
      const refused = "work only in Core";
      for (const access of ["own", "owner"] as const)
        await expect(createServiceAccountWithKey({ owner: { ...owner, access }, name: "From an app" })).rejects.toThrow(refused);
      await expect(createUserApiToken({ user, browserSignIn: owner.browserSignIn, name: "From an app" })).rejects.toThrow(refused);
      await expect(serviceAccounts.createOwnOfPerson({ name: "From an app", userId: user.id })).rejects.toThrow(refused);
      await expect(serviceAccounts.createUserDelegated({ name: "From an app", delegatedUserId: user.id })).rejects.toThrow(refused);
      expect(await written()).toEqual(before);
      // What applications do create stays as it was.
      valueOf(await createServiceAccountWithKey({ owner: ofObject(user, await box(user)), name: "At an object" }));
    } finally {
      clearProcessApplicationId();
      bindProcessApplicationId("core");
    }
  });

  test("the functions add no key to an account of a person outside Core, also after the old key has ended or expired", async () => {
    const user = await person(true);
    const owner = await ofPerson(user);
    const created = async (access: "own" | "owner") =>
      valueOf(await createServiceAccountWithKey({ owner: { ...owner, access }, name: `Key ${++number}` }));
    const states: Record<string, (id: string) => Promise<unknown>> = {
      "is valid": async () => {},
      "has ended": async (id) => valueOf(await serviceAccountCredentials.revoke({ credentialId: id, actor: user })),
      "has expired": async (id) =>
        sql`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 hour' WHERE id = ${id}::uuid`,
    };
    const cases = [];
    for (const access of ["own", "owner"] as const)
      for (const [state, reach] of Object.entries(states)) {
        const old = await created(access);
        await reach(old.credential.id);
        cases.push({ name: `${access}, ${state}`, state, old, signsIn: (await authenticateApiToken(old.token)) !== null });
      }
    const boxId = await box(user);
    const before = await written();
    clearProcessApplicationId();
    bindProcessApplicationId(APP);
    try {
      const refused = "work only in Core";
      for (const { name, state, old, signsIn } of cases) {
        const { id, serviceAccountId } = old.credential;
        for (const scopes of [null, ["read"]])
          await expect(createApiToken({ serviceAccountId, name: "From an app", scopes }), name).rejects.toThrow(refused);
        const replacing = replaceApiKey({ credentialId: id, owner, expiresAt: null });
        // A key that has ended is not replaced in Core either.
        if (state === "has ended") expect((await replacing).ok, name).toBe(false);
        else await expect(replacing, name).rejects.toThrow(refused);
        expect((await authenticateApiToken(old.token)) !== null, name).toBe(signsIn);
        expect(signsIn, name).toBe(state === "is valid");
      }
      expect(await written()).toEqual(before);
      // An account of an object gets its keys as before.
      const { credential } = valueOf(await createServiceAccountWithKey({ owner: ofObject(user, boxId), name: "At an object" }));
      valueOf(await replaceApiKey({ credentialId: credential.id, owner: ofObject(user, boxId) }));
    } finally {
      clearProcessApplicationId();
      bindProcessApplicationId("core");
    }
    // Core gives the person the key that the application did not get.
    for (const { state, old } of cases)
      if (state === "has expired") valueOf(await replaceApiKey({ credentialId: old.credential.id, owner, expiresAt: null }));
  });

  test("the emergency account gets no personal key, neither new nor by replacing", async () => {
    const user = await person(true);
    const owner = await ofPerson(user);
    const { credential } = valueOf(await createServiceAccountWithKey({ owner, name: "Before" }));
    await sql`UPDATE auth.users SET uid = 'admin' WHERE id = ${user.id}::uuid`;
    const emergency = { ...owner, browserSignIn: await createTestBrowserSignIn(user.id, "admin_token") };
    const before = await written();
    const refused = { ok: false, error: { code: "SIGN_IN_METHOD_UNAVAILABLE" } };
    expect(await createUserApiToken({ user, browserSignIn: emergency.browserSignIn, name: "New" })).toMatchObject(refused);
    expect(await createServiceAccountWithKey({ owner: emergency, name: "New" })).toMatchObject(refused);
    expect(await replaceApiKey({ credentialId: credential.id, owner: emergency })).toMatchObject(refused);
    expect(await createApiToken({ serviceAccountId: credential.serviceAccountId, name: "Direct", scopes: null })).toMatchObject(refused);
    expect(await written()).toEqual(before);
    await sql`UPDATE auth.users SET uid = ${user.uid} WHERE id = ${user.id}::uuid`;
  });

  // An application that was built before still sends the choice between everything and only AI models.
  for (const access of ["full", "models"])
    test(`createUserApiToken refuses access: "${access}" and creates no key`, async () => {
      const user = await person();
      const former = { user, browserSignIn: (await ofPerson(user)).browserSignIn, name: "Former", access };
      const before = await written();
      expect(await createUserApiToken(former)).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });
      expect(await written()).toEqual(before);
    });
  for (const access of ["full", "models"])
    test(`createStandaloneApiToken refuses access: "${access}" and creates no key`, async () => {
      const actor = await person(true);
      const { credential } = valueOf(await createServiceAccountWithKey({ owner: ofOrganization(actor), name: `Former ${access}` }));
      const former = { serviceAccountId: credential.serviceAccountId, actor, name: "Former", access };
      const before = await written();
      expect(await serviceAccountCredentials.createStandaloneApiToken(former)).toMatchObject({ ok: false, error: { code: "BAD_INPUT" } });
      expect(await written()).toEqual(before);
    });

  test("a person with a key from before, two new ones and one only for AI models", async () => {
    const user = await person();
    const { browserSignIn } = await ofPerson(user);
    const shared = valueOf(await serviceAccounts.createUserDelegated({ name: "Personal API keys", delegatedUserId: user.id }));
    const old = valueOf(await createApiToken({ serviceAccountId: shared.id, name: "Old", scopes: ["admin"] }));
    const older = valueOf(await createApiToken({ serviceAccountId: shared.id, name: "Older", scopes: ["admin"] }));
    const create = async (name: string) => valueOf(await createUserApiToken({ user, browserSignIn, name }));
    const [laptop, server, models] = [await create("Laptop"), await create("Server"), await makeModelsOnlyKey(await create("Models"))];

    const accounts = [laptop, server, models].map((key) => key.credential.serviceAccountId);
    expect(new Set([shared.id, ...accounts]).size).toBe(4);
    expect([laptop, server].map((key) => key.credential.scopes)).toEqual([null, null]);
    for (const scopes of [[AI_INFERENCE_SCOPE], ["read", AI_INFERENCE_SCOPE]])
      expect(await createApiToken({ serviceAccountId: shared.id, name: "New", scopes })).toMatchObject({
        ok: false,
        error: { code: "BAD_INPUT" },
      });
    const names = async () => (await serviceAccountCredentials.listForDelegatedUser({ userId: user.id })).map((key) => key.name).sort();
    expect(await names()).toEqual(["Laptop", "Models", "Old", "Older", "Server"]);
    // What one of them stored belongs to all of them, and to nobody else.
    const stranger = valueOf(await createServiceAccountWithKey({ owner: await ofPerson(await person()), name: "Laptop" }));
    const agent = valueOf(await createServiceAccountWithKey({ owner: ofOrganization(await person(true)), name: "Agent" }));
    const own = (id: string, kind = "service_account") => serviceAccounts.ownActors({ kind, id });
    const account = (id: string) => ({ kind: "service_account", id });
    const together = await own(user.id, "user");
    expect(together.slice(0, 2)).toEqual([{ kind: "user", id: user.id }, account(shared.id)]);
    expect(together.map(({ id }) => id).toSorted()).toEqual([user.id, shared.id, ...accounts].toSorted());
    for (const id of [shared.id, ...accounts]) expect(await own(id)).toEqual(together);
    const strangers = await own(stranger.credential.serviceAccountId);
    expect(strangers).toEqual([{ kind: "user", id: expect.any(String) }, account(stranger.credential.serviceAccountId)]);
    expect(await own(agent.credential.serviceAccountId)).toEqual([account(agent.credential.serviceAccountId)]);
    // The same id with another kind is somebody else.
    expect(await own(user.id)).toEqual([account(user.id)]);
    expect(await own(shared.id, "user")).toEqual([{ kind: "user", id: shared.id }]);
    expect(serviceAccounts.isOwnActor(together, "user", user.id)).toBe(true);
    expect(serviceAccounts.isOwnActor(together, "service_account", user.id)).toBe(false);
    expect(serviceAccounts.isOwnActor(together, null, user.id)).toBe(false);
    expect(serviceAccounts.isOwnActor(together, "user", null)).toBe(false);
    for (const { id } of strangers) expect(together.map((entry) => entry.id)).not.toContain(id);
    // The page of the administrator reads the same keys by the person.
    const overview = await serviceAccountCredentials.listOverview({
      filter: { userId: user.id, owner: "person", credentialStatus: "active" },
    });
    expect(overview.total).toBe(5);
    for (const key of [old, laptop, server, models])
      expect((await authenticateApiToken(key.token))?.delegatedUser?.id, key.credential.name).toBe(user.id);

    // Ending a key keeps its account and touches none of the other keys. Whoever ends it, the account can get a new one.
    valueOf(await serviceAccountCredentials.revokeForDelegatedUser({ credentialId: laptop.credential.id, user }));
    valueOf(await serviceAccountCredentials.revoke({ credentialId: models.credential.id, actor: await person(true) }));
    expect(await serviceAccounts.get({ id: accounts[0]! })).toMatchObject({ name: "Laptop", status: "active" });
    expect(await statusOf(accounts[2]!)).toBe("active");
    expect(await names()).toEqual(["Old", "Older", "Server"]);
    expect(await own(accounts[1]!)).toEqual(together);
    for (const key of [old, older, server]) expect(await authenticateApiToken(key.token), key.credential.name).not.toBeNull();
    for (const key of [laptop, models]) expect(await authenticateApiToken(key.token), key.credential.name).toBeNull();

    // The shared account from before outlives its keys as well.
    valueOf(await serviceAccountCredentials.revokeForDelegatedUser({ credentialId: old.credential.id, user }));
    valueOf(await serviceAccountCredentials.revokeForDelegatedUser({ credentialId: older.credential.id, user }));
    expect(await statusOf(shared.id)).toBe("active");
    expect(await names()).toEqual(["Server"]);
  });

  test("the directory never shows a personal key, except to an administrator who asks for these accounts", async () => {
    const [mia, jonas, admin] = [await person(), await person(), await person(true)];
    const shared = valueOf(await serviceAccounts.createUserDelegated({ name: "Personal API keys", delegatedUserId: mia.id }));
    const { browserSignIn } = await ofPerson(mia);
    const create = async (name: string) => valueOf(await createUserApiToken({ user: mia, browserSignIn, name })).credential;
    const [backup, monthly] = [await create("Backup script"), await create("Monthly report")];
    valueOf(await serviceAccountCredentials.revokeForDelegatedUser({ credentialId: monthly.id, user: mia }));
    const agent = valueOf(await createServiceAccountWithKey({ owner: ofOrganization(admin), name: "Backup agent" })).credential;
    const ids = [shared.id, backup.serviceAccountId, monthly.serviceAccountId];

    const search = async (user: User, query: string) => {
      const routes = createAccountsEntitiesRoutes({
        authenticate: async (c, next) => {
          c.set("actor", { kind: "user", user });
          c.set("accessSubject", { type: "user", userId: user.id });
          c.set("user", user);
          c.set("credentialKind", "session");
          await next();
        },
      });
      const response = await routes.request(`/entities?${query}`);
      expect(response.status).toBe(200);
      return PageSchema.parse(await response.json());
    };
    const asked = "kinds=service_account&personal_account_access=owner";
    const everything = [
      "per_page=100",
      "kinds=service_account&per_page=100",
      ...["backup", "monthly", "personal", mia.uid, mia.id].map((text) => `kinds=user,group,service_account&search=${text}`),
    ];
    const onlyKeys = [
      `service_account_ids=${ids}`,
      `${asked}&service_account_ids=${ids}`,
      `${asked}&service_account_ids=${ids}&service_account_status=disabled`,
      `${asked}&search=monthly`,
    ];
    // The person does not find their own keys either: they stand on the page for API keys.
    for (const viewer of [mia, jonas]) {
      for (const query of [...everything, ...onlyKeys, asked, `${asked}&search=backup`]) {
        const found = JSON.stringify(await search(viewer, query));
        for (const secret of [...ids, shared.name, backup.name, monthly.name]) expect(found, query).not.toContain(secret);
      }
      for (const query of onlyKeys) expect((await search(viewer, query)).pagination.total, query).toBe(0);
    }
    for (const query of everything) {
      const found = JSON.stringify(await search(admin, query));
      for (const id of ids) expect(found, query).not.toContain(id);
    }
    const accountIds = async (user: User, query: string) =>
      (await search(user, query)).items.flatMap((item) => (item.kind === "service_account" ? [item.serviceAccount.id] : []));
    expect(await accountIds(jonas, "kinds=service_account&search=backup")).toEqual([agent.serviceAccountId]);
    expect((await accountIds(admin, `${asked}&service_account_ids=${ids}`)).toSorted()).toEqual(ids.toSorted());
    expect(await accountIds(admin, `${asked}&search=monthly`)).toEqual([monthly.serviceAccountId]);

    // The shared function leaves them out for every caller that does not ask, and only the role of an administrator can ask.
    const direct = await entities.list({
      visibility: { type: "directory" },
      ownAccountsOf: null,
      personalAccountAccess: "owner",
      serviceAccountIds: ids,
    });
    expect(direct).toMatchObject({ items: [], total: 0 });
    for (const [user, total] of [
      [jonas, 0],
      [admin, 3],
    ] as const) {
      const actor = { userId: user.id, uid: user.uid, roles: user.roles, provider: user.provider };
      const page = await accountsAppService.entity.list({ actor, personalAccountAccess: "owner", serviceAccountIds: ids });
      expect(page.total).toBe(total);
    }
  });

  test("a version of Cloud that does not know keys without scopes refuses them", async () => {
    const { credential } = valueOf(await createServiceAccountWithKey({ owner: await ofPerson(await person()), name: "New" }));
    const [row] = await sql<{ secret_hash: string }[]>`
      SELECT secret_hash FROM auth.service_account_credentials WHERE id = ${credential.id}::uuid`;
    // Such a version compares only this form and passes everything else to the password check.
    expect(row!.secret_hash).not.toMatch(/^sha256:([0-9a-f]{64})$/);
    await expect(Bun.password.verify("secret", row!.secret_hash)).rejects.toThrow();
  });
});
