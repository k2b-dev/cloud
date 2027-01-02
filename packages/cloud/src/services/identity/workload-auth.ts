import { isAccountOfObject } from "../../access/service-account-facts";
import { recordLegacyAppUse } from "../app-migration-evidence";
import { type AuthenticatedServiceAccountCredential, serviceAccountCredentials } from "../service-account-credentials";

export const WORKLOAD_SCOPES = ["identity:invoke"] as const;

export type WorkloadScope = (typeof WORKLOAD_SCOPES)[number];

export type AuthenticatedWorkload = {
  appId: string;
  serviceAccountId: string;
  credentialId: string;
  scope: WorkloadScope;
  /** Present only for a verified signed app request, never a legacy token. */
  keyId?: string;
};

type WorkloadCredentialAuthenticator = Pick<typeof serviceAccountCredentials, "isApiToken" | "authenticateApiToken">;

const workloadScopes = new Set<string>(WORKLOAD_SCOPES);

// Retired OAuth credentials must not become ordinary API keys after the hard cut.
export const hasReservedWorkloadScope = (scopes: readonly string[]): boolean =>
  scopes.some((scope) => workloadScopes.has(scope) || scope === "identity:oauth-issue");

export const isReservedWorkloadApiCredential = (authenticated: AuthenticatedServiceAccountCredential): boolean =>
  isAccountOfObject(authenticated.serviceAccount) && hasReservedWorkloadScope(authenticated.credential.scopes ?? []);

/** Resolve one app workload credential without exposing or retaining its raw token. */
export const authenticateWorkloadCredential = async (params: {
  token: string | null | undefined;
  appId: string;
  scope: WorkloadScope;
  credentials?: WorkloadCredentialAuthenticator;
  recordLegacy?: typeof recordLegacyAppUse;
}): Promise<AuthenticatedWorkload | null> => {
  const appId = params.appId;
  if (!appId || appId !== appId.trim() || !workloadScopes.has(params.scope)) return null;

  const credentials = params.credentials ?? serviceAccountCredentials;
  if (!params.token || !credentials.isApiToken(params.token)) return null;

  const authenticated: AuthenticatedServiceAccountCredential | null = await credentials.authenticateApiToken(params.token);
  if (!authenticated) return null;

  const { credential, serviceAccount } = authenticated;
  if (
    credential.kind !== "api_token" ||
    credential.status !== "active" ||
    credential.serviceAccountId !== serviceAccount.id ||
    serviceAccount.status !== "active" ||
    !isAccountOfObject(serviceAccount) ||
    authenticated.delegatedUser !== null ||
    serviceAccount.appId !== appId ||
    serviceAccount.resourceType !== "cloud.app" ||
    serviceAccount.resourceId !== appId ||
    !credential.scopes?.includes(params.scope)
  ) {
    return null;
  }

  await (params.recordLegacy ?? recordLegacyAppUse)("bearer");
  return {
    appId,
    serviceAccountId: serviceAccount.id,
    credentialId: credential.id,
    scope: params.scope,
  };
};
