import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQLQuery, TransactionSQL } from "bun";
import { isCodeAccount, usesOwnerRights } from "../access/service-account-facts";
import type { ObjectServiceAccountLevel, ServiceAccountObject } from "../contracts/object-service-accounts";
import { wakeIdentityAccessChanged } from "../events/app-access";
import { requestCaller } from "../server/caller";
import { actorCredentialScopeCeiling } from "../server/credential-scope";
import { isInPerson } from "../server/in-person";
import { accountNotAvailable, grantRefusal, lockAccessMutationAuthority } from "../server/services/access";
import { signInAccountOfAppSql } from "./accounts/group-sql";
import type { ManagedObject, ObjectServiceAccountCaller, ObjectServiceAccountType } from "./object-service-account-grants";
import { levelNotOffered, objectNotFound, objectOf, readAgain } from "./object-service-accounts";
import { inAuditedTransaction, orRefuse, refuse } from "./service-account-credentials";
import { type ServiceAccountFactsRow, type ServiceAccountStatus, serviceAccountFacts, serviceAccountFactsSql } from "./service-accounts";

/** The level of the account at the object itself, or null. It can still get there another way, such as through a group. */
export type ObjectServiceAccountAccess = { level: ObjectServiceAccountLevel | null };

/** For one lock. After the wait for the directory, the whole change still answers within the time of a request. */
const LOCK_WAIT_MS = 2_000;

const onlyInPerson = (): ServiceError => ({
  code: "ONLY_IN_PERSON",
  status: 403,
  message:
    "Only a person can see or change the access of a service account here, and a program or an agent cannot do it for them. Do this in the browser or in the mobile app.",
});
const mustManage = () =>
  err.forbidden("Only a person who manages this object can see or change the access of a service account. Ask someone who manages it.");

const accountRefused = (code: string, message: string): ServiceError => ({ code, status: 400, message });
const belongsHere = () =>
  accountRefused(
    "SERVICE_ACCOUNT_OF_THIS_OBJECT",
    "This service account belongs to this object. Change it with the service accounts of the object.",
  );
const needsNoAccess = () =>
  accountRefused(
    "SERVICE_ACCOUNT_USES_OWNER_RIGHTS",
    "This service account has all rights of the person it belongs to, so it needs no access of its own.",
  );
const objectHasEnded = () =>
  accountRefused("SERVICE_ACCOUNT_OBJECT_ENDED", "The object of this service account no longer exists, so the account cannot get access.");
const isWaiting = () =>
  accountRefused("SERVICE_ACCOUNT_WAITING", "This service account waits until its application takes it over, so it cannot get access yet.");
const isDisabled = () =>
  accountRefused(
    "SERVICE_ACCOUNT_NOT_ACTIVE",
    "This service account is disabled, so it cannot get access. An administrator can enable it.",
  );
const cannotManage = (levels: readonly ObjectServiceAccountLevel[]) => {
  const left = levels.filter((level) => level !== "admin");
  return accountRefused(
    "SERVICE_ACCOUNT_CANNOT_MANAGE",
    `Cloud or an application looks after this service account, so it cannot manage this object. ${
      left.length ? `It can get: ${left.join(", ")}.` : "This object offers no other level, so the account cannot get access here."
    }`,
  );
};

/**
 * Locks the object and decides whether this caller may see and change the access of accounts at it. Whoever may not see
 * the object learns only that it does not exist, whatever account they name.
 */
const lockManaged = async (
  tx: TransactionSQL,
  type: ObjectServiceAccountType,
  object: ServiceAccountObject,
  caller: ObjectServiceAccountCaller,
): Promise<Result<ManagedObject>> => {
  await tx`SELECT set_config('lock_timeout', ${`${LOCK_WAIT_MS}ms`}, true)`;
  const locked = await type.lock(tx, object, caller);
  if (!locked.ok) return locked;
  if (!locked.data || actorCredentialScopeCeiling(caller.authority, type.appId) === "none") return fail(objectNotFound());
  if (!isInPerson(caller.authority)) return fail(onlyInPerson());
  return locked.data.managed ? ok(locked.data.managed) : fail(mustManage());
};

type AccountRow = ServiceAccountFactsRow & {
  id: string;
  name: string;
  handle: string | null;
  status: ServiceAccountStatus;
  signs_app_in: boolean;
};

/** The accounts that a caller hears anything about: all except those of other people. */
const knownTo = (tx: TransactionSQL, { authority }: ObjectServiceAccountCaller) =>
  tx`(sa.owned_by_user_id IS NULL OR sa.owned_by_user_id = ${requestCaller(authority).person?.id ?? null}::uuid)`;

/**
 * The account if it exists and is `among`. Ask for it before the application: an account of another person, one that has
 * ended and an unknown id then get the same answer, however the application keeps its grants. The id of the answer is the
 * one that Cloud stores, because a request can write it in capitals.
 */
const findAccount = async (tx: TransactionSQL, id: string, among: SQLQuery, lock = false): Promise<AccountRow | undefined> => {
  // It never waits here: a person or an account that is being deleted holds the row and then waits for the directory,
  // which this change holds. Only a row that is `among` gets the lock, so a held one of another person does not show.
  const [account] = await tx<AccountRow[]>`SELECT sa.id, sa.name, sa.handle, sa.status, ${serviceAccountFactsSql()},
      ${signInAccountOfAppSql(tx`sa`)} AS signs_app_in
    FROM auth.service_accounts sa WHERE sa.id = ${id}::uuid AND ${among} ${lock ? tx`FOR SHARE NOWAIT` : tx``}`;
  return account;
};

const isOfObject = (account: AccountRow, { ref }: ServiceAccountObject) =>
  account.owned_by_type === ref.type && account.owned_by_id === ref.id;

/**
 * What the history calls the account. The name of a Code account says where its Code belongs, and the name of a person's
 * account goes with that person, so neither stays in an entry.
 */
const labelOf = (account: AccountRow) => {
  const facts = serviceAccountFacts(account);
  if (isCodeAccount(facts)) return account.handle;
  return facts.owner.kind === "person" ? null : account.name;
};

/**
 * Why this account cannot get this level at the object, or null. It may tell the kind of the account and nothing else about
 * it. Ask only about an account that the caller may hear about.
 */
const refusalFor = async (
  tx: TransactionSQL,
  account: AccountRow,
  type: ObjectServiceAccountType,
  object: ServiceAccountObject,
  level: ObjectServiceAccountLevel,
): Promise<ServiceError | null> => {
  if (usesOwnerRights(serviceAccountFacts(account))) return needsNoAccess();
  if (account.status !== "active") {
    const [ended] = await tx`SELECT 1 FROM auth.ended_resources WHERE type = ${account.owned_by_type} AND id = ${account.owned_by_id}`;
    if (ended) return objectHasEnded();
    return account.status === "waiting" ? isWaiting() : isDisabled();
  }
  if (level === "admin" && account.managed_by_app !== null && !account.signs_app_in) return cannotManage(type.levels);
  const refused = grantRefusal({ ...account, managed: false, own_of_person: account.owned_by_user_id !== null }, level, object.ref);
  return refused && !refused.ok ? refused.error : null;
};

const levelAt = async (tx: TransactionSQL, type: ObjectServiceAccountType, object: ServiceAccountObject, id: string) =>
  (await type.readLevels(tx, object, [id])).get(id) ?? null;

const read = (type: ObjectServiceAccountType, objectId: string, accountId: string, caller: ObjectServiceAccountCaller) => {
  const object = objectOf(type, objectId);
  return readAgain(async (tx): Promise<Result<ObjectServiceAccountAccess>> => {
    const managed = await lockManaged(tx, type, object, caller);
    if (!managed.ok) return managed;
    const account = await findAccount(tx, accountId, knownTo(tx, caller));
    return account ? ok({ level: await levelAt(tx, type, object, account.id) }) : accountNotAvailable();
  });
};

/** Gives the account exactly this level at the object, or takes its access there away with `null`. */
const change = async (
  type: ObjectServiceAccountType,
  objectId: string,
  accountId: string,
  caller: ObjectServiceAccountCaller,
  level: ObjectServiceAccountLevel | null,
): Promise<Result<ObjectServiceAccountAccess>> => {
  const object = objectOf(type, objectId);
  const { person } = requestCaller(caller.authority);
  if (!person || !isInPerson(caller.authority)) {
    // Nothing changes. Only whether they may see the object decides what the refusal says.
    const refused = await readAgain((tx) => lockManaged(tx, type, object, caller));
    return refused.ok ? fail(onlyInPerson()) : refused;
  }
  if (level !== null && !type.levels.includes(level)) return fail(levelNotOffered());

  let changed = false;
  const done = await inAuditedTransaction<ObjectServiceAccountAccess>(
    {
      action: level === null ? "service_account.access.remove" : "service_account.access.set",
      actor: person,
      // In the spelling that Cloud stores, so that a history also finds the account of a refused attempt.
      target: { type: "service_account", id: accountId.toLowerCase(), label: null },
      metadata: { appId: type.appId, resourceType: type.localType, resourceId: objectId, level },
      requestId: caller.requestId,
    },
    async (tx) => {
      // The person and the groups first, so that nobody takes "Manage" away between the check and the commit.
      if (!(await lockAccessMutationAuthority({ subject: caller.authority.accessSubject }, tx)))
        return refuse(err.forbidden("This account cannot change access."));
      const managed = orRefuse(await lockManaged(tx, type, object, caller));
      let account = await findAccount(tx, accountId, knownTo(tx, caller), true);
      // Whoever manages the object sees every account with a level there and can take it away.
      if (!account && level === null && (await levelAt(tx, type, object, accountId.toLowerCase())))
        account = await findAccount(tx, accountId, tx`TRUE`, true);
      if (!account) return orRefuse(accountNotAvailable());
      if (isOfObject(account, object)) return refuse(belongsHere());
      const refusal = level === null ? null : await refusalFor(tx, account, type, object, level);
      if (refusal) return refuse(refusal);

      const before = await levelAt(tx, type, object, account.id);
      if (before === level) return { data: { level: before }, unchanged: true };
      orRefuse(level === null ? await managed.removeLevel(account.id) : await managed.setLevel(account.id, level));
      const after = await levelAt(tx, type, object, account.id);
      changed = true;
      return {
        data: { level: after },
        target: { id: account.id, label: labelOf(account) },
        metadata: { level: after, previousLevel: before },
      };
    },
  );
  if (done.ok && changed) wakeIdentityAccessChanged();
  return done;
};

/**
 * Behind the routes that give an account from elsewhere access to an object. Only a person who manages the object and acts
 * themselves may use them, so a program or an agent never extends what an account reaches.
 */
export const objectServiceAccountAccess = {
  read,
  set: change,
  remove: (type: ObjectServiceAccountType, objectId: string, accountId: string, caller: ObjectServiceAccountCaller) =>
    change(type, objectId, accountId, caller, null),
};
