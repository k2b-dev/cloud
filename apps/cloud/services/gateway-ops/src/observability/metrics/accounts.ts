import type { ObjectServiceAccountsDeclaration, ServiceAccountsBefore } from "@k2b/cloud";
import { actorCredentialScopeCeiling, hasPermission, objectOfAccount, type RequestAuthority, requestCaller } from "@k2b/cloud/server";
import { accounts } from "@k2b/cloud/services";
import { ok } from "@k2b/stdlib";

/** The metrics are one object with a fixed ID. They exist as long as the installation, so their accounts never end with them. */
export const METRICS_REF = { type: "gateway-ops.metrics", id: "cloud" } as const;

/** Belonging to the metrics is the whole right to read them, so this has no `grants`. */
export const metricsServiceAccounts: ObjectServiceAccountsDeclaration = {
  levels: ["read"],
  authorize: async (tx, { id }, { authority }) => {
    if (id !== METRICS_REF.id) return ok(null);
    const { person, credential } = requestCaller(authority);
    // The Cloud app on a phone administers nothing. For everyone else the role is read again and held, so somebody who
    // loses it meanwhile cannot create an account any more.
    const administrator =
      person !== null &&
      credential?.kind !== "mobile" &&
      (await accounts.users.hasInstallationAdminInTransaction({ kind: "user", user: person }, tx));
    return ok({ id: METRICS_REF.id, level: administrator ? "admin" : "none" });
  },
};

/**
 * An administrator who signed in directly, or an account of the metrics with its API key. Every other account is refused,
 * also one that uses all rights of an administrator, and an OAuth client at an account of the metrics.
 */
export const canReadMetrics = (authority: RequestAuthority): boolean => {
  const { account, person, credential } = requestCaller(authority);
  if (account.kind === "person") return person?.roles.includes("admin") === true;
  const object = objectOfAccount(authority);
  return (
    object?.type === METRICS_REF.type &&
    object.id === METRICS_REF.id &&
    credential?.kind === "api_key" &&
    hasPermission(actorCredentialScopeCeiling(authority, "gateway-ops"), "read")
  );
};

/** Tokens from before. One without `metrics:read` could not read the metrics, so it ends instead of getting an account. */
export const metricsAccountsBefore: ServiceAccountsBefore = {
  type: "metrics",
  objects: async (_tx, ids) => ids.map((before) => ({ before, id: before === METRICS_REF.id ? METRICS_REF.id : null })),
  scopes: { "metrics:read": "read" },
};
