import { sql } from "@k2b/cloud";
import { persistCodeOutput } from "./output";

/**
 * Ends a page request's run in the database: the visitor's input and output never stay as the Code's retained
 * payload, open calls become uncertain, and the run gets its final state. Returns whether the run was streaming a file,
 * so the caller can close that file's channel.
 */
export async function settleCodeRequestRun(
  runId: string,
  status: "complete" | "cancelled" | "failed" | "timeout",
  code?: string,
): Promise<boolean> {
  const outcome =
    code === "code_file_size_limit" || code === "code_download_expired"
      ? code
      : status === "cancelled"
        ? "code_request_cancelled"
        : status === "timeout"
          ? "code_request_timeout"
          : "code_file_transfer_failed";
  return sql.begin(async (db) => {
    const [run] = await db<
      { generation: number; console_output: unknown; streaming: boolean }[]
    >`SELECT generation,console_output,output::jsonb ? 'file' AS streaming FROM code.runs WHERE id=${runId}::uuid FOR UPDATE`;
    if (run && run.console_output === null) await persistCodeOutput(runId, db, run.generation);
    await db`UPDATE code.calls SET state='uncertain',ended_at=clock_timestamp(),result='{"ok":false,"error":{"code":"code_result_unknown"}}'::json
        WHERE run_id=${runId}::uuid AND state='running'`;
    await db`UPDATE code.runs SET outcome=CASE WHEN state IN('queued','running') THEN CASE WHEN deadline_at<=clock_timestamp() THEN 'wall_clock_limit' ELSE ${outcome} END WHEN state='failed' AND outcome IN('failed','code_file_transfer_failed') AND ${code === "code_file_size_limit"} THEN 'code_file_size_limit' ELSE outcome END,
      state=CASE WHEN state IN('queued','running') THEN CASE WHEN deadline_at<=clock_timestamp() OR ${status === "failed" || status === "complete"} THEN 'failed' ELSE 'cancelled' END ELSE state END,
      ended_at=COALESCE(ended_at,clock_timestamp()),lease_expires_at=NULL,input='null'::jsonb,output=NULL WHERE id=${runId}::uuid`;
    return run?.streaming === true;
  });
}
