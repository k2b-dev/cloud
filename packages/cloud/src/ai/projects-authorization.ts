import type { Result, ServiceError } from "@k2b/stdlib";
import type { SQL } from "bun";
import { canBecomeFirstManager } from "../access/managers";
import {
  isAccountOfObject,
  isCodeAccount,
  isOrganizationAccount,
  isOwnAccountOfPerson,
  isSignInAccountOfApp,
} from "../access/service-account-facts";
import type { AccessSubject, RequestActor, RequestAuthority, ServiceAccountRequestActor } from "../server";
import { actorCredentialScopeCeiling } from "../server/credential-scope";
import { hasPermission, type PermissionLevel } from "../server/services/access";
import { createPermissionContext, freezeSnapshot, type PermissionContext } from "../server/services/permission-context";

/** Resource operations retain the actor's credential alongside the grant subject. */
const entry = Symbol("AI resource entry");
export type AiResourceContext = {
  actor: RequestActor;
  accessSubject: AccessSubject;
  [entry]?: { permissions: PermissionContext; signal?: AbortSignal };
};

/** Direct callers can supply the original actor and subject without HTTP metadata. */
export const authorityFor = (subject: AiResourceContext): RequestAuthority => {
  const { actor, accessSubject } = subject;
  if (isAuthority(subject)) {
    const { credentialKind, scopes, credentialProof } = subject;
    return { actor, accessSubject, credentialKind, scopes, ...(credentialProof ? { credentialProof } : {}) };
  }
  return {
    actor,
    accessSubject,
    credentialKind: actor.delegation
      ? "invocation"
      : actor.kind === "user"
        ? actor.oauthScopes
          ? "oauth"
          : "session"
        : actor.credentialId
          ? "api_key"
          : "oauth",
    scopes: actor.kind === "user" ? [...(actor.oauthScopes ?? [])] : actor.scopes,
  };
};
const isAuthority = (subject: AiResourceContext | RequestAuthority): subject is RequestAuthority =>
  "credentialKind" in subject && "scopes" in subject;

// Core hosts the Project and Skill APIs for people. Independent machines use global
// resource scopes or the installed Skill broker, which checks its owning app separately.
export const aiResourceApp = (subject: AiResourceContext) => (subject.accessSubject?.type === "user" ? "core" : undefined);

/** Keep decisions on this entry only. Copying an identity for a new subject must never copy the cache. */
export function aiResourceEntry(subject: AiResourceContext, signal?: AbortSignal): RequestAuthority {
  const authority = authorityFor(subject);
  const snapshot = structuredClone(authority);
  Object.defineProperty(snapshot, entry, {
    value: { permissions: createPermissionContext(authority, { signal, app: aiResourceApp(authority) }), signal },
  });
  return freezeSnapshot(snapshot);
}

export const aiPermissions = (subject: AiResourceContext, db?: SQL) =>
  (!db && subject[entry]?.permissions) ||
  createPermissionContext(authorityFor(subject), { db, signal: subject[entry]?.signal, app: aiResourceApp(subject) });

export const aiResourceAccessSubject = (subject: AiResourceContext | null): AccessSubject | null => subject?.accessSubject ?? null;

/** The account of an object, or of a person who gave it rights of its own: it uses what others share with it. */
const onlyUsesShares = ({ serviceAccount }: ServiceAccountRequestActor): boolean =>
  isAccountOfObject(serviceAccount) || isOwnAccountOfPerson(serviceAccount);

/** The most that this sign-in may do with a Skill. An account that only uses what others share never manages one. */
export const aiResourcePermissionCap = (subject: AiResourceContext | null): PermissionLevel => {
  if (!subject?.actor || !subject.accessSubject) return "none";
  const { actor, accessSubject } = subject;
  if (actor.kind === "user") {
    return accessSubject.type === "user" && accessSubject.userId === actor.user.id
      ? actorCredentialScopeCeiling(authorityFor(subject), aiResourceApp(subject) ?? null)
      : "none";
  }
  if (actor.delegatedUser) {
    return accessSubject.type === "user" && accessSubject.userId === actor.delegatedUser.id
      ? actorCredentialScopeCeiling(authorityFor(subject), aiResourceApp(subject) ?? null)
      : "none";
  }
  const account = actor.serviceAccount;
  if (accessSubject.type !== "service_account" || accessSubject.serviceAccountId !== account.id) return "none";
  // It uses only the Skills that apps bring along.
  if (isSignInAccountOfApp(account)) return "none";
  const ceiling = actorCredentialScopeCeiling(authorityFor(subject), null);
  if (onlyUsesShares(actor)) return ceiling === "admin" ? "write" : ceiling;
  return isOrganizationAccount(account) || isCodeAccount(account) ? ceiling : "none";
};

/** Projects stay closed to the accounts that only use what others share with them. */
export const aiProjectPermissionCap = (subject: AiResourceContext | null): PermissionLevel =>
  subject?.actor?.kind === "service_account" && onlyUsesShares(subject.actor) ? "none" : aiResourcePermissionCap(subject);

export const capAiResourcePermission = (granted: PermissionLevel, subject: AiResourceContext | null): PermissionLevel => {
  const cap = aiResourcePermissionCap(subject);
  return hasPermission(granted, cap) ? cap : granted;
};

export class AiResourceCredentialError extends Error {
  constructor() {
    super("The credential does not permit creating Projects or Skills.");
    this.name = "AiResourceCredentialError";
  }
}

/** Cloud refuses this grant, such as "Manage" for the account of another object. The answer is `refusal` as it is. */
export class AiAccessRefusedError extends Error {
  constructor(readonly refusal: ServiceError) {
    super(refusal.message);
    this.name = "AiAccessRefusedError";
  }
}

/** Whether the level changed. False stands for an entry that is gone. */
export const accessChanged = (result: Result<unknown>): boolean => {
  if (!result.ok && result.error.status !== 404) throw new AiAccessRefusedError(result.error);
  return result.ok;
};

export const requireAiResourceCreation = (subject: AiResourceContext): void => {
  if (!hasPermission(aiResourcePermissionCap(subject), "write") || !canBecomeFirstManager(subject.actor))
    throw new AiResourceCredentialError();
};
