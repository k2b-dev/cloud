import { err, fail, ok, type Result, type ServiceError } from "@k2b/stdlib";
import type { SQL } from "bun";
import type { TableLifetimePage } from "../engine/table-lifetimes";
import type { DeletionStamp } from "../engine/trash";
import type { BaseCaller } from "./access";

/** Includes every incarnation, including removed tables; files conservatively belong to all included tables. */
export type ContentObject = {
  object: string;
  createdAt: string | null;
  complete: boolean;
  tables: (input?: { after?: string; limit?: number }) => Promise<TableLifetimePage>;
};
export type ContentObjectPage = { entries: ContentObject[]; next: string | null };

export type SchemaContentTarget = {
  kind: "schema";
  baseId: string;
  version: number;
  tables: { table: string; tableId: string; fields: string[] | null }[];
};

export type TrashTarget =
  | SchemaContentTarget
  | {
      kind: "base";
      baseId: string;
      operation?: "purge";
      deletion: DeletionStamp;
      contents: (input?: { after?: string; limit?: number }) => Promise<ContentObjectPage>;
    }
  | {
      kind: "base";
      baseId: string;
      operation: "backup_restore" | "backup_cleanup";
      contents: (input?: { after?: string; limit?: number }) => Promise<ContentObjectPage>;
    }
  | { kind: "record"; baseId: string; table: string; tableId: string; recordId: number; revision: number; deletion: DeletionStamp };
export type TrashPage<T> = { entries: T[]; next: string | null };
export type TrashPageInput = { after?: string; limit?: number };
export type PurgeGuard = (target: TrashTarget, context: { tx: SQL; caller?: BaseCaller }) => Promise<Result<void, ServiceError>>;
let purgeGuard: PurgeGuard | undefined;
type RecordPurgeGuard = (
  target: Extract<TrashTarget, { kind: "record" }>,
  context: { tx: SQL; caller?: BaseCaller },
) => Promise<Result<void, ServiceError>>;
let recordPurgeGuard: RecordPurgeGuard | undefined;
type SchemaHoldGuard = (target: SchemaContentTarget, context: { tx: SQL; caller?: BaseCaller }) => Promise<Result<void, ServiceError>>;
let schemaHoldGuard: SchemaHoldGuard | undefined;

/** Schema protection can be installed before the complete base/backup destruction guard. */
export const installSchemaHoldGuard = (guard?: SchemaHoldGuard): void => {
  schemaHoldGuard = guard;
};

/** Record retention is independent of the existing base and backup guard. */
export const installRecordPurgeGuard = (guard?: RecordPurgeGuard): void => {
  recordPurgeGuard = guard;
};

/** Startup binding owned by retention/Holds. A request never supplies an allow callback. */
export const installPurgeGuard = (guard?: PurgeGuard): void => {
  purgeGuard = guard;
};

/** Call only while holding the same v2_bases row lock that every Hold mutation acquires. */
export async function checkPurge(target: TrashTarget, tx: SQL, caller?: BaseCaller): Promise<Result<void>> {
  try {
    if (target.kind === "schema") {
      if (schemaHoldGuard) return await schemaHoldGuard(target, { tx, caller });
    } else {
      if (target.kind === "record" && recordPurgeGuard) return await recordPurgeGuard(target, { tx, caller });
      if (purgeGuard) return await purgeGuard(target, { tx, caller });
      // Until the complete purge guard is installed, existing backup operations keep working.
      // Removal from trash always needs its guard; schema protection is installed separately.
      if (target.kind === "base" && (target.operation === "backup_restore" || target.operation === "backup_cleanup")) return ok();
    }
  } catch {
    /* Fail closed when retention or Holds cannot be checked. */
  }
  return fail({ code: "PURGE_GUARD_UNAVAILABLE", message: "Holds and retention cannot be checked right now. Try again.", status: 503 });
}

export const trashCursor = (kind: string, value: string | number) => Buffer.from(JSON.stringify([kind, value])).toString("base64url");
export function trashPage(input: TrashPageInput, kind: string): Result<{ after: unknown; limit: number }> {
  const limit = input.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) return fail(err.badInput("A trash page contains 1 to 1000 entries."));
  if (!input.after) return { ok: true, data: { after: undefined, limit } };
  // A UUID (36 characters) is longer than a safe record integer. Bound parsing to the generated cursor's shape.
  if (input.after.length > trashCursor(kind, "f".repeat(36)).length) return fail(err.badInput("Invalid trash cursor."));
  try {
    const cursor: unknown = JSON.parse(Buffer.from(input.after, "base64url").toString());
    if (!Array.isArray(cursor) || cursor.length !== 2 || cursor[0] !== kind) return fail(err.badInput("Invalid trash cursor."));
    const after: unknown = cursor[1];
    return { ok: true, data: { after, limit } };
  } catch {
    return fail(err.badInput("Invalid trash cursor."));
  }
}
