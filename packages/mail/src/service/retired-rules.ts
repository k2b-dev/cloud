import { sql } from "@k2b/cloud";
import { ok, type Result, type ServiceError } from "@k2b/stdlib";
import { requireMailboxAccess } from "./access";
import type { MailRequestContext } from "./auth";

/** As many rules as the retired runs list shows runs (`readRetiredRuleRuns`); the rest is named as a count. */
const RULES_SHOWN = 50;

/** One retired Mail rule as a person reads it: its name and when it last ran (null: it never ran). */
export type RetiredRule = { name: string; lastRunAt: string | null };
/** The mailbox's retired rules in their old order, at most `RULES_SHOWN`, and how many there are. */
export type RetiredRules = { items: RetiredRule[]; total: number };

/**
 * The rules of a mailbox from before its Code, for the Code page's "Frühere Regeln": names and last runs only, never
 * a rule's id, source, event or payloads (those stay behind the export permission of `readRetiredRuleRuns`). The names
 * already stand in the history the same readers see; people who see only assigned conversations get no list (null),
 * because the whole list describes the mailbox beyond their conversations. One statement; the last run reads the run
 * history index once per shown rule.
 */
export const readRetiredRules = async (
  context: MailRequestContext,
  mailboxId: string,
): Promise<Result<RetiredRules | null, ServiceError>> => {
  const access = await requireMailboxAccess(context, mailboxId, "read");
  if (!access.ok) return access;
  if (access.data.scope !== "mailbox") return ok(null);
  // First the mailbox's rules, counted and cut to the first RULES_SHOWN; only those then read their last run, so at
  // most RULES_SHOWN probes of the run history index run, however many rules the mailbox had.
  const rows = await sql<(RetiredRule & { total: number })[]>`
    SELECT shown.name, last.created_at::text AS "lastRunAt", shown.total
    FROM (
      SELECT workflow.id, COALESCE(names.name, workflow.name) AS name, profile.priority, profile.id AS profile_id,
        count(*) OVER ()::int AS total
      FROM mail.workflow_profile profile
      JOIN workflows.workflow workflow ON workflow.id = profile.id AND workflow.app_id = 'mail'
      LEFT JOIN mail.workflow_source_names names ON names.version_id = workflow.active_version_id
      WHERE profile.mailbox_id = ${mailboxId}::uuid
      ORDER BY profile.priority, profile.id
      LIMIT ${RULES_SHOWN}
    ) shown
    LEFT JOIN LATERAL (
      SELECT run.created_at FROM workflows.run run
      WHERE run.workflow_id = shown.id AND run.parent_run_id IS NULL
      ORDER BY run.created_at DESC, run.id DESC LIMIT 1
    ) last ON true
    ORDER BY shown.priority, shown.profile_id
  `;
  return ok({ items: rows.map(({ name, lastRunAt }) => ({ name, lastRunAt })), total: rows[0]?.total ?? 0 });
};
