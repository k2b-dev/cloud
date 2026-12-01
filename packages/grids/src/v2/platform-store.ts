import { connectRsql, RsqlTransportError } from "@k2b/cloud/services/rsql";
import { unwrap } from "../engine/rsql-store";
import { type BaseStore, GridsDbError, type Host, type Result, type Statement } from "../engine/store";

/**
 * Budgets of the platform rsql connection for Grids bases: a transaction may run as long as rsql allows one
 * (30 s), a response is at most rsql's own payload ceiling (1 MiB), and an export gets the time Code's exports get.
 */
export const GRIDS_RSQL_BUDGETS = { statementMs: 30_000, resultBytes: 1_048_576, exportMs: 120_000 } as const;

type Database = Awaited<ReturnType<ReturnType<typeof connectRsql>["database"]>>;

/** Transport failures (unreachable, timeout, response over budget) become one Grids code; nothing hangs or leaks. */
const transport = async <T>(work: () => Promise<T>): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    if (error instanceof RsqlTransportError) throw new GridsDbError(error.code, error.code === "rsql_limit" ? "too_large" : "unavailable");
    throw error;
  }
};

/** One base = one namespace the platform places by the base id. */
class PlatformBase implements BaseStore {
  constructor(
    readonly name: string,
    private readonly db: Database,
  ) {}
  transaction(statements: Statement[]): Promise<Result[]> {
    return transport(async () => unwrap(await this.db.query.transaction(statements), "unavailable").results as Result[]);
  }
  query(sql: string, params: Statement["params"] = []) {
    return transport(
      async () => (unwrap(await this.db.query.run({ sql, params }), "unavailable") as { data: Record<string, unknown>[] }).data,
    );
  }
  exportFile() {
    return transport(async () => new Uint8Array(await unwrap(await this.db.export(), "export").arrayBuffer()));
  }
  /** Backups before a destructive schema change need a platform duplicate; slice 5b adds it to the platform API. */
  async duplicate(): Promise<BaseStore> {
    throw new GridsDbError("backups are not available yet", "unavailable");
  }
}

/** Bases of this app in the installation's shared rsql. `bytes` is a base's storage budget. */
export class PlatformHost implements Host {
  readonly kind = "platform";
  constructor(private readonly bytes: () => Promise<number>) {}
  private database(id: string) {
    return transport(() => connectRsql(GRIDS_RSQL_BUDGETS).database(id));
  }
  async open(id: string): Promise<BaseStore> {
    return new PlatformBase(id, await this.database(id));
  }
  async create(id: string): Promise<BaseStore> {
    const db = await this.database(id);
    const bytes = await this.bytes();
    await transport(async () => unwrap(await db.create(bytes, GRIDS_RSQL_BUDGETS.statementMs), "unavailable"));
    return new PlatformBase(id, db);
  }
  /** Import arrives with slice 9; the platform API has no import yet. */
  async importFile(): Promise<BaseStore> {
    throw new GridsDbError("import is not available yet", "unavailable");
  }
  /** Removes the namespace; a namespace that is already gone counts as removed. */
  async remove(id: string): Promise<void> {
    const db = await this.database(id);
    const result = await transport(() => db.remove());
    if (!result.ok && result.status !== 404) unwrap(result, "unavailable");
  }
}
