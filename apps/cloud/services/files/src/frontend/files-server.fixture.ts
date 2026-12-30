import type { AccessEntry, Principal } from "@k2b/cloud/contracts";
import type { Result } from "@k2b/stdlib";
import type { ChangeStorage, FolderItem, FolderView, FolderViewQuery, Storage } from "../contracts";
import type { FilesLiveEvent } from "../live-events";
import { refuse } from "../service/messages";

// A server of Files in memory, for browser tests: it answers like the API, and a test can make it slow, silent or
// forgetful at the moment it wants to look at. Its refusals are those of the real server, so a screen never shows a
// sentence here that nobody will ever read.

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
export type Reply = { status: number; body: unknown };

export const NOW = "2027-03-18T10:00:00.000Z";
/** The person at the screen. */
export const ME = "11111111-1111-4111-8111-111111111111";
/** Whom a search for people finds, by the name it shows. */
export const DIRECTORY = {
  jonas: { type: "user", userId: "0195a6c0-0000-7000-8000-0000000000a1", name: "Jonas Brandt" },
  ilse: { type: "user", userId: "0195a6c0-0000-7000-8000-0000000000a2", name: "Ilse Okafor" },
  deniz: { type: "user", userId: "0195a6c0-0000-7000-8000-0000000000a3", name: "Deniz Aydın" },
  beds: { type: "group", groupId: "0195a6c0-0000-7000-8000-0000000000b1", name: "Beetgruppe" },
  watering: { type: "service_account", serviceAccountId: "0195a6c0-0000-7000-8000-0000000000c1", name: "Beetwächter" },
} as const satisfies Record<string, Principal & { name: string }>;
type Known = keyof typeof DIRECTORY;
/** The one ID that a person, a group or an account has. */
const accountId = (who: Principal) =>
  who.type === "user" ? who.userId : who.type === "group" ? who.groupId : who.type === "service_account" ? who.serviceAccountId : who.type;
let made = 0;
/** IDs that look like real ones and are the same in every run. */
export const idOf = (number: number) => `0195a6c0-0000-7000-8000-${number.toString(16).padStart(12, "0")}`;
const nextId = () => idOf(++made + 0x100000);

type StorageRefusal = "STORAGE_NOT_FOUND" | "ONLY_MANAGERS" | "NOT_DELETED" | "STORAGE_DELETED" | "ACCESS_EXISTS" | "ENTRY_GONE";
const extensions = { document: "docx", spreadsheet: "xlsx", presentation: "pptx", note: "md" } as const;
/** The answer that the API makes of a refusal. */
export const refused = (result: Result<never>): Reply => {
  if (result.ok) throw new Error("This is no refusal");
  const { status, code, message, params } = result.error;
  return { status, body: { ...params, code, message } };
};
/** What Cloud answers in front of Files, or when Files breaks off: in English, whatever the language of the request. */
export const PLATFORM = {
  signedOut: { status: 401, body: { message: "Authentication required" } },
  tooMany: { status: 429, body: { message: "Rate limit exceeded" } },
  broken: { status: 500, body: { code: "INTERNAL", message: "Internal server error" } },
} as const satisfies Record<string, Reply>;

export class FakeFiles {
  storages: Storage[] = [];
  entries = new Map<string, FakeEntry>();
  me = "Mara Weiss";
  /** The language of the requests, which the refusals answer in. */
  locale = "de";
  access = new Map<string, AccessEntry[]>();
  /** What was created with which key, as the real server remembers it. */
  private keys = new Map<string, { id: string; wish: string }>();
  /** Every request that wants to change something, as it arrived. */
  writes: { method: string; path: string; body?: unknown }[] = [];
  /** Every read of a folder. */
  reads: string[] = [];
  /** Runs before an answer: a test waits in it, or returns `"offline"` so that nothing answers. */
  before: (request: { method: string; path: string }) => Promise<"offline" | void> | "offline" | void = () => {};
  /** Runs when the deed is done: a test loses the answer in it, or puts another one in its place. */
  after: (request: { method: string; path: string }) => Promise<Reply | "offline" | void> | Reply | "offline" | void = () => {};
  /** Every request, as "GET /storages". */
  asked: string[] = [];
  send: (event: FilesLiveEvent) => void = () => {};
  revoke: (storage: string) => void = () => {};

  /** The storages in the navigation. A deleted one is known to those who manage it and to nobody else. */
  listed(): Storage[] {
    return this.storages.filter(({ deletedAt }) => !deletedAt);
  }
  storage(
    id: string,
    name: string | null,
    permission: Storage["permission"] = "admin",
    createdAt = "2027-01-04T08:00:00.000Z",
    icon: Storage["icon"] = "folders",
  ): string {
    this.storages.push({ id, name, icon, personal: name === null, permission, createdAt, deletedAt: null, removedAt: null });
    this.access.set(id, [this.entryOf({ type: "user", userId: ME }, permission)]);
    return id;
  }
  private entryOf(principal: Principal, permission: Storage["permission"]): AccessEntry {
    const name = Object.values(DIRECTORY).find((known) => accountId(known) === accountId(principal))?.name;
    return {
      id: nextId(),
      principal,
      permission,
      createdAt: NOW,
      displayName: name ?? this.me,
      ...(principal.type === "service_account" ? { serviceAccountKind: "standalone" as const } : {}),
    };
  }
  share(storage: string, who: Known, permission: Storage["permission"]) {
    const { name: _name, ...principal } = DIRECTORY[who];
    this.access.get(storage)?.push(this.entryOf(principal, permission));
  }
  /** Somebody else changes what the person at the screen may do. */
  become(storage: string, permission: Storage["permission"]) {
    for (const each of this.storages) if (each.id === storage) each.permission = permission;
    this.send({ type: "storage.changed", storageId: storage });
  }
  /** Another manager changes the storage itself. */
  elsewhere(storage: string, change: Partial<Pick<Storage, "name" | "icon" | "deletedAt" | "removedAt">>) {
    for (const each of this.storages) if (each.id === storage) Object.assign(each, change);
    this.send({ type: "storage.changed", storageId: storage });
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
    return this.listed().find((storage) => storage.id === found);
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
      storage: {
        id: storage.id,
        name: storage.name,
        icon: storage.icon,
        personal: storage.personal,
        permission: storage.permission,
        access: storage.permission === "admin" && !storage.personal && !query.cursor ? (this.access.get(storage.id) ?? []) : null,
      },
      path,
      fileId: folder === id ? null : id,
      count: all.length,
      items: all.slice(from, end),
      nextCursor: end < all.length ? String(end) : null,
    };
  }
  private refuse(code: "NOT_FOUND" | "FORBIDDEN" | "NAME_TAKEN" | StorageRefusal): Reply {
    return refused(refuse(this.locale, code));
  }
  private gone(): Reply {
    return this.refuse("NOT_FOUND");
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
    if (!storage) return this.gone();
    if (storage.permission === "read") return this.refuse("FORBIDDEN");
    if (this.taken(parent, name)) return this.refuse("NAME_TAKEN");
    const id = this.add(parent, name, size, { changedAt: NOW, changedBy: this.me });
    return { status: 201, body: this.present(this.entries.get(id)!) };
  }
  taken(parent: string, name: string) {
    return [...this.entries.values()].some((entry) => entry.parent === parent && entry.name === name);
  }

  async answer(method: string, url: URL, body: Buffer | null): Promise<Reply | "offline"> {
    const path = url.pathname.slice("/api/files".length);
    this.asked.push(`${method} ${path}`);
    const reply = await this.reply(method, path, url, body);
    return reply === "offline" ? reply : ((await this.after({ method, path })) ?? reply);
  }
  private async reply(method: string, path: string, url: URL, body: Buffer | null): Promise<Reply | "offline"> {
    if (method !== "GET")
      this.writes.push({ method, path, ...(body && !path.endsWith("/files") ? { body: JSON.parse(body.toString()) } : {}) });
    if ((await this.before({ method, path })) === "offline") return "offline";
    const input = method === "GET" || path.endsWith("/files") || !body ? {} : JSON.parse(body.toString());
    if (path === "/storages" && method === "GET") return { status: 200, body: { items: this.listed(), nextCursor: null } };
    if (path === "/storages") return this.createStorage(input);
    const [, storage, about, accessId] = path.match(/^\/storages\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?$/) ?? [];
    if (storage) return this.manage(method, storage, about, accessId, input);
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
      return view ? { status: 200, body: view } : this.gone();
    }
    if (!this.storageOf(id) || (id !== this.storageOf(id)?.id && !this.entries.has(id))) return this.gone();
    if (method === "GET" && deed === "free-name") {
      const [stem = "", end = ""] = /^(.+?)(\.[^.]+)?$/.exec(query.name ?? "")?.slice(1) ?? [];
      let name = query.name ?? "";
      for (let number = 2; this.taken(id, name); number++) name = `${stem} ${number}${end}`;
      return { status: 200, body: { name } };
    }
    const json = input;
    if (method === "POST" && deed === "folders") return this.create(id, json.name, null);
    if (method === "POST" && deed === "files") return this.create(id, query.name ?? "", body?.byteLength ?? 0);
    if (method === "POST" && deed === "blank-files") {
      const extension = extensions[json.type as keyof typeof extensions];
      return this.create(id, json.name.endsWith(`.${extension}`) ? json.name : `${json.name}.${extension}`, 4096);
    }
    const entry = this.entries.get(id);
    if (!entry) return this.gone();
    if (method === "GET") return { status: 200, body: this.present(entry) };
    if (method === "PATCH") {
      if (this.storageOf(id)?.permission === "read") return this.refuse("FORBIDDEN");
      if (json.name !== entry.name && this.taken(entry.parent, json.name)) return this.refuse("NAME_TAKEN");
      Object.assign(entry, { name: json.name, changedAt: NOW, changedBy: this.me });
      return { status: 200, body: this.present(entry) };
    }
    return { status: 405, body: { message: "Method not allowed" } };
  }
  private createStorage(input: {
    name: string;
    icon: Storage["icon"];
    key: string;
    access: { principal: Principal; permission: Storage["permission"] }[];
  }): Reply {
    const wish = JSON.stringify(input);
    const first = this.keys.get(input.key);
    const id = first?.id ?? nextId();
    if (!first) {
      this.keys.set(input.key, { id, wish });
      this.storage(id, input.name, "admin", NOW, input.icon);
      for (const { principal, permission } of input.access) this.access.get(id)?.push(this.entryOf(principal, permission));
    }
    const storage = this.storages.find((each) => each.id === id);
    if (first && first.wish !== wish) {
      const { status, body } = refused(refuse(this.locale, "CREATED_BEFORE", { name: storage?.name ?? "" }));
      return { status, body: { storage: id, ...(body as object) } };
    }
    return { status: 201, body: storage };
  }
  private manage(
    method: string,
    id: string,
    about: string | undefined,
    accessId: string | undefined,
    input: ChangeStorage & { principal?: Principal; permission?: Storage["permission"] },
  ): Reply {
    const storage = this.storages.find((each) => each.id === id);
    if (!storage || (storage.deletedAt && storage.permission !== "admin")) return this.refuse("STORAGE_NOT_FOUND");
    const done = { status: 200, body: { message: "Done" } };
    if (method === "GET" && !about) return { status: 200, body: storage };
    if (storage.permission !== "admin") return this.refuse("ONLY_MANAGERS");
    if (about === "restore" && !storage.deletedAt) return this.refuse("NOT_DELETED");
    if (storage.deletedAt && about !== "restore" && !(about === "access" && method === "GET")) return this.refuse("STORAGE_DELETED");
    if (about === "deletion-preview")
      return {
        status: 200,
        body: { files: [...this.entries.values()].filter((entry) => entry.storage === id && entry.size !== null).length },
      };
    if (about === "restore") {
      Object.assign(storage, { deletedAt: null, removedAt: null });
      return done;
    }
    const entries = this.access.get(id) ?? [];
    if (about === "access" && method === "GET") return { status: 200, body: entries };
    if (about === "access" && input.principal && input.permission) {
      const wanted = accountId(input.principal);
      if (entries.some((entry) => accountId(entry.principal) === wanted)) return this.refuse("ACCESS_EXISTS");
      const entry = this.entryOf(input.principal, input.permission);
      this.access.set(id, [...entries, entry]);
      return { status: 201, body: entry };
    }
    if (about === "access" && !entries.some((entry) => entry.id === accessId)) return this.refuse("ENTRY_GONE");
    if (about === "access" && method === "DELETE")
      this.access.set(
        id,
        entries.filter((entry) => entry.id !== accessId),
      );
    else if (about === "access")
      this.access.set(
        id,
        entries.map((entry) => (entry.id === accessId ? { ...entry, permission: input.permission ?? entry.permission } : entry)),
      );
    else if (method === "DELETE") Object.assign(storage, { deletedAt: NOW, removedAt: "2027-04-17T10:00:00.000Z" });
    else {
      const before = { name: storage.name, icon: storage.icon };
      const { replaces = {}, ...change } = input;
      if (change.name && (replaces.name ?? before.name) === before.name) storage.name = change.name;
      if (change.icon && (replaces.icon ?? before.icon) === before.icon) storage.icon = change.icon;
      return { status: 200, body: { message: "Done", before } };
    }
    return done;
  }
  /** What the search of the directory answers, for the fields that pick people and groups. */
  find(search: string, excluded: string) {
    const items = Object.values(DIRECTORY)
      .filter((known) => known.name.toLowerCase().includes(search.toLowerCase()) && !excluded.includes(accountId(known)))
      .map((known) =>
        known.type === "user"
          ? {
              kind: "user",
              user: { id: known.userId, uid: known.name.toLowerCase(), displayName: known.name, avatarHash: null, mail: null },
            }
          : known.type === "group"
            ? { kind: "group", group: { id: known.groupId, name: known.name, description: "" } }
            : { kind: "service_account", serviceAccount: { id: known.serviceAccountId, name: known.name, kind: "standalone" } },
      );
    return { items };
  }
  /** What somebody else did to a folder arrives as a live update. */
  tell(folder: string) {
    this.send({ type: "entries.changed", storageId: this.storageOf(folder)?.id ?? folder, folders: [folder], entries: [] });
  }
}
