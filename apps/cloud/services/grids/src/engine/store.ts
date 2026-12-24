/** Grids reads at most 1 MiB per SQL response; imported rows/cells must fit this operational budget before materialization. */
export const GRIDS_QUERY_BYTES = 1_048_576;

/** One bound statement, as rsql's transaction route accepts it. */
export type Statement = { sql: string; params?: (string | number | null)[]; mode?: "exec" | "query" };
export type Result = { changes?: number; lastInsertRowid?: number; data?: Record<string, unknown>[] };

/** Stable schema identifiers; `row` is a one-based list position, `bytes` a required maintenance budget. */
export type GridsErrorDetails = {
  rule?: string;
  field?: string;
  fields?: string[];
  row?: number;
  bytes?: number;
  record?: string;
  list?: string;
  records?: number;
  tables?: number;
};

/** A refused write. `code` is stable: a Grids rule ("locked", "number_changed", …) or a constraint class. */
export class GridsDbError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statementIndex?: number,
    readonly details?: GridsErrorDetails,
  ) {
    super(message);
  }
}

/** An application base holds its private objects outside SQLite. Local portable archives carry the bytes. */
export interface FileObjects {
  /** A fresh immutable id in this base. Its snapshots share the same namespace. */
  put(bytes: Uint8Array | ReadableStream<Uint8Array>, size: number, signal?: AbortSignal): Promise<string>;
  stream(id: string, size: number, signal?: AbortSignal): ReadableStream<Uint8Array>;
  /** Remaining budget after the database, before counting object references in the transaction. */
  available(): Promise<number>;
}

/** Grids talks to one base through this seam: an atomic transaction plus a few admin calls. */
export interface BaseStore {
  readonly name: string;
  readonly objects?: FileObjects;
  transaction(statements: Statement[]): Promise<Result[]>;
  query(sql: string, params?: Statement["params"]): Promise<Record<string, unknown>[]>;
  exportFile(): Promise<Uint8Array>;
  /**
   * A consistent copy before destructive steps. The host tracks copies it creates and owns cleanup after any
   * failed change, including refusal of a returned copy name that exceeds the preflight request reservation.
   */
  duplicate(target: string): Promise<BaseStore>;
}

/** Where bases live: SQLite in process for tests, rsql in production. */
export interface Host {
  readonly kind: string;
  /** Choose and validate the entire schema before allocating the database. */
  readonly externalFiles?: true;
  create(name: string): Promise<BaseStore>;
  /** Replace a fresh base's database with a file Grids built itself. */
  importFile(name: string, file: Uint8Array): Promise<BaseStore>;
}

/** Map SQLite errors to the stable Grids codes raised by generated triggers ("grids:<code>"). */
export function gridsError(message: string, index?: number): GridsDbError {
  const raised = /grids:([a-z_][a-z0-9_]*)((?::(?:rule|fields|field)_[a-z][a-z0-9_]{0,62}|:row_[0-9]+)*)/.exec(message);
  if (raised) {
    const details: GridsErrorDetails = {};
    const fields: string[] = [];
    for (const [, kind, value] of raised[2]!.matchAll(/:(rule|fields|field|row)_([a-z0-9_]+)/g)) {
      if (kind === "rule") details.rule = value;
      if (kind === "field") details.field = value;
      if (kind === "fields") fields.push(value!);
      if (kind === "row") {
        const row = Number(value);
        // The engine schema permits lists of at most 1,000,000 items.
        if (Number.isSafeInteger(row) && row > 0 && row <= 1_000_000) details.row = row;
      }
    }
    if (fields.length) details.fields = fields;
    return new GridsDbError(message, raised[1]!, index, Object.keys(details).length ? details : undefined);
  }
  if (/FOREIGN KEY/.test(message)) return new GridsDbError(message, "reference", index);
  if (/UNIQUE/.test(message)) return new GridsDbError(message, "unique", index);
  if (/CHECK constraint/.test(message)) return new GridsDbError(message, "check", index);
  if (/NOT NULL/.test(message)) return new GridsDbError(message, "required", index);
  return new GridsDbError(message, "sql", index);
}
