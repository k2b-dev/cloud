import { sql } from "@k2b/cloud";
import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import { z } from "zod";
import { requireMailboxPermission } from "./access";
import type { MailRequestContext } from "./auth";

export const retiredRunQuerySchema = z.object({ after: z.uuid().optional(), run: z.uuid().optional() });

/**
 * Retired runs carry the rule source and the run, event and step payloads that the mailbox export carries, so they
 * require the export permission: mailbox management (`exportMailAutomation`).
 */
const RETIRED_RUNS_PERMISSION = "admin";

/** A run's first failed step as a person reads it: which step and its error text, never its input or output. */
export type RetiredRunFailure = { key: string; error: string | null };

/**
 * Retained runs, newest first (`after` is the last run of the page before), each with its first failed step, and for
 * the run the input names its source and payloads. Requires the export permission.
 */
export const readRetiredRuleRuns = async (context: MailRequestContext, mailboxId: string, input: z.infer<typeof retiredRunQuerySchema>) => {
  const allowed = await requireMailboxPermission(context, mailboxId, RETIRED_RUNS_PERMISSION);
  if (!allowed.ok) return allowed;
  const rows = await sql<
    { id: string; createdAt: string; name: string; state: string; failure: RetiredRunFailure | null; snapshot: unknown }[]
  >`
    SELECT run.id, run.created_at::text AS "createdAt", COALESCE(names.name, workflow.name) AS name, run.state,
      (SELECT jsonb_build_object('key', step.step_key, 'error', step.outcome #>> '{error,message}')
        FROM workflows.step_outcome step WHERE step.run_id = run.id AND step.state = 'failed'
        ORDER BY step.step_key LIMIT 1) AS failure,
      CASE WHEN ${input.run ?? null}::uuid IS NOT NULL THEN jsonb_build_object(
        'run', to_jsonb(run) - 'authorization_snapshot',
        'sourceName', COALESCE(names.name, workflow.name), 'source', version.source,
        'event', (SELECT to_jsonb(event) - 'authorization_snapshot' FROM workflows.event event WHERE event.id = run.event_id),
        'steps', COALESCE((SELECT jsonb_agg(to_jsonb(step) ORDER BY step.step_key)
          FROM workflows.step_outcome step WHERE step.run_id = run.id), '[]'::jsonb)) END AS snapshot
    FROM workflows.run run JOIN mail.workflow_profile profile ON profile.id = run.workflow_id
    JOIN workflows.workflow workflow ON workflow.id = run.workflow_id
    JOIN workflows.version version ON version.id = run.workflow_version_id
    LEFT JOIN mail.workflow_source_names names ON names.version_id = run.workflow_version_id
    WHERE run.app_id = 'mail' AND profile.mailbox_id = ${mailboxId}::uuid
      AND (${input.after ?? null}::uuid IS NULL OR (run.created_at, run.id) <
        (SELECT cursor.created_at, cursor.id FROM workflows.run cursor WHERE cursor.id = ${input.after ?? null}::uuid))
      AND (${input.run ?? null}::uuid IS NULL OR run.id = ${input.run ?? null}::uuid)
    ORDER BY run.created_at DESC, run.id DESC LIMIT 51
  `;
  if (input.run && !rows.length) return fail(err.notFound("Retired Mail run"));
  return ok({ items: rows.slice(0, 50), nextCursor: rows.length > 50 ? rows[49]!.id : null });
};

/** One step of a retired run as a person reads it: which step, how it ended and its error text. */
export type RetiredRunStep = { key: string; state: string; error: string | null };
export type RetiredRunSteps = { id: string; createdAt: string; name: string; state: string; steps: RetiredRunStep[]; stepCount: number };

/** An opened run shows as many steps as the runs list shows runs; the rest is named as a count. */
const STEPS_SHOWN = 50;

/**
 * One retired run with its steps in words, for the Code page. An allowlist: no rule source, no event, no step input
 * or output, only each step's key, state and error message. It opens inside the runs list, so it requires the same
 * export permission.
 */
export const readRetiredRunSteps = async (
  context: MailRequestContext,
  mailboxId: string,
  runId: string,
): Promise<Result<RetiredRunSteps, ServiceError>> => {
  const allowed = await requireMailboxPermission(context, mailboxId, RETIRED_RUNS_PERMISSION);
  if (!allowed.ok) return allowed;
  const [row] = await sql<RetiredRunSteps[]>`
    SELECT run.id, run.created_at::text AS "createdAt", COALESCE(names.name, workflow.name) AS name, run.state,
      (SELECT count(*)::int FROM workflows.step_outcome step WHERE step.run_id = run.id) AS "stepCount",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('key', step.step_key, 'state', step.state,
          'error', step.outcome #>> '{error,message}') ORDER BY step.step_key)
        FROM (SELECT step_key, state, outcome FROM workflows.step_outcome WHERE run_id = run.id
          ORDER BY step_key LIMIT ${STEPS_SHOWN}) step), '[]'::jsonb) AS steps
    FROM workflows.run run JOIN mail.workflow_profile profile ON profile.id = run.workflow_id
    JOIN workflows.workflow workflow ON workflow.id = run.workflow_id
    LEFT JOIN mail.workflow_source_names names ON names.version_id = run.workflow_version_id
    WHERE run.app_id = 'mail' AND profile.mailbox_id = ${mailboxId}::uuid AND run.id = ${runId}::uuid
  `;
  return row ? ok(row) : fail(err.notFound("Retired Mail run"));
};
