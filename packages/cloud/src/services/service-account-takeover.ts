import type { Result } from "@k2b/stdlib";
import type { SQL, TransactionSQL } from "bun";
import type { CapabilityDefinitions } from "../contracts/capabilities";
import { CloudResourceRefSchema } from "../contracts/capabilities";
import type {
  ObjectServiceAccountLevel,
  ObjectServiceAccountsDeclaration,
  ServiceAccountObject,
} from "../contracts/object-service-accounts";
import { AI_INFERENCE_SCOPE } from "../contracts/shared";
import { sql } from "../runtime/clients";
import { connections } from "../runtime/connections";
import { credentialScopeCeiling } from "../server/credential-scope";
import { AccessMutationBusyError, hasPermission, PERMISSION_LEVELS, type PermissionLevel } from "../server/services/access";
import { audit } from "./audit";
import { logger } from "./logging";
import { errorText, withoutDatabaseValues } from "./logging/database-error";
import { toPgTextArray, toPgUuidArray } from "./postgres";
import { isLockConflict, LOCK_WAIT_MS, objectLockKeySql, requireReadCommitted } from "./resource-end";

/** What an application says about its accounts from before. Everything else comes from `serviceAccounts` at the type. */
export type ServiceAccountsBefore = {
  /**
   * The `resourceType` with which the application created the accounts, also if it is still the name of the type. Never the
   * name of another type: the lookup does not know the objects of that one, so their accounts would end.
   */
  type: string;
  /**
   * The public id of each object today, or `null` for one that is gone or in the trash: its accounts then end for good, as
   * with `resourceEnded()`. Answer every id that it receives, because a missing answer stops the takeover. An id can be any
   * text. Read with `tx` only.
   */
  objects: (tx: TransactionSQL, ids: readonly string[]) => Promise<readonly { before: string; id: string | null }[]>;
  /**
   * The level that a scope with a name of its own gave. With `grants`, Cloud already knows `read`, `write`, `admin`,
   * `<app>:read` and the like. Without `grants` no other scope counts: name every scope that opened the object.
   */
  scopes?: Readonly<Record<string, ObjectServiceAccountLevel>>;
};

type Source = {
  appId: string;
  type: string;
  declaration: ObjectServiceAccountsDeclaration;
  before: ServiceAccountsBefore;
};
type AccountRow = { id: string; name: string; status: "active" | "waiting" | "disabled"; object_before: string };
type KeyRow = {
  id: string;
  service_account_id: string;
  name: string;
  scopes: (string | null)[] | null;
  created_by: string | null;
  live: boolean;
};
/** One account with what belongs to it. `keys` starts with the one used last. */
type Taken = AccountRow & { keys: KeyRow[]; hasClient: boolean; grants: PermissionLevel[] };

/**
 * PostgreSQL has room for a limited number of locks, about 6,400 for the whole database with its default settings, and
 * every object needs one until the transaction ends.
 */
const OBJECTS_PER_PACKAGE = 100;
const PROGRESS_EVERY_MS = 30_000;
/** A package that another transaction blocks runs again. One attempt waits only LOCK_WAIT_MS for it. */
const GIVE_UP_AFTER_MS = 5 * 60_000;
const PAUSE_MS = 250;
/** As in Core, for an account without a key or with several. German texts say "API Key" as well. */
const NEUTRAL_NAME = "API key";
/** The reason that the entries of Core have, too. */
const REASON = "Changeover to one account for each API key";
const log = logger("service-account-takeover");

const higher = (a: PermissionLevel, b: PermissionLevel) => !hasPermission(b, a);
const lower = (a: PermissionLevel, b: PermissionLevel) => (higher(a, b) ? b : a);
const orThrow = async (result: Promise<Result<unknown>>): Promise<void> => {
  const done = await result;
  if (!done.ok) throw new Error(done.error.message);
};

/** Says what failed. The error of the database can quote a whole row, also with the hash of a key, so that is left out. */
const naming = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AccessMutationBusyError || isLockConflict(error)) throw error;
    throw new Error(`${what}: ${errorText(error)}`, { cause: withoutDatabaseValues(error) });
  }
};
const failedAt = ({ appId, before }: Source, account: Taken) =>
  `Service account ${account.id} at ${appId}.${before.type}/${account.object_before} could not be taken over`;

/** What the scopes of a key gave in an application, or without one in every application. */
const levelOfScopes = (scopes: KeyRow["scopes"], appId: string | null): PermissionLevel =>
  credentialScopeCeiling({ credentialKind: "api_key", scopes: scopes?.filter((scope) => scope !== null) ?? null }, appId);

/** What a key opened at its object, before the grant of its account lowers it. */
const levelOfKey = ({ appId, declaration, before }: Source, { scopes }: KeyRow): PermissionLevel => {
  if (scopes === null) return "admin";
  const own = scopes.map(
    (scope): PermissionLevel => (scope !== null && Object.hasOwn(before.scopes ?? {}, scope) ? before.scopes![scope]! : "none"),
  );
  // Belonging to the object is the right there, and `admin` did not always open it.
  const all = declaration.grants ? [...own, levelOfScopes(scopes, appId)] : own;
  return PERMISSION_LEVELS.findLast((level) => all.includes(level)) ?? "none";
};

/** Why a key ends although it is valid, or `null` if it goes on. */
const endOfKey = (source: Source, key: KeyRow): string | null =>
  // Cloud refuses it everywhere else, whatever other scopes it has, and could not check its secret without this scope.
  key.scopes?.includes(AI_INFERENCE_SCOPE)
    ? "It only opened AI models"
    : !source.declaration.grants && levelOfKey(source, key) === "none"
      ? "Its scopes did not open the object"
      : null;

const entryOf = (
  { appId }: Source,
  action: string,
  target: { type: string; id: string; label: string },
  metadata: Record<string, unknown>,
) => ({
  action,
  outcome: "allowed" as const,
  target,
  reason: REASON,
  metadata: { provenance: "system", service: appId, changeover: true, ...metadata },
});
const keyEnded = (source: Source, account: Taken, key: KeyRow, why: string) =>
  entryOf(
    source,
    "service_account_credential.revoke",
    { type: "service_account_credential", id: key.id, label: key.name },
    {
      serviceAccountId: account.id,
      why,
    },
  );

/** The accounts from before at this type that nobody has taken over yet, as `a`. */
const waitingAccounts = ({ appId, type, before }: Source) => sql`a.kind = 'resource_bound' AND a.app_id = ${appId}
  AND a.resource_type = ${before.type} AND a.owned_by_type <> 'cloud.app' AND a.managed_by_app IS NULL AND a.taken_over_at IS NULL
  -- Under the same name also accounts stand here that people created since then. Only a key from before has scopes.
  AND (a.awaits_app OR ${before.type !== type} OR EXISTS (SELECT 1 FROM auth.service_account_credentials old
    WHERE old.service_account_id = a.id AND old.kind = 'api_token' AND old.scopes IS NOT NULL))`;

/** Locks all accounts of the next objects and reads what belongs to them. */
const nextAccounts = async (tx: TransactionSQL, source: Source): Promise<Taken[]> => {
  // The lock on the row keeps out every change of the account or of its keys, so no further lock for each one is needed.
  const accounts = await tx<AccountRow[]>`
    SELECT a.id, a.name, a.status, a.resource_id AS object_before FROM auth.service_accounts a
    WHERE ${waitingAccounts(source)} AND a.resource_id IN (
      SELECT a.resource_id FROM auth.service_accounts a WHERE ${waitingAccounts(source)}
      GROUP BY a.resource_id ORDER BY a.resource_id LIMIT ${OBJECTS_PER_PACKAGE})
    ORDER BY a.id FOR UPDATE OF a`;
  if (!accounts.length) return [];
  const ids = toPgUuidArray(accounts.map((account) => account.id));
  const keys = await tx<KeyRow[]>`
    SELECT c.id, c.service_account_id, c.name, c.scopes, c.created_by,
      c.status = 'active' AND (c.expires_at IS NULL OR c.expires_at > now()) AS live
    FROM auth.service_account_credentials c WHERE c.service_account_id = ANY(${ids}::uuid[]) AND c.kind = 'api_token'
    ORDER BY c.last_used_at DESC NULLS LAST, c.created_at DESC, c.id FOR UPDATE`;
  const grants = await tx<{ service_account_id: string; permission: PermissionLevel }[]>`
    SELECT service_account_id, permission FROM auth.access WHERE service_account_id = ANY(${ids}::uuid[])`;
  // The table belongs to another application, which may never have run here.
  const [oauth] = await tx<{ exists: boolean }[]>`SELECT to_regclass('oauth.clients') IS NOT NULL AS exists`;
  const clients = oauth?.exists
    ? await tx<{ id: string }[]>`SELECT DISTINCT service_account_id AS id FROM oauth.clients WHERE service_account_id = ANY(${ids}::uuid[])`
    : [];
  const withClient = new Set(clients.map(({ id }) => id));
  const keysOf = Map.groupBy(keys, (key) => key.service_account_id);
  const grantsOf = Map.groupBy(grants, (grant) => grant.service_account_id);
  return accounts.map((account) => ({
    ...account,
    keys: keysOf.get(account.id) ?? [],
    hasClient: withClient.has(account.id),
    grants: (grantsOf.get(account.id) ?? []).map(({ permission }) => permission),
  }));
};

/** The public id of each object, or `null` for one that is gone. Locks every object that is there. */
const objectsToday = async (tx: TransactionSQL, source: Source, ids: string[]): Promise<Map<string, string | null>> => {
  const typeBefore = `${source.appId}.${source.before.type}`;
  const answers = await naming(`The objects of ${typeBefore} could not be looked up`, () => source.before.objects(tx, ids));
  const objects = new Map(answers.map(({ before, id }) => [before, id]));
  const type = `${source.appId}.${source.type}`;
  for (const id of ids) {
    const found = objects.get(id);
    // An application that forgets one must not end its accounts.
    if (found === undefined) throw new Error(`The application did not say what became of ${typeBefore}/${id}`);
    if (found !== null && !CloudResourceRefSchema.safeParse({ type, id: found }).success)
      throw new Error(`${type}/${found} is no reference to an object`);
  }
  const present = [...new Set(ids.flatMap((id) => objects.get(id) ?? []))].sort();
  // Only today's reference counts. The old one can belong to another object today, whose end says nothing about this one.
  // The end of an object holds the same lock, so it either is over and stands in the table, or it waits for this package.
  for (const id of present) await tx.unsafe(`SELECT pg_advisory_xact_lock_shared(${objectLockKeySql("$1::text", "$2::text")})`, [type, id]);
  const ended = await tx<{ id: string }[]>`SELECT id FROM auth.ended_resources
    WHERE type = ${type} AND id = ANY(${toPgTextArray(present)}::text[])`;
  const isEnded = new Set(ended.map((object) => object.id));
  return new Map(
    ids.map((id) => {
      const today = objects.get(id) ?? null;
      return [id, today !== null && isEnded.has(today) ? null : today];
    }),
  );
};

/**
 * The name of the key that keeps the account, or of its only key. A name from the application can contain the title of the
 * object, so nothing of it stays. An account that a program keeps is not the one of a key.
 */
const nameOf = (account: Taken, keeper?: KeyRow) =>
  (keeper ?? (account.keys.length === 1 && !account.hasClient ? account.keys[0] : undefined))?.name.trim() || NEUTRAL_NAME;

/**
 * Prepares the end of an account whose object is gone. The package deletes exactly these accounts, not with
 * `resourceEnded()`, which ends whatever stands at a reference: another object can have the old reference today, with
 * accounts, a Code and new accounts to come.
 */
const nameEnd = async (tx: TransactionSQL, source: Source, account: Taken): Promise<void> => {
  // The name of a deleted account stays, so the title has to leave it before. Disabled, because the database refuses a
  // change of any other account at the reference of an object that has ended, and that can be another one of today.
  const name = nameOf(account);
  await tx`UPDATE auth.service_accounts SET name = ${name}, status = 'disabled' WHERE id = ${account.id}::uuid`;
  await audit.recordMany(
    [
      ...account.keys.filter((key) => key.live).map((key) => keyEnded(source, account, key, "The object no longer exists")),
      entryOf(
        source,
        "service_account.delete",
        { type: "service_account", id: account.id, label: name },
        { serviceAccountId: account.id, why: "The object no longer exists" },
      ),
    ],
    tx,
  );
};

/**
 * Gives the account of the key used last the level of this key. The account can have grants at other objects as well, and
 * the scopes of the key lowered them there, too. Whose objects these are is not known here, so only a scope counts that
 * holds in every application.
 */
const limitKeptAccount = async (
  tx: TransactionSQL,
  source: Source,
  object: ServiceAccountObject,
  account: Taken,
  key: KeyRow,
  level: { before: PermissionLevel; now: PermissionLevel },
): Promise<void> => {
  const { grants } = source.declaration;
  const elsewhere = levelOfScopes(key.scopes, null);
  const limited = account.grants.some((permission) => higher(permission, elsewhere));
  if (!limited && level.now === level.before) return;
  // Without the grant at the object itself, all that is left stands elsewhere.
  if (grants && level.before !== "none" && (limited || level.now === "none")) await orThrow(grants.remove(tx, object, account.id));
  if (limited) {
    const changed =
      elsewhere === "none"
        ? await tx`DELETE FROM auth.access WHERE service_account_id = ${account.id}::uuid AND permission > 'none'`
        : await tx`UPDATE auth.access SET permission = ${elsewhere}::auth.permission_level
            WHERE service_account_id = ${account.id}::uuid AND permission > ${elsewhere}::auth.permission_level`;
    if (changed.count)
      await audit.record(
        entryOf(
          source,
          "service_account.update",
          { type: "service_account", id: account.id, label: key.name },
          {
            serviceAccountId: account.id,
            changedAccessAtOtherObjects: changed.count,
            highestLevelThere: elsewhere,
          },
        ),
        tx,
      );
  }
  if (grants && level.now !== "none") await orThrow(grants.write(tx, object, { serviceAccountId: account.id, level: level.now }));
};

const takeOverAccount = async (tx: TransactionSQL, source: Source, objectId: string, account: Taken): Promise<void> => {
  const { appId, type, declaration } = source;
  const { grants } = declaration;
  const object: ServiceAccountObject = { id: objectId, ref: { type: `${appId}.${type}`, id: objectId } };
  const blocked = account.status === "disabled";
  const live = account.keys.filter((key) => key.live);
  const keys = live.filter((key) => endOfKey(source, key) === null);
  const keeper = account.hasClient ? undefined : keys[0];
  const signsIn = account.hasClient || keeper !== undefined;
  const name = nameOf(account, keeper);

  // Active also for one that an administrator disabled: a grant can only go to an active account. Its block comes back
  // below, and nobody sees the time between.
  // The older columns get the new type and id, too. An older container of the application looks for its account there and
  // would raise the access of the one key that the account belongs to now.
  await tx`UPDATE auth.service_accounts SET name = ${name}, resource_type = ${type}, resource_id = ${object.id},
      owned_by_type = ${object.ref.type}, owned_by_id = ${object.id},
      status = ${signsIn ? "active" : "disabled"}, awaits_app = false, taken_over_at = now()
    WHERE id = ${account.id}::uuid`;

  for (const key of live) {
    const why = endOfKey(source, key);
    if (why === null) continue;
    await tx`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE id = ${key.id}::uuid`;
    await audit.record(keyEnded(source, account, key, why), tx);
  }

  const [stored] = grants && keys.length ? await grants.read(tx, object, [account.id]) : [];
  const grantBefore: PermissionLevel = stored?.level ?? "none";
  const accountIds = [account.id];
  for (const key of keys) {
    const opened = levelOfKey(source, key);
    const level = grants ? lower(grantBefore, opened) : opened;
    if (key === keeper) {
      await limitKeptAccount(tx, source, object, account, key, { before: grantBefore, now: level });
      continue;
    }
    const [added] = await tx<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id, account_access,
        created_by, taken_over_at)
      VALUES (${key.name.trim() || NEUTRAL_NAME}, 'resource_bound', ${appId}, ${type}, ${object.id}, ${object.ref.type},
        ${object.id}, 'own', ${key.created_by}::uuid, now())
      RETURNING id`;
    accountIds.push(added!.id);
    await tx`UPDATE auth.service_account_credentials SET service_account_id = ${added!.id}::uuid WHERE id = ${key.id}::uuid`;
    if (grants && level !== "none") await orThrow(grants.write(tx, object, { serviceAccountId: added!.id, level }));
    await audit.record(
      entryOf(
        source,
        "service_account.create",
        { type: "service_account", id: added!.id, label: key.name },
        {
          serviceAccountId: added!.id,
          previousServiceAccountId: account.id,
          credentialId: key.id,
        },
      ),
      tx,
    );
  }
  const ids = toPgUuidArray(accountIds);
  // Also of keys that have ended: from now on a list of scopes says that a key is from before.
  await tx`UPDATE auth.service_account_credentials SET scopes = NULL
    WHERE service_account_id = ANY(${ids}::uuid[]) AND kind = 'api_token' AND scopes IS NOT NULL`;
  if (blocked) await tx`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ANY(${ids}::uuid[]) AND status <> 'disabled'`;
  else if (!signsIn)
    await audit.record(
      entryOf(
        source,
        "service_account.disable",
        { type: "service_account", id: account.id, label: name },
        {
          serviceAccountId: account.id,
          status: "disabled",
        },
      ),
      tx,
    );
};

/** How many accounts are done, and how many of them were deleted because their object is gone. */
type Done = { accounts: number; objectMissing: number };
const NOTHING: Done = { accounts: 0, objectMissing: 0 };

/**
 * Takes over the accounts of the next objects, or ends those whose object is gone. Everything in one transaction.
 *
 * It does not take the directory lock of `lockAccessMutationAuthority()`, because it decides nothing from groups or
 * settings. With this lock it could not delete an account: the memberships of the account go too, and that waits for
 * everybody else who holds the lock, such as somebody who deletes an account at that moment and would wait for this one.
 */
const takeOverPackage = async (tx: TransactionSQL, source: Source): Promise<Done> => {
  await requireReadCommitted(tx, "The takeover of service accounts");
  const [converted] = await tx`SELECT 1 FROM auth.service_account_changeover`;
  if (!converted) throw new Error("Core has not converted the service accounts yet. Start the new Core before the applications.");
  // Almost every start finds nothing, and then takes no lock.
  const [waiting] = await tx`SELECT 1 FROM auth.service_accounts a WHERE ${waitingAccounts(source)} LIMIT 1`;
  if (!waiting) return NOTHING;
  // All applications take turns, because most packages lock the one row of `auth.rail_state` anyway: every end of an access
  // does. Without a time limit, so nobody repeats a package. A second container then finds the accounts of the next package.
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('auth.service_accounts.takeover', 0))`;
  await tx`SELECT set_config('lock_timeout', ${`${LOCK_WAIT_MS}ms`}, true)`;
  const accounts = await nextAccounts(tx, source);
  if (!accounts.length) return NOTHING;
  const objects = await objectsToday(tx, source, [...new Set(accounts.map((account) => account.object_before))]);
  const gone = accounts.filter((account) => !objects.get(account.object_before));
  if (gone.length) {
    // On their own, and the rest in the next package. The deletion waits for open changes of access, and none of them may
    // wait for this transaction, for example for an object that got a grant here. New changes wait until the commit.
    for (const account of gone) await naming(failedAt(source, account), () => nameEnd(tx, source, account));
    // Their memberships, keys and access go with them. The table of the memberships first: an open change of access holds
    // it, and can still wait for `auth.rail_state`, which the end of an access locks here.
    await tx`LOCK TABLE auth.service_account_groups IN ROW EXCLUSIVE MODE`;
    await tx`DELETE FROM auth.service_accounts WHERE id = ANY(${toPgUuidArray(gone.map(({ id }) => id))}::uuid[])`;
    return { accounts: gone.length, objectMissing: gone.length };
  }
  for (const account of accounts)
    await naming(failedAt(source, account), () => takeOverAccount(tx, source, objects.get(account.object_before)!, account));
  return { accounts: accounts.length, objectMissing: 0 };
};

const runPackage = async (db: SQL, source: Source): Promise<Done> => {
  const started = performance.now();
  for (;;) {
    try {
      return await db.begin((tx) => takeOverPackage(tx, source));
    } catch (error) {
      if (!(error instanceof AccessMutationBusyError) && !isLockConflict(error)) throw error;
      if (performance.now() - started >= GIVE_UP_AFTER_MS)
        throw new Error(
          `The service accounts of ${source.appId}.${source.before.type} could not be taken over, because other transactions blocked them for ${GIVE_UP_AFTER_MS / 60_000} minutes: ${errorText(error)}. The next start goes on here`,
          { cause: withoutDatabaseValues(error) },
        );
      await Bun.sleep(PAUSE_MS);
    }
  }
};

/**
 * Takes over the service accounts and API keys that this application gave its objects before Cloud kept one account for
 * each key. Until then they wait and nobody can sign in with them. Call it in the setup of the application for each type,
 * after its own migrations, with the capabilities that declare `serviceAccounts` at the type.
 *
 * Every valid key gets an account of its own at the object as Cloud knows it today. The access of this account is the lower
 * of the old grant and the old scopes, and never more. Like every account of an object it also reads what is public, and
 * only reads it. What was taken over once stays as it is, so call it at every start: it then finds only what the application
 * created the old way since. It takes over a limited number of objects in each transaction. If one fails, it throws, and the
 * next start goes on there.
 */
export const takeOverServiceAccounts = async <const Definitions extends Pick<CapabilityDefinitions, "types">>(
  capabilities: Definitions,
  type: Extract<keyof NonNullable<Definitions["types"]>, string>,
  before: ServiceAccountsBefore,
): Promise<void> => {
  const { appId } = connections();
  const declaration = capabilities.types?.[type]?.serviceAccounts;
  if (!declaration) throw new Error(`The type ${appId}.${type} declares no serviceAccounts`);
  // The accounts from before at this name could belong to either type, and people have created others there since.
  if (before.type !== type && Object.hasOwn(capabilities.types ?? {}, before.type))
    throw new Error(
      `The accounts of ${appId}.${type} cannot come from "${before.type}", because that is another type of ${appId} today. Check \`type\`: it is the resourceType with which ${appId} created the accounts of ${appId}.${type}`,
    );
  if (!declaration.grants && Object.values(before.scopes ?? {}).some((level) => level !== declaration.levels[0]))
    throw new Error(
      `Without grants every scope of ${appId}.${type} has to give ${declaration.levels[0]}, the level that the type declares`,
    );
  if (!declaration.grants && !before.scopes)
    throw new Error(`Without grants name the scopes that opened ${appId}.${type}. All other keys end.`);
  const source: Source = { appId, type, declaration, before };
  const started = performance.now();
  const [found] = await sql<
    { waiting: number }[]
  >`SELECT count(*)::int AS waiting FROM auth.service_accounts a WHERE ${waitingAccounts(source)}`;
  const waiting = found?.waiting ?? 0;
  const about = { type: `${appId}.${type}` };
  if (waiting)
    log.info(
      "Taking over service accounts from before. This can take minutes. A restart does no harm: it goes on where this start stopped",
      {
        ...about,
        accounts: waiting,
      },
    );
  let accounts = 0;
  let deletedBecauseObjectIsMissing = 0;
  let reported = started;
  for (let done = await runPackage(sql, source); done.accounts > 0; done = await runPackage(sql, source)) {
    accounts += done.accounts;
    deletedBecauseObjectIsMissing += done.objectMissing;
    if (performance.now() - reported < PROGRESS_EVERY_MS) continue;
    reported = performance.now();
    log.info("Still taking over service accounts from before", { ...about, done: accounts, accounts: waiting });
  }
  // A second container may have taken over some of them meanwhile.
  if (waiting || accounts)
    log.info("Took over service accounts from before", {
      ...about,
      accounts,
      deletedBecauseObjectIsMissing,
      seconds: Math.round((performance.now() - started) / 1000),
    });
};
