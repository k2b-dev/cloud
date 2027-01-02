import { sql } from "@k2b/cloud";
import {
  type AccessSubject,
  canBecomeFirstManager,
  createAccess,
  getEffectivePermissions,
  hasPermission,
  lockAccessMutationAuthority,
  type Principal,
} from "@k2b/cloud/server";
import { audit, serviceAccounts } from "@k2b/cloud/services";
import { connectRsql } from "@k2b/cloud/services/rsql";
import { err, fail, ok, type Result } from "@k2b/stdlib";
import type { SQL } from "bun";
import { app } from "../config";
import { unwrap } from "../engine/rsql-store";
import { type BaseCaller, basePrincipalCondition, baseTransaction, requireBase, scopeCap } from "./access";
import { actorIdOf, personIdOf } from "./people";
import { GRIDS_RSQL_BUDGETS } from "./platform-store";
import {
  exportFileName,
  IMPORT_PUBLISH_MS,
  TRANSFER_CHUNK_BYTES,
  TRANSFER_KEEP_MS,
  TRANSFER_OWNER_SLOTS,
  type Transfer,
  type TransferCheck,
  type TransferInput,
  TransferInputSchema,
  transferErrorCode,
} from "./transfer-contracts";

export type TransferRow = {
  id: string;
  owner: string;
  subject: AccessSubject;
  actor_id: string | null;
  actor_user_id: string | null;
  kind: Transfer["kind"];
  source_base_id: string | null;
  target_base_id: string | null;
  name: string;
  file_name: string;
  max_bytes: string | number;
  expected_bytes: string | number | null;
  bytes: string | number;
  input_chunks: number;
  output_chunks: number;
  status: Transfer["status"];
  stage: Transfer["stage"];
  attempt: number;
  recoveries: number;
  reserved_bytes: string | number;
  dispatched_at: Date | null;
  checks: TransferCheck[];
  error: string | null;
  candidate: string | null;
  run_token: string | null;
  created_at: Date;
  updated_at: Date;
  expires_at: Date;
};
const cannotImport = () => fail(err.forbidden("This account cannot import a new base."));
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ownerOf = ({ accessSubject: subject }: BaseCaller) =>
  subject.type === "user" ? `account:${subject.userId}` : `service_account:${subject.serviceAccountId}`;
export const transferView = (row: TransferRow): Transfer => ({
  id: row.id,
  kind: row.kind,
  status: row.status,
  stage: row.stage,
  attempt: row.attempt,
  fileName: row.file_name,
  bytes: Number(row.bytes),
  maxBytes: Number(row.max_bytes),
  expectedBytes: row.expected_bytes === null ? null : Number(row.expected_bytes),
  nextPart: row.input_chunks,
  checks: row.checks,
  baseId: row.kind === "export" ? row.source_base_id : row.stage === "done" ? row.target_base_id : null,
  error: row.error === null ? null : transferErrorCode(row.error),
  createdAt: row.created_at.toISOString(),
  expiresAt: row.expires_at.toISOString(),
});

export const loadTransfer = async (id: string, db: SQL = sql): Promise<TransferRow | undefined> =>
  uuid.test(id) ? (await db<TransferRow[]>`SELECT * FROM grids.transfers WHERE id=${id}::uuid`)[0] : undefined;

/** Use inside a transaction; early expiry (no cutoff) requires the caller to lock the selected rows. */
export async function expireTransfers(ids: string[], statuses: TransferRow["status"][], cutoff: Date | null, tx: SQL): Promise<void> {
  const changed = await tx<{ id: string }[]>`UPDATE grids.transfers
    SET status='expired',error='artifact_expired',reserved_bytes=0,
      expires_at=CASE WHEN ${cutoff}::timestamptz IS NULL THEN least(expires_at,now()) ELSE expires_at END,updated_at=now()
    WHERE id=ANY(${tx.array(ids, "uuid")}) AND status=ANY(${tx.array(statuses, "text")})
      AND (${cutoff}::timestamptz IS NULL AND status IN ('failed','cancelled') OR expires_at<=${cutoff}) RETURNING id`;
  if (changed.length)
    await tx`DELETE FROM grids.transfer_chunks WHERE transfer_id=ANY(${tx.array(
      changed.map((row) => row.id),
      "uuid",
    )})`;
}

/**
 * Only the requesting principal sees a transfer, and exporting requires its current Read grant too. An import becomes a
 * new base, so it exists only for somebody who may create one.
 */
export async function authorizedTransfer(id: string, caller: BaseCaller, db: SQL = sql): Promise<Result<TransferRow>> {
  if (!hasPermission(scopeCap(caller.actor), "read")) return fail(err.notFound("Transfer"));
  const row = await loadTransfer(id, db);
  if (!row || row.owner !== ownerOf(caller)) return fail(err.notFound("Transfer"));
  if (row.kind === "import" && !canBecomeFirstManager(caller.actor)) return fail(err.notFound("Transfer"));
  if (row.source_base_id) {
    const access = await requireBase(row.source_base_id, caller, "read", db);
    if (!access?.id) return fail(err.notFound("Transfer"));
    row.source_base_id = access.id;
  }
  return ok(row);
}

export async function getTransfer(id: string, caller: BaseCaller): Promise<Result<Transfer>> {
  const row = await authorizedTransfer(id, caller);
  return row.ok ? ok(transferView(row.data)) : row;
}

/** One bounded page of the caller's own jobs; revoked source access also hides its export. */
export async function listTransfers(caller: BaseCaller): Promise<Result<Transfer[]>> {
  if (!hasPermission(scopeCap(caller.actor), "read")) return ok([]);
  const rows = await sql<TransferRow[]>`SELECT * FROM grids.transfers
    WHERE owner=${ownerOf(caller)} AND (source_base_id IS NULL AND ${canBecomeFirstManager(caller.actor)} OR EXISTS(
      SELECT 1 FROM grids.base_access ba JOIN grids.bases b ON b.id=ba.base_id AND b.deleted_at IS NULL JOIN auth.access a ON a.id=ba.access_id
      WHERE ba.base_id=source_base_id AND ${basePrincipalCondition(caller.accessSubject)} AND a.permission IN ('read','write','admin')
    )) ORDER BY created_at DESC,id DESC LIMIT 100`;
  return ok(rows.map(transferView));
}

/** Domain intent commits before a NATS publication; recovery resubmits queued rows with the same stable key. */
export async function createTransfer(input: TransferInput, caller: BaseCaller): Promise<Result<Transfer>> {
  const parsed = TransferInputSchema.safeParse(input);
  if (!parsed.success) return fail(err.badInput("Invalid transfer input."));
  input = parsed.data;
  if (!hasPermission(scopeCap(caller.actor), input.kind === "import" ? "write" : "read"))
    return fail(err.forbidden("The credential cannot start this transfer."));
  if (input.kind === "import" && !canBecomeFirstManager(caller.actor)) return cannotImport();
  const bytes = Number(await app.settings.get("grids.base_bytes"));
  if (input.kind === "import" && input.bytes > bytes)
    return fail({ code: "TOO_LARGE", message: "The file exceeds the base storage budget.", status: 413 });
  const sameRequest = (existing: TransferRow) =>
    existing.kind === input.kind &&
    (input.kind === "export"
      ? existing.source_base_id === input.baseId
      : existing.name === input.name && Number(existing.expected_bytes) === input.bytes && existing.file_name === input.fileName);
  let maxBytes = bytes;
  if (input.kind === "export") {
    const [base] = await sql<(TransferRow & { object: string | null })[]>`
      SELECT b.object, t.* FROM grids.bases b
      LEFT JOIN grids.transfers t ON t.owner=${ownerOf(caller)} AND t.request_key=${input.key}::uuid
      WHERE b.id=${input.baseId}::uuid AND b.deleted_at IS NULL`;
    if (!base) return fail(err.notFound("Base"));
    const access = await requireBase(input.baseId, caller, "read");
    if (!access?.id) return fail(err.notFound("Base"));
    input.baseId = access.id;
    if (base.id) return sameRequest(base) ? ok(transferView(base)) : fail(err.conflict("This request key belongs to another transfer."));
    const database = await connectRsql(GRIDS_RSQL_BUDGETS).database(base.object ?? input.baseId);
    maxBytes = unwrap(await database.overview.get(), "unavailable").storage.quota_bytes;
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) return fail(err.unavailable("The base has no finite storage budget."));
  const reservation = Math.max(TRANSFER_CHUNK_BYTES, input.kind === "import" ? input.bytes : maxBytes);
  const stored = await baseTransaction(async (tx): Promise<Result<TransferRow>> => {
    await tx`INSERT INTO grids.transfer_owners(owner) VALUES(${ownerOf(caller)}) ON CONFLICT DO NOTHING`;
    await tx`SELECT owner FROM grids.transfer_owners WHERE owner=${ownerOf(caller)} FOR UPDATE`;
    if (input.kind === "import" && !(await lockAccessMutationAuthority({ subject: caller.accessSubject }, tx)))
      return fail(err.forbidden("This account cannot create a base."));
    const source =
      input.kind === "export"
        ? (
            await tx<
              { name: string; created_at: Date }[]
            >`SELECT name,now() AS created_at FROM grids.bases WHERE id=${input.baseId}::uuid AND deleted_at IS NULL FOR SHARE`
          )[0]
        : undefined;
    const access = input.kind === "export" && source ? await requireBase(input.baseId, caller, "read", tx) : null;
    if (input.kind === "export" && !access?.id) return fail(err.notFound("Base"));
    const [existing] = await tx<
      TransferRow[]
    >`SELECT * FROM grids.transfers WHERE owner=${ownerOf(caller)} AND request_key=${input.key}::uuid`;
    if (existing) {
      return sameRequest(existing) ? ok(existing) : fail(err.conflict("This request key belongs to another transfer."));
    }
    if (reservation > TRANSFER_OWNER_SLOTS * bytes)
      return fail({ code: "TOO_LARGE", message: "The source quota exceeds the transfer storage budget.", status: 413 });
    const [usage] = await tx<{ open: number; bytes: string }[]>`SELECT
      count(*) FILTER(WHERE status IN ('uploading','queued','running'))::int AS open,
      coalesce(sum(reserved_bytes),0)::text AS bytes FROM grids.transfers
      WHERE owner=${ownerOf(caller)} AND reserved_bytes>0 AND expires_at>now() AND status<>'expired'`;
    const busy = () =>
      fail({
        code: "TRANSFER_BUSY",
        status: 429,
        message: "Your transfer storage or open-job budget is full. Finish or retry an existing transfer first.",
      });
    if (!usage || usage.open >= TRANSFER_OWNER_SLOTS) return busy();
    const needed = Number(usage.bytes) + reservation - TRANSFER_OWNER_SLOTS * bytes;
    if (needed > 0) {
      if (input.kind !== "import") return busy();
      // The owner lock serializes retries. Read retained reservations, but lock only the oldest prefix
      // that covers the deficit; insufficient total space selects no rows. Expiry costs two statements.
      const reclaim = await tx<Pick<TransferRow, "id" | "status" | "reserved_bytes">[]>`WITH candidates AS (
        SELECT id, sum(reserved_bytes) OVER (ORDER BY created_at,id) - reserved_bytes AS preceding_bytes,
          sum(reserved_bytes) OVER () AS total_bytes FROM grids.transfers
        WHERE owner=${ownerOf(caller)} AND status IN ('failed','cancelled') AND reserved_bytes>0 AND expires_at>now()
      ) SELECT t.id,t.status,t.reserved_bytes FROM grids.transfers t JOIN candidates c ON c.id=t.id
        WHERE c.preceding_bytes<${needed} AND c.total_bytes>=${needed}
          AND t.status IN ('failed','cancelled') AND t.reserved_bytes>0 AND t.expires_at>now()
        ORDER BY t.created_at,t.id FOR UPDATE OF t`;
      // Recovery may have expired a candidate while this selection waited for its row lock.
      if (reclaim.reduce((total, row) => total + Number(row.reserved_bytes), 0) < needed) return busy();
      await expireTransfers(
        reclaim.map((row) => row.id),
        ["failed", "cancelled"],
        null,
        tx,
      );
    }
    const name = input.kind === "import" ? input.name : source!.name;
    const [row] = await tx<TransferRow[]>`INSERT INTO grids.transfers
      (owner,subject,actor_id,actor_user_id,request_key,kind,source_base_id,target_base_id,name,file_name,max_bytes,expected_bytes,reserved_bytes,status,stage,expires_at)
      VALUES(${ownerOf(caller)},${JSON.stringify(caller.accessSubject)}::text::jsonb,${actorIdOf(caller.actor)},${personIdOf(caller) ?? null}::uuid,
        ${input.key}::uuid,${input.kind},${access?.id ?? null}::uuid,
        ${input.kind === "import" ? crypto.randomUUID() : null}::uuid,${name},${input.kind === "import" ? input.fileName : exportFileName(name, source!.created_at)},
        ${maxBytes},${input.kind === "import" ? input.bytes : null},${reservation},${input.kind === "import" ? "uploading" : "queued"},${input.kind === "import" ? "upload" : "snapshot"},
        now() + ${TRANSFER_KEEP_MS} * interval '1 millisecond')
      ON CONFLICT(owner,request_key) DO NOTHING RETURNING *`;
    if (!row) {
      // READ COMMITTED observes the winner after ON CONFLICT waited for its transaction.
      const [winner] = await tx<
        TransferRow[]
      >`SELECT * FROM grids.transfers WHERE owner=${ownerOf(caller)} AND request_key=${input.key}::uuid`;
      return winner && sameRequest(winner) ? ok(winner) : fail(err.conflict("This request key belongs to another transfer."));
    }
    return ok(row);
  });
  return stored.ok ? ok(transferView(stored.data)) : stored;
}

/** Sequential, idempotent chunks make an interrupted browser upload resumable through nextPart. */
export async function uploadTransferChunk(id: string, part: number, body: Uint8Array, caller: BaseCaller): Promise<Result<Transfer>> {
  if (!hasPermission(scopeCap(caller.actor), "write")) return fail(err.forbidden("Import needs a credential that may write."));
  if (!Number.isSafeInteger(part) || part < 0 || !body.byteLength || body.byteLength > TRANSFER_CHUNK_BYTES)
    return fail(err.badInput("An upload chunk has 1 to 1048576 bytes and a nonnegative part number."));
  return sql.begin(async (tx) => {
    const authorized = await authorizedTransfer(id, caller, tx);
    if (!authorized.ok) return authorized;
    const [row] = await tx<TransferRow[]>`SELECT * FROM grids.transfers WHERE id=${id}::uuid FOR UPDATE`;
    if (!row || row.kind !== "import" || row.status !== "uploading" || row.expires_at <= new Date())
      return fail(err.conflict("The transfer cannot accept upload chunks."));
    if (part < row.input_chunks) {
      const [old] = await tx<
        { body: Uint8Array }[]
      >`SELECT body FROM grids.transfer_chunks WHERE transfer_id=${id}::uuid AND side='input' AND part=${part}`;
      return old && Buffer.from(old.body).equals(body)
        ? ok(transferView(row))
        : fail(err.conflict("This upload part already contains different bytes."));
    }
    if (part !== row.input_chunks || Number(row.bytes) + body.byteLength > Number(row.expected_bytes))
      return fail(err.conflict("The upload part is out of order or exceeds the announced file size."));
    if (body.byteLength !== Math.min(TRANSFER_CHUNK_BYTES, Number(row.expected_bytes) - Number(row.bytes)))
      return fail(err.badInput("Each upload part is 1048576 bytes, except the final part."));
    await tx`INSERT INTO grids.transfer_chunks VALUES(${id}::uuid,'input',${part},${Buffer.from(body)})`;
    const [updated] = await tx<
      TransferRow[]
    >`UPDATE grids.transfers SET input_chunks=input_chunks+1,bytes=bytes+${body.byteLength},updated_at=now() WHERE id=${id}::uuid RETURNING *`;
    return ok(transferView(updated!));
  });
}

/**
 * Whoever finishes the upload stands behind the import from here on: a person can finish what a program of theirs began,
 * also after the account of the program is gone. The row keeps who began it.
 */
export async function finishTransferUpload(id: string, caller: BaseCaller): Promise<Result<Transfer>> {
  if (!hasPermission(scopeCap(caller.actor), "write")) return fail(err.forbidden("Import needs a credential that may write."));
  const authorized = await authorizedTransfer(id, caller);
  if (!authorized.ok) return authorized;
  const [row] = await sql<TransferRow[]>`UPDATE grids.transfers SET status='queued',stage='validate',
      subject=${JSON.stringify(caller.accessSubject)}::text::jsonb,updated_at=now()
    WHERE id=${id}::uuid AND status='uploading' AND kind='import' AND bytes=expected_bytes AND expires_at>now() RETURNING *`;
  if (row) return ok(transferView(row));
  const current = await authorizedTransfer(id, caller);
  return current.ok && current.data.kind === "import" && ["queued", "running", "ready"].includes(current.data.status)
    ? ok(transferView(current.data))
    : fail(err.conflict("The upload is incomplete or no longer accepts submission."));
}

export async function cancelTransfer(id: string, caller: BaseCaller): Promise<Result<Transfer>> {
  const authorized = await authorizedTransfer(id, caller);
  if (!authorized.ok) return authorized;
  if (authorized.data.kind === "import" && !hasPermission(scopeCap(caller.actor), "write"))
    return fail(err.forbidden("Import needs a credential that may write."));
  const [row] = await sql<TransferRow[]>`UPDATE grids.transfers SET status='cancelled',error=NULL,updated_at=now()
    WHERE id=${id}::uuid AND status IN ('uploading','queued','running') RETURNING *`;
  return row ? ok(transferView(row)) : fail(err.conflict("Only an unfinished transfer can be cancelled."));
}

export async function retryTransfer(id: string, caller: BaseCaller): Promise<Result<Transfer>> {
  const authorized = await authorizedTransfer(id, caller);
  if (!authorized.ok) return authorized;
  if (authorized.data.kind === "import" && !hasPermission(scopeCap(caller.actor), "write"))
    return fail(err.forbidden("Import needs a credential that may write."));
  const budget = TRANSFER_OWNER_SLOTS * Number(await app.settings.get("grids.base_bytes"));
  return sql.begin(async (tx) => {
    await tx`SELECT owner FROM grids.transfer_owners WHERE owner=${ownerOf(caller)} FOR UPDATE`;
    const [target] = await tx<TransferRow[]>`SELECT * FROM grids.transfers WHERE id=${id}::uuid FOR UPDATE`;
    if (target?.source_base_id) {
      const access = await requireBase(target.source_base_id, caller, "read", tx);
      if (!access?.id || access.id !== authorized.data.source_base_id) return fail(err.notFound("Transfer"));
    }
    if (!target || !["failed", "cancelled"].includes(target.status) || target.expires_at <= new Date())
      return fail(err.conflict("This transfer cannot be retried. Start a new transfer if its file expired."));
    const reservation = target.kind === "export" ? Math.max(TRANSFER_CHUNK_BYTES, Number(target.max_bytes)) : Number(target.reserved_bytes);
    if (reservation > budget) return fail({ code: "TOO_LARGE", message: "The file exceeds the transfer storage budget.", status: 413 });
    const [usage] = await tx<{ open: number; bytes: string }[]>`SELECT
      count(*) FILTER(WHERE status IN ('uploading','queued','running'))::int AS open,
      coalesce(sum(reserved_bytes),0)::text AS bytes FROM grids.transfers
      WHERE owner=${ownerOf(caller)} AND id<>${id}::uuid AND expires_at>now() AND status<>'expired'`;
    if (!usage || usage.open >= TRANSFER_OWNER_SLOTS || Number(usage.bytes) + reservation > budget)
      return fail({
        code: "TRANSFER_BUSY",
        status: 429,
        message: "Your transfer storage or open-job budget is full. Finish or retry an existing transfer first.",
      });
    const [row] = await tx<TransferRow[]>`UPDATE grids.transfers
      SET status=CASE WHEN kind='import' AND bytes<>expected_bytes THEN 'uploading' ELSE 'queued' END,
        subject=${JSON.stringify(caller.accessSubject)}::text::jsonb,
        reserved_bytes=${reservation},attempt=attempt+1,recoveries=0,error=NULL,run_token=NULL,dispatched_at=NULL,queue_failed_at=NULL,checks='[]',updated_at=now()
      WHERE id=${id}::uuid AND status IN ('failed','cancelled') AND expires_at>now() RETURNING *`;
    return row ? ok(transferView(row)) : fail(err.conflict("This transfer cannot be retried. Start a new transfer if its file expired."));
  });
}

/** Download reads one bounded chunk per pull and stops when the browser cancels. No whole snapshot is buffered. */
export async function downloadTransfer(
  id: string,
  caller: BaseCaller,
  signal: AbortSignal,
): Promise<Result<{ body: ReadableStream<Uint8Array>; fileName: string; bytes: number }>> {
  const authorized = await authorizedTransfer(id, caller);
  if (!authorized.ok) return authorized;
  const row = authorized.data;
  if (row.kind !== "export" || row.status !== "ready" || row.expires_at <= new Date())
    return fail(err.conflict("This export has no downloadable file. Retry it or start a new export."));
  let part = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          signal.throwIfAborted();
          if (cancelled) return;
          if (part === row.output_chunks) {
            controller.close();
            return;
          }
          const [chunk] = await sql<{ body: Uint8Array }[]>`SELECT c.body FROM grids.transfer_chunks c
          JOIN grids.transfers t ON t.id=c.transfer_id
          WHERE t.id=${id}::uuid AND t.status='ready' AND t.expires_at>now() AND c.side='output' AND c.part=${part}
            AND EXISTS (SELECT 1 FROM grids.base_access ba JOIN grids.bases b ON b.id=ba.base_id AND b.deleted_at IS NULL JOIN auth.access a ON a.id=ba.access_id
              WHERE ba.base_id=t.source_base_id AND ${basePrincipalCondition(caller.accessSubject)} AND a.permission IN ('read','write','admin'))`;
          signal.throwIfAborted();
          if (cancelled) return;
          if (!chunk) {
            // A lost artifact becomes retryable state; revocation simply stops delivering bytes.
            await sql`UPDATE grids.transfers t SET status='failed',error='artifact_missing',updated_at=now()
            WHERE t.id=${id}::uuid AND t.status='ready' AND EXISTS (
              SELECT 1 FROM grids.base_access ba JOIN grids.bases b ON b.id=ba.base_id AND b.deleted_at IS NULL JOIN auth.access a ON a.id=ba.access_id
              WHERE ba.base_id=t.source_base_id AND ${basePrincipalCondition(caller.accessSubject)} AND a.permission IN ('read','write','admin'))`;
            throw new Error("transfer_artifact_missing");
          }
          part++;
          controller.enqueue(chunk.body);
        } catch (error) {
          if (!cancelled) controller.error(error);
        }
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return ok({ body, fileName: row.file_name, bytes: Number(row.bytes) });
}

/** A worker stores no cookie or credential; current grants and principal standing authorize publication. */
export const transferReadPermission = async (row: TransferRow, db: SQL = sql) =>
  (
    await getEffectivePermissions(
      {
        accessIds: db`SELECT access_id FROM grids.base_access ba JOIN grids.bases b ON b.id=ba.base_id WHERE base_id=${row.source_base_id}::uuid AND b.deleted_at IS NULL`,
        subjects: [row.subject],
      },
      db,
    )
  )[0] ?? "none";

/** The account behind a stored import may still create a base. A person always may. */
const mayPublishImport = async (subject: AccessSubject, db: SQL) => {
  if (subject.type === "user") return true;
  const serviceAccount = await serviceAccounts.get({ id: subject.serviceAccountId }, db);
  return serviceAccount !== null && canBecomeFirstManager({ kind: "service_account", serviceAccount });
};

/** Import promotion is one Postgres transaction: grant, directory row, audit and ready status appear together. */
export async function publishImportedBase(row: TransferRow, token: string): Promise<void> {
  await sql.begin(async (tx) => {
    // PostgreSQL 15-compatible bounds. The final update enforces the full publication deadline;
    // GC's grace also covers that statement, idle time before COMMIT, and COMMIT itself.
    await tx.unsafe(`SET LOCAL statement_timeout = '${IMPORT_PUBLISH_MS}ms'`);
    await tx.unsafe(`SET LOCAL idle_in_transaction_session_timeout = '${IMPORT_PUBLISH_MS}ms'`);
    if (!(await lockAccessMutationAuthority({ subject: row.subject }, tx)) || !(await mayPublishImport(row.subject, tx)))
      throw new Error("import_authority_revoked");
    const [current] = await tx<TransferRow[]>`SELECT * FROM grids.transfers WHERE id=${row.id}::uuid AND expires_at > now() FOR UPDATE`;
    if (!current || current.status !== "running" || current.run_token !== token) throw new Error("transfer_stopped");
    const principal: Principal =
      row.subject.type === "user"
        ? { type: "user", userId: row.subject.userId }
        : { type: "service_account", serviceAccountId: row.subject.serviceAccountId };
    const access = await createAccess({ principal, permission: "admin" }, tx);
    if (!access.ok) throw new Error("import_authority_revoked");
    await tx`INSERT INTO grids.bases(id,name,created_by,object,attachments_external) VALUES(${row.target_base_id}::uuid,${row.name},${row.actor_user_id}::uuid,${current.candidate},true)`;
    await tx`INSERT INTO grids.base_access VALUES(${row.target_base_id}::uuid,${access.data.id}::uuid)`;
    await audit.record(
      {
        action: "grids.base.import",
        outcome: "allowed",
        actor: { userId: row.actor_user_id ?? undefined, uid: row.actor_id ?? undefined },
        target: { type: "grids_v2_base", id: row.target_base_id! },
        metadata: { transferId: row.id },
      },
      tx,
    );
    await tx`DELETE FROM grids.transfer_chunks WHERE transfer_id=${row.id}::uuid AND side='input'`;
    const promoted = await tx`UPDATE grids.transfers SET status='ready',stage='done',reserved_bytes=0,updated_at=now()
      WHERE id=${row.id}::uuid AND expires_at > clock_timestamp()
        AND clock_timestamp() < transaction_timestamp() + ${IMPORT_PUBLISH_MS} * interval '1 millisecond'
      RETURNING id`;
    if (promoted.length === 0) throw new Error("transfer_stopped");
  });
}
