import { connectRsql, RsqlTransportError } from "@k2b/cloud/services/rsql";
import { unwrap } from "../engine/rsql-store";
import { currentBackup } from "../engine/schema-change";
import { type BaseStore, GridsDbError, type Host, type Result, type Statement } from "../engine/store";

/**
 * Budgets of the platform rsql connection for Grids bases: a transaction may run as long as rsql allows one
 * (30 s), a response is at most rsql's own payload ceiling (1 MiB), and an export gets the time Code's exports get.
 */
export const GRIDS_RSQL_BUDGETS = { statementMs: 30_000, resultBytes: 1_048_576, exportMs: 120_000 } as const;

type Database = Awaited<ReturnType<ReturnType<typeof connectRsql>["database"]>>;

/**
 * A base keeps one backup: the state before its latest destructive schema change, under a name of its own per
 * version. The engine removes the one before only after the change that made the new one committed, so for the
 * length of a change a base holds up to three times its size.
 */
const backupOf = (id: string, version: string) => `${id}:backup:${version}`;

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
  /** The backup before a destructive schema change, named by the version it comes before. */
  async duplicate(version: string): Promise<BaseStore> {
    const id = backupOf(this.name, version);
    // A copy an interrupted change left under this name is no backup anyone refers to.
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
  /** Removes the namespace and the base's backup; a namespace that is already gone counts as removed. */
  /**
   * Every copy of a base (its backups and what an interrupted change or restore left), complete and in order: the
   * platform records each before it exists and forgets it once it is gone, so nothing is missed and nothing guessed.
   */
  async copies(id: string): Promise<string[]> {
    const handle = connectRsql(GRIDS_RSQL_BUDGETS);
    const all: string[] = [];
    for (let page = await transport(() => handle.objects(`${id}:`)); page.length; ) {
      all.push(...page);
      page = await transport(() => handle.objects(`${id}:`, { after: page.at(-1) }));
    }
    return all;
  }

  /**
   * Keeps one backup: every copy but the one the base's newest change names goes, at most `limit` per call, so a
   * cleanup that missed some catches up on the next. A base it cannot read keeps everything: never guess.
   */
  async cleanBackups(id: string, limit = 20): Promise<void> {
    const keep = await currentBackup(await this.open(id));
    const stale = (await this.copies(id)).filter((name) => name !== keep).slice(0, limit);
    for (const name of stale) await this.remove(name, { backup: false });
  }

  /**
   * Removes a base with every copy of it; a namespace already gone counts as removed. Any copy that cannot go fails
   * the whole removal, so the caller keeps the base's entry and tries again.
   */
  async remove(id: string, opts = { backup: true }): Promise<void> {
    if (opts.backup) for (const name of await this.copies(id)) await this.remove(name, { backup: false });
    const db = await this.database(id);
    const result = await transport(() => db.remove());
    if (!result.ok && result.status !== 404) unwrap(result, "unavailable");
  }
}
