import type { FolderItem, FolderView, FolderViewQuery, Storage } from "../contracts";
import type { FilesLiveEvent } from "../live-events";

// A server of Files in memory, for browser tests: it answers like the API, and a test can make it slow, silent or
// forgetful at the moment it wants to look at.

export type FakeEntry = {
  id: string;
  parent: string;
  storage: string;
  name: string;
  /** null for a folder. */
  size: number | null;
  changedAt: string;
  changedBy: string;
};
type Reply = { status: number; body: unknown };

export const NOW = "2027-03-18T10:00:00.000Z";
let made = 0;
/** IDs that look like real ones and are the same in every run. */
export const idOf = (number: number) => `0195a6c0-0000-7000-8000-${number.toString(16).padStart(12, "0")}`;
const nextId = () => idOf(++made + 0x100000);

const extensions = { document: "docx", spreadsheet: "xlsx", presentation: "pptx", note: "md" } as const;
const refusal = (status: number, code: string, message = code): Reply => ({ status, body: { code, message } });
const GONE = refusal(404, "NOT_FOUND", "Diese Datei oder dieser Ordner existiert nicht, oder du hast keinen Zugriff darauf.");

export class FakeFiles {
  storages: Storage[] = [];
  entries = new Map<string, FakeEntry>();
  me = "Mara Weiss";
  /** Every request that wants to change something, as it arrived. */
  writes: { method: string; path: string; body?: unknown }[] = [];
  /** Every read of a folder. */
  reads: string[] = [];
  /** Runs before an answer: a test waits in it, returns `"offline"` so that nothing answers, or a status to refuse with. */
  before: (request: { method: string; path: string }) => Promise<"offline" | void> | "offline" | number | void = () => {};
  /** Runs once the deed is done, and before the page gets the answer: a test holds the answer back in it. */
  after: (request: { method: string; path: string }) => Promise<void> | void = () => {};
  send: (event: FilesLiveEvent) => void = () => {};
  revoke: (storage: string) => void = () => {};

  storage(id: string, name: string | null, permission: Storage["permission"] = "admin", createdAt = "2027-01-04T08:00:00.000Z"): string {
    this.storages.push({ id, name, personal: name === null, permission, createdAt, deletedAt: null, removedAt: null });
    return id;
  }
  add(
    parent: string,
    name: string,
    size: number | null = null,
    changed: Partial<Pick<FakeEntry, "changedAt" | "changedBy" | "id">> = {},
  ): string {
    const storage = this.entries.get(parent)?.storage ?? parent;
    const id = changed.id ?? nextId();
    this.entries.set(id, {
      id,
      parent,
      storage,
      name,
      size,
      changedAt: changed.changedAt ?? "2027-02-11T09:30:00.000Z",
      changedBy: changed.changedBy ?? "Jonas Brandt",
    });
    return id;
  }
  lose(storage: string) {
    this.storages = this.storages.filter(({ id }) => id !== storage);
  }
  storageOf(id: string): Storage | undefined {
    const found = this.entries.get(id)?.storage ?? id;
    return this.storages.find((storage) => storage.id === found);
  }
  items(folder: string, { sort, direction }: Pick<FolderViewQuery, "sort" | "direction">): FolderItem[] {
    const names = new Intl.Collator("und", { numeric: true });
    const way = direction === "desc" ? -1 : 1;
    const value = {
      name: () => 0,
      size: (entry: FakeEntry) => entry.size ?? 0,
      changed: (entry: FakeEntry) => Date.parse(entry.changedAt),
    }[sort];
    return [...this.entries.values()]
      .filter(({ parent }) => parent === folder)
      .sort(
        (a, b) =>
          Number(a.size !== null) - Number(b.size !== null) ||
          (value(a) - value(b)) * way ||
          names.compare(a.name, b.name) * (sort === "name" ? way : 1),
      )
      .map(({ id, name, size, changedAt, changedBy }) => ({
        id,
        name,
        size,
        changedAt,
        changedBy,
        type: size === null ? "folder" : "file",
      }));
  }
  view(id: string, query: Pick<FolderViewQuery, "sort" | "direction" | "limit" | "cursor">): FolderView | null {
    const storage = this.storageOf(id);
    if (!storage) return null;
    const asked = this.entries.get(id);
    if (!asked && id !== storage.id) return null;
    const folder = asked && asked.size !== null ? asked.parent : id;
    const path: FolderView["path"] = [];
    for (let at: string | undefined = folder; at; at = this.entries.get(at)?.parent)
      path.unshift({ id: at, name: this.entries.get(at)?.name ?? null });
    const all = this.items(folder, query);
    const from = Number(query.cursor ?? 0);
    const end = from + query.limit;
    return {
      storage: { id: storage.id, name: storage.name, personal: storage.personal, permission: storage.permission },
      path,
      fileId: folder === id ? null : id,
      count: all.length,
      items: all.slice(from, end),
      nextCursor: end < all.length ? String(end) : null,
    };
  }
  private present(entry: FakeEntry) {
    return {
      id: entry.id,
      type: entry.size === null ? "folder" : "file",
      name: entry.name,
      folderId: entry.parent === entry.storage ? null : entry.parent,
      storageId: entry.storage,
      createdAt: entry.changedAt,
      version: entry.size === null ? null : { id: entry.id, size: entry.size, fingerprint: "0".repeat(64), createdAt: entry.changedAt },
    };
  }
  private create(parent: string, name: string, size: number | null): Reply {
    const storage = this.storageOf(parent);
    if (!storage) return GONE;
    if (storage.permission === "read") return refusal(403, "FORBIDDEN");
    if (this.taken(parent, name)) return refusal(409, "NAME_TAKEN");
    const id = this.add(parent, name, size, { changedAt: NOW, changedBy: this.me });
    return { status: 201, body: this.present(this.entries.get(id)!) };
  }
  taken(parent: string, name: string) {
    return [...this.entries.values()].some((entry) => entry.parent === parent && entry.name === name);
  }

  async answer(method: string, url: URL, body: Buffer | null): Promise<Reply | "offline"> {
    const path = url.pathname.slice("/api/files".length);
    if (method !== "GET")
      this.writes.push({ method, path, ...(body && !path.endsWith("/files") ? { body: JSON.parse(body.toString()) } : {}) });
    const instead = await this.before({ method, path });
    if (instead === "offline") return instead;
    if (instead) return refusal(instead, "UNAVAILABLE");
    if (path === "/storages") return { status: 200, body: { items: this.storages, nextCursor: null } };
    const [, id = "", deed] = path.match(/^\/entries\/([^/]+)(?:\/(.+))?$/) ?? [];
    const query = Object.fromEntries(url.searchParams);
    if (method === "GET" && deed === "view") {
      this.reads.push(id);
      const view = this.view(id, {
        sort: (query.sort ?? "name") as FolderViewQuery["sort"],
        direction: (query.direction ?? "asc") as FolderViewQuery["direction"],
        limit: Number(query.limit ?? 200),
        cursor: query.cursor,
      });
      return view ? { status: 200, body: view } : GONE;
    }
    if (!this.storageOf(id) || (id !== this.storageOf(id)?.id && !this.entries.has(id))) return GONE;
    if (method === "GET" && deed === "free-name") {
      const [stem = "", end = ""] = /^(.+?)(\.[^.]+)?$/.exec(query.name ?? "")?.slice(1) ?? [];
      let name = query.name ?? "";
      for (let number = 2; this.taken(id, name); number++) name = `${stem} ${number}${end}`;
      return { status: 200, body: { name } };
    }
    const json = method === "GET" || deed === "files" || !body ? {} : JSON.parse(body.toString());
    if (method === "POST" && deed === "folders") return this.create(id, json.name, null);
    if (method === "POST" && deed === "files") return this.create(id, query.name ?? "", body?.byteLength ?? 0);
    if (method === "POST" && deed === "blank-files") {
      const extension = extensions[json.type as keyof typeof extensions];
      return this.create(id, json.name.endsWith(`.${extension}`) ? json.name : `${json.name}.${extension}`, 4096);
    }
    const entry = this.entries.get(id);
    if (!entry) return GONE;
    if (method === "GET") return { status: 200, body: this.present(entry) };
    if (method === "PATCH") {
      if (this.storageOf(id)?.permission === "read") return refusal(403, "FORBIDDEN");
      if (json.name !== entry.name && this.taken(entry.parent, json.name)) return refusal(409, "NAME_TAKEN");
      Object.assign(entry, { name: json.name, changedAt: NOW, changedBy: this.me });
      return { status: 200, body: this.present(entry) };
    }
    return refusal(405, "METHOD");
  }
  /** What somebody else did to a folder arrives as a live update. */
  tell(folder: string) {
    this.send({ type: "entries.changed", storageId: this.storageOf(folder)?.id ?? folder, folders: [folder], entries: [] });
  }
}
