import { sql } from "@k2b/cloud";
import { audit, escapeLikePattern, isUniqueViolation, serviceAccounts, toPgTextArray, toPgUuidArray } from "@k2b/cloud/services";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type {
  CreateMailProtectedIdentityInput,
  CreateMailSecurityPolicyInput,
  MailProtectedIdentity,
  MailSecurityAssessment,
  MailSecurityPolicy,
  MailSecurityReport,
  MailSecuritySettings,
  UpdateMailSecurityPolicyInput,
} from "../security-contracts";
import { isCurrentPlatformAdmin, requireMailboxPermission } from "./access";
import { normalizeEmailAddress, normalizeEmailDomain } from "./address-normalization";
import { actorRefFromRequest, auditActorFromRequest, type MailRequestContext, userBackedActor } from "./auth";
import { countingTimeZone, type DayCount, fillDays, windowStart } from "./per-day";
import { assessMailSecurityEvidence } from "./security-evidence";

type SqlClient = typeof sql;

type DbPolicy = {
  id: string;
  disposition: MailSecurityPolicy["disposition"];
  target: MailSecurityPolicy["target"];
  value: string;
  note: string | null;
  enabled: boolean;
  created_at: Date | string;
  updated_at: Date | string;
};

type DbIdentity = {
  id: string;
  name: string;
  allowed_domains: string[];
  note: string | null;
  enabled: boolean;
  created_at: Date | string;
  updated_at: Date | string;
};

type DbReport = {
  id: string;
  mailbox_id: string;
  message_id: string;
  sender_address: string | null;
  sender_domain: string | null;
  status: MailSecurityReport["status"];
  report_count: number;
  assessment: MailSecurityAssessment | string;
  resolution_note: string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const toIso = (value: Date | string): string => (value instanceof Date ? value : new Date(value)).toISOString();
const parseJson = <T>(value: T | string): T => (typeof value === "string" ? (JSON.parse(value) as T) : value);

const normalizePolicyValue = (target: MailSecurityPolicy["target"], value: string): string | null =>
  target === "sender_address" ? normalizeEmailAddress(value) : normalizeEmailDomain(value);

const normalizeIdentityName = (value: string): string =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

const mapPolicy = (row: DbPolicy): MailSecurityPolicy => ({
  id: row.id,
  disposition: row.disposition,
  target: row.target,
  value: row.value,
  note: row.note,
  enabled: row.enabled,
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const mapIdentity = (row: DbIdentity): MailProtectedIdentity => ({
  id: row.id,
  name: row.name,
  allowedDomains: row.allowed_domains,
  note: row.note,
  enabled: row.enabled,
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const mapReport = (row: DbReport): MailSecurityReport => ({
  id: row.id,
  mailboxId: row.mailbox_id,
  messageId: row.message_id,
  senderAddress: row.sender_address,
  senderDomain: row.sender_domain,
  status: row.status,
  reportCount: Number(row.report_count),
  assessment: parseJson(row.assessment),
  resolutionNote: row.resolution_note,
  createdAt: toIso(row.created_at),
  updatedAt: toIso(row.updated_at),
});

const requirePlatformAdmin = async (context: MailRequestContext): Promise<Result<void>> =>
  (await isCurrentPlatformAdmin(context)) ? ok() : fail(err.forbidden("Cloud administration access is required"));

const loadConfiguration = async (
  db: SqlClient = sql,
): Promise<{
  policies: MailSecurityPolicy[];
  protectedIdentities: MailProtectedIdentity[];
  trustedAuthservIds: string[];
}> => {
  const [policies, identities, settings] = await Promise.all([
    db<DbPolicy[]>`
      SELECT id, disposition, target, value, note, enabled, created_at, updated_at
      FROM mail.security_policies
      WHERE enabled
      ORDER BY disposition, target, value
    `,
    db<DbIdentity[]>`
      SELECT id, name, allowed_domains, note, enabled, created_at, updated_at
      FROM mail.protected_identities
      WHERE enabled
      ORDER BY normalized_name
    `,
    db<{ trusted_authserv_ids: string[] }[]>`
      SELECT trusted_authserv_ids FROM mail.security_settings WHERE singleton = true
    `,
  ]);
  return {
    policies: policies.map(mapPolicy),
    protectedIdentities: identities.map(mapIdentity),
    trustedAuthservIds: settings[0]?.trusted_authserv_ids ?? [],
  };
};

/**
 * Outgoing means Cloud itself produced the message, not that the From header claims a local identity.
 * A sender identity in From is attacker controlled, so it must never suppress the phishing assessment.
 */
const loadOutgoingMessageIds = async (mailboxId: string, messageIds: string[], db: SqlClient = sql): Promise<Set<string>> => {
  const rows = await db<{ id: string }[]>`
    SELECT message.id
    FROM mail.message_contents message
    WHERE message.mailbox_id = ${mailboxId}::uuid
      AND message.id = ANY(${toPgUuidArray(messageIds)}::uuid[])
      AND (
        EXISTS (SELECT 1 FROM mail.outbox_submissions submission WHERE submission.message_id = message.id)
        OR EXISTS (
          SELECT 1
          FROM mail.message_placements placement
          JOIN mail.folders folder ON folder.id = placement.folder_id
          JOIN mail.remote_resources resource ON resource.id = folder.remote_resource_id
          LEFT JOIN mail.folder_role_overrides override
            ON override.mailbox_id = resource.mailbox_id AND override.folder_id = folder.id
          WHERE placement.message_id = message.id
            AND placement.deleted_at IS NULL
            AND COALESCE(override.role, folder.role) IN ('sent', 'drafts')
        )
      )
  `;
  return new Set(rows.map((row) => row.id));
};

export const assessMessages = async (
  mailboxId: string,
  messageIds: string[],
  db: SqlClient = sql,
): Promise<Result<Map<string, MailSecurityAssessment>>> => {
  if (messageIds.length === 0) return ok(new Map());
  const [messages, configuration, outgoingIds] = await Promise.all([
    db<
      {
        id: string;
        selected_headers: Record<string, unknown> | string;
        sanitized_html: string | null;
        from_addresses: Array<{ name: string | null; address: string }> | string;
        reply_to_addresses: Array<{ name: string | null; address: string }> | string;
      }[]
    >`
    SELECT
      message.id,
      message.selected_headers,
      message.sanitized_html,
      COALESCE(from_rows.addresses, '[]'::jsonb) AS from_addresses,
      COALESCE(reply_rows.addresses, '[]'::jsonb) AS reply_to_addresses
    FROM mail.message_contents message
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('name', address.display_name, 'address', address.email) ORDER BY address.position) AS addresses
      FROM mail.message_addresses address
      WHERE address.message_id = message.id AND address.role = 'from'
    ) from_rows ON true
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object('name', address.display_name, 'address', address.email) ORDER BY address.position) AS addresses
      FROM mail.message_addresses address
      WHERE address.message_id = message.id AND address.role = 'reply_to'
    ) reply_rows ON true
    WHERE message.mailbox_id = ${mailboxId}::uuid
      AND message.id = ANY(${toPgUuidArray(messageIds)}::uuid[])
    `,
    loadConfiguration(db),
    loadOutgoingMessageIds(mailboxId, messageIds, db),
  ]);
  const evaluatedAt = new Date().toISOString();
  const assessments = new Map<string, MailSecurityAssessment>();
  for (const message of messages) {
    const assessment: MailSecurityAssessment = outgoingIds.has(message.id)
      ? { risk: "none", verdict: "clear", findings: [], linksDisabled: false, evaluatedAt }
      : assessMailSecurityEvidence({
          from: parseJson(message.from_addresses),
          replyTo: parseJson(message.reply_to_addresses),
          selectedHeaders: parseJson(message.selected_headers),
          sanitizedHtml: message.sanitized_html,
          ...configuration,
          evaluatedAt,
        });
    assessments.set(message.id, assessment);
  }
  return ok(assessments);
};

export const assessMessage = async (mailboxId: string, messageId: string, db: SqlClient = sql): Promise<Result<MailSecurityAssessment>> => {
  const result = await assessMessages(mailboxId, [messageId], db);
  if (!result.ok) return result;
  const assessment = result.data.get(messageId);
  return assessment ? ok(assessment) : fail(err.notFound("Mail message"));
};

/**
 * The refusal for a message whose links a policy turns off: its attachments, their copies into a draft, their public
 * links and its exact source stay closed. A stable code lets the CLI and capabilities explain it.
 */
export const attachmentsBlocked = () =>
  fail({ code: "ATTACHMENTS_BLOCKED" as const, status: 403 as const, message: "Attachments are blocked for this message" });

/** Whether a policy turns off the links, and with them the attachments and the exact source, of a stored message. */
export const messageLinksDisabled = async (mailboxId: string, messageId: string, db: SqlClient = sql): Promise<Result<boolean>> => {
  const assessment = await assessMessage(mailboxId, messageId, db);
  return assessment.ok ? ok(assessment.data.linksDisabled) : assessment;
};

/**
 * The same, for a message known only by its ID (a draft's source): its mailbox comes from the message.
 * Draft writes ask inside their transaction, so there is no default for `db`.
 */
export const sourceMessageLinksDisabled = async (messageId: string, db: SqlClient): Promise<Result<boolean>> => {
  const [message] = await db<{ mailbox_id: string }[]>`SELECT mailbox_id FROM mail.message_contents WHERE id = ${messageId}::uuid`;
  return message ? messageLinksDisabled(message.mailbox_id, messageId, db) : fail(err.notFound("Mail message"));
};

export const getMessageAssessment = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  messageId: string;
}): Promise<Result<MailSecurityAssessment>> => {
  const access = await requireMailboxPermission(params.context, params.mailboxId, "read");
  return access.ok ? assessMessage(params.mailboxId, params.messageId) : access;
};

export const reportMessage = async (params: {
  context: MailRequestContext;
  mailboxId: string;
  messageId: string;
}): Promise<Result<MailSecurityReport>> => {
  const access = await requireMailboxPermission(params.context, params.mailboxId, "read");
  if (!access.ok) return access;
  const actor = actorRefFromRequest(params.context);
  if (actor.kind !== "user" && actor.kind !== "service_account") return fail(err.forbidden("This actor cannot report mail"));
  const [message] = await sql<{ sender_address: string | null }[]>`
    SELECT
      (
        SELECT sender.email
        FROM mail.message_addresses sender
        WHERE sender.message_id = content.id AND sender.role = 'from'
        ORDER BY sender.position
        LIMIT 1
      ) AS sender_address
    FROM mail.message_contents content
    WHERE content.mailbox_id = ${params.mailboxId}::uuid
      AND content.id = ${params.messageId}::uuid
  `;
  if (!message) return fail(err.notFound("Mail message"));
  const outgoingIds = await loadOutgoingMessageIds(params.mailboxId, [params.messageId]);
  if (outgoingIds.has(params.messageId)) return fail(err.badInput("Outgoing messages cannot be reported as phishing"));
  const senderAddress = message.sender_address ? normalizeEmailAddress(message.sender_address) : null;
  const senderDomain = senderAddress ? normalizeEmailDomain(senderAddress.slice(senderAddress.lastIndexOf("@") + 1)) : null;
  const assessment = await assessMessage(params.mailboxId, params.messageId);
  if (!assessment.ok) return assessment;
  const result = await sql.begin(async (tx) => {
    const [report] = await tx<DbReport[]>`
      INSERT INTO mail.security_reports (mailbox_id, message_id, sender_address, sender_domain, assessment)
      VALUES (
        ${params.mailboxId}::uuid, ${params.messageId}::uuid, ${senderAddress}, ${senderDomain}, ${assessment.data}::jsonb
      )
      ON CONFLICT (mailbox_id, message_id) DO UPDATE SET
        sender_address = EXCLUDED.sender_address,
        sender_domain = EXCLUDED.sender_domain,
        assessment = EXCLUDED.assessment,
        status = CASE WHEN mail.security_reports.status = 'dismissed' THEN 'new' ELSE mail.security_reports.status END,
        resolution_note = CASE WHEN mail.security_reports.status = 'dismissed' THEN NULL ELSE mail.security_reports.resolution_note END,
        reviewed_by_user_id = CASE WHEN mail.security_reports.status = 'dismissed' THEN NULL ELSE mail.security_reports.reviewed_by_user_id END,
        updated_at = CASE WHEN mail.security_reports.status = 'dismissed' THEN now() ELSE mail.security_reports.updated_at END
      RETURNING id, mailbox_id, message_id, sender_address, sender_domain, status, report_count, assessment, resolution_note, created_at, updated_at
    `;
    if (!report) throw new Error("Mail security report insert returned no row");
    const actorId = actor.kind === "user" ? actor.userId : actor.serviceAccountId;
    const addedSources = await tx<{ report_id: string }[]>`
      INSERT INTO mail.security_report_sources (report_id, actor_kind, actor_id)
      SELECT ${report.id}::uuid, ${actor.kind}, ${actorId}::uuid
      -- One person counts once, in the browser and with all their programs.
      WHERE NOT EXISTS (SELECT 1 FROM mail.security_report_sources source WHERE source.report_id = ${report.id}::uuid
        AND (source.actor_kind, source.actor_id) IN ${serviceAccounts.ownActorsSql({ kind: actor.kind, id: actorId })})
      ON CONFLICT DO NOTHING
      RETURNING report_id
    `;
    const [updatedReport] = await tx<DbReport[]>`
      UPDATE mail.security_reports
      SET
        report_count = (
          SELECT count(*)::integer FROM mail.security_report_sources source WHERE source.report_id = ${report.id}::uuid
        ),
        updated_at = CASE WHEN ${addedSources.length > 0} THEN now() ELSE updated_at END
      WHERE id = ${report.id}::uuid
      RETURNING id, mailbox_id, message_id, sender_address, sender_domain, status, report_count, assessment, resolution_note, created_at, updated_at
    `;
    if (!updatedReport) throw new Error("Mail security report update returned no row");
    await audit.record(
      {
        action: "mail.security.report.create",
        outcome: "allowed",
        actor: auditActorFromRequest(params.context),
        target: { type: "mail_message", id: params.messageId },
        requestId: params.context.requestId,
        metadata: { mailboxId: params.mailboxId, reportId: report.id, verdict: assessment.data.verdict },
      },
      tx,
    );
    return mapReport(updatedReport);
  });
  return ok(result);
};

type SecurityPage = { q?: string; offset?: number; limit?: number };
type SecurityTab = "reports" | "rules" | "identities";

const securityRows = (view: SecurityTab, q?: string) => {
  const pattern = `%${escapeLikePattern(q?.trim() ?? "")}%`;
  if (view === "reports") {
    const filter = q?.trim()
      ? sql`(
      status ILIKE ${pattern} OR sender_address ILIKE ${pattern} OR sender_domain ILIKE ${pattern}
      OR message_id::text ILIKE ${pattern} OR mailbox_id::text ILIKE ${pattern}
      OR EXISTS (SELECT 1 FROM mail.mailboxes WHERE id = security_reports.mailbox_id AND short_id ILIKE ${pattern})
      OR EXISTS (SELECT 1 FROM jsonb_array_elements(assessment->'findings') finding
                 WHERE finding->>'title' ILIKE ${pattern} OR finding->>'explanation' ILIKE ${pattern})
    )`
      : sql`true`;
    return { from: sql`FROM mail.security_reports WHERE ${filter}`, order: sql`updated_at DESC, id DESC` };
  }
  if (view === "rules") {
    const filter = q?.trim()
      ? sql`(
      disposition ILIKE ${pattern} OR target ILIKE ${pattern} OR value ILIKE ${pattern} OR note ILIKE ${pattern}
      OR (CASE WHEN enabled THEN 'active' ELSE 'paused' END) ILIKE ${pattern}
    )`
      : sql`true`;
    return { from: sql`FROM mail.security_policies WHERE ${filter}`, order: sql`disposition, target, value, id` };
  }
  const filter = q?.trim()
    ? sql`(
    name ILIKE ${pattern} OR note ILIKE ${pattern} OR (CASE WHEN enabled THEN 'active' ELSE 'paused' END) ILIKE ${pattern}
    OR EXISTS (SELECT 1 FROM unnest(allowed_domains) domain WHERE domain ILIKE ${pattern})
  )`
    : sql`true`;
  return { from: sql`FROM mail.protected_identities WHERE ${filter}`, order: sql`normalized_name, id` };
};

type SecurityOverview = {
  reports: number;
  rules: number;
  identities: number;
  open: number;
  blocking: number;
  trusted: number;
  paused: number;
  protected: number;
  position: number | null;
};

/** Counts cover every entry. Only a detail link needs its position within the filtered order. */
export const adminOverview = async (
  context: MailRequestContext,
  query: { view: SecurityTab; q: string; open?: string },
): Promise<Result<SecurityOverview>> => {
  const allowed = await requirePlatformAdmin(context);
  if (!allowed.ok) return allowed;
  const { from, order } = securityRows(query.view, query.q);
  const position = query.open
    ? sql`(SELECT pos FROM (SELECT id, (row_number() OVER (ORDER BY ${order}) - 1)::int AS pos ${from}) ranked
           WHERE id::text = ${query.open})`
    : sql`NULL::int`;
  const [overview] = await sql<SecurityOverview[]>`
    SELECT *, ${position} AS position
    FROM (SELECT count(*)::int AS reports, count(*) FILTER (WHERE status IN ('new','in_review'))::int AS open FROM mail.security_reports) r
    CROSS JOIN (SELECT count(*)::int AS rules,
        count(*) FILTER (WHERE enabled AND disposition = 'deny')::int AS blocking,
        count(*) FILTER (WHERE enabled AND disposition = 'trust')::int AS trusted,
        count(*) FILTER (WHERE NOT enabled)::int AS paused FROM mail.security_policies) p
    CROSS JOIN (SELECT count(*)::int AS identities, count(*) FILTER (WHERE enabled)::int AS protected FROM mail.protected_identities) i`;
  return overview ? ok(overview) : fail(err.internal("Could not count Mail security entries"));
};

export const listReports = async (
  context: MailRequestContext,
  query: SecurityPage & { status?: MailSecurityReport["status"]; limit: number },
): Promise<Result<MailSecurityReport[]>> => {
  const allowed = await requirePlatformAdmin(context);
  if (!allowed.ok) return allowed;
  const { from, order } = securityRows("reports", query.q);
  const rows = await sql<DbReport[]>`
    SELECT id, mailbox_id, message_id, sender_address, sender_domain, status, report_count, assessment, resolution_note, created_at, updated_at
    ${from} AND (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null})
    ORDER BY ${order}
    LIMIT ${query.limit} OFFSET ${query.offset ?? 0}
  `;
  return ok(rows.map(mapReport));
};

/**
 * Reports received per day over the last `PER_DAY_WINDOW` days, in the request's time zone: the trend of the open
 * reports. One statement over at most `PER_DAY_WINDOW` groups, counted from when each report came in.
 */
export const countReportsPerDay = async (
  context: MailRequestContext,
  options: { timeZone?: string; now?: Date } = {},
): Promise<Result<DayCount[]>> => {
  const allowed = await requirePlatformAdmin(context);
  if (!allowed.ok) return allowed;
  const timeZone = countingTimeZone(options.timeZone);
  const now = options.now ?? new Date();
  const rows = await sql<DayCount[]>`
    SELECT to_char(created_at AT TIME ZONE ${timeZone}, 'YYYY-MM-DD') AS day, count(*)::int AS count
    FROM mail.security_reports
    WHERE created_at >= ${windowStart(now, timeZone)} AND created_at <= ${now.toISOString()}::timestamptz
    GROUP BY 1`;
  return ok(fillDays(rows, now, timeZone));
};

export const resolveReport = async (params: {
  context: MailRequestContext;
  reportId: string;
  status: "in_review" | "confirmed" | "dismissed";
  resolutionNote?: string | null;
}): Promise<Result<MailSecurityReport>> => {
  const allowed = await requirePlatformAdmin(params.context);
  if (!allowed.ok) return allowed;
  const reviewer = userBackedActor(params.context)?.id ?? null;
  const row = await sql.begin(async (tx) => {
    const [updated] = await tx<DbReport[]>`
      UPDATE mail.security_reports
      SET status = ${params.status}, resolution_note = ${params.resolutionNote ?? null}, reviewed_by_user_id = ${reviewer}::uuid, updated_at = now()
      WHERE id = ${params.reportId}::uuid
      RETURNING id, mailbox_id, message_id, sender_address, sender_domain, status, report_count, assessment, resolution_note, created_at, updated_at
    `;
    if (!updated) return null;
    await audit.record(
      {
        action: "mail.security.report.resolve",
        outcome: "allowed",
        actor: auditActorFromRequest(params.context),
        target: { type: "mail_security_report", id: updated.id },
        requestId: params.context.requestId,
        metadata: { status: params.status },
      },
      tx,
    );
    return updated;
  });
  if (!row) return fail(err.notFound("Mail security report"));
  return ok(mapReport(row));
};

export const listPolicies = async (context: MailRequestContext, query: SecurityPage = {}): Promise<Result<MailSecurityPolicy[]>> => {
  const allowed = await requirePlatformAdmin(context);
  if (!allowed.ok) return allowed;
  const { from, order } = securityRows("rules", query.q);
  const rows = await sql<DbPolicy[]>`
    SELECT id, disposition, target, value, note, enabled, created_at, updated_at
    ${from} ORDER BY ${order} LIMIT ${query.limit ?? null} OFFSET ${query.offset ?? 0}
  `;
  return ok(rows.map(mapPolicy));
};

export const createPolicy = async (params: {
  context: MailRequestContext;
  input: CreateMailSecurityPolicyInput;
}): Promise<Result<MailSecurityPolicy>> => {
  const allowed = await requirePlatformAdmin(params.context);
  if (!allowed.ok) return allowed;
  if (params.input.disposition === "trust" && params.input.target === "link_domain") {
    return fail(err.badInput("Trusted entries support sender addresses and sender domains only"));
  }
  const value = normalizePolicyValue(params.input.target, params.input.value);
  if (!value) return fail(err.badInput("Enter a valid email address or domain"));
  const creator = userBackedActor(params.context)?.id ?? null;
  try {
    const row = await sql.begin(async (tx) => {
      const [created] = await tx<DbPolicy[]>`
        INSERT INTO mail.security_policies (disposition, target, value, note, enabled, created_by_user_id)
        VALUES (${params.input.disposition}, ${params.input.target}, ${value}, ${params.input.note ?? null}, ${params.input.enabled}, ${creator}::uuid)
        ON CONFLICT (disposition, target, value) DO UPDATE SET
          note = COALESCE(EXCLUDED.note, mail.security_policies.note),
          enabled = EXCLUDED.enabled,
          updated_at = now()
        RETURNING id, disposition, target, value, note, enabled, created_at, updated_at
      `;
      if (!created) throw new Error("Mail security policy insert returned no row");
      await audit.record(
        {
          action: "mail.security.policy.create",
          outcome: "allowed",
          actor: auditActorFromRequest(params.context),
          target: { type: "mail_security_policy", id: created.id },
          requestId: params.context.requestId,
          metadata: { disposition: created.disposition, target: created.target, value: created.value },
        },
        tx,
      );
      return created;
    });
    return ok(mapPolicy(row));
  } catch {
    return fail(err.internal("Failed to create Mail security policy"));
  }
};

export const updatePolicy = async (params: {
  context: MailRequestContext;
  policyId: string;
  input: UpdateMailSecurityPolicyInput;
}): Promise<Result<MailSecurityPolicy>> => {
  const allowed = await requirePlatformAdmin(params.context);
  if (!allowed.ok) return allowed;
  const row = await sql.begin(async (tx) => {
    const [updated] = await tx<DbPolicy[]>`
      UPDATE mail.security_policies
      SET
        note = CASE WHEN ${params.input.note === undefined} THEN note ELSE ${params.input.note ?? null} END,
        enabled = COALESCE(${params.input.enabled ?? null}::boolean, enabled),
        updated_at = now()
      WHERE id = ${params.policyId}::uuid
      RETURNING id, disposition, target, value, note, enabled, created_at, updated_at
    `;
    if (!updated) return null;
    await audit.record(
      {
        action: "mail.security.policy.update",
        outcome: "allowed",
        actor: auditActorFromRequest(params.context),
        target: { type: "mail_security_policy", id: updated.id },
        requestId: params.context.requestId,
        metadata: { enabled: updated.enabled },
      },
      tx,
    );
    return updated;
  });
  return row ? ok(mapPolicy(row)) : fail(err.notFound("Mail security policy"));
};

export const deletePolicy = async (context: MailRequestContext, policyId: string): Promise<Result<{ deleted: true }>> => {
  const allowed = await requirePlatformAdmin(context);
  if (!allowed.ok) return allowed;
  const row = await sql.begin(async (tx) => {
    const [deleted] = await tx<{ id: string }[]>`DELETE FROM mail.security_policies WHERE id = ${policyId}::uuid RETURNING id`;
    if (!deleted) return null;
    await audit.record(
      {
        action: "mail.security.policy.delete",
        outcome: "allowed",
        actor: auditActorFromRequest(context),
        target: { type: "mail_security_policy", id: deleted.id },
        requestId: context.requestId,
      },
      tx,
    );
    return deleted;
  });
  return row ? ok({ deleted: true }) : fail(err.notFound("Mail security policy"));
};

export const listProtectedIdentities = async (
  context: MailRequestContext,
  query: SecurityPage = {},
): Promise<Result<MailProtectedIdentity[]>> => {
  const allowed = await requirePlatformAdmin(context);
  if (!allowed.ok) return allowed;
  const { from, order } = securityRows("identities", query.q);
  const rows = await sql<DbIdentity[]>`
    SELECT id, name, allowed_domains, note, enabled, created_at, updated_at
    ${from} ORDER BY ${order} LIMIT ${query.limit ?? null} OFFSET ${query.offset ?? 0}
  `;
  return ok(rows.map(mapIdentity));
};

export const createProtectedIdentity = async (params: {
  context: MailRequestContext;
  input: CreateMailProtectedIdentityInput;
}): Promise<Result<MailProtectedIdentity>> => {
  const allowed = await requirePlatformAdmin(params.context);
  if (!allowed.ok) return allowed;
  const domains = [...new Set(params.input.allowedDomains.map(normalizeEmailDomain))];
  if (!domains.every((domain): domain is string => domain !== null)) return fail(err.badInput("Enter valid allowed domains"));
  const creator = userBackedActor(params.context)?.id ?? null;
  try {
    const row = await sql.begin(async (tx) => {
      const [created] = await tx<DbIdentity[]>`
        INSERT INTO mail.protected_identities (name, normalized_name, allowed_domains, note, enabled, created_by_user_id)
        VALUES (
          ${params.input.name}, ${normalizeIdentityName(params.input.name)}, ${toPgTextArray(domains)}::text[],
          ${params.input.note ?? null}, ${params.input.enabled}, ${creator}::uuid
        )
        RETURNING id, name, allowed_domains, note, enabled, created_at, updated_at
      `;
      if (!created) throw new Error("Protected identity insert returned no row");
      await audit.record(
        {
          action: "mail.security.protected_identity.create",
          outcome: "allowed",
          actor: auditActorFromRequest(params.context),
          target: { type: "mail_protected_identity", id: created.id, label: created.name },
          requestId: params.context.requestId,
          metadata: { allowedDomains: created.allowed_domains },
        },
        tx,
      );
      return created;
    });
    return ok(mapIdentity(row));
  } catch (error) {
    if (isUniqueViolation(error)) return fail(err.conflict("This protected identity already exists"));
    return fail(err.internal("Failed to create protected identity"));
  }
};

export const deleteProtectedIdentity = async (context: MailRequestContext, identityId: string): Promise<Result<{ deleted: true }>> => {
  const allowed = await requirePlatformAdmin(context);
  if (!allowed.ok) return allowed;
  const row = await sql.begin(async (tx) => {
    const [deleted] = await tx<{ id: string; name: string }[]>`
      DELETE FROM mail.protected_identities WHERE id = ${identityId}::uuid RETURNING id, name
    `;
    if (!deleted) return null;
    await audit.record(
      {
        action: "mail.security.protected_identity.delete",
        outcome: "allowed",
        actor: auditActorFromRequest(context),
        target: { type: "mail_protected_identity", id: deleted.id, label: deleted.name },
        requestId: context.requestId,
      },
      tx,
    );
    return deleted;
  });
  return row ? ok({ deleted: true }) : fail(err.notFound("Protected identity"));
};

export const getSettings = async (context: MailRequestContext): Promise<Result<MailSecuritySettings>> => {
  const allowed = await requirePlatformAdmin(context);
  if (!allowed.ok) return allowed;
  const [row] = await sql<{ trusted_authserv_ids: string[]; updated_at: Date | string }[]>`
    SELECT trusted_authserv_ids, updated_at FROM mail.security_settings WHERE singleton = true
  `;
  return row
    ? ok({ trustedAuthservIds: row.trusted_authserv_ids, updatedAt: toIso(row.updated_at) })
    : fail(err.internal("Mail security settings are unavailable"));
};

export const updateSettings = async (params: {
  context: MailRequestContext;
  trustedAuthservIds: string[];
}): Promise<Result<MailSecuritySettings>> => {
  const allowed = await requirePlatformAdmin(params.context);
  if (!allowed.ok) return allowed;
  const ids = [...new Set(params.trustedAuthservIds.map(normalizeEmailDomain))];
  if (!ids.every((value): value is string => value !== null)) {
    return fail(err.badInput("Enter valid authentication server names"));
  }
  const userId = userBackedActor(params.context)?.id ?? null;
  const row = await sql.begin(async (tx) => {
    const [updated] = await tx<{ trusted_authserv_ids: string[]; updated_at: Date | string }[]>`
      UPDATE mail.security_settings
      SET trusted_authserv_ids = ${toPgTextArray(ids)}::text[], updated_by_user_id = ${userId}::uuid, updated_at = now()
      WHERE singleton = true
      RETURNING trusted_authserv_ids, updated_at
    `;
    if (!updated) return null;
    await audit.record(
      {
        action: "mail.security.settings.update",
        outcome: "allowed",
        actor: auditActorFromRequest(params.context),
        target: { type: "mail_security_settings", id: "singleton" },
        requestId: params.context.requestId,
        metadata: { trustedAuthservIds: updated.trusted_authserv_ids },
      },
      tx,
    );
    return updated;
  });
  return row
    ? ok({ trustedAuthservIds: row.trusted_authserv_ids, updatedAt: toIso(row.updated_at) })
    : fail(err.internal("Mail security settings are unavailable"));
};
