import type { ObjectRef } from "@k2b/sync";
import type { SQL } from "bun";
import { z } from "zod";
import {
  type AdminMailFilter,
  type AdminMailRecord,
  type MailContent,
  type MailContentContext,
  type MailFilter,
  type MailMessage,
  type MailPage,
  type MailPageParams,
  type MailRecord,
  MailRecordSchema,
  type MailStatus,
} from "../../contracts/outgoing-mail";
import type { RequestActor } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { resolveHistoryActors } from "../../server/services/history-actors";
import { sanitizeEmailHtml } from "../../shared/email-html";
import { type HistoryActorNames, historyAccountName, historyPersonName } from "../../shared/history-actor";
import { audit } from "../audit";
import { auditActorOf } from "../audit/actor";
import { logger } from "../logging";
import { escapeLikePattern, parsePgJsonValue, toPgTextArray, toPgUuidArray } from "../postgres";
import { lockMailCall, type MailAcceptanceCall } from "./acceptance";
import type { UploadedAttachments } from "./attachments";
import { mailActorSnapshot, mailMessageId } from "./message";
import { bounceStatus } from "./server-status";
import { countsTowardQuota, type MailAuditContext, mailAppIdSha256, OutgoingMailError } from "./store";

const log = logger("outgoing-mail");

export type MessageRow = {
  id: string;
  app_id: string;
  profile_id: string | null;
  profile_key: string;
  batch_id: string | null;
  ref_scope: string | null;
  ref_id: string | null;
  to_addresses: string[];
  recipient_count: number;
  subject: string;
  text_body: string | null;
  html_body: string | null;
  headers: unknown;
  from_name: string | null;
  reply_to: string | null;
  message_id_header: string;
  attachments: unknown;
  attachment_refs: unknown;
  status: MailStatus;
  error_code: string | null;
  error_message: string | null;
  smtp_response: string | null;
  failures: unknown;
  attempt_count: number;
  next_attempt_at: Date | string | null;
  deadline_at: Date | string;
  actor_type: string | null;
  actor_id: string | null;
  actor_name: string | null;
  created_at: Date | string;
  cursor_created_at: string;
  sent_at: Date | string | null;
  content_purged_at: Date | string | null;
  carries_access: boolean;
};
export type AcceptedProfile = {
  id: string;
  key: string;
  from_address: string;
  max_attachment_bytes: number;
  daily_recipient_limit: number | null;
  pace_per_minute: number;
};
type LogRow = Pick<
  MessageRow,
  | "id"
  | "app_id"
  | "profile_key"
  | "batch_id"
  | "ref_scope"
  | "ref_id"
  | "to_addresses"
  | "subject"
  | "text_body"
  | "attachments"
  | "status"
  | "error_code"
  | "error_message"
  | "smtp_response"
  | "failures"
  | "attempt_count"
  | "actor_type"
  | "actor_id"
  | "actor_name"
  | "created_at"
  | "cursor_created_at"
  | "sent_at"
  | "content_purged_at"
  | "carries_access"
>;
/** Only Core's mail carries access. An application that is updated before Core must not name Core's new column. */
const accessMarker = (db: SQL, appId?: string) => (appId === undefined || appId === "core" ? db`carries_access` : db`false`);
const logColumns = (db: SQL, ownApp?: string) => db`id, app_id, profile_key, batch_id, ref_scope, ref_id, to_addresses, subject,
  ${ownApp === undefined ? db`NULL::text AS text_body` : db`CASE WHEN app_id = ${ownApp} THEN text_body END AS text_body`}, attachments, status, error_code, error_message, smtp_response,
  failures, attempt_count, actor_type, actor_id, actor_name, created_at, created_at::text AS cursor_created_at, sent_at, content_purged_at,
  ${accessMarker(db, ownApp)} AS carries_access`;
const metadata = async (id: string, locale?: string): Promise<AdminMailRecord | undefined> => {
  const [row] = await sql<LogRow[]>`SELECT ${logColumns(sql)} FROM outgoing_mail.messages WHERE id = ${id}::uuid`;
  return row ? adminMessageRecord(row, (await mailActors([row], locale))[0], locale) : undefined;
};
/**
 * Who sent each of these mails, named for one reader. Mail from before Cloud stored only IDs also has a name in its row. It
 * is shown when Cloud no longer knows who it was.
 *
 * A name never stops the log: if the names cannot be read, such as by a database role without the right, every mail keeps
 * the ID and the kind of its sender, and the display says that it does not know the name.
 */
export const mailActors = async (
  rows: readonly Pick<LogRow, "actor_type" | "actor_id" | "actor_name">[],
  locale?: string,
): Promise<(HistoryActorNames | null)[]> => {
  const isPerson = (row: (typeof rows)[number]) => row.actor_type === "user";
  const named = await resolveHistoryActors(
    rows.map((row) =>
      z.uuid().safeParse(row.actor_id).success && row.actor_id
        ? {
            account: { kind: isPerson(row) ? "person" : "service_account", id: row.actor_id },
            signInName: isPerson(row) ? row.actor_name : null,
          }
        : {},
    ),
    { locale },
  ).catch((error: unknown) => {
    log.warn(
      "The log of outgoing mail is shown without the names of its senders. A database role of an application needs SELECT on auth.service_accounts and auth.deleted_service_accounts.",
      { error },
    );
    return null;
  });
  return rows.map((row, index): HistoryActorNames | null => {
    if (!named) {
      if (!row.actor_id) return null;
      const unread = { id: row.actor_id, ...(row.actor_name ? { name: row.actor_name } : {}) };
      return isPerson(row) ? { person: unread, account: null } : { person: null, account: unread };
    }
    const actor = named[index] ?? null;
    if (!row.actor_id || !row.actor_name) return actor;
    if (!actor) {
      const kept = { id: row.actor_id, name: row.actor_name };
      return isPerson(row) ? { person: kept, account: null } : { person: null, account: { ...kept, deleted: true } };
    }
    return actor.account && !actor.account.name ? { ...actor, account: { ...actor.account, name: row.actor_name } } : actor;
  });
};
const date = (value: Date | string) => new Date(value).toISOString();
const actorName = ({ person, account }: HistoryActorNames, locale?: string): string =>
  account?.name ?? person?.name ?? (account ? historyAccountName(account, locale) : person ? historyPersonName(person, locale) : "");
export const messageRecord = (row: LogRow, actor?: HistoryActorNames | null, locale?: string): MailRecord => ({
  id: row.id,
  appId: row.app_id,
  profile: row.profile_key,
  to: row.to_addresses,
  subject: row.subject,
  ...(row.batch_id ? { batchId: row.batch_id } : {}),
  ...(row.ref_scope !== null && row.ref_id !== null ? { ref: { scope: row.ref_scope, id: row.ref_id } } : {}),
  ...(row.text_body !== null && !row.carries_access ? { text: row.text_body } : {}),
  attachments: MailRecordSchema.shape.attachments.parse(parsePgJsonValue(row.attachments)),
  status: row.status,
  ...(row.error_message ? { error: row.error_message } : {}),
  failures: MailRecordSchema.shape.failures.parse(parsePgJsonValue(row.failures)),
  attempts: row.attempt_count,
  ...(row.actor_id ? { actor: { id: row.actor_id, name: row.actor_name ?? (actor ? actorName(actor, locale) : "") } } : {}),
  createdAt: date(row.created_at),
  ...(row.sent_at ? { sentAt: date(row.sent_at) } : {}),
  ...(row.content_purged_at ? { contentPurgedAt: date(row.content_purged_at) } : {}),
});
export const adminMessageRecord = (row: LogRow, actor?: HistoryActorNames | null, locale?: string): AdminMailRecord => {
  const { text: _text, ...record } = messageRecord(row, actor, locale);
  return {
    ...record,
    appId: row.app_id,
    ...(row.error_code ? { errorCode: row.error_code } : {}),
    ...(row.smtp_response ? { response: row.smtp_response } : {}),
    ...(row.carries_access ? { carriesAccess: true } : {}),
    ...(actor ? { sentBy: actor } : {}),
  };
};
export const messageAttachmentRefs = (row: Pick<MessageRow, "attachment_refs">): ObjectRef[] =>
  z
    .array(
      z.object({
        storeId: z.literal("cloud-outgoing-mail-attachments"),
        tenantId: z.string(),
        key: z.string(),
        size: z.int().nonnegative(),
        digest: z.string(),
      }),
    )
    .parse(parsePgJsonValue(row.attachment_refs) ?? []);
const read = async (id: string, appId?: string, db: SQL = sql): Promise<MessageRow | undefined> => {
  const [row] = await db<MessageRow[]>`SELECT *, created_at::text AS cursor_created_at FROM outgoing_mail.messages
    WHERE id = ${id}::uuid ${appId === undefined ? db`` : db`AND app_id = ${appId}`}`;
  return row;
};
const known = async (appId: string, key?: string, db: SQL = sql): Promise<MessageRow | undefined> => {
  if (key === undefined) return undefined;
  const [row] = await db<
    MessageRow[]
  >`SELECT *, created_at::text AS cursor_created_at FROM outgoing_mail.messages WHERE app_id = ${appId} AND idempotency_key = ${key}`;
  return row;
};
export const allowedMailProfile = async (db: SQL, appId: string, key?: string): Promise<AcceptedProfile> => {
  const [configured] = await db<{ exists: boolean }[]>`SELECT EXISTS(SELECT 1 FROM outgoing_mail.profiles) AS exists`;
  if (!configured?.exists) throw new OutgoingMailError("mail_unavailable", "No outgoing mail profile is configured.");
  const [profile] = await db<
    AcceptedProfile[]
  >`SELECT id, key, from_address, max_attachment_bytes, daily_recipient_limit, pace_per_minute FROM outgoing_mail.profiles
    WHERE ${key === undefined ? db`is_default` : db`key = ${key}`} FOR SHARE`;
  if (!profile)
    throw new OutgoingMailError(key === undefined ? "profile_required" : "profile_unknown", "Choose an available outgoing mail profile.");
  const [access] = await db<{ allowed: boolean }[]>`SELECT CASE
    WHEN EXISTS(SELECT 1 FROM outgoing_mail.app_access WHERE app_id = ${appId} AND mode = 'selected')
    THEN EXISTS(SELECT 1 FROM outgoing_mail.app_profiles WHERE app_id = ${appId} AND profile_id = ${profile.id}::uuid)
    ELSE EXISTS(SELECT 1 FROM outgoing_mail.profiles WHERE id = ${profile.id}::uuid AND is_default) END AS allowed`;
  if (!access?.allowed)
    throw new OutgoingMailError(
      key === undefined ? "profile_required" : "profile_not_allowed",
      "This application may not use the outgoing mail profile.",
    );
  return profile;
};
const recordMailAcceptance = async (
  appId: string,
  actor: RequestActor | undefined,
  target: { type: string; id?: string },
  metadata: Record<string, unknown>,
  db: SQL,
  allowed: boolean,
  errorCode?: string,
): Promise<void> => {
  await audit.record(
    {
      action: "outgoing_mail.send",
      outcome: allowed ? "allowed" : "denied",
      actor: auditActorOf(actor) ?? { uid: appId },
      target,
      ...(errorCode ? { error: { code: errorCode } } : {}),
      metadata,
    },
    db,
  );
};
export const recordMailBatch = async (
  appId: string,
  messages: readonly MailMessage[],
  rows: readonly MessageRow[] = [],
  batchId?: string,
  db: SQL = sql,
  errorCode?: string,
): Promise<void> => {
  const actors = messages.flatMap((message) => {
    const actor = mailActorSnapshot(message?.actor);
    return actor ? [actor] : [];
  });
  await recordMailAcceptance(
    appId,
    messages.find((message) => message?.actor)?.actor,
    { type: "outgoing_mail_batch", id: batchId },
    {
      appId,
      batchId: batchId ?? null,
      count: messages.length,
      ids: rows.map((row) => row.id),
      profiles: [...new Set(rows.length ? rows.map((row) => row.profile_key) : messages.map((message) => message?.profile ?? null))],
      recipientCount: rows.length
        ? rows.reduce((sum, row) => sum + row.recipient_count, 0)
        : messages.reduce((sum, message) => sum + (message?.to?.length ?? 0), 0),
      actors,
    },
    db,
    batchId !== undefined,
    errorCode,
  );
};
export const recordMailSend = async (
  appId: string,
  message: MailMessage,
  row?: MessageRow,
  db: SQL = sql,
  errorCode?: string,
): Promise<void> => {
  const actor = mailActorSnapshot(message.actor);
  await recordMailAcceptance(
    appId,
    message.actor,
    { type: "outgoing_mail_message", id: row?.id },
    {
      appId,
      profile: row?.profile_key ?? message.profile ?? null,
      recipientCount: row?.recipient_count ?? message.to.length,
      ...(actor ? { actor } : {}),
      id: row?.id ?? null,
    },
    db,
    !!row,
    errorCode,
  );
};
export class MailQuotaError extends OutgoingMailError {
  constructor(
    public readonly limit: number,
    public readonly used: number,
    public readonly requested: number,
  ) {
    super("quota_exceeded", "The profile's rolling 24-hour recipient quota is exhausted.");
  }
}
export const mailQuotaUsed = async (db: SQL, appId: string, profileId: string): Promise<number> => {
  const [usage] = await db<{ used: number }[]>`SELECT COALESCE(sum(recipient_count), 0)::int AS used FROM outgoing_mail.messages
    WHERE app_id = ${appId} AND profile_id = ${profileId}::uuid AND ${countsTowardQuota(db)}`;
  return usage?.used ?? 0;
};
/** Internal acceptance metadata; never accepted by the public mail schemas. */
export type MailAcceptanceOptions = {
  trustedHtml?: boolean;
  /** The mail lets its reader into an account, so nothing but the delivery ever reads its content. */
  carriesAccess?: boolean;
};

export const insertMailMessage = async (
  db: SQL,
  appId: string,
  id: string,
  message: MailMessage,
  uploaded: UploadedAttachments,
  profile: AcceptedProfile,
  batchId?: string,
  options?: MailAcceptanceOptions,
): Promise<MessageRow | undefined> => {
  const actor = mailActorSnapshot(message.actor);
  const created = new Date();
  const [row] = await db<MessageRow[]>`INSERT INTO outgoing_mail.messages (
      id, app_id, profile_id, profile_key, lane, batch_id, idempotency_key, ref_scope, ref_id, to_addresses, recipient_count,
      subject, text_body, html_body, headers, from_name, reply_to, message_id_header, attachments, attachment_refs, status,
      deadline_at, actor_type, actor_id, actor_name, created_at${options?.carriesAccess ? db`, carries_access` : db``}
    ) VALUES (${id}::uuid, ${appId}, ${profile.id}::uuid, ${profile.key}, ${batchId ? "bulk" : "immediate"}, ${batchId ?? null}::uuid, ${message.key ?? null},
      ${message.ref?.scope ?? null}, ${message.ref?.id ?? null}, ${toPgTextArray(message.to)}::text[], ${message.to.length},
      ${message.subject}, ${message.text}, ${message.html === undefined ? null : options?.trustedHtml ? message.html : sanitizeEmailHtml(message.html)},
      ${message.headers ? JSON.stringify(message.headers) : null}::text::jsonb, ${message.fromName ?? null}, ${message.replyTo ?? null},
      ${mailMessageId(id, profile.from_address)}, ${JSON.stringify(uploaded.metadata)}::text::jsonb, ${JSON.stringify(uploaded.refs)}::text::jsonb, 'queued',
      ${new Date(created.getTime() + 24 * 60 * 60_000)}, ${actor?.type ?? null}, ${actor?.id ?? null}, NULL, ${created}${options?.carriesAccess ? db`, true` : db``})
      ON CONFLICT (app_id, idempotency_key) DO NOTHING RETURNING *, created_at::text AS cursor_created_at`;
  return row;
};

/** Waits for running calls with this key and for the application's running batches. Lock order: policy -> app -> key -> quota. */
export const lockMailKey = async (db: SQL, appId: string, key: string, call: MailAcceptanceCall): Promise<void> => {
  await db`SELECT pg_advisory_xact_lock_shared(hashtextextended(${appId}, 5))`;
  await call.bound(db);
  await db`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([appId, key])}, 1))`;
};
const accept = async (
  appId: string,
  id: string,
  message: MailMessage,
  uploaded: UploadedAttachments,
  options: MailAcceptanceOptions | undefined,
  call: MailAcceptanceCall,
): Promise<{ row: MessageRow; created: boolean }> =>
  call.record(async (tx) => {
    // The ID is new, so this never waits; only this call's own recovery waits for it.
    await lockMailCall(tx, id);
    // Policy writers take this exclusively; batches take the app lock exclusively. Sends still serialize per key.
    await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended('outgoing_mail.policy', 0))`;
    if (message.key !== undefined) {
      await call.bound(tx);
      await lockMailKey(tx, appId, message.key, call);
    }
    const existing = await known(appId, message.key, tx);
    if (existing) {
      return { row: existing, created: false };
    }
    await call.bound(tx);
    const profile = await allowedMailProfile(tx, appId, message.profile);
    if (uploaded.metadata.reduce((bytes, item) => bytes + item.size, 0) > profile.max_attachment_bytes)
      throw new OutgoingMailError("attachments_too_large", "Attachments exceed the profile's total byte limit.");
    await call.bound(tx);
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([appId, profile.id])}, 2))`;
    const used = await mailQuotaUsed(tx, appId, profile.id);
    if (profile.daily_recipient_limit !== null && used + message.to.length > profile.daily_recipient_limit)
      throw new MailQuotaError(profile.daily_recipient_limit, used, message.to.length);
    await call.bound(tx);
    const row = await insertMailMessage(tx, appId, id, message, uploaded, profile, undefined, options);
    if (row) await recordMailSend(appId, message, row, tx);
    const winner = row ?? (await known(appId, message.key, tx));
    if (!winner) throw new Error("Outgoing mail insert returned no row");
    return { row: winner, created: !!row };
  });

const cursorSchema = z
  .object({ createdAt: z.string().refine((value) => Number.isFinite(Date.parse(value))), id: z.uuid(), page: z.int().min(1) })
  .strict();
export const decodeMailCursor = (cursor?: string) => {
  if (cursor === undefined) return undefined;
  try {
    return cursorSchema.parse(JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")));
  } catch {
    throw new OutgoingMailError("bad_input", "Invalid outgoing mail cursor.");
  }
};
type LogFilter = AdminMailFilter & Pick<MailFilter, "apps"> & { recipientExact?: string };
/**
 * The longest one search of the send log may run, the same budget as a Mail search; its statements share
 * it. A broad search on a large log, or one that runs before Core has built the search indexes, could
 * otherwise read every record on every page.
 */
const SEARCH_BUDGET_MS = 5_000;
const searchTooBroad = () =>
  new OutgoingMailError("bad_input", "This search took too long. Narrow it with a longer term, fewer apps, or a shorter time range.");
const isStatementTimeout = (error: unknown) => {
  const candidate = error as { code?: unknown; errno?: unknown } | null;
  return candidate?.errno === "57014" || candidate?.code === "57014";
};
const withinSearchBudget = async <T>(read: (tx: SQL, limit: () => Promise<void>) => Promise<T>): Promise<T> => {
  const deadline = Date.now() + SEARCH_BUDGET_MS;
  try {
    return await sql.begin((tx) =>
      read(tx, async () => {
        const remainingMs = Math.floor(deadline - Date.now());
        if (remainingMs < 1) throw searchTooBroad();
        await tx`SELECT set_config('statement_timeout', ${`${remainingMs}ms`}, true)`;
      }),
    );
  } catch (error) {
    throw isStatementTimeout(error) ? searchTooBroad() : error;
  }
};
const list = async (
  filter: LogFilter,
  page: MailPageParams = {},
  metadata = false,
  ownApp?: string,
  locale?: string,
): Promise<MailPage<MailRecord | AdminMailRecord>> => {
  const cursor = decodeMailCursor(page.cursor);
  const perPage = page.perPage ?? 50;
  const pageNumber = cursor?.page ?? page.page ?? 1;
  const where = (db: SQL) => db`WHERE TRUE
    ${filter.apps === undefined ? db`` : db`AND app_id = ANY(${toPgTextArray(filter.apps)}::text[])`}
    ${filter.app === undefined ? db`` : db`AND app_id = ${filter.app}`}
    ${filter.profile === undefined ? db`` : db`AND profile_key = ${filter.profile}`}
    ${filter.ids === undefined ? db`` : db`AND id = ANY(${toPgUuidArray(filter.ids)}::uuid[])`}
    ${filter.batchId === undefined ? db`` : db`AND batch_id = ${filter.batchId}::uuid`}
    ${filter.status === undefined ? db`` : db`AND status = ANY(${toPgTextArray(filter.status)}::text[])`}
    ${filter.since === undefined ? db`` : db`AND created_at >= ${filter.since}::timestamptz`}
    ${filter.until === undefined ? db`` : db`AND created_at < ${filter.until}::timestamptz`}
    ${filter.q === undefined ? db`` : db`AND outgoing_mail.search_text(subject, to_addresses) ILIKE ${`%${escapeLikePattern(filter.q.toLowerCase())}%`}`}
    ${filter.recipientExact === undefined ? db`` : db`AND outgoing_mail.lower_addresses(to_addresses) @> ARRAY[pg_catalog.lower(${filter.recipientExact})]`}
    ${filter.ref === undefined ? db`` : db`AND ref_scope = ${filter.ref.scope}`}
    ${filter.ref?.id === undefined ? db`` : db`AND ref_id = ${filter.ref.id}`}
    ${filter.recipient === undefined ? db`` : db`AND EXISTS(SELECT 1 FROM unnest(to_addresses) AS address WHERE address ILIKE ${`%${escapeLikePattern(filter.recipient)}%`})`}`;
  const read = async (db: SQL, limit: () => Promise<void>) => {
    await limit();
    const [count] = await db<{ total: number }[]>`SELECT count(*)::int AS total FROM outgoing_mail.messages ${where(db)}`;
    await limit();
    const rows = await db<LogRow[]>`SELECT ${logColumns(db, metadata ? undefined : ownApp)} FROM outgoing_mail.messages ${where(db)}
      ${cursor ? db`AND (created_at < ${cursor.createdAt}::timestamptz OR (created_at = ${cursor.createdAt}::timestamptz AND id > ${cursor.id}::uuid))` : db``}
      ORDER BY created_at DESC, id LIMIT ${perPage + 1} OFFSET ${cursor ? 0 : (pageNumber - 1) * perPage}`;
    return { total: count?.total ?? 0, rows };
  };
  const { total, rows } =
    filter.q === undefined && filter.recipientExact === undefined ? await read(sql, async () => {}) : await withinSearchBudget(read);
  const hasNext = rows.length > perPage;
  const items = rows.slice(0, perPage);
  const last = items.at(-1);
  const actors = await mailActors(items, locale);
  const record = metadata ? adminMessageRecord : messageRecord;
  return {
    items: items.map((item, index) => record(item, actors[index], locale)),
    page: pageNumber,
    perPage,
    total,
    hasNext,
    ...(hasNext && last
      ? {
          nextCursor: Buffer.from(JSON.stringify({ createdAt: last.cursor_created_at, id: last.id, page: pageNumber + 1 })).toString(
            "base64url",
          ),
        }
      : {}),
  };
};
const content = async (id: string, context: MailAuditContext) =>
  sql.begin(async (tx) => {
    const row = await read(id, undefined, tx);
    if (!row) throw new OutgoingMailError("message_unknown", "Outgoing mail message does not exist.", 404);
    await audit.record(
      {
        ...context,
        action: "outgoing_mail.message.read",
        outcome: "allowed",
        target: { type: "outgoing_mail_message", id },
        metadata: { appId: row.app_id },
      },
      tx,
    );
    const access = row.carries_access ? { carriesAccess: true as const } : {};
    if (row.content_purged_at) return { purged: true as const, contentPurgedAt: date(row.content_purged_at), ...access };
    if (row.carries_access) return { purged: false as const, text: null, html: null, headers: null, ...access };
    return {
      purged: false as const,
      text: row.text_body,
      html: row.html_body,
      headers: z.record(z.string(), z.string()).nullable().parse(parsePgJsonValue(row.headers)),
    };
  });
/** One budget for database work, from transaction start through audit. Pool acquisition and commit are outside it. */
const CONTENT_BUDGET_MS = 5_000;
const appContent = async (id: string, readingAppId: string, canReadOtherApps: boolean, context: MailContentContext): Promise<MailContent> =>
  sql.begin(async (tx) => {
    const deadline = Date.now() + CONTENT_BUDGET_MS;
    const limit = async () => {
      const remaining = Math.floor(deadline - Date.now());
      if (remaining < 1) throw new Error("Outgoing mail content DB budget exhausted.");
      await tx`SELECT set_config('statement_timeout', ${`${remaining}ms`}, true)`;
    };
    await limit();
    // Writers take this same key exclusively. Check grants in a fresh statement after acquiring it.
    await tx`SELECT pg_advisory_xact_lock_shared(hashtextextended('outgoing_mail.policy', 0))`;
    await limit();
    const [row] = await tx<{ app_id: string; content_purged_at: Date | string | null; level: string | null }[]>`
      SELECT m.app_id, m.content_purged_at, g.level FROM outgoing_mail.messages m
      LEFT JOIN outgoing_mail.app_log_access g ON g.app_id = ${readingAppId} AND g.source_app_id = m.app_id
      WHERE m.id = ${id}::uuid AND (m.app_id = ${readingAppId} OR
        (${canReadOtherApps} AND ${readingAppId} <> 'core' AND m.app_id <> 'core' AND g.app_id IS NOT NULL))
      FOR SHARE OF m`;
    if (!row) throw new OutgoingMailError("message_unknown", "Outgoing mail message does not exist.", 404);
    if (row.app_id !== readingAppId && row.level !== "content")
      throw new OutgoingMailError("app_not_allowed", "This application may not read this mail content.", 403);
    let result: MailContent;
    if (row.content_purged_at !== null) result = { purged: true, contentPurgedAt: date(row.content_purged_at) };
    else {
      await limit();
      // No body fetch before authorization. Never fetch HTML, headers, object refs or attachment digests.
      const [body] = await tx<{ text_body: string | null; attachment_names: unknown }[]>`
        SELECT CASE WHEN NOT ${accessMarker(tx, row.app_id)} THEN text_body END AS text_body, ARRAY(SELECT item->>'filename' FROM jsonb_array_elements(attachments) AS item) AS attachment_names
        FROM outgoing_mail.messages WHERE id = ${id}::uuid`;
      if (!body) throw new Error("Locked outgoing mail disappeared.");
      result = { purged: false, text: body.text_body, attachmentNames: z.array(z.string()).parse(body.attachment_names) };
    }
    const actor = context.actor;
    const provenance = actor.delegation;
    await limit();
    await audit.record(
      {
        action: "outgoing_mail.message.read",
        outcome: "allowed",
        target: { type: "outgoing_mail_message", id },
        actor: auditActorOf(actor),
        requestId: context.requestId ?? provenance?.requestId,
        metadata: {
          appId: row.app_id,
          appIdSha256: mailAppIdSha256(row.app_id),
          readingAppId,
          readingAppIdSha256: mailAppIdSha256(readingAppId),
          actorKind: actor.kind,
          ...(actor.kind === "service_account"
            ? {
                serviceAccountId: actor.serviceAccount.id,
                ...(actor.delegatedUser ? { delegatedUserId: actor.delegatedUser.id } : {}),
              }
            : {}),
          ...(provenance
            ? {
                delegation: {
                  kind: provenance.kind,
                  callingAppId: provenance.callingAppId,
                  credentialKind: provenance.credentialKind,
                  invocationId: provenance.invocationId,
                  mandateId: provenance.mandateId,
                  mandateRevision: provenance.mandateRevision,
                  workloadType: provenance.workloadType,
                  workloadId: provenance.workloadId,
                },
              }
            : {}),
        },
      },
      tx,
    );
    return result;
  });
export const outgoingMailMessages = { read, metadata, known, accept, list, content, appContent };

/** Serialize updates to preserve failures from overlapping reports and replicas. */
export const applyOutgoingMailBounce = async (
  profileId: string,
  id: string,
  messageId: string,
  failures: readonly { recipient: string; originalRecipient?: string; reason: string }[],
  db: SQL = sql,
): Promise<void> => {
  if (!failures.length) return;
  await db.begin(async (tx) => {
    const [row] = await tx<
      { id: string; to_addresses: string[]; failures: unknown; carries_access: boolean }[]
    >`SELECT id, to_addresses, failures, carries_access FROM outgoing_mail.messages
      WHERE id = ${id}::uuid AND profile_id = ${profileId}::uuid AND lower(message_id_header) = lower(${messageId})
        AND status IN ('sent', 'bounced') FOR UPDATE`;
    if (!row) return;
    const matched = failures.flatMap((failure) => {
      const recipient =
        row.to_addresses.find((address) => address.toLowerCase() === failure.recipient.toLowerCase()) ??
        row.to_addresses.find((address) => address.toLowerCase() === failure.originalRecipient?.toLowerCase());
      return recipient ? [{ recipient, reason: failure.reason }] : [];
    });
    if (!matched.length) return;
    const stored = MailRecordSchema.shape.failures.parse(parsePgJsonValue(row.failures));
    const at = new Date().toISOString();
    for (const failure of matched) {
      if (stored.length >= 100) break;
      const reason = row.carries_access ? bounceStatus(failure.reason) : failure.reason.slice(0, 1000);
      if (!stored.some((item) => item.recipient === failure.recipient && item.reason === reason))
        stored.push({ recipient: failure.recipient, reason, at });
    }
    await tx`UPDATE outgoing_mail.messages SET status = 'bounced', bounced_at = COALESCE(bounced_at, now()),
      failures = ${JSON.stringify(stored)}::text::jsonb, updated_at = now() WHERE id = ${row.id}::uuid`;
  });
};
