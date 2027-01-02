import { isOwnAccountOfPerson } from "../../access/service-account-facts";
import { AGENT_MANDATE_WORKLOAD_TYPE, AGENT_RESOURCE_TYPE } from "../../ai/agents/contracts";
import type { User } from "../../contracts/shared";
import { sql } from "../../runtime/clients";

import type { RequestActor, SignInLimit } from "../../server/middleware/auth";
import type { AccessSubject } from "../../server/services/access";
import { isAccountAllowed } from "../account-category-policy";
import { isAccountExpired } from "../account-model";
import { hasReservedEmergencyUid } from "../accounts/identity";
import {
  currentOwnerPerson,
  type ServiceAccount,
  type ServiceAccountFacts,
  type ServiceAccountFactsRow,
  type ServiceAccountOwnerRow,
  serviceAccountFacts,
  serviceAccountFactsSql,
  serviceAccountOwnerJoin,
  serviceAccountOwnerSql,
  serviceAccountPersonJoin,
} from "../service-accounts";
import {
  buildProjectedUser,
  loadCurrentUser,
  oauthActingUser,
  userProjectionJoin,
  userProjectionSql,
  withoutAdminRole,
} from "../session/user";
import { SESSION_ACCOUNT_SCOPES } from "./invocation-authority";
import { invocationAuthorityFromMandate } from "./invocation-mandate";
import type { CloudInvocationClaims, InvocationAuthority } from "./invocation-token";
import { readMandates } from "./mandate-reads";
import { isNestedSourceCurrent, nestedInvocationLeases } from "./nested-invocation";

type ServiceAccountRow = Record<string, unknown> &
  ServiceAccountFactsRow &
  ServiceAccountOwnerRow & {
    service_account_id: string;
    service_account_name: string;
    service_account_title: string | null;
    service_account_avatar_hash: string | null;
    service_account_kind: ServiceAccount["kind"];
    service_account_status: ServiceAccount["status"];
    delegated_user_id: string | null;
    app_id: string | null;
    resource_type: string | null;
    resource_id: string | null;
    service_account_created_by: string | null;
    service_account_created_at: Date | string;
  };

export type ResolvedInvocationAuthority = {
  actor: RequestActor;
  accessSubject: AccessSubject;
  credentialKind: "invocation";
  scopes: string[];
};

export type InvocationPrincipalClaims = Pick<
  CloudInvocationClaims,
  | "sub"
  | "principal_type"
  | "access_subject_type"
  | "access_subject_id"
  | "delegated_user_id"
  | "session_kind"
  | "scopes"
  | "sign_in_limit"
  | "credential_id"
  | "oauth_client_id"
  | "credential_expires_at"
  | "exp"
  | "act"
  | "credential_kind"
  | "jti"
  | "request_id"
  | "mandate_id"
  | "mandate_revision"
  | "workload_type"
  | "workload_id"
  | "workload_run"
  | "workload_generation"
  | "workload_event"
  | "workload_trigger"
  | "parent_invocation_id"
>;

const provenance = (claims: InvocationPrincipalClaims): NonNullable<RequestActor["delegation"]> => ({
  kind: "invocation",
  callingAppId: claims.act.sub.slice("app:".length),
  credentialKind: claims.credential_kind,
  invocationId: claims.jti,
  ...(claims.parent_invocation_id ? { parentInvocationId: claims.parent_invocation_id } : {}),
  requestId: claims.request_id ?? null,
  ...(claims.oauth_client_id ? { oauthClientId: claims.oauth_client_id } : {}),
  ...(claims.credential_expires_at ? { credentialExpiresAt: claims.credential_expires_at } : {}),
  ...(claims.sign_in_limit ? { signInLimit: claims.sign_in_limit } : {}),
  ...(claims.mandate_id
    ? {
        mandateId: claims.mandate_id,
        mandateRevision: claims.mandate_revision,
        workloadType: claims.workload_type,
        workloadId: claims.workload_id,
        ...(claims.workload_run ? { workloadRun: claims.workload_run } : {}),
        ...(claims.workload_generation ? { workloadGeneration: claims.workload_generation } : {}),
        ...(claims.workload_trigger !== undefined ? { workloadTrigger: claims.workload_trigger } : {}),
        ...(claims.workload_event ? { workloadEvent: claims.workload_event } : {}),
      }
    : {}),
});

const mapServiceAccount = (row: ServiceAccountRow): ServiceAccount & ServiceAccountFacts => ({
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

/**
 * An OAuth program keeps its limits through another app and under a mandate it gave. The mobile app never acts as an
 * administrator. The operation itself checks whether it needs `read` or `write`.
 */
const actingUser = (user: User, claims: InvocationPrincipalClaims): User => {
  if (claims.session_kind === "app") return withoutAdminRole(user);
  if (claims.credential_kind === "oauth") return oauthActingUser(user, claims.scopes ?? [], "write");
  return claims.sign_in_limit?.kind === "oauth" ? oauthActingUser(user, claims.sign_in_limit.scopes, "write") : user;
};

/**
 * Older readers in applications look at the scopes of an account and know neither a session nor a mandate. They see the
 * full list beside the session of its person, and at most `read` and `write` for Code and for a shared agent, never more than
 * the limit of the sign-in the order came from. The signed claims and `RequestAuthority.scopes` stay empty, and no scope
 * grants anything.
 */
const projectedScopes = (claims: InvocationPrincipalClaims, upToWriteOnly: boolean, scopes: string[]): string[] => {
  if (claims.credential_kind === "session") return [...SESSION_ACCOUNT_SCOPES];
  if (!upToWriteOnly) return scopes;
  return claims.sign_in_limit ? upToWrite(claims.sign_in_limit) : ["read", "write"];
};
const upToWrite = ({ scopes }: SignInLimit): string[] => [
  ...new Set(
    scopes.flatMap((scope) => {
      const [, app = "", level] = /^(.+:)?(read|write|admin|\*)$/.exec(scope) ?? [];
      return !level || (level === "*" && !app) ? [] : level === "read" ? [scope] : [`${app}read`, `${app}write`];
    }),
  ),
];

/**
 * Who acts under a mandate that an application stored with a link for `subject`, or `null` if this revision does not count any
 * more: it has to be active, confirmed and before its end. The subject of a mandate never changes. An application with a
 * database role of its own may not read which person a mandate belongs to, so the link has to name the subject. This does
 * not check whether the mandate belongs to that person: take the subject only from what the application stored or signed.
 */
export const currentMandateAuthority = async ({
  subject,
  mandateId,
  mandateRevision,
}: {
  subject: { type: "user" | "service_account"; id: string };
  mandateId: string;
  mandateRevision: number;
}): Promise<InvocationAuthority | null> => {
  const accountId = subject.type === "service_account" ? subject.id : null;
  const [mandate] = await readMandates(
    () => sql<{ workload_type: string; workload_id: string; person_id: string | null }[]>`
      SELECT mandate.workload_type, mandate.workload_id, account.owned_by_user_id AS person_id
      FROM auth.mandates mandate
      LEFT JOIN auth.service_accounts account ON account.id = mandate.subject_service_account_id AND account.account_access = 'owner'
      WHERE mandate.id = ${mandateId}::uuid AND mandate.revision = ${mandateRevision} AND mandate.state = 'active'
        AND mandate.confirmed_at IS NOT NULL AND (mandate.expires_at IS NULL OR mandate.expires_at > clock_timestamp())
        AND mandate.subject_service_account_id IS NOT DISTINCT FROM ${accountId}::uuid`,
  );
  return mandate
    ? invocationAuthorityFromMandate({
        subject,
        personId: mandate.person_id,
        mandateId,
        mandateRevision,
        workloadType: mandate.workload_type,
        workloadId: mandate.workload_id,
      })
    : null;
};

export const resolveInvocationAuthority = async (
  claims: InvocationPrincipalClaims,
  query: typeof sql = sql,
): Promise<ResolvedInvocationAuthority | null> => {
  const scopes = [...(claims.scopes ?? [])];
  // A visibility proof exists only while this exact mandate's resource delivery is claimed.
  // It permits the ordinary reader, never a workload execution or an Action.
  if (claims.workload_event) {
    if (claims.credential_kind !== "mandate" || !claims.mandate_id || !claims.mandate_revision || !claims.workload_id || scopes.length)
      return null;
    const [delivery] = await query<{ id: string }[]>`SELECT delivery.id FROM events.app_deliveries delivery
      JOIN events.app_subscriptions subscription ON subscription.id=delivery.subscription_id
      JOIN auth.mandates mandate ON mandate.id=${claims.mandate_id}::uuid
      WHERE delivery.event_id=${claims.workload_event}::uuid AND delivery.state IN ('pending','retrying')
        AND delivery.claimed_until>clock_timestamp() AND subscription.state='active'
        AND (${claims.act.sub}='app:core' OR subscription.app_id=substring(${claims.act.sub} from 5)
          OR ${claims.parent_invocation_id ?? null}::text IS NOT NULL)
        AND subscription.resource_binding->>'mandateId'=mandate.id::text
        AND (subscription.resource_binding->>'mandateRevision')::int=mandate.revision
        AND mandate.revision=${claims.mandate_revision} AND mandate.owner_app_id=subscription.resource_binding->>'mandateOwnerAppId'
        AND mandate.workload_type=${claims.workload_type} AND mandate.workload_id=${claims.workload_id}
        AND mandate.state='active' AND mandate.confirmed_at IS NOT NULL
        AND (mandate.expires_at IS NULL OR mandate.expires_at>clock_timestamp())
        AND mandate.subject_kind=${claims.principal_type}
        AND COALESCE(mandate.subject_user_id,mandate.subject_service_account_id)=${claims.sub}::uuid LIMIT 1`;
    if (!delivery) return null;
  }
  if (claims.parent_invocation_id) {
    const lease = await nestedInvocationLeases.read(claims.parent_invocation_id).catch(() => null);
    if (!lease || `app:${lease.appId}` !== claims.act.sub) return null;
    if (lease.proof && !(await isNestedSourceCurrent(lease.proof, claims).catch(() => false))) return null;
    if (claims.mandate_id) {
      // Policy was checked under Core's issuance transaction; admission also
      // checks the parent's current mandate state and subject.
      const [mandate] = await query<{ id: string }[]>`
        SELECT id FROM auth.mandates
        WHERE id = ${claims.mandate_id}::uuid AND revision = ${claims.mandate_revision}
          AND state = 'active' AND confirmed_at IS NOT NULL
          AND (expires_at IS NULL OR expires_at > now())
          AND subject_kind = ${claims.principal_type}
          AND COALESCE(subject_user_id, subject_service_account_id) = ${claims.sub}::uuid
      `;
      if (!mandate) return null;
    }
  }
  // Provider-side revalidation covers personal Code too. The signed run identifies
  // the attempt Core admitted; no session, API key, or scope substitutes for it.
  if (claims.workload_type === "code.version") {
    if (
      claims.credential_kind !== "mandate" ||
      !claims.mandate_id ||
      !claims.mandate_revision ||
      !claims.workload_id ||
      (!claims.workload_run && !claims.workload_event) ||
      scopes.length !== 0
    )
      return null;
  }
  // Keep provider/issuance admission current, but read the mandate and service
  // principal in one statement. Personal principals retain their own projection.
  const codeMandateCurrent =
    claims.workload_type === "code.version"
      ? sql`EXISTS (
      SELECT id FROM auth.mandates
      WHERE id=${claims.mandate_id}::uuid AND revision=${claims.mandate_revision}
        AND owner_app_id IN ('core','runner') AND workload_type='code.version' AND workload_id=${claims.workload_id}
        AND state='active' AND confirmed_at IS NOT NULL AND (expires_at IS NULL OR expires_at>now())
        AND subject_kind=${claims.principal_type}
        AND COALESCE(subject_user_id,subject_service_account_id)=${claims.sub}::uuid
  )`
      : sql`true`;
  if (claims.workload_type === "code.version" && claims.principal_type === "user") {
    const [entry] = await query`SELECT 1 WHERE ${codeMandateCurrent}`;
    if (!entry) return null;
  }

  const delegation = provenance(claims);

  if (claims.principal_type === "user") {
    if (claims.access_subject_type !== "user" || claims.access_subject_id !== claims.sub) return null;
    const current = await loadCurrentUser({ userId: claims.sub }, query);
    if (!current || isAccountExpired(current.accountExpires)) return null;
    if ((claims.credential_kind === "oauth" || claims.credential_kind === "mandate") && hasReservedEmergencyUid(current)) return null;
    if (!(await isAccountAllowed(current, query))) return null;
    // The mobile app's session never acts as an installation administrator, also not through another app.
    const app = claims.session_kind === "app";
    const user = actingUser(current, claims);
    return {
      actor: {
        kind: "user",
        user,
        delegation,
        ...(claims.credential_kind === "oauth" ? { oauthScopes: scopes } : {}),
        ...(app ? { sessionKind: "app" as const } : {}),
      },
      accessSubject: { type: "user", userId: user.id },
      credentialKind: "invocation",
      scopes,
    };
  }

  // The original OAuth sign-in counts only while its client exists and until its end. The rest of this function already
  // checks the account and its person as a sign-in does.
  const credentialExpiresAt = Math.min(
    claims.exp * 1_000,
    claims.credential_expires_at ? Date.parse(claims.credential_expires_at) : Infinity,
  );
  if (claims.oauth_client_id && credentialExpiresAt <= Date.now()) return null;
  const oauthClientCurrent = claims.oauth_client_id
    ? sql`EXISTS (SELECT 1 FROM oauth.clients WHERE client_id = ${claims.oauth_client_id})`
    : sql`true`;
  const rows = await query<ServiceAccountRow[]>`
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
      ${userProjectionSql()},
      ${serviceAccountOwnerSql()}
    FROM auth.service_accounts sa
    ${serviceAccountPersonJoin()}
    ${serviceAccountOwnerJoin()}
    ${userProjectionJoin()}
    WHERE sa.id = ${claims.sub}::uuid
      AND sa.status = 'active' AND ${codeMandateCurrent} AND ${oauthClientCurrent}
  `;
  const row = rows[0];
  if (!row) return null;

  // A pause ends every call under a mandate of an account that acts with all rights of its person, also one that Core
  // signed before. Otherwise a call from before a lock would count again after the unlock. The same read covers every agent, but
  // nothing pauses the mandate of a shared one: calls end while its account is disabled, and count again after that. Nobody else
  // needs the right to read mandates. This read comes after the account and decides alone: a lock in between has paused the
  // mandate.
  const ofAgent = row.managed_for_type === AGENT_RESOURCE_TYPE;
  /** The call runs under the one mandate of the agent whose account this is. */
  let underAgentMandate = false;
  if (claims.mandate_id && (ofAgent || row.account_access === "owner")) {
    const [current] = await readMandates(
      () => query<{ owner_app_id: string; workload_type: string; workload_id: string }[]>`
        SELECT owner_app_id, workload_type, workload_id FROM auth.mandates
        WHERE id = ${claims.mandate_id}::uuid AND revision = ${claims.mandate_revision}
          AND state = 'active' AND confirmed_at IS NOT NULL AND (expires_at IS NULL OR expires_at > clock_timestamp())
          AND subject_service_account_id = ${row.service_account_id}::uuid`,
    );
    if (!current) return null;
    underAgentMandate =
      ofAgent &&
      current.owner_app_id === "core" &&
      current.workload_type === AGENT_MANDATE_WORKLOAD_TYPE &&
      current.workload_id === row.managed_for_id;
  }

  const stored = mapServiceAccount(row);
  const ownerPerson = isOwnAccountOfPerson(stored) ? await currentOwnerPerson(row) : undefined;
  if (ownerPerson === null) return null;
  const serviceAccount = ownerPerson ? { ...stored, ownerPerson } : stored;
  if (serviceAccount.kind === "code") {
    if (
      claims.credential_kind !== "mandate" ||
      !claims.mandate_id ||
      !claims.mandate_revision ||
      claims.workload_type !== "code.version" ||
      !claims.workload_id ||
      scopes.length !== 0
    )
      return null;
  }

  const delegatedUser = serviceAccount.access === "owner" ? actingUser(buildProjectedUser(row), claims) : null;
  if (delegatedUser && hasReservedEmergencyUid(delegatedUser)) return null;
  // A person signs in for the accounts that act for them, never for one with rights of its own.
  if (claims.credential_kind === "session" && !delegatedUser) return null;
  if (serviceAccount.access === "owner" && (!delegatedUser || isAccountExpired(delegatedUser.accountExpires))) return null;
  if (delegatedUser && !(await isAccountAllowed(delegatedUser, query))) return null;

  if (
    claims.access_subject_type !== (delegatedUser ? "user" : "service_account") ||
    claims.access_subject_id !== (delegatedUser?.id ?? serviceAccount.id)
  )
    return null;

  const facts = {
    kind: "service_account" as const,
    serviceAccount,
    scopes: projectedScopes(claims, serviceAccount.kind === "code" || (underAgentMandate && !delegatedUser), scopes),
    // Under a mandate the policy limits an account with all rights of its person, as it limits the person.
    ...(claims.scopes === null || (delegatedUser && claims.credential_kind === "mandate") ? { unscoped: true as const } : {}),
    credentialId: claims.credential_id ?? null,
    oauthClientId: claims.oauth_client_id ?? null,
    credentialExpiresAt: new Date(credentialExpiresAt).toISOString(),
    delegation,
  };
  const actor: Extract<RequestActor, { kind: "service_account" }> = delegatedUser
    ? { ...facts, delegatedUser, ...(claims.session_kind ? { sessionKind: claims.session_kind } : {}) }
    : { ...facts, delegatedUser };
  const accessSubject: AccessSubject = delegatedUser
    ? { type: "user", userId: delegatedUser.id, delegatedByServiceAccountId: serviceAccount.id }
    : { type: "service_account", serviceAccountId: serviceAccount.id };
  return { actor, accessSubject, credentialKind: "invocation", scopes };
};
