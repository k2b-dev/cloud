import { connectRsql, RsqlTransportError } from "@k2b/cloud/services/rsql";
import { unwrap } from "../engine/rsql-store";
import { holdForRestore, releaseRestore } from "../engine/schema-change";
import { type BaseStore, GridsDbError, type Host, type Result, type Statement } from "../engine/store";

/**
 * Budgets of the platform rsql connection for Grids bases: a transaction may run as long as rsql allows one
 * (30 s), a response is at most rsql's own payload ceiling (1 MiB), and an export gets the time Code's exports get.
 */
export const GRIDS_RSQL_BUDGETS = { statementMs: 30_000, resultBytes: 1_048_576, exportMs: 120_000 } as const;

type Database = Awaited<ReturnType<ReturnType<typeof connectRsql>["database"]>>;

/**
 * A base keeps one backup: the state before its latest destructive schema change. A new backup replaces the
 * old one, so a base never holds more than twice its own size.
 */
const backupOf = (id: string) => `${id}:backup`;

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
    private readonly host: PlatformHost,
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
  /** The backup before a destructive schema change, in the base's one backup slot (the name is not used). */
  async duplicate(): Promise<BaseStore> {
    const id = backupOf(this.name);
    await this.host.remove(id, { backup: false });
    await transport(async () => unwrap(await this.db.duplicate(id), "unavailable"));
    return this.host.open(id);
  }
}

/** The bytes a base holds in rsql, as its namespace overview reports them (SQL cannot read the page count). */
export async function baseBytes(id: string): Promise<number> {
  const db = await transport(() => connectRsql(GRIDS_RSQL_BUDGETS).database(id));
  const overview = await transport(async () => unwrap(await db.overview.get(), "unavailable"));
  return overview.storage.used_bytes;
}

/** Bases of this app in the installation's shared rsql. `bytes` is a base's storage budget. */
export class PlatformHost implements Host {
  readonly kind = "platform";
  constructor(private readonly bytes: () => Promise<number>) {}
  private database(id: string) {
    return transport(() => connectRsql(GRIDS_RSQL_BUDGETS).database(id));
  }
  async open(id: string): Promise<BaseStore> {
    return new PlatformBase(id, await this.database(id), this);
  }
  async create(id: string): Promise<BaseStore> {
    const db = await this.database(id);
    const bytes = await this.bytes();
    await transport(async () => unwrap(await db.create(bytes, GRIDS_RSQL_BUDGETS.statementMs), "unavailable"));
    return new PlatformBase(id, db, this);
  }
  /** Import arrives with slice 9; the platform API has no import yet. */
  async importFile(): Promise<BaseStore> {
    throw new GridsDbError("import is not available yet", "unavailable");
  }
  /**
   * Puts the base's backup in its place. The current state is copied aside first and becomes the new backup, so a
   * restore can itself be undone; the base is replaced only once that copy exists, and gets it back when the
   * backup cannot be copied in. Base and backup are held first: a write meanwhile is refused ("restoring"), never
   * lost; the restored base stays held until the restore is recorded as a version.
   */
  async restore(id: string): Promise<void> {
    const slot = backupOf(id);
    const aside = `${id}:restore`;
    // A missing backup refuses here, before anything changes.
    const backup = await this.open(slot);
    await backup.query("SELECT 1");
    const base = await this.open(id);
    await holdForRestore(base);
    await holdForRestore(backup);
    await this.remove(aside, { backup: false });
    const copy = async (from: string, to: string) => {
      const source = await this.database(from);
      await transport(async () => unwrap(await source.duplicate(to), "unavailable"));
    };
    await copy(id, aside);
    await this.remove(id, { backup: false });
    try {
      await copy(slot, id);
    } catch (error) {
      await copy(aside, id);
      await releaseRestore(await this.open(id));
      throw error;
    }
    await this.remove(slot, { backup: false });
    await copy(aside, slot);
    await this.remove(aside, { backup: false });
  }

  /** Removes the namespace and the base's backup; a namespace that is already gone counts as removed. */
  async remove(id: string, opts = { backup: true }): Promise<void> {
    // The backup and a copy an aborted restore left aside go with the base.
    if (opts.backup) for (const extra of [backupOf(id), `${id}:restore`]) await this.remove(extra, { backup: false });
    const db = await this.database(id);
    const result = await transport(() => db.remove());
    if (!result.ok && result.status !== 404) unwrap(result, "unavailable");
  }
}
