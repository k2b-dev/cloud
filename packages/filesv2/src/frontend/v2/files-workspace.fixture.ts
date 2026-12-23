import type { ActivityEntry, ActivityPage, ActivitySide } from "../../activity-contracts";
import type { FileEntry, FileVersion } from "../../contracts";
import { bases, fixtureNow, quick } from "../start/files-start.fixture";
import type { WorkspaceSnapshot } from "../workspace-state";
import { frontAccess, shareItems } from "./files-pages.fixture";

// A folder, its details and Activity with invented, dense data (files-leicht v3 and werkstatt-dezember v6).

const werkstatt = bases.find((base) => base.id === "werkstatt")!;
const kitchen = "Projekte/Küche Lindqvist";
/** Folder names longer than any window, for the path in the head. */
const longPath = [
  `Projekte ${"mit einem sehr langen Namen ".repeat(12).trim()}`,
  "Ablage",
  `Unterlagen ${"der Baustelle ".repeat(20).trim()}`,
  "2026",
].join("/");
const people = { felix: "Felix Thal", jonas: "Jonas Kern", mira: "Mira Sommer", sami: "Sami Yilmaz" };
const item = (
  folder: string,
  name: string,
  modified: string,
  author: string,
  size = 0,
  links = 0,
  actions = { write: true, move: true, share: true },
): FileEntry => ({
  name,
  path: folder ? `${folder}/${name}` : name,
  directory: size === 0,
  size,
  modified,
  revision: `r-${name}`,
  actions,
  facts: { author: { userId: author, name: author }, links },
});

/** Every folder the pages open, by its path in "Werkstatt". */
export const folders: Record<string, FileEntry[]> = {
  "": [
    item("", "Lager", "2026-11-12T09:00:00Z", people.jonas),
    item("", "Projekte", "2026-12-02T08:42:00Z", people.felix),
    item("", "Vorlagen", "2026-12-01T13:36:00Z", people.mira),
  ],
  Projekte: [
    item("Projekte", "Bad Oswald", "2026-12-01T15:40:00Z", people.sami),
    item("Projekte", "Küche Lindqvist", "2026-12-02T08:42:00Z", people.felix),
    item("Projekte", "Treppe Winter", "2026-11-20T10:00:00Z", people.mira),
  ],
  [kitchen]: [
    item(kitchen, "Angebote", "2026-11-21T10:00:00Z", people.mira),
    item(kitchen, "Aufmaß", "2026-12-02T07:10:00Z", people.felix),
    item(kitchen, "Fotos Baustelle", "2026-12-01T14:22:00Z", people.jonas, 0, 1),
    item(kitchen, "Angebot 2026-118.pdf", "2026-12-02T07:31:00Z", people.mira, 319_488, 1),
    item(kitchen, "Ansicht Front Eiche.jpg", "2026-12-02T08:42:00Z", people.felix, 4_404_019, 1),
    item(kitchen, "Aufmaß Küche Lindqvist.dxf", "2026-12-01T16:05:00Z", people.felix, 1_887_436),
    item(kitchen, "Bestand Küche vorher.jpg", "2026-12-01T14:20:00Z", people.jonas, 5_872_025),
    item(kitchen, "Fenster Nordseite.jpg", "2026-11-19T10:00:00Z", people.jonas, 2_831_155),
    item(kitchen, "Materialliste.xlsx", "2026-12-01T10:48:00Z", people.sami, 49_152),
    item(kitchen, "Muster Arbeitsplatte Granit.jpg", "2026-11-22T10:00:00Z", people.felix, 3_250_585),
    item(kitchen, "Notizen Kundentermin.md", "2026-11-18T10:00:00Z", people.mira, 3_072),
    item(kitchen, "Rundgang Aufmaß.mp4", "2026-11-17T10:00:00Z", people.jonas, 171_966_464),
    item(kitchen, "Skizze Hochschrank.png", "2026-11-18T09:00:00Z", people.mira, 655_360),
  ],
  "Projekte/Bad Oswald": [item("Projekte/Bad Oswald", "Fliesenplan.pdf", "2026-12-01T15:40:00Z", people.sami, 912_384)],
  "Projekte/Treppe Winter": [],
  [longPath]: [item(longPath, "Angebot 2026-118.pdf", "2026-12-02T07:31:00Z", people.mira, 319_488)],
  Vorlagen: [item("Vorlagen", "Angebot Vorlage.docx", "2026-12-01T13:36:00Z", people.mira, 38_912)],
};
/** The two earlier versions of the opened file; the third is the file as it is. */
export const versions: FileVersion[] = [
  { id: "v2", created: "2026-12-01T09:12:00Z", size: 4_298_752, pinned: false, comment: "Front heller", author: people.felix },
  { id: "v1", created: "2026-11-28T15:03:00Z", size: 4_190_208, pinned: false, comment: null, author: people.jonas },
];

const side = (path: string, directory = false): Extract<ActivitySide, { visibility: "full" }> => ({
  visibility: "full",
  source: "current",
  name: path.split("/").at(-1)!,
  path: `werkstatt/${path}`,
  root: "groups",
  baseId: "werkstatt",
  publicBaseId: werkstatt.id,
  relativePath: path,
  itemId: `i-${path}`,
  directory,
  size: directory ? null : 48_000,
  revision: null,
});
const hidden: ActivitySide = { visibility: "hidden" };
const event = (
  id: string,
  action: ActivityEntry["action"],
  time: string,
  patch: Partial<Pick<ActivityEntry, "before" | "after" | "batchId" | "via">> & { by?: string },
): ActivityEntry => ({
  id: `00000000-0000-4000-8000-0000000000${id}`,
  action,
  state: "done",
  time,
  startedAt: time,
  finishedAt: time,
  actor: { kind: "user", userId: "11111111-1111-4111-8111-111111111111", name: patch.by ?? people.mira },
  via: patch.via ?? "web",
  before: patch.before ?? hidden,
  after: patch.after ?? hidden,
  batchId: patch.batchId ?? null,
});
const mine: ActivityEntry[] = [
  event("01", "file.upload", "2026-12-02T14:54:00Z", { after: side(`${kitchen}/Skizze Hochschrank.png`) }),
  event("02", "item.rename", "2026-12-02T14:39:00Z", {
    before: side(`${kitchen}/Entwurf.pdf`),
    after: side(`${kitchen}/Angebot 2026-118.pdf`),
  }),
  event("03", "file.create", "2026-12-02T14:23:00Z", { after: side(`${kitchen}/Notizen Kundentermin.md`) }),
  event("04", "share.create", "2026-12-02T12:23:00Z", { after: side(`${kitchen}/Angebot 2026-118.pdf`) }),
  event("05", "folder.create", "2026-12-01T16:12:00Z", { after: side(`${kitchen}/Aufmaß`, true) }),
  event("06", "file.edit", "2026-12-01T15:04:00Z", { after: side(`${kitchen}/Materialliste.xlsx`), via: "cli" }),
  event("07", "folder.create", "2026-11-27T09:39:00Z", { after: side("Vorlagen", true) }),
];
const everyone: ActivityEntry[] = [
  event("11", "file.upload", "2026-12-02T14:58:00Z", { after: side(`${kitchen}/Bestand Küche vorher.jpg`), by: people.jonas }),
  ...mine,
];
/** Whole storages as an administrator sees them opened: the reader knows them by technical names alone. */
const storage = (kind: "users" | "groups", name: string, own?: string): ActivitySide => ({
  ...side(""),
  source: own === undefined ? "snapshot" : "current",
  name,
  path: `${kind}/${name}`,
  publicBaseId: own ?? null,
  relativePath: own === undefined ? null : "",
  storage: { kind, name },
  itemId: null,
  directory: true,
  size: null,
});
const administration: ActivityEntry[] = [
  event("31", "admin.read", "2026-12-02T14:57:00Z", { before: storage("users", "xk7qp"), by: people.felix }),
  event("35", "admin.read", "2026-12-02T14:52:00Z", { before: storage("users", "xk7qp"), by: people.felix }),
  event("36", "admin.read", "2026-12-02T14:45:00Z", { before: storage("users", "xk7qp"), by: people.felix }),
  event("32", "admin.read", "2026-12-02T14:40:00Z", { before: storage("users", "mso4z", "home"), by: people.jonas }),
  event("33", "admin.read", "2026-12-02T13:12:00Z", { before: storage("groups", "einkauf"), by: people.felix }),
  event("34", "place.provision", "2026-12-02T12:30:00Z", { after: storage("users", "xk7qp"), by: people.sami }),
  ...mine.slice(4),
];
const frontPath = `${kitchen}/Ansicht Front Eiche.jpg`;
const front = side(frontPath);
/** What happened to the one file whose details the tests open. */
const ofFront: ActivityEntry[] = [
  event("21", "file.upload", "2026-12-02T08:42:00Z", { after: { ...front, revision: "r-Ansicht Front Eiche.jpg" }, by: people.felix }),
  event("22", "share.create", "2026-12-01T09:20:00Z", { after: front }),
  event("23", "file.upload", "2026-12-01T09:12:00Z", { after: { ...front, revision: "v2" }, by: people.felix }),
  event("24", "file.create", "2026-11-28T15:03:00Z", { after: { ...front, revision: "v1" }, by: people.jonas }),
];
const page = (items: ActivityEntry[]): ActivityPage => ({
  items,
  next: null,
  visibleCount: items.length,
  batches: [],
  exhausted: true,
  scanLimitReached: false,
  searchLimitReached: false,
});

/** The server's data for one address of the workspace. */
export type WorkspacePage = {
  initial: WorkspaceSnapshot;
  timeZone: string;
  retentionDays: number;
  shareCount: number;
  quick: typeof quick;
};
const workspace = (address: string, patch: Partial<WorkspaceSnapshot>): WorkspacePage => ({
  initial: {
    source: `/app/filesv2?${address}`,
    bases: { items: bases, issues: [], editor: null },
    selectedId: werkstatt.id,
    directory: null,
    errorCode: null,
    now: fixtureNow,
    ...patch,
  },
  timeZone: "Europe/Berlin",
  retentionDays: 365,
  shareCount: 12,
  quick,
});
/** The details of an entry. The note can take tags and has none yet, so its details offer the first one. */
const detailOf = (base: (typeof bases)[number], entry: FileEntry) => ({
  base,
  entry: entry.name === "Notizen Kundentermin.md" ? { ...entry, resourceId: "note" } : entry,
  favorite: false,
  ...(entry.name === "Notizen Kundentermin.md" ? { tags: [] } : {}),
});
const folder = (path: string, file?: string) => {
  const entry = file ? folders[path]!.find((candidate) => candidate.name === file)! : undefined;
  const query = new URLSearchParams({ base: werkstatt.id, path, ...(entry ? { file: entry.path } : {}) });
  return workspace(query.toString(), {
    directory: { base: werkstatt, path, items: folders[path]!, next: null, loadedPages: 1 },
    detail: entry ? detailOf(werkstatt, entry) : null,
  });
};

export const workspaceStates: Record<string, () => WorkspacePage> = {
  ordner: () => folder(kitchen),
  "ordner-detail": () => folder(kitchen, "Ansicht Front Eiche.jpg"),
  "ordner-notiz": () => folder(kitchen, "Notizen Kundentermin.md"),
  "ordner-ablage": () => folder(""),
  "ordner-leer": () => folder("Projekte/Treppe Winter"),
  "ordner-lang": () => folder(longPath),
  aktivitaet: () =>
    workspace("view=activity&who=me", { selectedId: null, marks: [], activity: { filters: { actor: "me" }, page: page(mine) } }),
  "aktivitaet-alle": () => workspace("view=activity", { selectedId: null, activity: { filters: {}, page: page(everyone) } }),
  "aktivitaet-verwaltung": () => workspace("view=activity", { selectedId: null, activity: { filters: {}, page: page(administration) } }),
  "aktivitaet-ablage": () =>
    workspace(`view=activity&base=${werkstatt.id}`, {
      activity: { filters: { baseId: werkstatt.id }, page: page(everyone) },
    }),
};

/** Answers the calls a mounted page makes while the person moves through Files. */
export const workspaceApi = (url: URL): unknown | undefined => {
  const path = url.pathname.replace("/api/filesv2", "");
  if (path === "/bases") return { items: bases, issues: [], editor: null };
  if (path === "/shares")
    return { items: shareItems.filter((share) => share.items.includes(url.searchParams.get("path") ?? "")), next: null };
  if (/^\/shares\/[^/]+\/access$/.test(path)) return frontAccess;
  if (path === "/activity" && url.searchParams.get("path") === frontPath) return page(ofFront);
  if (path === "/activity") return page(url.searchParams.get("actor") === "me" ? mine : everyone);
  if (path === "/recent" || path === "/favorites") return [];
  const base = path.match(/^\/bases\/([^/]+)\/(entries|entry|versions)$/);
  if (!base) return undefined;
  const found = bases.find((candidate) => candidate.id === decodeURIComponent(base[1]!));
  if (!found) return undefined;
  const target = url.searchParams.get("path") ?? "";
  if (base[2] === "versions") return versions;
  if (base[2] === "entry") {
    const entry = (folders[target.split("/").slice(0, -1).join("/")] ?? []).find((candidate) => candidate.path === target);
    return entry ? detailOf(found, entry) : undefined;
  }
  const items = found.id === werkstatt.id ? folders[target] : [];
  return items ? { base: found, path: target, items, next: null } : undefined;
};
