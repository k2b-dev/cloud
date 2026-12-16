import type { ServiceAccount } from "../services/service-accounts";
import type { InvocationProvenance, RequestActor, RequestAuthority } from "./middleware/auth";
import { hasPermission, PERMISSION_LEVELS, type PermissionLevel } from "./services/access";

/**
 * Interpret raw credential facts only when they become a permission ceiling.
 * Own-user read marks and reproducible derived data are read-side effects: the credential
 * owner’s read receipts and rebuildable caches may change during reads, provided they grant
 * no authority, credentials, content or decisions. A read may also persist a short-lived transfer
 * ticket for the same authority that grants no more than read on the requested object.
 * Provenance used for later authorization decisions is excluded.
 */
export const credentialScopeCeiling = (
  input: {
    credentialKind: InvocationProvenance["credentialKind"];
    accountKind: ServiceAccount["kind"] | undefined;
    scopes: readonly string[];
  },
  appId: string | null,
): PermissionLevel => {
  if (input.credentialKind === "api_key" && input.accountKind === "user_delegated" && input.scopes.length === 0) return "admin";
  return PERMISSION_LEVELS.reduce<PermissionLevel>(
    (level, candidate) =>
      input.scopes.some((scope) => scope === candidate || (appId !== null && (scope === `${appId}:${candidate}` || scope === `${appId}:*`)))
        ? candidate
        : level,
    "none",
  );
};

/** Actors retain raw scopes for durable authorization; invocation provenance identifies their source. */
export const actorCredentialScopeCeiling = (input: RequestActor | RequestAuthority, appId: string | null): PermissionLevel => {
  const actor = "actor" in input ? input.actor : input;
  if (actor.kind === "user") {
    const authority = "actor" in input ? input : undefined;
    if (!actor.oauthScopes && actor.delegation?.credentialKind !== "oauth" && authority?.credentialKind !== "oauth") return "admin";
    const scopes = actor.oauthScopes ?? authority?.scopes ?? [];
    return credentialScopeCeiling({ credentialKind: "oauth", accountKind: undefined, scopes }, appId);
  }
  return credentialScopeCeiling(
    {
      credentialKind: actor.delegation?.credentialKind ?? (actor.credentialId ? "api_key" : "oauth"),
      accountKind: actor.serviceAccount.kind,
      scopes: actor.scopes,
    },
    appId,
  );
};

/** API key levels are ordered; OAuth scope names retain their exact membership semantics. */
export const hasCredentialScope = (authority: RequestAuthority | undefined, appId: string, ...required: PermissionLevel[]): boolean => {
  if (!authority) return true;
  const kind = authority.credentialKind === "invocation" ? authority.actor.delegation?.credentialKind : authority.credentialKind;
  if (kind === "oauth") return required.some((scope) => authority.scopes.includes(scope));
  if (kind !== "api_key") return true;
  const ceiling = credentialScopeCeiling(
    {
      credentialKind: kind,
      accountKind: authority.actor.kind === "service_account" ? authority.actor.serviceAccount.kind : undefined,
      scopes: authority.scopes,
    },
    appId,
  );
  return required.some((scope) => hasPermission(ceiling, scope));
};
