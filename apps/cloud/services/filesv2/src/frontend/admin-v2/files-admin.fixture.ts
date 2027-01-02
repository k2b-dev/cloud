import type { ActivityBase, ActivityEntry, ActivitySide, HistoryAction } from "../../activity-contracts";
import type {
  AdminBrowseResult,
  AdminResult,
  ArchiveEntry,
  InventoryEntry,
  InventoryState,
  PublicConfiguration,
  ShareView,
} from "../../contracts";
import { type AdminLocation, AdminLocationSchema } from "../admin-location";
import type { FilesAdminData } from "./FilesAdmin.island";

// Invented, neutral data after cloud-dev/files-admin-v2 v2; today is Monday 30.11.2026, 10:40 in Europe/Berlin.
export const fixtureNow = "2026-11-30T09:40:00.000Z";

export const configuration: PublicConfiguration = {
  activityRetentionDays: 365,
  url: "http://filegate:4000",
  cloud: {
    enabled: true,
    root: "cloud",
    prefix: "",
    homes: "homes",
    groups: "groups",
    archive: "archive",
    autoCreate: true,
    autoArchive: true,
  },
  freeipa: { enabled: true, root: "ipa-home", prefix: "", homes: "home", groups: "groups", archive: "archive", autoCreate: true },
  collabora: { url: "https://office.example.org", internalUrl: "", wopiOrigin: "", documentFormat: "odf" },
  tokenConfigured: true,
  unreadable: false,
  versions: { last: 10, days: 30, weeks: 0, months: 12 },
};

const actions = (state: InventoryState) => ({
  create: state === "missing",
  adopt: state === "unassigned",
  archive: state === "existing" || state === "conflict" || state === "orphaned",
  browse: state !== "missing",
  delete: state !== "missing",
  retire: state === "existing" || state === "conflict",
});
const entry = (displayName: string | null, name: string, status: InventoryState, kind: "users" | "groups" = "users"): InventoryEntry => ({
  identityId: displayName ? crypto.randomUUID() : null,
  name,
  displayName,
  path: `${kind === "users" ? "homes" : "groups"}/${name}`,
  kind,
  area: "cloud",
  status,
  reason: status === "conflict" ? "binding_conflict" : status === "missing" ? "missing" : status === "orphaned" ? "identity_missing" : null,
  backend: "filegate",
  baseId: null,
  operationId: name === "tom.richter" ? crypto.randomUUID() : null,
  uid: null,
  gid: null,
  actions: actions(status),
});

export const people: InventoryEntry[] = [
  entry("Ada Renz", "ada.renz", "existing"),
  entry("Ben Schulz", "ben.schulz", "existing"),
  entry("Clara Vogt", "clara.vogt", "missing"),
  entry(null, "d.ost", "orphaned"),
  entry("Felix Thal", "felix.thal", "existing"),
  entry("Ina Berg", "ina.berg", "conflict"),
  entry("Jonas Kern", "jonas.kern", "existing"),
  entry("Lea Muster", "lea.muster", "existing"),
  entry("Mira Sommer", "mira.sommer", "existing"),
  entry("Nora Petrov", "nora.petrov", "unassigned"),
  entry("Paul Hahn", "paul.hahn", "retired"),
  entry("Sara Yilmaz", "sara.yilmaz", "existing"),
  entry("Tom Richter", "tom.richter", "unknown"),
  entry("Uwe Brandt", "uwe.brandt", "existing"),
  entry("Vera Lang", "vera.lang", "existing"),
];
export const groups: InventoryEntry[] = [
  entry("Werkstatt", "werkstatt", "existing", "groups"),
  entry("Buchhaltung", "buchhaltung", "existing", "groups"),
  entry("Einkauf", "einkauf", "existing", "groups"),
  entry("Vertrieb Süd", "vertrieb-sued", "missing", "groups"),
  entry("Messe 2027", "messe-2027", "existing", "groups"),
  entry(null, "projekt-alt", "legacy", "groups"),
  entry("Personal", "personal", "existing", "groups"),
  entry("IT-Betrieb", "it-betrieb", "existing", "groups"),
];

export const result = (items: InventoryEntry[]): AdminResult => ({
  configuration,
  availability: { localLinuxEnabled: true, freeipaEnabled: true },
  root: {
    name: "cloud",
    managed: true,
    stableIds: true,
    executionEnabled: false,
    indexEnabled: true,
    versioningEnabled: true,
    files: 1_284_330,
    directories: 96_412,
    bytes: 2_140_000_000_000,
    versions: 18_204,
    versionBytes: 412_000_000_000,
    activeUploads: 3,
    available: 1_860_000_000_000,
    capacity: 4_000_000_000_000,
    observation: {
      complete: true,
      freshness: "observed",
      source: "index",
      started: "2026-11-30T03:05:00.000Z",
      completed: "2026-11-30T03:10:00.000Z",
    },
  },
  items,
  next: null,
  issue: null,
  provisioning: {
    area: "cloud",
    items: [
      {
        userId: crypto.randomUUID(),
        username: "Clara Vogt",
        area: "cloud",
        state: "failed",
        operationId: null,
        eventId: null,
        errorCode: "unavailable",
        updatedAt: "2026-11-30T02:00:00.000Z",
      },
      {
        userId: crypto.randomUUID(),
        username: "Rolf Ebert",
        area: "cloud",
        state: "inactive",
        operationId: null,
        eventId: null,
        errorCode: null,
        updatedAt: "2026-11-27T02:00:00.000Z",
      },
    ],
    nextCursor: null,
    counts: { done: 212, failed: 1, inactive: 1 },
    reconcile: { lastRunAt: "2026-11-30T02:00:00.000Z", lastResult: { processed: 212, done: 211, pending: 0, failed: 1 }, running: false },
  },
});

const archive = (name: string, kind: "users" | "groups", at: string, pending = false): ArchiveEntry => ({
  id: crypto.randomUUID(),
  area: "cloud",
  kind,
  name,
  originalPath: `${kind === "users" ? "homes" : "groups"}/${name}`,
  path: `archive/${name}`,
  state: pending ? "pending" : "archived",
  createdAt: at,
  operationId: pending ? crypto.randomUUID() : null,
  canRetry: pending,
  canRestore: !pending,
  canDelete: !pending,
});
export const archives: ArchiveEntry[] = [
  archive("rolf.ebert", "users", "2026-11-30T02:00:00.000Z", true),
  archive("karin.wolf", "users", "2026-11-18T02:00:00.000Z"),
  archive("messe-2025", "groups", "2026-11-02T13:21:00.000Z"),
  archive("leon.kraus", "users", "2026-10-14T01:00:00.000Z"),
  archive("praktikum-sommer", "groups", "2026-09-30T07:05:00.000Z"),
  archive("erik.maas", "users", "2026-08-01T01:00:00.000Z"),
];

export const browse: AdminBrowseResult = {
  area: "cloud",
  kind: "users",
  name: "mira.sommer",
  archiveId: null,
  basePath: "homes/mira.sommer",
  path: "Projekte",
  next: null,
  versioningEnabled: true,
  versionRule: { last: 10, days: 30, weeks: 0, months: 12 },
  items: [
    { name: "Archiv 2025", path: "Projekte/Archiv 2025", directory: true, size: 0, modified: "2026-01-12T08:14:00.000Z" },
    { name: "Küche Lindqvist", path: "Projekte/Küche Lindqvist", directory: true, size: 0, modified: "2026-11-30T09:40:00.000Z" },
    { name: "Vorlagen", path: "Projekte/Vorlagen", directory: true, size: 0, modified: "2026-11-03T15:02:00.000Z" },
    {
      name: "Angebot 2026-118.pdf",
      path: "Projekte/Angebot 2026-118.pdf",
      directory: false,
      size: 248_000,
      modified: "2026-11-30T09:31:00.000Z",
    },
    {
      name: "Materialliste.xlsx",
      path: "Projekte/Materialliste.xlsx",
      directory: false,
      size: 41_000,
      modified: "2026-11-30T07:50:00.000Z",
    },
    {
      name: "Ansicht Front Eiche.jpg",
      path: "Projekte/Ansicht Front Eiche.jpg",
      directory: false,
      size: 3_200_000,
      modified: "2026-11-30T08:42:00.000Z",
    },
    {
      name: "Aufmaß Küche Lindqvist.dxf",
      path: "Projekte/Aufmaß Küche Lindqvist.dxf",
      directory: false,
      size: 1_100_000,
      modified: "2026-11-29T09:40:00.000Z",
    },
    {
      name: "Notizen Kundentermin.md",
      path: "Projekte/Notizen Kundentermin.md",
      directory: false,
      size: 6_000,
      modified: "2026-11-29T11:09:00.000Z",
    },
    { name: "Lieferplan.pdf", path: "Projekte/Lieferplan.pdf", directory: false, size: 512_000, modified: "2026-11-28T19:00:00.000Z" },
  ],
};

const at = (query: Record<string, string>): AdminLocation => AdminLocationSchema.parse(query);
const longFolder = "Projekte/Kundenprojekte_2026_Nord/Kueche_Lindqvist_Umbau_Erdgeschoss_mit_Kochinsel_und_Speisekammer";
const longFile = "Angebot_2026-118_Kueche_Lindqvist_Eiche_Front_final_v3_unterschrieben_und_gegengezeichnet.pdf";

/** The states of the storages, by the names of the mockup's screens. */
export const storageStates: Record<string, () => FilesAdminData> = {
  ablagen: () => ({ view: "storages", location: at({}), result: result(people), archives: null, browse: null }),
  "ablagen-detail": () => ({ view: "storages", location: at({ open: "ina.berg" }), result: result(people), archives: null, browse: null }),
  anlage: () => ({ view: "storages", location: at({ pane: "homes" }), result: result(people), archives: null, browse: null }),
  gruppen: () => ({ view: "storages", location: at({ kind: "groups" }), result: result(groups), archives: null, browse: null }),
  archiv: () => ({
    view: "storages",
    location: at({ view: "archive" }),
    result: result([]),
    archives: { items: archives, next: null },
    browse: null,
  }),
  "archiv-leer": () => ({
    view: "storages",
    location: at({ view: "archive" }),
    result: result([]),
    archives: { items: [], next: null },
    browse: null,
  }),
  "archiv-kein-treffer": () => ({
    view: "storages",
    location: at({ view: "archive", q: "Lagerhalle" }),
    result: result([]),
    archives: { items: [], next: null },
    browse: null,
  }),
  "ablagen-inhalt": () => ({
    view: "storages",
    location: at({ name: "mira.sommer", path: "Projekte" }),
    result: result([]),
    archives: null,
    browse,
  }),
  // break-ui: a file deep in unbroken folder names, whose versions dialog shows a path wider than the phone
  "ablagen-inhalt-lang": () => ({
    view: "storages",
    location: at({ name: "mira.sommer", path: longFolder }),
    result: result([]),
    archives: null,
    browse: {
      ...browse,
      path: longFolder,
      items: [{ name: longFile, path: `${longFolder}/${longFile}`, directory: false, size: 248_000, modified: "2026-11-30T09:31:00.000Z" }],
    },
  }),
  fehler: () => ({
    view: "storages",
    location: at({}),
    result: { ...result([]), root: null, issue: "unavailable" },
    archives: null,
    browse: null,
  }),
  // break-ui: long and unbreakable names, unknown counts, a search without a match
  worst: () => ({
    view: "storages",
    location: at({ q: "x" }),
    result: {
      ...result([
        entry(
          "Maximiliane Alexandra von Hohenzollern-Sigmaringen-Wittelsbach",
          "maximiliane.alexandra.vonhohenzollernsigmaringenwittelsbach",
          "conflict",
        ),
        entry("李小龍", "li.xiaolong", "existing"),
        entry("X", "x", "missing"),
      ]),
    },
    archives: null,
    browse: null,
  }),
  leer: () => ({ view: "storages", location: at({ q: "Lagerhalle" }), result: result([]), archives: null, browse: null }),
  "ablagen-gefiltert": () => ({
    view: "storages",
    location: at({ status: "orphaned" }),
    result: result([]),
    archives: null,
    browse: null,
  }),
  "ordner-leer": () => ({
    view: "storages",
    location: at({ name: "mira.sommer", path: "Projekte" }),
    result: result([]),
    archives: null,
    browse: { ...browse, items: [] },
  }),
  "bereich-aus": () => ({
    view: "storages",
    location: at({}),
    result: { ...result([]), root: null, issue: "area_disabled" },
    archives: null,
    browse: null,
  }),
};

const share = (
  title: string,
  kind: "download" | "inbox",
  passwordProtected: boolean,
  base: string,
  createdBy: string,
  accessCount: number,
  lastAccessedAt: string | null,
  expiresAt: string | null,
  state: ShareView["state"] = "active",
): ShareView => ({
  passwordProtected,
  id: crypto.randomUUID(),
  kind,
  url: null,
  title,
  note: kind === "inbox" ? "Bitte alle Belege bis Mitte Dezember hochladen." : null,
  publicNote: null,
  base: { id: crypto.randomUUID(), name: base },
  scope: kind === "inbox" ? "Eingang/Steuerberatung 2026" : "Projekte/Küche Lindqvist/Fotos",
  items: [],
  createdBy,
  createdAt: "2026-11-06T09:00:00.000Z",
  expiresAt,
  state,
  accessCount,
  lastAccessedAt,
  maxFileSize: 100_000_000,
  maxTotalSize: 1_000_000_000,
  showUploadNames: false,
});
export const shares: ShareView[] = [
  share("Fotos Küche Lindqvist", "download", true, "Werkstatt", "Mira Sommer", 14, "2026-11-30T09:02:00.000Z", "2026-12-06T22:59:00.000Z"),
  share("Unterlagen Steuerberatung", "inbox", true, "Buchhaltung", "Ada Renz", 3, "2026-11-29T15:20:00.000Z", "2026-12-23T22:59:00.000Z"),
  share(
    "Angebot 2026-118",
    "download",
    false,
    "Persönlich (Felix Thal)",
    "Felix Thal",
    2,
    "2026-11-30T10:40:00.000Z",
    "2026-12-29T22:59:00.000Z",
  ),
  share("Bewerbungen Ausbildung", "inbox", true, "Personal", "Sara Yilmaz", 41, "2026-11-30T07:15:00.000Z", null),
  share("Messe-Pressemappe", "download", false, "Messe 2027", "Jonas Kern", 128, "2026-11-28T10:00:00.000Z", "2026-12-02T22:59:00.000Z"),
  share(
    "Lieferplan November",
    "download",
    false,
    "Einkauf",
    "Einkaufshelfer",
    6,
    "2026-11-26T10:00:00.000Z",
    "2026-11-27T22:59:00.000Z",
    "expired",
  ),
  share("Prüfbericht Hebebühne", "download", false, "Werkstatt", "Ben Schulz", 9, "2026-11-12T10:00:00.000Z", null, "revoked"),
  share("Altes Logo", "download", false, "", "Paul Hahn", 0, null, "2026-10-01T22:59:00.000Z", "expired"),
];
export const uploads = [
  {
    id: "3f9c1e2a-77b0-4c1e-9d4f-2b8a1c0e5d71",
    shareId: null,
    path: "Eingang/Steuerberatung 2026/Kontoauszug Okt.pdf",
    size: 18_000_000,
    state: "unknown",
    error: "receipt_unknown",
    updatedAt: "2026-11-29T15:22:00.000Z",
  },
  {
    id: "a41b07d3-0c55-4f6e-8e19-6d2f3b9a8c04",
    shareId: null,
    path: "Bewerbungen/Mappe Jana K.zip",
    size: 1_400_000_000,
    state: "unknown",
    error: "storage_changed",
    updatedAt: "2026-11-26T08:12:00.000Z",
  },
];
export const adminRowId = (i: number) => `43000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
export const shareRange = (offset: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    ...shares[0]!,
    id: adminRowId(offset + i),
    title: `Freigabe ${offset + i}`,
  }));
export const uploadRange = (offset: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    ...uploads[0]!,
    id: adminRowId(offset + i),
    path: `Datei ${offset + i}.pdf`,
  }));

export const shareStates: Record<string, () => FilesAdminData> = {
  freigaben: () => ({
    view: "shares",
    location: at({ view: "shares" }),
    shares: { items: shares, next: null },
    uploads: { items: uploads, next: null },
  }),
  "freigaben-detail": () => ({
    view: "shares",
    location: at({ view: "shares", open: shares[1]!.id }),
    shares: { items: shares, next: null },
    uploads: { items: uploads, next: null },
  }),
  uploads: () => ({
    view: "shares",
    location: at({ view: "shares", tab: "uploads" }),
    shares: { items: shares, next: null },
    uploads: { items: uploads, next: null },
  }),
  "freigaben-leer": () => ({
    view: "shares",
    location: at({ view: "shares" }),
    shares: { items: [], next: null },
    uploads: { items: [], next: null },
  }),
  "uploads-leer": () => ({
    view: "shares",
    location: at({ view: "shares", tab: "uploads" }),
    shares: { items: shares, next: null },
    uploads: { items: [], next: null },
  }),
};

const template = (name: string, filename: string, size: number, names: string[], count: number, updatedAt: string) => ({
  id: crypto.randomUUID(),
  name,
  description: name === "Angebot" ? "Mit Firmenkopf und Zahlungsbedingungen" : "",
  filename,
  size,
  updatedAt,
  access: { names, count },
});
export const templates = [
  template("Angebot", "Angebot.docx", 38_000, ["Werkstatt", "Einkauf"], 2, "2026-11-30T08:20:00.000Z"),
  template("Materialliste", "Materialliste.xlsx", 22_000, ["Werkstatt"], 1, "2026-11-24T10:00:00.000Z"),
  template("Protokoll Teamrunde", "Protokoll.md", 2_000, ["*"], 1, "2026-11-12T10:00:00.000Z"),
  template("Prüfprotokoll Hebebühne", "Pruefprotokoll.pdf", 184_000, ["Werkstatt", "Ben Schulz"], 2, "2026-11-03T10:00:00.000Z"),
  template("Reisekosten", "Reisekosten 2027.xlsx", 31_000, ["Buchhaltung", "Personal", "Vertrieb Süd"], 3, "2026-10-28T10:00:00.000Z"),
  template("Urlaubsantrag", "Urlaubsantrag.odt", 19_000, [], 0, "2026-10-15T10:00:00.000Z"),
];
export const templateRange = (offset: number, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    ...templates[0]!,
    id: adminRowId(offset + i),
    name: `Angebot ${offset + i}`,
  }));

export const templateStates: Record<string, () => FilesAdminData> = {
  vorlagen: () => ({ view: "templates", location: at({ view: "templates" }), templates: { items: templates, next: null } }),
  "vorlagen-leer": () => ({ view: "templates", location: at({ view: "templates" }), templates: { items: [], next: null } }),
  "vorlagen-kein-treffer": () => ({
    view: "templates",
    location: at({ view: "templates", q: "Lieferschein" }),
    templates: { items: [], next: null },
  }),
};

export const settingsStates: Record<string, () => FilesAdminData> = {
  einstellungen: () => ({
    view: "settings",
    configuration,
    availability: { localLinuxEnabled: true, freeipaEnabled: true },
    root: result([]).root,
    issue: null,
    deletedObjectDays: 30,
  }),
  "einstellungen-unlesbar": () => ({
    view: "settings",
    configuration: { ...configuration, unreadable: true, versions: null },
    availability: { localLinuxEnabled: true, freeipaEnabled: true },
    root: null,
    issue: null,
    deletedObjectDays: 30,
  }),
};

const bases: ActivityBase[] = [
  ["werkstatt", "Werkstatt", "groups"],
  ["buchhaltung", "Buchhaltung", "groups"],
  ["einkauf", "Einkauf", "groups"],
  ["messe-2027", "Messe 2027", "groups"],
  ["felix.thal", "Felix Thal", "users"],
].map(([name, displayName, kind], index) => ({
  // The initial HTML and subsequent API responses can be built in different processes.
  id: `cloud:${kind}:10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  bindingId: `20000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  area: "cloud" as const,
  kind: kind as "users" | "groups",
  name: name!,
  displayName: displayName!,
  root: "cloud",
  path: `${kind === "users" ? "homes" : "groups"}/${name}`,
}));
const full = (base: ActivityBase, name: string): ActivitySide => ({
  visibility: "full",
  source: "current",
  name,
  path: `${base.path}/${name}`,
  root: "cloud",
  baseId: base.bindingId,
  publicBaseId: base.id,
  relativePath: name,
  itemId: crypto.randomUUID(),
  directory: false,
  size: 120_000,
  revision: null,
});
const event = (
  time: string,
  who: string | null,
  kind: ActivityEntry["actor"]["kind"],
  action: HistoryAction,
  base: ActivityBase,
  name: string,
): ActivityEntry => ({
  id: crypto.randomUUID(),
  action,
  state: "done",
  time,
  startedAt: time,
  finishedAt: time,
  actor: { kind, userId: who ? crypto.randomUUID() : null, name: who },
  via: "browser",
  batchId: null,
  before: action === "file.upload" || action === "folder.create" ? { visibility: "hidden" } : full(base, name),
  after: action === "item.purge" || action === "item.trash" ? { visibility: "hidden" } : full(base, name),
});
export const activityEntries: ActivityEntry[] = [
  event("2026-11-30T11:42:00.000Z", "Mira Sommer", "user", "file.upload", bases[0]!, "Ansicht Front Eiche.jpg"),
  event("2026-11-30T10:40:00.000Z", "Felix Thal", "user", "share.create", bases[4]!, "Angebot 2026-118.pdf"),
  event("2026-11-30T10:31:00.000Z", "Mira Sommer", "user", "file.edit", bases[0]!, "Angebot 2026-118.pdf"),
  event("2026-11-30T09:40:00.000Z", "Ben Schulz", "user", "item.move", bases[0]!, "Aufmaß Küche Lindqvist.dxf"),
  event("2026-11-30T09:12:00.000Z", null, "visitor", "file.upload", bases[1]!, "Kontoauszug Okt.pdf"),
  event("2026-11-30T08:50:00.000Z", "Mira Sommer", "user", "item.rename", bases[0]!, "Materialliste.xlsx"),
  event("2026-11-30T07:31:00.000Z", "Ada Renz", "user", "item.purge", bases[1]!, "Entwurf alt.docx"),
  event("2026-11-29T17:04:00.000Z", null, "observed", "item.differs", bases[2]!, "Preisliste 2027.xlsx"),
  event("2026-11-29T15:20:00.000Z", "Jonas Kern", "user", "folder.create", bases[3]!, "Stand"),
  event("2026-11-29T11:09:00.000Z", "Mira Sommer", "user", "file.edit", bases[0]!, "Notizen Kundentermin.md"),
];
/** A fixed order so tests can cross a page boundary and recognize overlapping rows. */
export const activityRange = (start: number, count: number): ActivityEntry[] => {
  const sample = activityEntries[0]!;
  const file = sample.after;
  if (file.visibility !== "full") throw new Error("Missing file in the activity fixture");
  return Array.from({ length: count }, (_, index) => {
    const number = start + index;
    return {
      ...sample,
      after: { ...file, itemId: "30000000-0000-4000-8000-000000000001" },
      id: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
      actor: { ...sample.actor, name: `Person ${number}`, userId: "00000000-0000-4000-8000-000000000001" },
    };
  });
};

const activityPage = (items: ActivityEntry[]) => ({
  items,
  next: null,
  visibleCount: items.length,
  batches: [],
  exhausted: true,
  scanLimitReached: false,
  searchLimitReached: false,
});
export const activityStates: Record<string, () => FilesAdminData> = {
  aktivitaet: () => ({
    view: "activity",
    filters: {},
    now: fixtureNow,
    timeZone: "Europe/Berlin",
    retentionDays: 365,
    bases: { items: bases, next: null },
    baseLabels: bases,
    initial: { filters: {}, page: activityPage(activityEntries) },
  }),
  "aktivitaet-fehler": () => ({
    view: "activity",
    filters: {},
    now: fixtureNow,
    timeZone: "Europe/Berlin",
    retentionDays: 365,
    bases: { items: bases, next: null },
    baseLabels: bases,
    initial: null,
  }),
  "aktivitaet-label-fehler": () => ({
    view: "activity",
    filters: {},
    now: fixtureNow,
    timeZone: "Europe/Berlin",
    retentionDays: 365,
    bases: null,
    baseLabels: null,
    initial: { filters: {}, page: activityPage(activityEntries) },
  }),
  "aktivitaet-filter": () => ({
    view: "activity",
    filters: { action: "item.purge", when: "7" },
    now: fixtureNow,
    timeZone: "Europe/Berlin",
    retentionDays: 365,
    bases: { items: bases, next: null },
    baseLabels: bases,
    initial: {
      filters: { action: "item.purge", when: "7" },
      page: activityPage(activityEntries.filter((entry) => entry.action === "item.purge")),
    },
  }),
  "aktivitaet-leer": () => ({
    view: "activity",
    filters: { baseId: bases[3]!.id, when: "today" },
    now: fixtureNow,
    timeZone: "Europe/Berlin",
    retentionDays: 365,
    bases: { items: bases, next: null },
    baseLabels: bases,
    initial: { filters: { baseId: bases[3]!.id, when: "today" }, page: activityPage([]) },
  }),
  // the first scan found nothing yet, older entries may still match
  "aktivitaet-weiter": () => ({
    view: "activity",
    filters: { action: "item.purge" },
    now: fixtureNow,
    timeZone: "Europe/Berlin",
    retentionDays: 365,
    bases: { items: bases, next: null },
    baseLabels: bases,
    initial: {
      filters: { action: "item.purge" },
      page: { ...activityPage([]), next: "older", exhausted: false, scanLimitReached: true },
    },
  }),
};

const machine = (name: string, kind: "agent" | "standalone", state: string) => ({
  id: crypto.randomUUID(),
  baseId: crypto.randomUUID(),
  owner: { id: crypto.randomUUID(), name, kind },
  area: "cloud" as const,
  state,
});
export const machineStorages = [
  machine("Rechnungs-Agent", "agent", "active"),
  machine("Scanner Empfang", "standalone", "active"),
  machine("Backup-Prüfer", "agent", "pending"),
  machine("Wetter-Import", "standalone", "active"),
];
export const machineStates: Record<string, () => FilesAdminData> = {
  maschinen: () => ({
    view: "storages",
    location: at({ view: "machines", open: machineStorages[0]!.id }),
    result: result([]),
    archives: null,
    browse: null,
    machines: {
      storages: { items: machineStorages, next: null },
      grants: {
        items: [
          {
            id: crypto.randomUUID(),
            principal: { type: "service_account", serviceAccountId: machineStorages[0]!.owner.id },
            permission: "write",
            path: "",
            displayName: "Rechnungs-Agent",
            serviceAccountKind: "agent",
          },
          {
            id: crypto.randomUUID(),
            principal: { type: "service_account", serviceAccountId: crypto.randomUUID() },
            permission: "read",
            path: "Eingang",
            displayName: "Empfang",
            serviceAccountKind: "agent",
            serviceAccountDescription: "Agent",
            serviceAccountManagedByApp: true,
          },
          {
            id: crypto.randomUUID(),
            principal: { type: "service_account", serviceAccountId: crypto.randomUUID() },
            permission: "write",
            path: "Ausgang",
            displayName: "Etiketten",
            serviceAccountKind: "code",
          },
          {
            id: crypto.randomUUID(),
            principal: { type: "group", groupId: crypto.randomUUID() },
            permission: "read",
            path: "Ausgang",
            displayName: "Buchhaltung",
          },
        ],
        next: null,
      },
    },
  }),
  "maschinen-leer": () => ({
    view: "storages",
    location: at({ view: "machines" }),
    result: result([]),
    archives: null,
    browse: null,
    machines: { storages: { items: [], next: null } },
  }),
};

export const storageRange = (offset: number, count: number) => {
  const page = <T>(row: (n: number) => T) => Array.from({ length: count }, (_, i) => row(offset + i));
  return {
    directories: page((n) => ({
      ...people[0]!,
      identityId: adminRowId(n),
      displayName: `Team ${n}`,
      name: `team${n}`,
      path: `homes/team${n}`,
    })),
    entries: page((n) => ({ ...browse.items[0]!, name: `Team ${n}`, path: `Projekte/Team ${n}` })),
    archives: page((n) => ({ ...archives[1]!, id: adminRowId(n), name: `Team ${n}`, originalPath: `homes/team${n}` })),
    machines: page((n) => ({
      ...machineStorages[0]!,
      id: adminRowId(n),
      baseId: adminRowId(n + 100),
      owner: { ...machineStorages[0]!.owner, id: adminRowId(n + 200), name: `Team ${n}` },
    })),
  };
};
