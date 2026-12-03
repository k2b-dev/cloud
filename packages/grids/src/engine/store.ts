/** Grids reads at most 1 MiB per SQL response; imported rows/cells must fit this operational budget before materialization. */
export const GRIDS_QUERY_BYTES = 1_048_576;

/** One bound statement, as rsql's transaction route accepts it. */
export type Statement = { sql: string; params?: (string | number | null)[]; mode?: "exec" | "query" };
export type Result = { changes?: number; lastInsertRowid?: number; data?: Record<string, unknown>[] };

/** A refused write. `code` is stable: a Grids rule ("locked", "number_changed", …) or a constraint class. */
export class GridsDbError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly statementIndex?: number,
  ) {
    super(message);
  }
}

/** Grids talks to one base through this seam: an atomic transaction plus a few admin calls. */
export interface BaseStore {
  readonly name: string;
  transaction(statements: Statement[]): Promise<Result[]>;
  query(sql: string, params?: Statement["params"]): Promise<Record<string, unknown>[]>;
  exportFile(): Promise<Uint8Array>;
  /** A consistent copy of the base under a new name (backup before destructive steps). */
  duplicate(target: string): Promise<BaseStore>;
}

/** Where bases live: SQLite in process for tests, rsql in production. */
export interface Host {
  readonly kind: string;
  create(name: string): Promise<BaseStore>;
  /** Replace a fresh base's database with a file Grids built itself. */
  importFile(name: string, file: Uint8Array): Promise<BaseStore>;
}

/** Map SQLite errors to the stable Grids codes raised by generated triggers ("grids:<code>"). */
export function gridsError(message: string, index?: number): GridsDbError {
  const raised = /grids:([a-z_]+)/.exec(message);
  if (raised) return new GridsDbError(message, raised[1]!, index);
  if (/FOREIGN KEY/.test(message)) return new GridsDbError(message, "reference", index);
  if (/UNIQUE/.test(message)) return new GridsDbError(message, "unique", index);
  if (/CHECK constraint/.test(message)) return new GridsDbError(message, "check", index);
  if (/NOT NULL/.test(message)) return new GridsDbError(message, "required", index);
  return new GridsDbError(message, "sql", index);
}
