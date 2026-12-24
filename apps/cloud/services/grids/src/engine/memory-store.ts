import { Database } from "bun:sqlite";
import { type BaseStore, gridsError, type Host, type Result, type Statement } from "./store";

/** The same SQL as rsql, in process. Used by unit tests and by the import check. */
export class SQLiteStatements {
  constructor(readonly db: Database) {}
  async transaction(statements: Statement[]): Promise<Result[]> {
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
    try {
      return this.db.query(sql).all(...params) as Record<string, unknown>[];
    } catch (e) {
      throw gridsError(String((e as Error).message));
    }
  }
}

class MemoryBase extends SQLiteStatements implements BaseStore {
  constructor(
    readonly name: string,
    db: Database,
    private readonly host: MemoryHost,
  ) {
    super(db);
  }
  async exportFile() {
    return new Uint8Array(this.db.serialize());
  }
  async duplicate(target: string) {
    return this.host.importFile(target, await this.exportFile());
  }
}

export class MemoryHost implements Host {
  readonly kind = "memory";
  async create(name: string) {
    const db = new Database(":memory:");
    db.run("PRAGMA foreign_keys = ON");
    return new MemoryBase(name, db, this);
  }
  async importFile(name: string, file: Uint8Array) {
    const db = Database.deserialize(file);
    db.run("PRAGMA foreign_keys = ON");
    return new MemoryBase(name, db, this);
  }
}
