import type { SQL } from "bun";
import type { UserProvider } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { withoutAccountMark } from "../../runtime/request-id";
import { requestAccount, sentRequestId } from "../../runtime/request-sql";
import { err, fail, type PageParams, type Paginated, paginate, type Result, type ServiceError } from "../../server/services";
import { logger } from "../logging";
import { escapeLikePattern, parsePgJsonRecord, toPgTextArray } from "../postgres";

export type AuditOutcome = "allowed" | "denied" | "failed";
export type AuditActionGroup = "service_accounts";

export type AuditActor = {
  userId?: string | null;
  uid?: string | null;
  provider?: UserProvider | string | null;
  roles?: readonly string[] | null;
  /**
   * The account that acted, where the writer knows it. Without it the entry takes the account of the running request, and
   * work outside a request has none. `auditActorOf` fills it.
   */
  account?: AuditAccount;
};

export type AuditTarget = {
  type?: string | null;
  id?: string | null;
  label?: string | null;
  provider?: UserProvider | string | null;
};

/** The account that acted: a person's own, or a service account. */
export type AuditAccount = { kind: "person" | "service_account"; id: string };

export type AuditEvent = {
  id: number;
  createdAt: string;
  action: string;
  outcome: AuditOutcome;
  actor: {
    /** The person whose rights applied, also when a key of this person acted, or who owns the account that acted. */
    userId: string | null;
    uid: string | null;
    provider: string | null;
    roles: string[];
    /** Absent when the entry was written outside a request, for somebody else, or before Cloud recorded accounts. */
    account?: AuditAccount;
  };
  target: {
    type: string | null;
    id: string | null;
    label: string | null;
    provider: string | null;
  };
  reason: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  requestId: string | null;
  metadata: Record<string, unknown>;
};

export type AuditListFilter = {
  automatic?: "hide" | "include";
  search?: string;
  actor?: string;
  target?: string;
  action?: string;
  actionGroup?: AuditActionGroup;
  serviceAccountId?: string;
  outcome?: AuditOutcome;
  provider?: UserProvider | string;
  days?: number;
};

export type SelfServiceAuditActivity = {
  id: number;
  createdAt: string;
  action: string;
  label: string;
  outcome: AuditOutcome;
  context: string | null;
  /** The service account that acted for the person, such as an API key. Absent when the person acted. */
  account?: AuditAccount;
};

export type AuditRecordParams = {
  action: string;
  outcome: AuditOutcome;
  actor?: AuditActor | null;
  target?: AuditTarget | null;
  reason?: string | null;
  error?: Pick<ServiceError, "code" | "message"> | { code?: string | null; message?: string | null } | null;
  requestId?: string | null;
  metadata?: Record<string, unknown> | null;
};

type AuditDb = typeof sql;

type AuditableResult = { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; status: number } };

type DbAuditRow = {
  id: number;
  created_at: Date | string;
  action: string;
  outcome: string;
  actor_user_id: string | null;
  actor_uid: string | null;
  actor_provider: string | null;
  actor_roles: string[] | null;
  actor_account_kind: AuditAccount["kind"] | null;
  actor_account_id: string | null;
  target_type: string | null;
  target_id: string | null;
  target_label: string | null;
  target_provider: string | null;
  reason: string | null;
  error_code: string | null;
  error_message: string | null;
  request_id: string | null;
  metadata: Record<string, unknown> | string | null;
};

const log = logger("audit");
const SENSITIVE_KEY_PATTERN = /(password|secret|token|cookie|authorization|api[_-]?key|private[_-]?key|session|ipa[_-]?session)/i;
const REDACTED = "[REDACTED]";
const MAX_STRING_LENGTH = 500;
const MAX_ARRAY_LENGTH = 50;
const MAX_DEPTH = 8;
const SELF_SERVICE_ACTION_LABELS = {
  "accounts.user.change_own_password": "Password changed",
  "accounts.user.remove_self": "Account deleted",
  "accounts.user.update": "Profile updated",
  "accounts.request.create": "Account request submitted",
  "accounts.request.withdraw": "Account request withdrawn",
  "accounts.user.extend_account": "Account extended",
  "service_account.create": "Service account created",
  "service_account.update": "Service account changed",
  "service_account.avatar.update": "Picture of a service account changed",
  "service_account.avatar.clear": "Photo of a service account deleted",
  "service_account.delete": "Service account deleted",
  "service_account_credential.create": "API key created",
  "service_account_credential.replace": "API key replaced",
  "service_account_credential.revoke": "API key revoked",
  "service_account_credential.authenticate": "API key used",
  "webauthn_credential.create": "Passkey added",
  "webauthn_credential.delete": "Passkey removed",
  "webauthn_credential.authenticate": "Passkey used",
  "auth.pwa.device.enroll": "App paired",
  "auth.pwa.device.revoke": "App removed",
  "auth.session.sign_out_others": "Signed out everywhere else",
} as const satisfies Record<string, string>;
const SELF_SERVICE_ACTIONS = Object.keys(SELF_SERVICE_ACTION_LABELS);

const asString = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
};

const asRoleArray = (roles: readonly string[] | null | undefined): string[] => [
  ...new Set((roles ?? []).map((role) => role.trim()).filter(Boolean)),
];

export const sanitizeAuditMetadata = (value: unknown, depth = 0): unknown => {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value.length > MAX_STRING_LENGTH ? `${value.slice(0, MAX_STRING_LENGTH)}...` : value;
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object") return null;
  if (depth >= MAX_DEPTH) return "[MAX_DEPTH]";

  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY_LENGTH).map((item) => sanitizeAuditMetadata(item, depth + 1));
    if (value.length > MAX_ARRAY_LENGTH) items.push(`[${value.length - MAX_ARRAY_LENGTH} more]`);
    return items;
  }

  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    out[key] = SENSITIVE_KEY_PATTERN.test(key) ? REDACTED : sanitizeAuditMetadata(child, depth + 1);
  }
  return out;
};

export const sanitizeAuditText = (value: string | null | undefined): string | null => {
  const text = asString(value);
  if (!text) return null;
  if (SENSITIVE_KEY_PATTERN.test(text)) return REDACTED;
  return text.length > MAX_STRING_LENGTH ? `${text.slice(0, MAX_STRING_LENGTH)}...` : text;
};

const accountOf = (row: DbAuditRow): { account?: AuditAccount } =>
  row.actor_account_kind && row.actor_account_id ? { account: { kind: row.actor_account_kind, id: row.actor_account_id } } : {};

const mapRow = (row: DbAuditRow): AuditEvent => ({
  id: Number(row.id),
  createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  action: row.action,
  outcome: row.outcome as AuditOutcome,
  actor: {
    userId: row.actor_user_id,
    uid: row.actor_uid,
    provider: row.actor_provider,
    roles: row.actor_roles ?? [],
    ...accountOf(row),
  },
  target: {
    type: row.target_type,
    id: row.target_id,
    label: row.target_label,
    provider: row.target_provider,
  },
  reason: row.reason,
  errorCode: row.error_code,
  errorMessage: row.error_message,
  requestId: row.request_id,
  metadata: parsePgJsonRecord(row.metadata) ?? {},
});

const mapSelfServiceActivityRow = (row: DbAuditRow): SelfServiceAuditActivity => ({
  id: Number(row.id),
  createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  action: row.action,
  label: SELF_SERVICE_ACTION_LABELS[row.action as keyof typeof SELF_SERVICE_ACTION_LABELS] ?? row.action,
  outcome: row.outcome as AuditOutcome,
  context: row.target_label ?? null,
  ...(row.actor_account_kind === "service_account" ? accountOf(row) : {}),
});

const outcomeForError = (error: { code: string; status: number } | null | undefined): AuditOutcome => {
  if (!error) return "allowed";
  // A capability that needs a person refuses every other account with 400 and this code. That is a refusal, too.
  return error.status === 401 || error.status === 403 || error.code === "ONLY_FOR_PEOPLE" ? "denied" : "failed";
};

/** Sign-ins with a key name the account in their metadata, and are written before the request knows who acts. */
const NAMES_ACCOUNT_ITSELF = new Set(["service_account_credential.authenticate"]);

/**
 * The account of the running request, when it is the one the entry speaks about. An entry can name somebody else on
 * purpose, such as work in the name of another person or a part of Cloud. It then stays without an account.
 */
const actingAccount = (entry: AuditRecordParams) => {
  const userId = asString(entry.actor?.userId);
  const uid = asString(entry.actor?.uid);
  if (entry.actor?.account) return { ...entry.actor.account, personId: userId, signInName: userId ? uid : null, names: [] };
  const account = requestAccount();
  // Cloud or an app acted by itself, also when a request was the occasion.
  if (!account || entry.metadata?.provenance === "system" || NAMES_ACCOUNT_ITSELF.has(entry.action)) return null;
  if (userId) return userId === account.personId ? account : null;
  if (!uid) return asString(entry.actor?.provider) ? null : account;
  // Writers that know no person name the account by its id, some with a prefix such as `service-account:`, or by its name.
  return uid === account.id || uid.endsWith(`:${account.id}`) || account.names.includes(uid) ? account : null;
};

/**
 * `actor_uid` is the sign-in name of the person, also when a service account uses that person's rights: writers often put
 * the account there, and the entry must still name the person when both are gone. An account with rights of its own acts
 * without a person; where a writer calls it by its name, the id takes the place, because an entry stores no name of an
 * account. If a person owns it, `recordMany` then puts that person there.
 */
const actorUid = (entry: AuditRecordParams, account: ReturnType<typeof actingAccount>) => {
  const uid = asString(entry.actor?.uid);
  if (account?.kind !== "service_account") return uid;
  return account.signInName ?? (uid !== null && account.names.includes(uid) ? account.id : uid);
};

/** Some writers put the ID of the request into the metadata, where the search of the log finds it. It is the sent one, too. */
const withSentRequestId = (metadata: Record<string, unknown>) =>
  typeof metadata.requestId === "string" ? { ...metadata, requestId: sentRequestId(metadata.requestId) } : metadata;

/** Write a caller-bounded set of events atomically, with the same sanitization as a single event. */
const recordMany = async (params: readonly AuditRecordParams[], db: AuditDb = sql): Promise<void> => {
  if (!params.length) return;
  const rows = params
    .map((entry) => ({ entry, account: actingAccount(entry) }))
    .map(({ entry, account }) => ({
      action: entry.action,
      outcome: entry.outcome,
      actor_user_id: asString(entry.actor?.userId) ?? account?.personId ?? null,
      actor_uid: actorUid(entry, account),
      actor_provider: asString(entry.actor?.provider),
      actor_account_kind: account?.kind ?? null,
      actor_account_id: account?.id ?? null,
      actor_roles: asRoleArray(entry.actor?.roles),
      target_type: asString(entry.target?.type),
      target_id: asString(entry.target?.id),
      target_label: asString(entry.target?.label),
      target_provider: asString(entry.target?.provider),
      reason: sanitizeAuditText(entry.reason),
      error_code: asString(entry.error?.code ?? null),
      error_message: sanitizeAuditText(entry.error?.message ?? null),
      request_id: entry.requestId ? asString(sentRequestId(entry.requestId)) : null,
      metadata: sanitizeAuditMetadata(withSentRequestId(entry.metadata ?? {})) ?? {},
    }));
  // Nobody who asks who calls learns the owner of an account with rights of its own, so the application cannot pass them.
  const hasAccount = rows.some((row) => row.actor_account_kind === "service_account");
  const columns = hasAccount
    ? sql`event.action, event.outcome, COALESCE(event.actor_user_id, owner.id), COALESCE(owner.uid, event.actor_uid), event.actor_provider,
        event.actor_account_kind, event.actor_account_id, event.actor_roles, event.target_type, event.target_id, event.target_label,
        event.target_provider, event.reason, event.error_code, event.error_message, event.request_id, event.metadata`
    : sql`*`;
  const owner = hasAccount
    ? sql`LEFT JOIN auth.service_accounts acting ON event.actor_account_kind = 'service_account'
          AND acting.id = event.actor_account_id AND acting.account_access = 'own'
        LEFT JOIN auth.users owner ON owner.id = acting.owned_by_user_id`
    : sql``;
  try {
    await db`INSERT INTO audit.events (
      action, outcome, actor_user_id, actor_uid, actor_provider, actor_account_kind, actor_account_id, actor_roles,
      target_type, target_id, target_label, target_provider, reason, error_code, error_message, request_id, metadata
    ) SELECT ${columns} FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS event(
      action text, outcome text, actor_user_id uuid, actor_uid text, actor_provider text,
      actor_account_kind text, actor_account_id uuid, actor_roles text[],
      target_type text, target_id text, target_label text, target_provider text, reason text,
      error_code text, error_message text, request_id text, metadata jsonb
    ) ${owner}`;
  } catch (error) {
    log.error("Audit write failed", {
      actions: params.map((entry) => entry.action),
      error,
    });
    throw error;
  }
};

const record = (params: AuditRecordParams, db: AuditDb = sql): Promise<void> => recordMany([params], db);

const recordResult = async <R extends AuditableResult>(params: {
  action: string;
  actor?: AuditActor | null;
  target?: AuditTarget | null;
  metadata?: Record<string, unknown> | null;
  requestId?: string | null;
  result: R;
  db?: AuditDb;
}): Promise<R> => {
  await record(
    {
      action: params.action,
      actor: params.actor,
      target: params.target,
      metadata: params.metadata,
      requestId: params.requestId,
      outcome: params.result.ok ? "allowed" : outcomeForError(params.result.error),
      reason: params.result.ok ? null : params.result.error.message,
      error: params.result.ok ? null : params.result.error,
    },
    params.db,
  );
  return params.result;
};

/**
 * Use only after an irreversible side effect already happened. Authorization
 * checks and pre-mutation validation must keep using `record`/`recordResult`
 * so missing audit storage can still fail closed before anything changes.
 */
const recordResultAfterSideEffect = async <R extends AuditableResult>(params: {
  action: string;
  actor?: AuditActor | null;
  target?: AuditTarget | null;
  metadata?: Record<string, unknown> | null;
  requestId?: string | null;
  result: R;
}): Promise<R> => {
  try {
    await recordResult(params);
  } catch (error) {
    log.error("Post-side-effect audit write failed", {
      action: params.action,
      outcome: params.result.ok ? "allowed" : outcomeForError(params.result.error),
      error,
    });
  }
  return params.result;
};

const deny = async <T>(params: {
  action: string;
  actor?: AuditActor | null;
  target?: AuditTarget | null;
  message?: string;
  metadata?: Record<string, unknown> | null;
}): Promise<Result<T>> => {
  const error = err.forbidden(params.message ?? "Access denied");
  await record({
    action: params.action,
    actor: params.actor,
    target: params.target,
    metadata: params.metadata,
    outcome: "denied",
    reason: error.message,
    error,
  });
  return fail(error);
};

/**
 * Service accounts by name, also deleted ones. An account of Code is left out: its name is a technical one that no screen
 * shows, and its title must not be searchable, because a match would tell it to somebody who does not manage the object.
 * An account of a person is found by everybody who reads the log, which shows its name anyway. No other search finds it.
 */
const accountsNamed = (pattern: string) => sql`
  SELECT id FROM auth.service_accounts WHERE kind IS DISTINCT FROM 'code' AND name ILIKE ${pattern} ESCAPE '\\'
  UNION ALL
  SELECT id FROM auth.deleted_service_accounts WHERE kind IS DISTINCT FROM 'code' AND name ILIKE ${pattern} ESCAPE '\\'`;

/**
 * Entries that a service account made with the rights of a person whose sign-in name matches. `actor_uid` keeps the name
 * from the time of the entry, and the log shows the one of today.
 */
const madeForPersonNamed = (pattern: string) => sql`(
  actor_account_kind = 'service_account'
  AND actor_user_id IN (SELECT id FROM auth.users WHERE uid ILIKE ${pattern} ESCAPE '\\')
)`;

const buildWhere = (filter: AuditListFilter = {}) => {
  const conditions: SQL.Query<unknown>[] = [sql`TRUE`];
  const search = filter.search?.trim();
  const actor = filter.actor?.trim();
  const target = filter.target?.trim();
  const provider = filter.provider?.trim();
  const days = filter.days && Number.isFinite(filter.days) && filter.days > 0 ? Math.min(Math.floor(filter.days), 3650) : null;

  if (search) {
    const pattern = `%${escapeLikePattern(search)}%`;
    // An application shows the request ID of a service account with an ending, and the log keeps it without. A text that is
    // no such ID, or only the ending, finds nothing more.
    const sentId = withoutAccountMark(search);
    const bySentId = sentId && sentId !== search ? sql`OR metadata->>'requestId' = ${sentId}` : sql``;
    conditions.push(sql`(
      action ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(actor_user_id::text, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(actor_uid, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(actor_account_id::text, '') ILIKE ${pattern} ESCAPE '\\'
      OR actor_account_id IN (${accountsNamed(pattern)})
      OR ${madeForPersonNamed(pattern)}
      OR COALESCE(target_label, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(target_id, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(reason, '') ILIKE ${pattern} ESCAPE '\\'
      OR COALESCE(error_message, '') ILIKE ${pattern} ESCAPE '\\'
      OR metadata::text ILIKE ${pattern} ESCAPE '\\'
      ${bySentId}
    )`);
  }

  if (actor) {
    const pattern = `%${escapeLikePattern(actor)}%`;
    conditions.push(sql`(
      actor_user_id::text = ${actor}
      OR actor_account_id::text = ${actor}
      OR COALESCE(actor_uid, '') ILIKE ${pattern} ESCAPE '\\'
      OR ${madeForPersonNamed(pattern)}
    )`);
  }
  if (target) {
    const pattern = `%${escapeLikePattern(target)}%`;
    conditions.push(sql`(target_id = ${target} OR COALESCE(target_label, '') ILIKE ${pattern} ESCAPE '\\')`);
  }
  if (filter.action?.trim()) conditions.push(sql`action = ${filter.action.trim()}`);
  if (filter.actionGroup === "service_accounts") {
    conditions.push(sql`(
      action LIKE 'service_account%'
      OR target_type IN ('service_account', 'service_account_credential')
      OR metadata ? 'serviceAccountId'
    )`);
  }
  if (filter.serviceAccountId?.trim()) {
    const serviceAccountId = filter.serviceAccountId.trim();
    conditions.push(sql`(
      (target_type = 'service_account' AND target_id = ${serviceAccountId})
      OR metadata->>'serviceAccountId' = ${serviceAccountId}
      OR actor_account_id::text = ${serviceAccountId}
    )`);
  }
  if (filter.outcome) conditions.push(sql`outcome = ${filter.outcome}`);
  if (provider) conditions.push(sql`(actor_provider = ${provider} OR target_provider = ${provider})`);
  if (days) conditions.push(sql`created_at >= now() - ${`${days} days`}::interval`);

  return conditions.reduce((acc, condition) => sql`${acc} AND ${condition}`);
};

/** An entry that an app's runtime key wrote on its own. Remove it when runtime keys are no longer issued (step 8). */
const automaticEntry = () => sql`(metadata->>'provenance' = 'system' AND metadata->>'service' = 'app-workload') IS TRUE`;

/**
 * How many matching entries the counts of `browse` cover at most, so their cost does not grow with the log. That is
 * 1,600 entries a day over the page's default 30 days, and took about 45 ms on a log of a million entries.
 */
export const AUDIT_COUNT_BOUND = 50_000;

/** The exact time of an entry in microseconds since 1970, and its id: `1766563200123456.4711`. */
const CURSOR = /^(\d{1,16})\.(\d{1,16})$/;

export type AuditBrowseConfig = {
  filter?: AuditListFilter;
  perPage: number;
  /**
   * The entries right after the one a cursor names, or right before it. A page number counts from the newest entry and
   * reads past every entry before the page; use it for the first page and for an address that has no cursor.
   */
  at: { page: number } | { olderThan: string } | { newerThan: string };
};

export type AuditBrowsePage = {
  /** Newest first, whichever way the page was reached. */
  items: AuditEvent[];
  /** The cursors of the first and the last item: `newerThan: first` is the page before, `olderThan: last` the next one. */
  cursors: { first: string; last: string } | null;
  /** Whether older entries follow. */
  hasNext: boolean;
  /** The entries that match. */
  total: number;
  /** With `automatic: "hide"`: the automatic entries that match and are left out of the page and of `total`. */
  hiddenAutomaticCount: number;
  /** At least `AUDIT_COUNT_BOUND` entries match: both counts cover the newest of them only, so there may be more. */
  countsAreLowerBounds: boolean;
};

/** The two statements of `browse`, not yet sent, also for a test that reads their plans. */
export const auditBrowseStatements = ({ filter, perPage, at }: AuditBrowseConfig) => {
  const where = buildWhere(filter);
  const visible = filter?.automatic === "hide" ? sql`${where} AND NOT (${automaticEntry()})` : where;
  const beyond = (cursor: string, side: SQL.Query<unknown>) => {
    const [, micros, id] = CURSOR.exec(cursor) ?? [];
    if (!micros || !id) throw new Error("Invalid audit cursor");
    return sql`(created_at, id) ${side} (timestamptz 'epoch' + ${micros}::bigint * interval '1 microsecond', ${id}::bigint)`;
  };
  const newer = "newerThan" in at;
  const place = "newerThan" in at ? beyond(at.newerThan, sql`>`) : "olderThan" in at ? beyond(at.olderThan, sql`<`) : sql`TRUE`;
  return {
    // One pass from the newest entry on counts both kinds. Two bounded counts would read a rare kind's whole range.
    counts: sql<{ matching: number; automatic: number }[]>`
      SELECT COUNT(*)::int AS matching, COUNT(*) FILTER (WHERE automatic)::int AS automatic
      FROM (
        SELECT ${automaticEntry()} AS automatic
        FROM audit.events
        WHERE ${where}
        ORDER BY created_at DESC, id DESC
        LIMIT ${AUDIT_COUNT_BOUND}
      ) newest
    `,
    // One entry more than the page shows says whether another page follows.
    rows: sql<(DbAuditRow & { cursor_micros: string })[]>`
      SELECT *, (EXTRACT(EPOCH FROM created_at) * 1000000)::bigint::text AS cursor_micros
      FROM audit.events
      WHERE ${visible} AND ${place}
      ORDER BY ${newer ? sql`created_at ASC, id ASC` : sql`created_at DESC, id DESC`}
      LIMIT ${perPage + 1}
      OFFSET ${"page" in at ? (Math.max(1, at.page) - 1) * perPage : 0}
    `,
  };
};

/**
 * One page of the log for a person who reads it, newest first. Its cost does not grow with the log: a later page starts
 * at a cursor instead of an offset, and the counts stop at `AUDIT_COUNT_BOUND`. The entries of a cursor page stay the
 * same while new ones arrive. A filter that few entries match, such as a search, still reads its whole range.
 */
const browse = async (config: AuditBrowseConfig): Promise<AuditBrowsePage> => {
  const statements = auditBrowseStatements(config);
  const [countRows, found] = await Promise.all([statements.counts, statements.rows]);
  const { matching = 0, automatic = 0 } = countRows[0] ?? {};
  const hiddenAutomaticCount = config.filter?.automatic === "hide" ? automatic : 0;
  const rows = found.slice(0, config.perPage);
  const newer = "newerThan" in config.at;
  if (newer) rows.reverse();
  const cursorOf = (row: (typeof rows)[number]) => `${row.cursor_micros}.${row.id}`;
  const first = rows[0];
  const last = rows.at(-1);
  return {
    items: rows.map(mapRow),
    cursors: first && last ? { first: cursorOf(first), last: cursorOf(last) } : null,
    // The entry that a `newerThan` cursor names is itself older than this page.
    hasNext: newer || found.length > config.perPage,
    total: matching - hiddenAutomaticCount,
    hiddenAutomaticCount,
    countsAreLowerBounds: matching >= AUDIT_COUNT_BOUND,
  };
};

/**
 * A numbered page with the exact total of the whole match, as the API promises it. Its count reads every entry of the
 * range and its offset every entry before the page, so a page that people open uses `browse`.
 */
const list = async (config: {
  pagination?: PageParams;
  filter?: AuditListFilter;
}): Promise<Paginated<AuditEvent> & { hiddenAutomaticCount?: number }> => {
  const { page, perPage, offset } = paginate(config.pagination);
  const where = buildWhere(config.filter);
  const hideAutomatic = config.filter?.automatic === "hide";
  const automatic = automaticEntry();
  const visibleWhere = hideAutomatic ? sql`${where} AND NOT (${automatic})` : where;
  const [countRows, rows] = await Promise.all([
    sql<{ count: number; automatic_count: number }[]>`
      SELECT COUNT(*)::int AS count,
        ${hideAutomatic ? sql`COUNT(*) FILTER (WHERE ${automatic})` : sql`0`}::int AS automatic_count
      FROM audit.events WHERE ${where}
    `,
    sql<DbAuditRow[]>`
      SELECT *
      FROM audit.events
      WHERE ${visibleWhere}
      ORDER BY created_at DESC, id DESC
      LIMIT ${perPage}
      OFFSET ${offset}
    `,
  ]);
  const hiddenAutomaticCount = countRows[0]?.automatic_count ?? 0;
  const total = (countRows[0]?.count ?? 0) - hiddenAutomaticCount;
  return {
    ...(hideAutomatic ? { hiddenAutomaticCount } : {}),
    items: rows.map(mapRow),
    page,
    perPage,
    total,
    hasNext: page * perPage < total,
  };
};

/**
 * The newest events in one statement, without a count: for a short "latest activity" that links to the full log
 * instead of paging. Automatic app keys stay out, as with `automatic: "hide"`. At most 50.
 *
 * Every condition is exact, never the log's search: a record's activity names its `target` (type and id), which
 * `idx_audit_events_target (target_type, target_id, created_at DESC)` serves, so a record never scans the log;
 * `actions` and `outcome` narrow it further. Without a target the newest events of the whole log come from
 * `idx_audit_events_created_at`.
 */
export type AuditLatest = {
  limit: number;
  target?: { type: string; id: string };
  actions?: readonly string[];
  outcome?: AuditOutcome;
};

/** The one statement of `latest`, also for a test that reads its plan. */
export const auditLatestQuery = (config: AuditLatest) => {
  const limit = Math.max(1, Math.min(Math.floor(config.limit), 50));
  const conditions: SQL.Query<unknown>[] = [sql`NOT (${automaticEntry()})`];
  if (config.target) conditions.push(sql`target_type = ${config.target.type} AND target_id = ${config.target.id}`);
  if (config.actions?.length) conditions.push(sql`action = ANY(${toPgTextArray([...config.actions])}::text[])`);
  if (config.outcome) conditions.push(sql`outcome = ${config.outcome}`);
  const where = conditions.reduce((acc, condition) => sql`${acc} AND ${condition}`);
  return sql<DbAuditRow[]>`
    SELECT *
    FROM audit.events
    WHERE ${where}
    ORDER BY created_at DESC, id DESC
    LIMIT ${limit}
  `;
};

const latest = async (config: AuditLatest): Promise<AuditEvent[]> => (await auditLatestQuery(config)).map(mapRow);

const listSelfServiceActivity = async (config: {
  userId: string;
  pagination?: PageParams;
  days?: number;
  /** Only the entries with this outcome. `outcomes` still counts the whole range. */
  outcome?: AuditOutcome;
}): Promise<Paginated<SelfServiceAuditActivity> & { outcomes: { denied: number; failed: number } }> => {
  const { page, perPage, offset } = paginate(config.pagination);
  const days = config.days && Number.isFinite(config.days) && config.days > 0 ? Math.min(Math.floor(config.days), 365) : 30;
  const outcome = config.outcome ?? null;
  const own = () => sql`
    actor_user_id = ${config.userId}::uuid
    AND action = ANY(${toPgTextArray(SELF_SERVICE_ACTIONS)}::text[])
    AND created_at >= now() - ${`${days} days`}::interval
  `;
  // One statement, so the counts and the entries come from the same moment and never contradict each other. The counts
  // stand on every row; a page without entries still has its one row of counts.
  const rows = await sql<({ range_total: number; range_denied: number; range_failed: number } & (DbAuditRow | { id: null }))[]>`
    WITH counts AS (
      SELECT COUNT(*) FILTER (WHERE ${outcome}::text IS NULL OR outcome = ${outcome})::int AS range_total,
        COUNT(*) FILTER (WHERE outcome = 'denied')::int AS range_denied,
        COUNT(*) FILTER (WHERE outcome = 'failed')::int AS range_failed
      FROM audit.events WHERE ${own()}
    ), entries AS (
      SELECT *
      FROM audit.events
      WHERE ${own()} AND (${outcome}::text IS NULL OR outcome = ${outcome})
      ORDER BY created_at DESC, id DESC
      LIMIT ${perPage}
      OFFSET ${offset}
    )
    SELECT counts.*, entries.*
    FROM counts LEFT JOIN entries ON true
    ORDER BY entries.created_at DESC, entries.id DESC
  `;
  const total = rows[0]?.range_total ?? 0;
  return {
    items: rows.flatMap((row) => (row.id === null ? [] : [mapSelfServiceActivityRow(row)])),
    page,
    perPage,
    total,
    hasNext: page * perPage < total,
    outcomes: { denied: rows[0]?.range_denied ?? 0, failed: rows[0]?.range_failed ?? 0 },
  };
};

export const audit = {
  record,
  recordMany,
  recordResult,
  recordResultAfterSideEffect,
  deny,
  browse,
  list,
  latest,
  listSelfServiceActivity,
  /** The actions the account's own activity lists; an app that words them can check it knows each one. */
  selfServiceActions: Object.freeze([...SELF_SERVICE_ACTIONS]) as readonly string[],
};
