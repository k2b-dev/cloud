import { err, fail, ok, type PageParams, type Paginated, paginate, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { z } from "zod";
import { getApp } from "../../_internal/registry";
import { AGENT_RESOURCE_TYPE } from "../../ai/agents/contracts";
import type { AgentDecision } from "../../ai/agents/rules";
import type { CapabilityActionPolicy, NormalizedCapabilityCall } from "../../contracts/capabilities";
import { CapabilityAppIdSchema } from "../../contracts/capabilities";
import { sql } from "../../runtime/clients";
import { isAccountCategoryAllowed } from "../account-category-policy";
import { accountLockedSql } from "../account-lock";
import { hasReservedEmergencyUid, reservedEmergencyIdentitySql } from "../accounts/identity";
import { audit } from "../audit";
import { mandatePrincipal } from "../identity/invocation-mandate";
import { requireRegisteredAppAccess, resolveIssuanceAuthority } from "../identity/issue-invocation";
import { logger } from "../logging";
import { parsePgJsonValue } from "../postgres";
import { startRuntimeInterval } from "../runtime-lifecycle";
import { requireCoreForPerson } from "../service-accounts";
import {
  CODE_VERSION_ENTRY_APP_ID,
  isAgentWorkload,
  isCodeVersionWorkload,
  isMandatePolicyNarrowing,
  type MandatePolicyV1,
  MandatePolicyV1Schema,
  mandatePolicyAllows,
  parseMandatePolicy,
} from "./policy";

export {
  type CapabilityGrant,
  CapabilityGrantSchema,
  CapabilityGrantsSchema,
  CODE_VERSION_ENTRY_APP_ID,
  CODE_VERSION_MANDATE_WORKLOAD_TYPE,
  type CodeVersionMandateBinding,
  capabilityGrantAllows,
  isAgentWorkload,
  isCodeVersionWorkload,
  isMandatePolicyNarrowing,
  MANDATE_POLICY_MAX_IDENTIFIERS,
  MANDATE_POLICY_VERSION,
  type MandateGrant,
  MandateGrantSchema,
  MandateGrantsSchema,
  type MandatePolicyV1,
  MandatePolicyV1Schema,
  mandatePolicyAllows,
  parseMandatePolicy,
} from "./policy";

export type MandateState = "active" | "paused" | "revoked";
export type MandateSubject = { type: "user"; id: string } | { type: "service_account"; id: string };
export const MANDATE_CONFIRMATION_TTL_MS = 15 * 60 * 1_000;
/** One maximum-size provisioning page may await confirmation per creator. */
export const MANDATE_MAX_PENDING_PER_USER = 100;

export type Mandate = {
  id: string;
  subject: MandateSubject;
  /**
   * The person whose rights count: the subject itself, or the person who owns an account that acts with all their rights.
   * Null for an account with rights of its own.
   */
  personId: string | null;
  ownerAppId: string;
  workloadType: string;
  workloadId: string;
  /** Null only for a new runner/code.version entry, whose legacy policies remain binding, and for an agent. */
  policy: MandatePolicyV1 | null;
  state: MandateState;
  revision: number;
  expiresAt: string | null;
  confirmedAt: string | null;
  confirmationDeadline: string | null;
  createdByUserId: string | null;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
  revokedByUserId: string | null;
  revokedByAppId: string | null;
  revokeReason: string | null;
};

export type MandateInteractiveAuthority = { kind: "interactive"; userId: string };
export type MandateAdminAuthority = { kind: "admin"; userId: string };
export type MandateWorkloadAuthority = { kind: "workload"; ownerAppId: string };
export type MandateCreateAuthority = MandateInteractiveAuthority | MandateAdminAuthority;
export type MandateMutationAuthority = MandateInteractiveAuthority | MandateAdminAuthority | MandateWorkloadAuthority;

export type MandateMetricName =
  | "issue_allowed"
  | "issue_denied_invalid"
  | "issue_denied_unavailable"
  | "issue_denied_subject"
  | "issue_denied_owner"
  | "issue_denied_inactive"
  | "issue_denied_revision"
  | "issue_denied_policy"
  | "issue_failed_internal";

const mandateMetricNames: MandateMetricName[] = [
  "issue_allowed",
  "issue_denied_invalid",
  "issue_denied_unavailable",
  "issue_denied_subject",
  "issue_denied_owner",
  "issue_denied_inactive",
  "issue_denied_revision",
  "issue_denied_policy",
  "issue_failed_internal",
];
const mandateMetricCounters = new Map<MandateMetricName, number>(mandateMetricNames.map((name) => [name, 0]));

/** Process-local counters with a fixed label set; no user/workload IDs enter metric cardinality. */
export const mandateMetrics = {
  increment(name: MandateMetricName): void {
    mandateMetricCounters.set(name, (mandateMetricCounters.get(name) ?? 0) + 1);
  },
  snapshot(): Readonly<Record<MandateMetricName, number>> {
    return Object.freeze(
      Object.fromEntries(mandateMetricNames.map((name) => [name, mandateMetricCounters.get(name) ?? 0])) as Record<
        MandateMetricName,
        number
      >,
    );
  },
};

export type MandateIssueAuthority = {
  /** Core's admitted Code bridge supplies this projection, never mandate input. */
  trigger?: import("../identity/invocation-token").InvocationAuthority["workload_trigger"];
  mandateId: string;
  mandateRevision: number;
  subject: MandateSubject;
  /** See {@link Mandate.personId}. */
  personId: string | null;
  ownerAppId: string;
  workloadType: string;
  workloadId: string;
  targetAppId: string;
  operation: string;
  policy: MandatePolicyV1 | null;
};

type MandateIssueError = Extract<Result<never>, { ok: false }>["error"];

const denyMandateIssue = (error: MandateIssueError): Result<MandateIssueAuthority> => fail(error);

type MandateRow = {
  id: string;
  subject_kind: MandateSubject["type"];
  subject_user_id: string | null;
  subject_service_account_id: string | null;
  /** Who owns the account of the subject, if it acts with all rights of this person. */
  account_person_id: string | null;
  owner_app_id: string;
  workload_type: string;
  workload_id: string;
  policy: unknown;
  state: MandateState;
  revision: number | bigint;
  expires_at: Date | string | null;
  confirmed_at: Date | string | null;
  confirmation_deadline: Date | string | null;
  created_by_user_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  revoked_at: Date | string | null;
  revoked_by_user_id: string | null;
  revoked_by_app_id: string | null;
  revoke_reason: string | null;
};

type MandateCurrentRow = MandateRow & { subject_active: boolean; not_expired: boolean; service_account_kind: string | null };

const UUID = z.string().uuid();
const WorkloadTypeSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/);
const WorkloadIdSchema = z.string().trim().min(1).max(200);
const OperationSchema = z.string().trim().min(1).max(180);
const RequestIdSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[\x21-\x7e]+$/);
const RevisionSchema = z.number().int().positive();

const iso = (value: Date | string): string => new Date(value).toISOString();
const nullableIso = (value: Date | string | null): string | null => (value === null ? null : iso(value));

const subjectFromRow = (row: MandateRow): MandateSubject =>
  row.subject_kind === "user"
    ? { type: "user", id: UUID.parse(row.subject_user_id) }
    : { type: "service_account", id: UUID.parse(row.subject_service_account_id) };

/** Core checks each call of these itself, so their mandate needs no list. */
const worksWithoutList = (workload: { ownerAppId: string; workloadType: string }): boolean =>
  (workload.ownerAppId === CODE_VERSION_ENTRY_APP_ID && isCodeVersionWorkload(workload)) || isAgentWorkload(workload);

const mapMandate = (row: MandateRow): Mandate => ({
  id: row.id,
  subject: subjectFromRow(row),
  personId: row.subject_user_id ?? row.account_person_id,
  ownerAppId: row.owner_app_id,
  workloadType: row.workload_type,
  workloadId: row.workload_id,
  policy:
    (row.owner_app_id === "core" && row.workload_type === "ai.chat-task") ||
    (row.policy === null && worksWithoutList({ ownerAppId: row.owner_app_id, workloadType: row.workload_type }))
      ? null
      : parseMandatePolicy(parsePgJsonValue(row.policy)),
  state: row.state,
  revision: Number(row.revision),
  expiresAt: nullableIso(row.expires_at),
  confirmedAt: nullableIso(row.confirmed_at),
  confirmationDeadline: nullableIso(row.confirmation_deadline),
  createdByUserId: row.created_by_user_id,
  createdAt: iso(row.created_at),
  updatedAt: iso(row.updated_at),
  revokedAt: nullableIso(row.revoked_at),
  revokedByUserId: row.revoked_by_user_id,
  revokedByAppId: row.revoked_by_app_id,
  revokeReason: row.revoke_reason,
});

/** The person who owns the account of a mandate, if the account acts with all rights of this person. */
const accountPersonSql = () => sql`(SELECT account.owned_by_user_id FROM auth.service_accounts account
  WHERE account.id = auth.mandates.subject_service_account_id AND account.account_access = 'owner')`;

const mandateColumns = () => sql`
  id, subject_kind, subject_user_id, subject_service_account_id, ${accountPersonSql()} AS account_person_id,
    owner_app_id, workload_type, workload_id, policy, state, revision, expires_at,
    confirmed_at, confirmation_deadline,
    created_by_user_id, created_at, updated_at, revoked_at, revoked_by_user_id,
    revoked_by_app_id, revoke_reason`;

const selectMandate = (extra = sql``) => sql`SELECT ${mandateColumns()} ${extra} FROM auth.mandates`;

const reservedSubjectDenied = () =>
  fail({ code: "SIGN_IN_METHOD_UNAVAILABLE", status: 403, message: "This sign-in method is unavailable for this account." });

/** For an account that acts with all rights of a person, `personId` names this person. Then both have to be active. */
const checkSubject = async (subject: MandateSubject, personId: string | null, db: SQL): Promise<Result<void>> => {
  if (subject.type === "service_account" && personId !== null) {
    const person = await checkSubject({ type: "user", id: personId }, personId, db);
    if (!person.ok) return person;
    const [account] = await db`SELECT 1 FROM auth.service_accounts WHERE id = ${subject.id}::uuid
      AND owned_by_user_id = ${personId}::uuid AND account_access = 'owner' AND status = 'active'`;
    return account ? ok(undefined) : fail(err.forbidden("Mandate subject is not active"));
  }
  if (subject.type === "user") {
    const [row] = await db<{ uid: string; provider: "local" | "ipa"; profile: "guest" | "user" }[]>`
        SELECT uid, provider, profile FROM auth.users
        WHERE id = ${subject.id}::uuid
          AND (account_expires IS NULL OR account_expires > now())
          AND NOT ${accountLockedSql(sql`${subject.id}::uuid`)}
    `;
    if (row && hasReservedEmergencyUid(row)) return reservedSubjectDenied();
    return row && (await isAccountCategoryAllowed(row, db)) ? ok(undefined) : fail(err.forbidden("Mandate subject is not active"));
  }
  const [row] = await db<{ of_person: boolean }[]>`
    SELECT owned_by_user_id IS NOT NULL AS of_person FROM auth.service_accounts
    WHERE id = ${subject.id}::uuid AND account_access = 'own' AND status = 'active'
  `;
  if (row?.of_person) return fail(err.forbidden("An account of a person with rights of its own cannot be the subject of a mandate"));
  return row ? ok(undefined) : fail(err.forbidden("Mandate subject is not active"));
};

const isAccountOfPerson = ({ subject, personId }: Pick<Mandate, "subject" | "personId">): boolean =>
  subject.type === "service_account" && personId !== null;

/**
 * Holds the person and the account as they are until the transaction ends: a lock of the person waits, then finds the
 * mandate and pauses it. The person comes first, as when Cloud deletes a person together with the accounts.
 */
const lockAccountOfPerson = async (accountId: string, personId: string, db: SQL): Promise<void> => {
  await db`SELECT 1 FROM auth.users WHERE id = ${personId}::uuid FOR SHARE`;
  await db`SELECT 1 FROM auth.service_accounts WHERE id = ${accountId}::uuid FOR SHARE`;
};

const requireCoreToGive = (): void =>
  requireCoreForPerson(
    "A mandate for an account that acts with all rights of its person is created, widened and resumed only in Core, by this person. An application can narrow, pause and revoke it.",
  );

const subjectAppAccess = async (
  mandate: Pick<Mandate, "subject" | "personId">,
  appIds: readonly string[],
  db: SQL,
  serviceAccountKind?: string,
): Promise<boolean> => {
  const { subject } = mandate;
  try {
    if (subject.type === "service_account" && !isAccountOfPerson(mandate)) {
      const account = serviceAccountKind
        ? { kind: serviceAccountKind }
        : (await db<{ kind: string }[]>`SELECT kind FROM auth.service_accounts WHERE id = ${subject.id}::uuid`)[0];
      // Code has no human entry grant. Admission here only checks app availability;
      // the signed mandate invocation still needs its own resource grant in the target.
      if (account?.kind === "code") {
        for (const appId of new Set(appIds)) if (!(await getApp(appId))) return false;
        return true;
      }
    }
    const authority = await resolveIssuanceAuthority(mandatePrincipal(mandate), "core", db);
    for (const appId of new Set(appIds)) await requireRegisteredAppAccess(authority, appId, { db });
    return true;
  } catch {
    return false;
  }
};

/**
 * Who may give this authority: create, widen and resume. For an account that acts with all rights of a person that is only
 * this person, so an administrator does not decide for the account of somebody else.
 */
const mayGive = (authority: MandateMutationAuthority, mandate: Pick<Mandate, "subject" | "personId">): boolean =>
  authority.kind !== "workload" && (authority.userId === mandate.personId || (authority.kind === "admin" && !isAccountOfPerson(mandate)));

/**
 * The mandate of an agent, and not a registration of this type with a list, from before the type belonged to agents. Such a
 * registration is never confirmed and never goes on, but its person can still end it.
 */
const isMandateOfAgent = (mandate: Mandate): boolean => isAgentWorkload(mandate) && mandate.policy === null;

/** See `ai/agents/agent-mandates-migrate`. The database refuses the same from a version that does not know this type. */
const agentMandateDenied = () => fail(err.forbidden("The mandate of an agent comes and ends with the agent. Nobody changes it."));

const parsePolicyForWorkload = (
  policy: unknown,
  workload: { subject: MandateSubject; ownerAppId: string; workloadType: string },
): Result<MandatePolicyV1 | null> => {
  if (policy === null && workload.ownerAppId === "runner" && workload.workloadType === "code.version") return ok(null);
  const parsed = MandatePolicyV1Schema.safeParse(policy);
  if (!parsed.success) return fail(err.badInput(parsed.error.issues[0]?.message ?? "Invalid mandate policy"));
  const hasWildcard = parsed.data.apps === "*" || parsed.data.operations === "*";
  if (workload.ownerAppId === "core" && workload.workloadType === "ai.chat-task")
    return fail(err.forbidden("Scheduled chat routines are retired"));
  if (hasWildcard) {
    return fail(err.forbidden("Wildcard mandate policy is not allowed for this workload"));
  }
  return ok(parsed.data);
};

const load = async (mandateId: string, db: SQL): Promise<Mandate | null> => {
  if (!UUID.safeParse(mandateId).success) return null;
  const [row] = await db<MandateRow[]>`${selectMandate()} WHERE id = ${mandateId}::uuid`;
  return row ? mapMandate(row) : null;
};

/** Who may take authority away: pause, revoke and narrow. */
const mutationAccess = (mandate: Mandate, authority: MandateMutationAuthority): boolean =>
  authority.kind === "workload"
    ? authority.ownerAppId === mandate.ownerAppId
    : authority.kind === "admin" || authority.userId === mandate.personId;

const mutationAuditActor = (authority: MandateMutationAuthority): { userId: string } | null =>
  (authority.kind === "interactive" || authority.kind === "admin") && UUID.safeParse(authority.userId).success
    ? { userId: authority.userId }
    : null;

const mutationAuditMetadata = (authority: MandateMutationAuthority, metadata: Record<string, unknown>): Record<string, unknown> => ({
  ...metadata,
  ...(authority.kind === "workload" ? { ownerAppId: authority.ownerAppId.slice(0, 80) } : {}),
  ...(authority.kind === "admin" ? { adminAction: true } : {}),
});

const createAuditActor = (authority: MandateCreateAuthority): { userId: string } | null =>
  UUID.safeParse(authority.userId).success ? { userId: authority.userId } : null;

const createAuditMetadata = (authority: MandateCreateAuthority): Record<string, unknown> =>
  authority.kind === "admin" ? { adminAction: true } : {};

const auditedMutation = <T>(
  options: { db?: SQL },
  params: {
    action: string;
    authority: MandateMutationAuthority;
    targetId: (result: Result<T>) => string | null;
    metadata: Record<string, unknown>;
    mutate: (db: SQL) => Promise<Result<T>>;
  },
): Promise<Result<T>> => {
  const run = async (db: SQL): Promise<Result<T>> => {
    const result = await params.mutate(db);
    return audit.recordResult({
      action: params.action,
      actor: mutationAuditActor(params.authority),
      target: { type: "mandate", id: params.targetId(result) },
      metadata: mutationAuditMetadata(params.authority, params.metadata),
      result,
      db,
    });
  };
  return options.db ? run(options.db) : sql.begin(run);
};

const changedRow = async (
  mandateId: string,
  expectedRevision: number,
  authority: MandateMutationAuthority,
  db: SQL,
  update: (mandate: Mandate) => Promise<Result<MandateRow | Mandate | null>>,
): Promise<Result<Mandate>> => {
  const current = await load(mandateId, db);
  if (!current) return fail(err.notFound("Mandate"));
  if (!mutationAccess(current, authority)) return fail(err.forbidden("Cannot change this mandate"));
  if (isMandateOfAgent(current)) return agentMandateDenied();
  if (current.revision !== expectedRevision) return fail(err.conflict("Mandate revision changed"));
  if (current.state === "revoked") return fail(err.conflict("Mandate is revoked"));
  const result = await update(current);
  if (!result.ok) return result;
  const row = result.data;
  if (row) return ok("ownerAppId" in row ? row : mapMandate(row));
  return fail(err.conflict("Mandate changed; read it and retry"));
};

const lockWorkload = async (ownerAppId: string, workloadType: string, workloadId: string, db: SQL): Promise<void> => {
  const coordinate = JSON.stringify([ownerAppId, workloadType, workloadId]);
  await db`SELECT pg_advisory_xact_lock(hashtextextended(${"mandate-workload:" + coordinate}, 0))`;
};

const createMandateInDb = async (
  input: {
    authority: MandateCreateAuthority;
    subject: MandateSubject;
    ownerAppId: string;
    workloadType: string;
    workloadId: string;
    policy: unknown;
    expiresAt?: string | null;
    confirmation: "immediate" | "owner";
  },
  db: SQL,
): Promise<Result<Mandate>> => {
  const authorityUserId = input.authority.userId;
  if (!UUID.safeParse(authorityUserId).success || !UUID.safeParse(input.subject.id).success) {
    return fail(err.badInput("Invalid mandate subject"));
  }
  const ownerAppId = CapabilityAppIdSchema.safeParse(input.ownerAppId.trim());
  const workloadType = WorkloadTypeSchema.safeParse(input.workloadType);
  const workloadId = WorkloadIdSchema.safeParse(input.workloadId);
  if (!ownerAppId.success || !workloadType.success || !workloadId.success) return fail(err.badInput("Invalid mandate workload"));
  if (isAgentWorkload({ ownerAppId: ownerAppId.data, workloadType: workloadType.data })) return agentMandateDenied();
  const [account] =
    input.subject.type === "service_account"
      ? await db<{ kind: string; person: string | null; of_agent: boolean }[]>`
          SELECT kind, CASE WHEN account_access = 'owner' THEN owned_by_user_id END AS person,
            managed_for_type IS NOT DISTINCT FROM ${AGENT_RESOURCE_TYPE} AS of_agent
          FROM auth.service_accounts WHERE id = ${input.subject.id}::uuid`
      : [];
  // One with a list would go around the rules of the agent.
  if (account?.of_agent) return agentMandateDenied();
  const personId = input.subject.type === "user" ? input.subject.id : (account?.person ?? null);
  if (input.subject.type === "service_account" && personId !== null) requireCoreToGive();
  if (!mayGive(input.authority, { subject: input.subject, personId }))
    return fail(err.forbidden("Cannot create a mandate for this subject"));
  const policy = parsePolicyForWorkload(input.policy, input);
  if (!policy.ok) return policy;
  const expiresAt = input.expiresAt == null ? null : new Date(input.expiresAt);
  if (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= Date.now())) {
    return fail(err.badInput("Mandate expiry must be in the future"));
  }
  if (input.subject.type === "service_account" && personId !== null) await lockAccountOfPerson(input.subject.id, personId, db);
  const subject = await checkSubject(input.subject, personId, db);
  if (!subject.ok) return subject;
  if (account?.kind === "code" && !isCodeVersionWorkload(input)) return fail(err.forbidden("Code requires a Core version mandate"));
  const ownerConfirmation = input.confirmation === "owner";
  if (ownerConfirmation) {
    // Serialize quota decisions across Core replicas; expired registrations do
    // not consume capacity while the bounded orphan reconciler catches up.
    await db`SELECT pg_advisory_xact_lock(hashtextextended(${"mandate-pending:" + authorityUserId}, 0))`;
    const [pending] = await db<{ count: number }[]>`
      SELECT count(*)::int AS count FROM (
        SELECT 1 FROM auth.mandates
        WHERE created_by_user_id = ${authorityUserId}::uuid
          AND confirmed_at IS NULL AND state IN ('active', 'paused')
          AND confirmation_deadline > now()
          AND (expires_at IS NULL OR expires_at > now())
        LIMIT ${MANDATE_MAX_PENDING_PER_USER}
      ) pending
    `;
    if ((pending?.count ?? 0) >= MANDATE_MAX_PENDING_PER_USER) {
      return fail(err.conflict("Pending mandate limit reached; confirm or revoke an existing registration"));
    }
  } else {
    await lockWorkload(ownerAppId.data, workloadType.data, workloadId.data, db);
  }
  const confirmationTtlSeconds = MANDATE_CONFIRMATION_TTL_MS / 1_000;
  const [row] = await db<MandateRow[]>`
    INSERT INTO auth.mandates (
      subject_kind, subject_user_id, subject_service_account_id,
      owner_app_id, workload_type, workload_id, policy, expires_at,
      confirmed_at, confirmation_deadline, created_by_user_id
    ) VALUES (
      ${input.subject.type},
      ${input.subject.type === "user" ? input.subject.id : null}::uuid,
      ${input.subject.type === "service_account" ? input.subject.id : null}::uuid,
      ${ownerAppId.data}, ${workloadType.data}, ${workloadId.data}, ${policy.data}::jsonb,
      ${expiresAt},
      CASE WHEN ${ownerConfirmation} THEN NULL ELSE now() END,
      CASE WHEN ${ownerConfirmation} THEN now() + (${confirmationTtlSeconds} * interval '1 second') ELSE NULL END,
      ${input.authority.userId}::uuid
    )
    ON CONFLICT DO NOTHING
    RETURNING ${mandateColumns()}
  `;
  return row ? ok(mapMandate(row)) : fail(err.conflict("Mandate workload already exists"));
};

type CreateMandateInput = Omit<Parameters<typeof createMandateInDb>[0], "confirmation">;

const createMandateWithConfirmation = (
  input: CreateMandateInput,
  confirmation: "immediate" | "owner",
  options: { db?: SQL } = {},
): Promise<Result<Mandate>> => {
  const run = async (db: SQL): Promise<Result<Mandate>> => {
    const result = await createMandateInDb({ ...input, confirmation }, db);
    return audit.recordResult({
      action: "mandate.create",
      actor: createAuditActor(input.authority),
      target: { type: "mandate", id: result.ok ? result.data.id : null },
      metadata: {
        subjectType: input.subject.type,
        ownerAppId: input.ownerAppId.slice(0, 80),
        workloadType: input.workloadType.slice(0, 120),
        workloadId: input.workloadId.slice(0, 200),
        hasExpiry: input.expiresAt != null,
        confirmation,
        ...createAuditMetadata(input.authority),
      },
      result,
      db,
    });
  };
  return options.db ? run(options.db) : sql.begin(run);
};

/** Creates a mandate that is immediately usable inside the caller's workload transaction. */
export const createMandate = (input: CreateMandateInput, options: { db?: SQL } = {}): Promise<Result<Mandate>> =>
  createMandateWithConfirmation(input, "immediate", options);

/** Creates a remote-workload mandate that remains unusable until its owner confirms persistence. */
export const createPendingMandate = (input: CreateMandateInput, options: { db?: SQL } = {}): Promise<Result<Mandate>> =>
  createMandateWithConfirmation(input, "owner", options);

export const getMandate = (mandateId: string, options: { db?: SQL } = {}): Promise<Mandate | null> => load(mandateId, options.db ?? sql);

export type MandateListScope = { kind: "user"; userId: string } | { kind: "owner"; ownerAppId: string } | { kind: "admin" };

export const listMandates = async (config: {
  scope: MandateListScope;
  pagination?: PageParams;
  filter?: { ownerAppId?: string; state?: MandateState };
  db?: SQL;
}): Promise<Paginated<Mandate>> => {
  const db = config.db ?? sql;
  const requestedPerPage = config.pagination?.perPage ?? 50;
  const { page, perPage, offset } = paginate({
    ...config.pagination,
    perPage: Math.max(1, Math.min(100, Number.isFinite(requestedPerPage) ? Math.floor(requestedPerPage) : 50)),
  });
  const conditions = [sql`TRUE`];
  if (config.scope.kind === "user") {
    const userId = UUID.safeParse(config.scope.userId);
    conditions.push(
      userId.success
        ? sql`(subject_user_id = ${userId.data}::uuid OR subject_service_account_id IN (
            SELECT account.id FROM auth.service_accounts account
            WHERE account.owned_by_user_id = ${userId.data}::uuid AND account.account_access = 'owner'))`
        : sql`FALSE`,
    );
  } else if (config.scope.kind === "owner") {
    const owner = CapabilityAppIdSchema.safeParse(config.scope.ownerAppId);
    conditions.push(owner.success ? sql`owner_app_id = ${owner.data}` : sql`FALSE`);
  }
  if (config.filter?.ownerAppId) {
    const owner = CapabilityAppIdSchema.safeParse(config.filter.ownerAppId);
    conditions.push(owner.success ? sql`owner_app_id = ${owner.data}` : sql`FALSE`);
  }
  if (config.filter?.state) conditions.push(sql`state = ${config.filter.state}`);
  const where = conditions.slice(1).reduce((combined, condition) => sql`${combined} AND ${condition}`, conditions[0]!);
  const [countRows, rows] = await Promise.all([
    db<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM auth.mandates WHERE ${where}`,
    db<MandateRow[]>`${selectMandate()} WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ${perPage} OFFSET ${offset}`,
  ]);
  const total = countRows[0]?.count ?? 0;
  return { items: rows.map(mapMandate), page, perPage, total, hasNext: page * perPage < total };
};

const confirmMandateInDb = async (
  input: { mandateId: string; expectedRevision: number; authority: MandateWorkloadAuthority },
  db: SQL,
): Promise<Result<Mandate>> => {
  let existing = await load(input.mandateId, db);
  if (!existing) return fail(err.notFound("Mandate"));
  if (existing.ownerAppId !== input.authority.ownerAppId) return fail(err.forbidden("Cannot confirm this mandate"));
  if (isAgentWorkload(existing)) return agentMandateDenied();
  await lockWorkload(existing.ownerAppId, existing.workloadType, existing.workloadId, db);
  const [current] = await db<(MandateRow & { reserved_subject: boolean })[]>`
    ${selectMandate(sql`, EXISTS (
      SELECT 1 FROM auth.users u WHERE u.id=COALESCE(auth.mandates.subject_user_id, ${accountPersonSql()})
        AND ${reservedEmergencyIdentitySql("u")}
    ) AS reserved_subject`)} WHERE id=${input.mandateId}::uuid
  `;
  if (!current) return fail(err.notFound("Mandate"));
  if (current.reserved_subject) return reservedSubjectDenied();
  existing = mapMandate(current);
  if (existing.state === "revoked") return fail(err.conflict("Mandate is revoked"));
  if (existing.revision !== input.expectedRevision) return fail(err.conflict("Mandate revision changed"));
  if (existing.confirmedAt) return ok(existing);
  const [claimed] = await db<{ id: string }[]>`
    SELECT id FROM auth.mandates
    WHERE owner_app_id = ${existing.ownerAppId}
      AND workload_type = ${existing.workloadType} AND workload_id = ${existing.workloadId}
      AND confirmed_at IS NOT NULL AND state IN ('active', 'paused')
      AND id <> ${existing.id}::uuid
  `;
  if (claimed) return fail(err.conflict("Mandate workload already has confirmed authority"));
  const [row] = await db<MandateRow[]>`
    UPDATE auth.mandates
    SET confirmed_at = now(), confirmation_deadline = NULL, updated_at = now()
    WHERE id = ${existing.id}::uuid
      AND revision = ${input.expectedRevision}::bigint
      AND state <> 'revoked'
      AND confirmed_at IS NULL
      AND confirmation_deadline > now()
    RETURNING ${mandateColumns()}
  `;
  return row ? ok(mapMandate(row)) : fail(err.conflict("Mandate confirmation expired or changed"));
};

export const confirmMandate = (input: Parameters<typeof confirmMandateInDb>[0], options: { db?: SQL } = {}): Promise<Result<Mandate>> =>
  auditedMutation(options, {
    action: "mandate.confirm",
    authority: input.authority,
    targetId: () => input.mandateId,
    metadata: { expectedRevision: input.expectedRevision },
    mutate: (db) => confirmMandateInDb(input, db),
  });

const updateMandatePolicyInDb = async (
  input: {
    mandateId: string;
    expectedRevision: number;
    authority: MandateMutationAuthority;
    policy: unknown;
  },
  db: SQL,
): Promise<Result<Mandate>> => {
  return changedRow(input.mandateId, input.expectedRevision, input.authority, db, async (current) => {
    const policy = parsePolicyForWorkload(input.policy, {
      subject: current.subject,
      ownerAppId: current.ownerAppId,
      workloadType: current.workloadType,
    });
    if (!policy.ok) return policy;
    // Removing an old policy requires a new activation, never a policy update or resume.
    if (current.policy !== null && policy.data === null)
      return fail(err.forbidden("Activate a new Code version to confirm a policy-free entry"));
    const ofPerson = isAccountOfPerson(current);
    if (current.policy !== null && policy.data !== null && !isMandatePolicyNarrowing(current.policy, policy.data)) {
      if (input.authority.kind === "workload") return fail(err.forbidden("Workloads may only narrow mandate policy"));
      if (!mayGive(input.authority, current))
        return fail(err.forbidden("Only the person who owns this service account may widen the mandate policy"));
      if (ofPerson) requireCoreToGive();
    }
    if (JSON.stringify(current.policy) === JSON.stringify(policy.data)) return ok(current);
    // The database refuses a change of this policy from a version that does not check who may widen it.
    if (ofPerson) await db`SELECT set_config('cloud.checked_mandate_policy', ${current.id}, true)`;
    const [row] = await db<MandateRow[]>`
      UPDATE auth.mandates
      SET policy = ${policy.data}::jsonb, revision = revision + 1, updated_at = now()
      WHERE id = ${current.id}::uuid AND revision = ${input.expectedRevision}::bigint AND state <> 'revoked'
      RETURNING ${mandateColumns()}
    `;
    return ok(row ?? null);
  });
};

export const updateMandatePolicy = (
  input: Parameters<typeof updateMandatePolicyInDb>[0],
  options: { db?: SQL } = {},
): Promise<Result<Mandate>> =>
  auditedMutation(options, {
    action: "mandate.policy.update",
    authority: input.authority,
    targetId: () => input.mandateId,
    metadata: { expectedRevision: input.expectedRevision },
    mutate: (db) => updateMandatePolicyInDb(input, db),
  });

/** Policy is the only mutable authority payload; lifecycle has explicit operations below. */
export const updateMandate = updateMandatePolicy;

const setMandateState = async (
  input: { mandateId: string; expectedRevision: number; authority: MandateMutationAuthority },
  state: "paused" | "active",
  options: { db?: SQL } = {},
): Promise<Result<Mandate>> => {
  const db = options.db ?? sql;
  return changedRow(input.mandateId, input.expectedRevision, input.authority, db, async (current) => {
    if (state === "active" && input.authority.kind === "workload") return fail(err.forbidden("Workloads cannot resume mandates"));
    if (state === "active" && isAgentWorkload(current)) return agentMandateDenied();
    if (state === "active" && isAccountOfPerson(current) && current.personId !== null) {
      if (!mayGive(input.authority, current))
        return fail(err.forbidden("Only the person who owns this service account may resume the mandate"));
      requireCoreToGive();
      await lockAccountOfPerson(current.subject.id, current.personId, db);
      const subject = await checkSubject(current.subject, current.personId, db);
      if (!subject.ok) return subject;
    } else if (state === "active" && !(await checkSubject(current.subject, current.personId, db)).ok) return ok(null);
    if (
      state === "active" &&
      !(await subjectAppAccess(
        current,
        [
          current.ownerAppId === "runner" && current.workloadType === "code.version" ? "core" : current.ownerAppId,
          ...(current.policy === null || current.policy.apps === "*" ? [] : current.policy.apps),
        ],
        db,
      ))
    ) {
      return fail(err.forbidden("App access was denied. Ask someone who manages access before resuming this mandate."));
    }
    if (current.state === state) return ok(current);
    if (state === "paused" && current.state !== "active") return ok(null);
    if (state === "active" && current.state !== "paused") return ok(null);
    const [row] = await db<MandateRow[]>`
      UPDATE auth.mandates
      SET state = ${state}, revision = revision + 1, updated_at = now()
      WHERE id = ${current.id}::uuid AND revision = ${input.expectedRevision}::bigint AND state = ${current.state}
      RETURNING ${mandateColumns()}
    `;
    return ok(row ?? null);
  });
};

export const pauseMandate = (
  input: { mandateId: string; expectedRevision: number; authority: MandateMutationAuthority },
  options: { db?: SQL } = {},
): Promise<Result<Mandate>> =>
  auditedMutation(options, {
    action: "mandate.pause",
    authority: input.authority,
    targetId: () => input.mandateId,
    metadata: { expectedRevision: input.expectedRevision },
    mutate: (db) => setMandateState(input, "paused", { db }),
  });

export const resumeMandate = (
  input: { mandateId: string; expectedRevision: number; authority: MandateInteractiveAuthority | MandateAdminAuthority },
  options: { db?: SQL } = {},
): Promise<Result<Mandate>> =>
  auditedMutation(options, {
    action: "mandate.resume",
    authority: input.authority,
    targetId: () => input.mandateId,
    metadata: { expectedRevision: input.expectedRevision },
    mutate: (db) => setMandateState(input, "active", { db }),
  });

const revokeMandateInDb = async (
  input: { mandateId: string; expectedRevision: number; authority: MandateMutationAuthority; reason: string },
  db: SQL,
): Promise<Result<Mandate>> => {
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) return fail(err.badInput("Mandate revocation reason must be between 1 and 500 characters"));
  const existing = await load(input.mandateId, db);
  if (!existing) return fail(err.notFound("Mandate"));
  if (!mutationAccess(existing, input.authority)) return fail(err.forbidden("Cannot revoke this mandate"));
  if (isMandateOfAgent(existing)) return agentMandateDenied();
  if (existing.state === "revoked") return ok(existing);
  if (existing.revision !== input.expectedRevision) return fail(err.conflict("Mandate revision changed"));
  const [row] = await db<MandateRow[]>`
    UPDATE auth.mandates
    SET state = 'revoked', revision = revision + 1, updated_at = now(), revoked_at = now(),
        revoked_by_user_id = ${input.authority.kind === "interactive" || input.authority.kind === "admin" ? input.authority.userId : null}::uuid,
        revoked_by_app_id = ${input.authority.kind === "workload" ? input.authority.ownerAppId : null},
        revoke_reason = ${reason}
    WHERE id = ${existing.id}::uuid AND revision = ${input.expectedRevision}::bigint AND state <> 'revoked'
    RETURNING ${mandateColumns()}
  `;
  return row ? ok(mapMandate(row)) : fail(err.conflict("Mandate changed; read it and retry"));
};

export const revokeMandate = (input: Parameters<typeof revokeMandateInDb>[0], options: { db?: SQL } = {}): Promise<Result<Mandate>> =>
  auditedMutation(options, {
    action: "mandate.revoke",
    authority: input.authority,
    targetId: () => input.mandateId,
    metadata: { expectedRevision: input.expectedRevision },
    mutate: (db) => revokeMandateInDb(input, db),
  });

export const MANDATE_POLICY_DENIED_MESSAGE = "Mandate policy does not allow this operation";
const AGENT_RULE_DENIED_MESSAGE = "The rules of the agent do not allow this operation";

/** What the agent does alone, and what somebody has approved. To ask the app about a call is not to do it. */
const agentMayCall = (decision: AgentDecision, call: { operation: string; actionApproval?: "none" | "approved" }): boolean =>
  decision.level === "auto" ||
  (decision.level === "ask" && (call.actionApproval === "approved" || call.operation.startsWith("capability.action.review:")));

export const validateMandateIssueAuthority = async (
  input: {
    mandateId: string;
    ownerAppId: string;
    targetAppId: string;
    operation: string;
    actionApproval?: "none" | "approved";
    input?: unknown;
    call?: NormalizedCapabilityCall;
    capabilityPolicy?: CapabilityActionPolicy;
    capabilityApproval?: "none" | "rememberable" | "always";
    expectedRevision?: number;
    requestId?: string;
    /** Set only inside the authenticated Code runner bridge after run/version admission. */
    codeRun?: boolean;
    /** What `decideForAgent` says about exactly this call. Set only by Core. Without it the mandate of an agent allows nothing. */
    agentDecision?: AgentDecision;
  },
  options: { db?: SQL } = {},
): Promise<Result<MandateIssueAuthority>> => {
  if (!UUID.safeParse(input.mandateId).success) {
    return denyMandateIssue(err.forbidden("Mandate identifier is invalid"));
  }
  const owner = CapabilityAppIdSchema.safeParse(input.ownerAppId);
  const target = CapabilityAppIdSchema.safeParse(input.targetAppId);
  const operation = OperationSchema.safeParse(input.operation);
  const expectedRevision = input.expectedRevision === undefined ? null : RevisionSchema.safeParse(input.expectedRevision);
  const requestId = input.requestId === undefined ? null : RequestIdSchema.safeParse(input.requestId);
  if (!owner.success || !target.success || !operation.success || expectedRevision?.success === false || requestId?.success === false) {
    return denyMandateIssue(err.badInput("Invalid mandate invocation"));
  }
  const db = options.db ?? sql;
  const [row] = await db<MandateCurrentRow[]>`
    SELECT mandate.*, service_account.kind AS service_account_kind,
      CASE WHEN service_account.account_access = 'owner' THEN service_account.owned_by_user_id END AS account_person_id,
      (mandate.expires_at IS NULL OR mandate.expires_at > now()) AS not_expired,
      CASE mandate.subject_kind
        WHEN 'user' THEN user_account.id IS NOT NULL
          AND (user_account.account_expires IS NULL OR user_account.account_expires > now())
          AND NOT ${accountLockedSql(sql`user_account.id`)}
        WHEN 'service_account' THEN service_account.id IS NOT NULL
          AND (service_account.account_access = 'owner') = (service_account.owned_by_user_id IS NOT NULL)
          AND service_account.status = 'active'
        ELSE false
      END AS subject_active
    FROM auth.mandates mandate
    LEFT JOIN auth.users user_account ON user_account.id = mandate.subject_user_id
    LEFT JOIN auth.service_accounts service_account ON service_account.id = mandate.subject_service_account_id
    WHERE mandate.id = ${input.mandateId}::uuid
    LIMIT 1
    FOR SHARE OF mandate
  `;
  if (!row || (row.owner_app_id === "core" && row.workload_type === "ai.chat-task"))
    return denyMandateIssue(err.forbidden("Mandate is unavailable"));
  const personId = row.subject_user_id ?? row.account_person_id;
  // The query has checked the account already. For an account that acts with all rights of a person, the person decides too.
  if (!row.subject_active || (personId !== null && !(await checkSubject({ type: "user", id: personId }, personId, db)).ok))
    return denyMandateIssue(err.forbidden("Mandate subject is unavailable"));
  if (row.owner_app_id !== owner.data) {
    return denyMandateIssue(err.forbidden("Mandate owner does not match"));
  }
  if (row.state !== "active" || row.confirmed_at === null || !row.not_expired) {
    return denyMandateIssue(err.forbidden("Mandate is not active"));
  }
  if (input.expectedRevision !== undefined && Number(row.revision) !== input.expectedRevision) {
    return denyMandateIssue(err.conflict("Mandate revision changed"));
  }
  const workload = { ownerAppId: row.owner_app_id, workloadType: row.workload_type };
  const codeVersion = isCodeVersionWorkload(workload);
  if (codeVersion && !input.codeRun) return denyMandateIssue(err.forbidden("Code version invocations require the runner bridge"));
  // The mandate of an agent has no list. So a call needs the decision about it, and a decision is worth nothing elsewhere.
  if (isAgentWorkload(workload) !== (input.agentDecision !== undefined))
    return denyMandateIssue(err.forbidden("Only Core calls for an agent, with the decision of its rules"));
  if (input.agentDecision && !agentMayCall(input.agentDecision, { operation: operation.data, actionApproval: input.actionApproval }))
    return denyMandateIssue(err.forbidden(AGENT_RULE_DENIED_MESSAGE));
  let policy: MandatePolicyV1 | null;
  try {
    policy = row.policy === null && worksWithoutList(workload) ? null : parseMandatePolicy(parsePgJsonValue(row.policy));
  } catch {
    return denyMandateIssue(err.forbidden("Mandate policy is invalid"));
  }
  if (
    policy !== null &&
    !mandatePolicyAllows(policy, {
      appId: target.data,
      operation: operation.data,
      actionApproval: input.actionApproval ?? "none",
      input: input.input,
      call: input.call,
      legacyCodeAccount: row.service_account_kind === "code",
      codeVersion,
      capabilityApproval: input.capabilityApproval,
      capabilityPolicy: input.capabilityPolicy,
    })
  ) {
    return denyMandateIssue(err.forbidden(MANDATE_POLICY_DENIED_MESSAGE));
  }
  const mandate = mapMandate(row);
  if (row.service_account_kind === "code" && !isCodeVersionWorkload(mandate))
    return denyMandateIssue(err.forbidden("Code requires a Core version mandate"));
  if (
    !(await subjectAppAccess(mandate, [codeVersion ? "core" : mandate.ownerAppId, target.data], db, row.service_account_kind ?? undefined))
  ) {
    return denyMandateIssue(err.forbidden("App access was denied. Ask someone who manages access before running this mandate."));
  }
  return ok({
    mandateId: mandate.id,
    mandateRevision: mandate.revision,
    subject: mandate.subject,
    personId: mandate.personId,
    ownerAppId: mandate.ownerAppId,
    workloadType: mandate.workloadType,
    workloadId: mandate.workloadId,
    targetAppId: target.data,
    operation: operation.data,
    policy,
  });
};

const metricForIssueDenial = (error: MandateIssueError): Exclude<MandateMetricName, "issue_allowed"> => {
  switch (error.message) {
    case "Mandate is unavailable":
      return "issue_denied_unavailable";
    case "Mandate subject is unavailable":
      return "issue_denied_subject";
    case "Mandate owner does not match":
      return "issue_denied_owner";
    case "Mandate is not active":
      return "issue_denied_inactive";
    case "Mandate revision changed":
      return "issue_denied_revision";
    case "Mandate policy is invalid":
    case MANDATE_POLICY_DENIED_MESSAGE:
    case AGENT_RULE_DENIED_MESSAGE:
      return "issue_denied_policy";
    default:
      return "issue_denied_invalid";
  }
};

const issueAuditParams = <T>(
  input: Parameters<typeof validateMandateIssueAuthority>[0],
  result: Result<T>,
  mandateRevision: number | null,
  db: SQL,
) => {
  const requestId = input.requestId === undefined ? null : RequestIdSchema.safeParse(input.requestId);
  return {
    action: "mandate.issue",
    target: { type: "mandate", id: input.mandateId.slice(0, 36) },
    requestId: requestId?.success ? requestId.data : null,
    metadata: {
      ownerAppId: input.ownerAppId.slice(0, 80),
      targetAppId: input.targetAppId.slice(0, 80),
      operation: input.operation.slice(0, 180),
      revision: mandateRevision,
      ...(requestId?.success ? { requestId: requestId.data } : {}),
      provenance: "background-broker",
    },
    result,
    db,
  };
};

/**
 * Holds the mandate row through issuance so a concurrent pause or revoke
 * cannot commit between validation and the caller's in-memory signing step.
 */
export const withMandateIssueAuthority = <T>(
  input: Parameters<typeof validateMandateIssueAuthority>[0],
  use: (authority: MandateIssueAuthority) => Promise<T>,
  options: { db?: SQL } = {},
): Promise<Result<T>> => {
  const run = async (db: SQL): Promise<Result<T>> => {
    const authority = await validateMandateIssueAuthority(input, { db });
    if (!authority.ok) {
      mandateMetrics.increment(metricForIssueDenial(authority.error));
      return audit.recordResult(issueAuditParams(input, authority, input.expectedRevision ?? null, db));
    }
    let issued: Result<T>;
    let callbackFailed = false;
    try {
      issued = ok(await use(authority.data));
    } catch {
      callbackFailed = true;
      issued = fail(err.internal("Mandate invocation issuance failed"));
    }
    const audited = await audit.recordResult(issueAuditParams(input, issued, authority.data.mandateRevision, db));
    mandateMetrics.increment(callbackFailed ? "issue_failed_internal" : "issue_allowed");
    return audited;
  };
  // Return failures as data so an enclosing key-lock transaction can commit
  // the failure audit before its caller maps the Result to an HTTP error.
  return options.db ? run(options.db) : sql.begin(run);
};

const ORPHAN_RECONCILE_LIMIT = 100;
const ORPHAN_RECONCILE_INTERVAL_MS = 60_000;
const log = logger("mandates");
let mandateMaintenance: ReturnType<typeof startRuntimeInterval> | null = null;

/** Revokes a bounded batch of remote mandates whose owner never confirmed persistence. */
export const reconcileUnconfirmedMandates = async (options: { db?: SQL; limit?: number } = {}): Promise<number> => {
  const limit = Math.max(1, Math.min(ORPHAN_RECONCILE_LIMIT, Math.floor(options.limit ?? ORPHAN_RECONCILE_LIMIT)));
  const run = async (db: SQL): Promise<number> => {
    const rows = await db<MandateRow[]>`
      WITH candidates AS (
        SELECT id
        FROM auth.mandates
        WHERE state IN ('active', 'paused')
          AND confirmed_at IS NULL
          AND confirmation_deadline <= now()
        ORDER BY confirmation_deadline, id
        LIMIT ${limit}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE auth.mandates mandate
      SET state = 'revoked',
          revision = mandate.revision + 1,
          updated_at = now(),
          revoked_at = now(),
          revoke_reason = 'Workload registration was not confirmed'
      FROM candidates
      WHERE mandate.id = candidates.id
      RETURNING mandate.*
    `;
    for (const row of rows) {
      await audit.record(
        {
          action: "mandate.orphan.revoke",
          outcome: "allowed",
          target: { type: "mandate", id: row.id },
          reason: "Workload registration was not confirmed",
          metadata: {
            ownerAppId: row.owner_app_id,
            workloadType: row.workload_type,
            workloadId: row.workload_id,
            revision: Number(row.revision),
          },
        },
        db,
      );
    }
    return rows.length;
  };
  return options.db ? run(options.db) : sql.begin(run);
};

export const startMandateMaintenance = (): (() => void) => {
  if (mandateMaintenance) return () => undefined;
  const maintenance = startRuntimeInterval({
    run: async () => {
      await reconcileUnconfirmedMandates();
    },
    intervalMs: ORPHAN_RECONCILE_INTERVAL_MS,
    onError: (error) => log.error("Mandate orphan reconciliation failed", { error }),
  });
  mandateMaintenance = maintenance;
  return () => {
    if (mandateMaintenance === maintenance) mandateMaintenance = null;
    void maintenance.stop();
  };
};

export const mandates = {
  create: createMandate,
  createPending: createPendingMandate,
  get: getMandate,
  list: listMandates,
  confirm: confirmMandate,
  update: updateMandate,
  updatePolicy: updateMandatePolicy,
  pause: pauseMandate,
  resume: resumeMandate,
  revoke: revokeMandate,
  validateIssueAuthority: validateMandateIssueAuthority,
  withIssueAuthority: withMandateIssueAuthority,
  reconcileUnconfirmed: reconcileUnconfirmedMandates,
  metrics: mandateMetrics,
} as const;
