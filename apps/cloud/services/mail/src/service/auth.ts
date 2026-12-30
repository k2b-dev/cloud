import { type AccessSubject, actorCredentialScopeCeiling, type PermissionLevel, type RequestActor } from "@k2b/cloud/server";
import { MAIL_APP_ID, MAILBOX_RESOURCE_TYPE } from "../app-identity";
import type { ActorRef } from "../contracts";

export type MailRequestContext = {
  actor: RequestActor;
  accessSubject: AccessSubject;
  requestId?: string | null;
  locale?: string;
  signal?: AbortSignal;
};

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

export const userBackedActor = (context: MailRequestContext) =>
  context.actor.kind === "user" ? context.actor.user : context.actor.delegatedUser;

/** Whose personal Mail state a request reads and changes: its person, or a service account acting without one. */
export type PersonalPrincipal = { kind: "user" | "service_account"; id: string };

export const personalPrincipal = (context: MailRequestContext): PersonalPrincipal => {
  const user = userBackedActor(context);
  if (user) return { kind: "user", id: user.id };
  if (context.actor.kind === "service_account") return { kind: "service_account", id: context.actor.serviceAccount.id };
  throw new Error("Mail request actor has no personal principal");
};

export const isPlatformAdmin = (context: MailRequestContext): boolean => userBackedActor(context)?.roles.includes("admin") ?? false;

export const isResourceBoundToMailbox = (context: MailRequestContext, mailboxId: string): boolean => {
  if (context.actor.kind !== "service_account" || context.actor.serviceAccount.kind !== "resource_bound") return true;
  return (
    context.actor.serviceAccount.appId === MAIL_APP_ID &&
    context.actor.serviceAccount.resourceType === MAILBOX_RESOURCE_TYPE &&
    context.actor.serviceAccount.resourceId === mailboxId
  );
};

export const capByCredentialScopes = (context: MailRequestContext, permission: PermissionLevel): PermissionLevel => {
  return minPermission(permission, actorCredentialScopeCeiling(context.actor, MAIL_APP_ID));
};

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
  if (context.actor.kind === "user") return { kind: "user", userId: context.actor.user.id };
  return {
    kind: "service_account",
    serviceAccountId: context.actor.serviceAccount.id,
    delegatedUserId: context.actor.delegatedUser?.id ?? null,
  };
};

export const auditActorFromRequest = (context: MailRequestContext) => {
  const user = userBackedActor(context);
  return {
    userId: user?.id ?? null,
    uid: user?.uid ?? null,
    provider: user?.provider ?? null,
    roles: user?.roles ?? [],
  };
};
