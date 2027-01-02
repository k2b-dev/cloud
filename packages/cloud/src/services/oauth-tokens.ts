import { createRemoteJWKSet, decodeProtectedHeader, errors, type JWTPayload, type JWTVerifyGetKey, jwtVerify } from "jose";
import type { StoredServiceAccount, StoredServiceAccountKind } from "../_internal/stored-service-account";
import { isCodeAccount, isOwnAccountOfPerson } from "../access/service-account-facts";
import type { User } from "../contracts/shared";
import { sql } from "../runtime/clients";
import { isAccountAllowed } from "./account-category-policy";
import { isAccountExpired } from "./account-model";
import { hasReservedEmergencyUid } from "./accounts/identity";
import { IDENTITY_JWKS_MAX_AGE_SECONDS } from "./identity/constants";
import { getIdentityRuntimeConfig } from "./identity/runtime-config";
import {
  type ServiceAccount,
  type ServiceAccountFactsRow,
  serviceAccountFacts,
  serviceAccountFactsSql,
  serviceAccountPersonJoin,
} from "./service-accounts";
import { buildProjectedUser, userProjectionJoin, userProjectionSql } from "./session/user";

type ServiceAccountActorRow = Record<string, unknown> &
  ServiceAccountFactsRow & {
    service_account_id: string;
    service_account_name: string;
    service_account_title: string | null;
    service_account_avatar_hash: string | null;
    service_account_kind: StoredServiceAccountKind | null;
    service_account_status: ServiceAccount["status"];
    delegated_user_id: string | null;
    app_id: string | null;
    resource_type: string | null;
    resource_id: string | null;
    service_account_created_by: string | null;
    service_account_created_at: Date | string;
  };

type RemoteSetState = { key: JWTVerifyGetKey; lastForcedRefreshAt: number };
const remoteSets = new Map<string, RemoteSetState>();

const createRemoteSet = (url: URL): JWTVerifyGetKey =>
  createRemoteJWKSet(url, {
    cacheMaxAge: IDENTITY_JWKS_MAX_AGE_SECONDS * 1_000,
    cooldownDuration: 30_000,
    timeoutDuration: 5_000,
  });

const remoteSet = (url: URL): RemoteSetState => {
  const existing = remoteSets.get(url.href);
  if (existing) return existing;
  const created = { key: createRemoteSet(url), lastForcedRefreshAt: 0 };
  remoteSets.set(url.href, created);
  return created;
};

const parseScopeClaim = (payload: JWTPayload): string[] => {
  const value = payload.scope;
  if (typeof value !== "string") return [];
  return value
    .split(/\s+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
};

export type AuthenticatedOAuthToken =
  | {
      kind: "user";
      payload: JWTPayload;
      user: User;
      scopes: string[];
    }
  | {
      kind: "service_account";
      payload: JWTPayload;
      serviceAccount: ServiceAccount;
      oauthClientId: string;
      delegatedUser: User | null;
      scopes: string[];
    };

const getStringClaim = (payload: JWTPayload, key: string): string | null => {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
};

const uuidClaim = (payload: JWTPayload, key: string): string | null => {
  const value = getStringClaim(payload, key);
  return value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : null;
};

const mapServiceAccount = (row: ServiceAccountActorRow): StoredServiceAccount => ({
  id: row.service_account_id,
  name: row.service_account_name,
  title: row.service_account_title,
  avatarHash: row.service_account_avatar_hash,
  kind: row.service_account_kind,
  status: row.service_account_status,
  delegatedUserId: row.delegated_user_id,
  appId: row.app_id,
  resourceType: row.resource_type,
  resourceId: row.resource_id,
  createdBy: row.service_account_created_by,
  createdAt: new Date(row.service_account_created_at).toISOString(),
  ...serviceAccountFacts(row),
});

/** A user access token is current only while its `auth_epoch` claim equals the account's live epoch. */
export const isOAuthTokenEpochCurrent = (payload: JWTPayload, liveEpoch: unknown): boolean => {
  const claim = payload.auth_epoch;
  return (
    typeof claim === "number" &&
    Number.isSafeInteger(claim) &&
    claim >= 0 &&
    (typeof liveEpoch === "number" || typeof liveEpoch === "bigint" || typeof liveEpoch === "string") &&
    String(liveEpoch) === String(claim)
  );
};

/** Resolve the live OAuth client/principal, then check current account-category policy. */
export const resolveOAuthTokenActor = async (payload: JWTPayload, query: typeof sql = sql): Promise<AuthenticatedOAuthToken | null> => {
  const clientId = getStringClaim(payload, "client_id");
  if (!clientId) return null;
  const scopes = parseScopeClaim(payload);
  const rawServiceAccountId = getStringClaim(payload, "service_account_id");

  if (rawServiceAccountId) {
    const serviceAccountId = uuidClaim(payload, "service_account_id");
    if (!serviceAccountId) return null;
    const rows = await query<ServiceAccountActorRow[]>`
      SELECT
        sa.id AS service_account_id,
        sa.name AS service_account_name,
        sa.title AS service_account_title,
        sa.avatar_hash AS service_account_avatar_hash,
        sa.kind AS service_account_kind,
        sa.status AS service_account_status,
        sa.delegated_user_id,
        sa.app_id,
        sa.resource_type,
        sa.resource_id,
        sa.created_by AS service_account_created_by,
        sa.created_at AS service_account_created_at,
        ${serviceAccountFactsSql()},
        ${userProjectionSql()}
      FROM oauth.clients c
      JOIN auth.service_accounts sa ON sa.id = ${serviceAccountId}::uuid AND sa.status = 'active'
      ${serviceAccountPersonJoin()}
      ${userProjectionJoin()}
      WHERE c.client_id = ${clientId}
    `;
    const row = rows[0];
    if (!row) return null;
    const serviceAccount = mapServiceAccount(row);
    // Code never holds a credential, and the account that a person gave rights of its own holds only API keys.
    if (isCodeAccount(serviceAccount) || isOwnAccountOfPerson(serviceAccount)) return null;
    const delegatedUser = serviceAccount.access === "owner" ? buildProjectedUser(row) : null;
    if (delegatedUser && hasReservedEmergencyUid(delegatedUser)) return null;
    if (serviceAccount.access === "owner" && !delegatedUser) return null;
    if (delegatedUser && isAccountExpired(delegatedUser.accountExpires)) return null;
    if (delegatedUser && !(await isAccountAllowed(delegatedUser, query))) return null;
    return { kind: "service_account", payload, serviceAccount, oauthClientId: clientId, delegatedUser, scopes };
  }

  const rawUserId = getStringClaim(payload, "id");
  const userId = rawUserId ? uuidClaim(payload, "id") : null;
  if (rawUserId && !userId) return null;
  const uid = getStringClaim(payload, "uid") ?? (typeof payload.sub === "string" ? payload.sub : null);
  if (!userId && !uid) return null;
  const predicate = userId ? sql`u.id = ${userId}::uuid` : sql`u.uid = ${uid}`;
  const rows = await query<Record<string, unknown>[]>`
    SELECT u.auth_epoch, ${userProjectionSql()}
    FROM oauth.clients c
    JOIN auth.users u ON ${predicate}
    ${userProjectionJoin()}
    WHERE c.client_id = ${clientId}
  `;
  if (!rows[0] || !isOAuthTokenEpochCurrent(payload, rows[0].auth_epoch)) return null;
  const user = buildProjectedUser(rows[0]);
  if (!user || hasReservedEmergencyUid(user) || isAccountExpired(user.accountExpires)) return null;
  if (!(await isAccountAllowed(user, query))) return null;
  return { kind: "user", payload, user, scopes };
};

/**
 * Revalidate a retained, previously authenticated service-account OAuth reference.
 * Identifiers are not credentials: callers must protect their provenance and keep
 * the captured scopes and expiry as caps, then authorize the domain operation.
 */
export const isServiceAccountOAuthAuthorityCurrent = async (
  authority: {
    serviceAccountId: string;
    clientId: string;
    expiresAt: string | null | undefined;
  },
  options: { query?: typeof sql } = {},
): Promise<boolean> => {
  const expiry = authority.expiresAt ? Date.parse(authority.expiresAt) : NaN;
  if (!Number.isFinite(expiry) || expiry <= Date.now()) return false;
  const current = await resolveOAuthTokenActor(
    { client_id: authority.clientId, service_account_id: authority.serviceAccountId },
    options.query ?? sql,
  );
  return current?.kind === "service_account";
};

export const verifyAccessToken = async (
  token: string,
  expectedAudience: string | string[] = "cloud",
  options: {
    issuer?: string;
    key?: JWTVerifyGetKey;
    jwksUrl?: URL;
    query?: typeof sql;
  } = {},
): Promise<AuthenticatedOAuthToken | null> => {
  let remote: { url: URL; state: RemoteSetState } | null = null;
  try {
    const header = decodeProtectedHeader(token);
    if (header.alg !== "RS256" || typeof header.kid !== "string" || header.kid.length === 0 || header.kid.length > 200) return null;

    const completeOverride = Boolean(options.issuer && (options.key || options.jwksUrl));
    const runtime = completeOverride ? null : await getIdentityRuntimeConfig();
    const issuer = options.issuer ?? runtime!.issuer;
    const jwksUrl = options.jwksUrl ?? runtime?.oauthJwksUrl;

    const state = options.key || !jwksUrl ? null : remoteSet(jwksUrl);
    if (state && jwksUrl) remote = { url: jwksUrl, state };
    let key = options.key ?? state?.key;
    if (!key) return null;

    const verify = (candidate: JWTVerifyGetKey) =>
      jwtVerify(token, candidate, {
        algorithms: ["RS256"],
        issuer,
        audience: expectedAudience,
      });
    let verified: Awaited<ReturnType<typeof verify>>;
    try {
      verified = await verify(key);
    } catch (error) {
      if (!(error instanceof errors.JWKSNoMatchingKey) || !remote) throw error;
      const now = Date.now();
      if (now - remote.state.lastForcedRefreshAt < 30_000) throw error;
      remote.state.lastForcedRefreshAt = now;
      key = createRemoteSet(remote.url);
      remote.state.key = key;
      verified = await verify(key);
    }

    if (verified.payload.token_use !== "access") return null;
    return resolveOAuthTokenActor(verified.payload, options.query);
  } catch {
    return null;
  }
};

export const clearOAuthVerifierCachesForTest = (): void => {
  remoteSets.clear();
};

export const oauthTokens = {
  verifyAccessToken,
  resolveOAuthTokenActor,
};
