import type { InvocationProvenance, RequestActor, RequestAuthority, SignInLimit } from "./middleware/auth";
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
    /**
     * `null`: there are no scopes that set a limit. Only an API key can be like that, and a mandate for an account that acts
     * with all rights of its person, where the policy of the mandate is the limit.
     */
    scopes: readonly string[] | null;
  },
  appId: string | null,
): PermissionLevel => {
  if ((input.credentialKind === "api_key" || input.credentialKind === "mandate") && input.scopes === null) return "admin";
  const scopes = input.scopes ?? [];
  return PERMISSION_LEVELS.reduce<PermissionLevel>(
    (level, candidate) =>
      scopes.some((scope) => scope === candidate || (appId !== null && (scope === `${appId}:${candidate}` || scope === `${appId}:*`)))
        ? candidate
        : level,
    "none",
  );
};

/**
 * The scopes with which the credential signed in: `null` for an API key without scopes of its own, and under a mandate for
 * an account that acts with all rights of its person. An actor whose list was narrowed afterwards keeps the narrower list.
 */
export const signedInScopes = ({ actor, scopes }: Pick<RequestAuthority, "actor" | "scopes">): string[] | null =>
  actor.kind === "service_account" && actor.unscoped && actor.scopes.length === 0 && scopes.length === 0 ? null : scopes;

/** An API key without scopes of its own sets no limit, so only the access of its account counts. An empty list allows nothing. */
export const isUnlimitedApiKey = (authority: RequestAuthority): boolean => {
  const { actor } = authority;
  const kind = authority.credentialKind === "invocation" ? actor.delegation?.credentialKind : authority.credentialKind;
  return kind === "api_key" && signedInScopes(authority) === null;
};

/**
 * Actors retain raw scopes for durable authorization; invocation provenance identifies their source. Under a mandate the
 * limit of the sign-in that gave the order counts too, and the narrower one wins.
 */
export const actorCredentialScopeCeiling = (input: RequestActor | RequestAuthority, appId: string | null): PermissionLevel => {
  const limit = ("actor" in input ? input.actor : input).delegation?.signInLimit;
  const ceiling = ownScopeCeiling(input, appId);
  if (!limit) return ceiling;
  const limited = credentialScopeCeiling({ credentialKind: limit.kind, scopes: limit.scopes }, appId);
  return hasPermission(ceiling, limited) ? limited : ceiling;
};

const ownScopeCeiling = (input: RequestActor | RequestAuthority, appId: string | null): PermissionLevel => {
  const actor = "actor" in input ? input.actor : input;
  if (actor.kind === "user") {
    const authority = "actor" in input ? input : undefined;
    if (!actor.oauthScopes && actor.delegation?.credentialKind !== "oauth" && authority?.credentialKind !== "oauth") return "admin";
    const scopes = actor.oauthScopes ?? authority?.scopes ?? [];
    return credentialScopeCeiling({ credentialKind: "oauth", scopes }, appId);
  }
  return credentialScopeCeiling(
    {
      credentialKind: actor.delegation?.credentialKind ?? (actor.credentialId ? "api_key" : "oauth"),
      scopes: signedInScopes({ actor, scopes: actor.scopes }),
    },
    appId,
  );
};

/** API key levels are ordered; OAuth scope names retain their exact membership semantics. */
export const hasCredentialScope = (authority: RequestAuthority | undefined, appId: string, ...required: PermissionLevel[]): boolean => {
  if (!authority) return true;
  const { delegation } = authority.actor;
  if (!signInLimitAllows(delegation?.signInLimit, appId, ...required)) return false;
  const kind = authority.credentialKind === "invocation" ? delegation?.credentialKind : authority.credentialKind;
  return (kind !== "oauth" && kind !== "api_key") || scopesInclude({ kind, scopes: signedInScopes(authority) }, appId, required);
};

/** Asks the limit of the sign-in from which an order came as `hasCredentialScope` would ask that sign-in. No limit allows everything. */
export const signInLimitAllows = (limit: SignInLimit | undefined, appId: string, ...required: PermissionLevel[]): boolean =>
  !limit || scopesInclude(limit, appId, required);

const scopesInclude = (
  signIn: { kind: SignInLimit["kind"]; scopes: readonly string[] | null },
  appId: string,
  required: readonly PermissionLevel[],
): boolean => {
  if (signIn.kind === "oauth") return required.some((scope) => signIn.scopes?.includes(scope));
  const ceiling = credentialScopeCeiling({ credentialKind: signIn.kind, scopes: signIn.scopes }, appId);
  return required.some((scope) => hasPermission(ceiling, scope));
};
