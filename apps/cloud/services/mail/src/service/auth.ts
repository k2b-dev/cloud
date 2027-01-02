import {
  type AccessSubject,
  actorCredentialScopeCeiling,
  type PermissionLevel,
  type RequestActor,
  type RequestAuthority,
  type RequestCaller,
  requestCaller,
} from "@k2b/cloud/server";
import { MAIL_APP_ID } from "../app-identity";
import type { ActorRef } from "../contracts";

export type MailRequestContext = {
  actor: RequestActor;
  accessSubject: AccessSubject;
  requestId?: string | null;
  locale?: string;
  signal?: AbortSignal;
};

/** For code that builds a request from the caller's: it has to say every field, so the language or a field added later is never dropped. */
export type WholeMailRequest = { [Field in keyof Required<MailRequestContext>]: MailRequestContext[Field] };

type DurableCredentialSnapshot = {
  scopes: string[];
  credentialId: string | null;
  credentialExpiresAt: string | null;
};

const PERMISSION_RANK: Record<PermissionLevel, number> = {
  none: 0,
  read: 1,
  write: 2,
  admin: 3,
};

const minPermission = (left: PermissionLevel, right: PermissionLevel): PermissionLevel =>
  PERMISSION_RANK[left] <= PERMISSION_RANK[right] ? left : right;

/**
 * The refusal for a caller that can never use something made for people. A 400, not a 403: no grant changes it, and Cloud
 * reads a 403 as a missing right, so Code would offer to give access. Code receives only the error code and status, and
 * the Code page puts `ONLY_FOR_PEOPLE` into words. `subject` picks Mail's own sentence.
 */
export const onlyForPeople = (subject: "reminders" | "acknowledgement", message: string) => ({
  code: "ONLY_FOR_PEOPLE" as const,
  status: 400 as const,
  message,
  subject,
});

/**
 * The request in the form in which Cloud reads it, made from what Mail's services keep of it. They do not keep the sign-in,
 * and its scopes stand in the actor, where `actorCredentialScopeCeiling()` reads them.
 */
export const projectedAuthority = ({ actor, accessSubject }: MailRequestContext): RequestAuthority => ({
  actor,
  accessSubject,
  credentialKind: "invocation",
  scopes: [],
});

/** Which account acts, and the person whose rights apply. Without the sign-in, which the services do not keep. */
export const callerOf = (context: MailRequestContext): Pick<RequestCaller, "account" | "person"> =>
  requestCaller(projectedAuthority(context));

/** The person whose rights apply: signed in themselves, or through a program with all their rights. Null for an account with rights of its own. */
export const userBackedActor = (context: MailRequestContext) => callerOf(context).person;

/**
 * Whose personal Mail state a request reads and changes: hidden and pinned mailboxes, saved views and "Mine". It belongs to
 * whoever has the rights: the person, also for a program with all rights of this person, or an account with its own rights.
 */
export type PersonalPrincipal = { kind: "user" | "service_account"; id: string };

export const personalPrincipal = ({ accessSubject }: Pick<MailRequestContext, "accessSubject">): PersonalPrincipal =>
  accessSubject.type === "user"
    ? { kind: "user", id: accessSubject.userId }
    : { kind: "service_account", id: accessSubject.serviceAccountId };

/** Who acts, as a history stores it: the person in the browser, or the account of the program. It says nothing about rights. */
export const actingAccount = (context: MailRequestContext): PersonalPrincipal => {
  const { account } = callerOf(context);
  return { kind: account.kind === "person" ? "user" : account.kind, id: account.id };
};

export const isPlatformAdmin = (context: MailRequestContext): boolean => userBackedActor(context)?.roles.includes("admin") ?? false;

export const capByCredentialScopes = (context: MailRequestContext, permission: PermissionLevel): PermissionLevel => {
  return minPermission(permission, actorCredentialScopeCeiling(context.actor, MAIL_APP_ID));
};

/** Reads the key and the end that the actor carries for this very call. `requestCaller` names the end of the original sign-in, which can be later. */
export const durableCredentialSnapshot = (context: MailRequestContext): DurableCredentialSnapshot | null => {
  if (context.actor.kind === "user") return { scopes: [], credentialId: null, credentialExpiresAt: null };
  const credentialId = context.actor.credentialId ?? null;
  // Beside the session of its person an account may send as long as this sign-in lasts, not only during the short call.
  const { delegation } = context.actor;
  const credentialExpiresAt =
    (delegation?.credentialKind === "session" ? delegation.credentialExpiresAt : context.actor.credentialExpiresAt) ?? null;
  const expiresAt = credentialExpiresAt ? Date.parse(credentialExpiresAt) : null;
  if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= Date.now())) return null;
  if (!credentialId && expiresAt === null) return null;
  // Under a mandate for an account with all rights of its person there is no list: the policy was the limit. Later an empty
  // list allows nothing, so the level is stored. A key without scopes stays empty, because the key itself is read again.
  const level = actorCredentialScopeCeiling(context.actor, MAIL_APP_ID);
  const scopes = !credentialId && context.actor.scopes.length === 0 && level !== "none" ? [level] : [...context.actor.scopes];
  return { scopes, credentialId, credentialExpiresAt };
};

export const actorRefFromRequest = (context: MailRequestContext): ActorRef => {
  const { kind, id } = actingAccount(context);
  if (kind === "user") return { kind, userId: id };
  const rights = personalPrincipal(context);
  return { kind, serviceAccountId: id, delegatedUserId: rights.kind === "user" ? rights.id : null };
};

/** The person whose rights and name stand behind a stored actor: nobody for an account with rights of its own. */
export const personOfActor = (actor: ActorRef): string | null =>
  actor.kind === "user" ? actor.userId : actor.kind === "service_account" ? actor.delegatedUserId : null;

export const auditActorFromRequest = (context: MailRequestContext) => {
  const user = userBackedActor(context);
  return {
    userId: user?.id ?? null,
    uid: user?.uid ?? null,
    provider: user?.provider ?? null,
    roles: user?.roles ?? [],
  };
};
