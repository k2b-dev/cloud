import { connectRsql, RsqlTransportError } from "@k2b/cloud/services/rsql";
import { HOLD_SECONDS } from "../engine/ddl";
import { unwrap } from "../engine/rsql-store";
import { claimRestore, holdForRestore, releaseRestore, staleBackups } from "../engine/schema-change";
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

/** A base whose namespace is briefly away (a restore swaps it) is unavailable, not a broken statement. */
const present = <T extends { ok: boolean; status?: number }>(result: T): T => {
  if (!result.ok && result.status === 404) throw new GridsDbError("the base is not available right now", "unavailable");
  return result;
};

/** One base = one namespace the platform places by the base id. */
class PlatformBase implements BaseStore {
  constructor(
    readonly name: string,
    private readonly db: Database,
    private readonly host: PlatformHost,
  ) {}
  transaction(statements: Statement[]): Promise<Result[]> {
    return transport(async () => unwrap(present(await this.db.query.transaction(statements)), "unavailable").results as Result[]);
  }
  async removeCopy(name: string) {
    await this.host.remove(name, { backup: false });
  }
  query(sql: string, params: Statement["params"] = []) {
    return transport(
      async () => (unwrap(present(await this.db.query.run({ sql, params })), "unavailable") as { data: Record<string, unknown>[] }).data,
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
  /**
   * Puts the base's backup in its place. The current state is copied aside first and becomes the new backup, so a
   * restore can itself be undone; the base is replaced only once that copy exists, and gets it back when the
   * backup cannot be copied in. Base and backup are held first: a write meanwhile is refused ("restoring"), never
   * lost; the restored base stays held until the restore is recorded as a version.
   */
  async restore(id: string, token: string, version: number, claim = claimRestore): Promise<string> {
    const base = await this.open(id);
    // The backup the base's newest change names; a missing one refuses here, before anything changes.
    const [slot] = await staleBackups(base, null, 0);
    if (!slot) throw new GridsDbError("the base has no backup", "no_backup");
    const backup = await this.open(slot);
    await backup.query("SELECT 1");
    const target = backupOf(id, `v${version}`);
    await holdForRestore(base, token);
    await holdForRestore(backup, token);
    // The hold is renewed while the copies run; a renewal that fails shows at the claim before the swap.
    const beat = setInterval(() => void claim(base, token).catch(() => undefined), (HOLD_SECONDS * 1000) / 4);
    try {
      await this.swap(id, token, base, claim, slot, target);
    } finally {
      clearInterval(beat);
    }
    return target;
  }

  /** Swaps the backup `slot` into the base; the state it replaces becomes the backup `target`. */
  private async swap(id: string, token: string, base: BaseStore, claim: typeof claimRestore, slot: string, target: string) {
    const aside = `${id}:restore`;
    await this.remove(aside, { backup: false });
    const copy = async (from: string, to: string) => {
      const source = await this.database(from);
      await transport(async () => unwrap(await source.duplicate(to), "unavailable"));
    };
    await copy(id, aside);
    // Right before the base goes, the hold must still be this restore's: a lapsed hold may have let a write in
    // after the copy above, so the restore stops here and the base stays as it is.
    if (!(await claim(base, token))) {
      await this.remove(aside, { backup: false });
      // Release only this restore's own hold: the base takes writes again at once, another restore keeps its own.
      for (const store of [base, await this.open(slot)]) await releaseRestore(store, token);
      throw new GridsDbError("the hold on the base lapsed before the swap", "restore_lapsed");
    }
    await this.remove(id, { backup: false });
    try {
      await copy(slot, id);
    } catch (error) {
      await copy(aside, id);
      await releaseRestore(await this.open(id), token);
      throw error;
    }
    await this.remove(slot, { backup: false });
    await this.remove(target, { backup: false });
    await copy(aside, target);
    await this.remove(aside, { backup: false });
  }

  /** Removes the namespace and the base's backup; a namespace that is already gone counts as removed. */
  async remove(id: string, opts = { backup: true }): Promise<void> {
    // Every copy the base ever named goes with it, the one an interrupted next change may have left, and the copy an
    // aborted restore left aside.
    if (opts.backup) {
      const base = await this.open(id);
      const named = await staleBackups(base, null, 200).catch(() => []);
      const [version] = await base
        .query("SELECT json_extract(value, '$.version') AS v FROM grids_meta WHERE key = 'schema'")
        .catch(() => []);
      const next = typeof version?.v === "number" ? [backupOf(id, `v${version.v + 1}`)] : [];
      for (const copy of [...named, ...next, `${id}:restore`]) await this.remove(copy, { backup: false });
    }
    const db = await this.database(id);
    const result = await transport(() => db.remove());
    if (!result.ok && result.status !== 404) unwrap(result, "unavailable");
  }
}
