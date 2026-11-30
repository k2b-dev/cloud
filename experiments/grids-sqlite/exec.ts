import { Database } from "bun:sqlite";

/** One bound statement, as rsql's /query/transaction accepts it. */
export type Statement = { sql: string; params?: (string | number | null)[]; mode?: "exec" | "query" };
export type Result = { changes?: number; lastInsertRowid?: number; data?: Record<string, unknown>[] };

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

export interface Host {
  readonly kind: string;
  create(name: string): Promise<BaseStore>;
  /** Replace a fresh base's database with a file Grids built itself. */
  importFile(name: string, file: Uint8Array): Promise<BaseStore>;
}

/** Map SQLite errors to the stable Grids codes raised by our triggers ("grids:<code>"). */
function gridsError(message: string, index?: number): GridsDbError {
  const raised = /grids:([a-z_]+)/.exec(message);
  if (raised) return new GridsDbError(message, raised[1]!, index);
  if (/FOREIGN KEY/.test(message)) return new GridsDbError(message, "reference", index);
  if (/UNIQUE/.test(message)) return new GridsDbError(message, "unique", index);
  if (/CHECK constraint/.test(message)) return new GridsDbError(message, "check", index);
  if (/NOT NULL/.test(message)) return new GridsDbError(message, "required", index);
  return new GridsDbError(message, "sql", index);
}

// ---------- bun:sqlite: same SQL, in process ----------

class BunBase implements BaseStore {
  constructor(
    readonly name: string,
    readonly db: Database,
    private readonly host: BunHost,
  ) {}
  async transaction(statements: Statement[]) {
    let index = 0;
    try {
      return this.db.transaction(() =>
        statements.map((st, i) => {
          index = i;
          const params = st.params ?? [];
          if (st.mode === "query") return { data: this.db.query(st.sql).all(...params) as Record<string, unknown>[] };
          const r = this.db.query(st.sql).run(...params);
          return { changes: r.changes, lastInsertRowid: Number(r.lastInsertRowid) };
        }),
      )();
    } catch (e) {
      throw gridsError(String((e as Error).message), index);
    }
  }
  async query(sql: string, params: Statement["params"] = []) {
    return this.db.query(sql).all(...params) as Record<string, unknown>[];
  }
  async exportFile() {
    return new Uint8Array(this.db.serialize());
  }
  async duplicate(target: string) {
    return this.host.importFile(target, await this.exportFile());
  }
}

export class BunHost implements Host {
  readonly kind = "bun:sqlite";
  async create(name: string) {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys = ON");
    return new BunBase(name, db, this);
  }
  async importFile(name: string, file: Uint8Array) {
    const db = Database.deserialize(file);
    db.run("PRAGMA foreign_keys = ON");
    return new BunBase(name, db, this);
  }
}

// ---------- rsql over HTTP (needs the trigger/FTS5 spike, see README) ----------

class RsqlBase implements BaseStore {
  constructor(
    readonly name: string,
    private readonly host: RsqlHost,
  ) {}
  async transaction(statements: Statement[]) {
    const body = await this.host.call(`/v1/${this.name}/query/transaction`, { statements });
    return (body as { results: Result[] }).results;
  }
  /** Reads use the read-only route and its reader pool, never the writer lock. */
  async query(sql: string, params: Statement["params"] = []) {
    const body = await this.host.call(`/v1/${this.name}/query`, { sql, params });
    return (body as { data: Record<string, unknown>[] }).data;
  }
  async exportFile() {
    const r = await fetch(`${this.host.url}/v1/namespaces/${this.name}/export`, { headers: this.host.headers });
    if (!r.ok) throw new GridsDbError(await r.text(), "export");
    return new Uint8Array(await r.arrayBuffer());
  }
  async duplicate(target: string) {
    const name = `${this.name}__${target}`.replace(/[^a-zA-Z0-9_]/g, "_");
    await this.host.call(`/v1/namespaces/${this.name}/duplicate`, { name });
    return new RsqlBase(name, this.host);
  }
}

export class RsqlHost implements Host {
  /** Open an existing namespace (used by the benchmark). */
  open(name: string): BaseStore {
    return new RsqlBase(name, this);
  }
  readonly kind = "rsql";
  readonly headers: Record<string, string>;
  constructor(
    readonly url: string,
    token: string,
    private readonly prefix: string,
  ) {
    this.headers = { Authorization: `Bearer ${token}` };
  }
  async call(path: string, payload: unknown) {
    const r = await fetch(this.url + path, {
      method: "POST",
      headers: { ...this.headers, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const text = await r.text();
    const body = text ? JSON.parse(text) : {};
    if (!r.ok) throw gridsError(`${body.error}: ${body.message}`, body.statement_index);
    return body;
  }
  private ns(name: string) {
    return `${this.prefix}_${name}`.replace(/[^a-zA-Z0-9_]/g, "_");
  }
  async create(name: string) {
    await this.call("/v1/namespaces", { name: this.ns(name) });
    return new RsqlBase(this.ns(name), this);
  }
  async importFile(name: string, file: Uint8Array) {
    await this.call("/v1/namespaces", { name: this.ns(name) });
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(file)]), "base.db");
    const r = await fetch(`${this.url}/v1/namespaces/${this.ns(name)}/import`, { method: "POST", headers: this.headers, body: form });
    if (!r.ok) throw new GridsDbError(await r.text(), "import");
    return new RsqlBase(this.ns(name), this);
  }
}

export function hosts(): Host[] {
  const list: Host[] = [new BunHost()];
  const url = process.env.GRIDS_PROOF_RSQL_URL;
  if (url) list.push(new RsqlHost(url, process.env.GRIDS_PROOF_RSQL_TOKEN ?? "proof-token", `p${process.pid}`));
  return list;
}
