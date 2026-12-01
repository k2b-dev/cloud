import { rsqlFailure } from "@k2b/cloud/services/rsql";
import type { RsqlClient, RsqlResult } from "@k2b/rsql";
import { type BaseStore, GridsDbError, gridsError, type Host, type Result, type Statement } from "./store";

/** An rsql result as data, or a GridsDbError: rules raised by generated triggers keep their Grids code. */
export const unwrap = <T>(result: RsqlResult<T>, fallback: string): T => {
  if (result.ok) return result.data;
  const { error, message, statement_index } = result.error;
  if (rsqlFailure(result) === "retryable") throw new GridsDbError(`${error}: ${message}`, "unavailable");
  // Rules raised by generated triggers keep their Grids code; transport failures keep rsql's.
  if (result.status >= 500 || result.status === 401 || result.status === 403) throw new GridsDbError(`${error}: ${message}`, fallback);
  throw gridsError(`${error}: ${message}`, statement_index);
};

/** One base = one rsql namespace. Reads use the read-only route; every write is one transaction. */
class RsqlBase implements BaseStore {
  constructor(
    readonly name: string,
    private readonly client: RsqlClient,
  ) {}
  async transaction(statements: Statement[]): Promise<Result[]> {
    return unwrap(await this.client.ns(this.name).query.transaction(statements), "unavailable").results as Result[];
  }
  async query(sql: string, params: Statement["params"] = []) {
    const body = unwrap(await this.client.ns(this.name).query.run({ sql, params }), "unavailable");
    return (body as { data: Record<string, unknown>[] }).data;
  }
  async exportFile() {
    const response = unwrap(await this.client.namespaces.exportDb(this.name), "export");
    return new Uint8Array(await response.arrayBuffer());
  }
  async duplicate(target: string) {
    const name = `${this.name}__${target}`;
    if (!/^[a-z0-9_]{1,120}$/.test(name)) throw new GridsDbError(`backup name ${target} is not a namespace name`, "name");
    unwrap(await this.client.namespaces.duplicate(this.name, name), "backup");
    return new RsqlBase(name, this.client);
  }
}

/** Bases in rsql. `prefix` keeps one owner's namespaces apart (an app, or a test process). */
export class RsqlHost implements Host {
  readonly kind = "rsql";
  constructor(
    private readonly client: RsqlClient,
    private readonly prefix: string,
  ) {}
  /** Names map 1:1 to namespaces; a name that would need rewriting is refused, so two bases never share one. */
  private namespace(name: string) {
    const ns = `${this.prefix}_${name}`;
    if (!/^[a-z0-9_]{1,120}$/.test(ns)) throw new GridsDbError(`base name ${name} is not a namespace name`, "name");
    return ns;
  }
  open(name: string): BaseStore {
    return new RsqlBase(this.namespace(name), this.client);
  }
  async create(name: string) {
    unwrap(await this.client.namespaces.create({ name: this.namespace(name) }), "unavailable");
    return this.open(name);
  }
  async importFile(name: string, file: Uint8Array) {
    await this.create(name);
    unwrap(await this.client.namespaces.importDb(this.namespace(name), { filename: "base.db", content: file }), "import");
    return this.open(name);
  }
  async remove(name: string) {
    unwrap(await this.client.namespaces.delete(this.namespace(name)), "unavailable");
  }
}
