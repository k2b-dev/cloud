import type { BaseSummary, FileEntry, MarkedEntry } from "../../contracts";
import type { FilesStartProps, StartNews, StartRow } from "./start-model";

// "Zuletzt" with invented, dense data (cloud-dev/files-v2-mockup v4, image 14): the states the browser test draws.
export const fixtureNow = "2026-12-02T15:00:00.000Z";

const base = (id: string, name: string, kind: BaseSummary["kind"] = "groups"): BaseSummary => ({
  id,
  area: "cloud",
  kind,
  name,
  status: "existing",
  reason: null,
  indexEnabled: true,
  versioningEnabled: true,
});
export const bases: BaseSummary[] = [
  base("home", "mira.sommer", "users"),
  base("werkstatt", "werkstatt"),
  base("buero", "büro"),
  base("fotoarchiv", "fotoarchiv"),
];
const ref = (id: string) => {
  const found = bases.find((item) => item.id === id)!;
  return { id: found.id, name: found.name, kind: found.kind, area: found.area };
};
const mark = (baseId: string, path: string, markedAt: string, directory = false, size = 48_000): MarkedEntry => ({
  base: ref(baseId),
  entry: { name: path.split("/").at(-1)!, path, directory, size, modified: markedAt },
  markedAt,
});

export const favorites: MarkedEntry[] = [
  mark("werkstatt", "Projekte/Küche Lindqvist/Ansicht Front Eiche.jpg", "2026-12-02T09:42:00Z"),
  mark("werkstatt", "Projekte/Küche Lindqvist/Angebot 2026-118.pdf", "2026-12-02T08:31:00Z"),
  mark("buero", "Einkauf/Preisliste 2027.xlsx", "2026-12-01T11:48:00Z"),
  mark("werkstatt", "Projekte/Küche Lindqvist/Aufmaß Küche Lindqvist.dxf", "2026-12-01T17:05:00Z"),
  mark("home", "Montage-Checkliste.md", "2026-11-28T10:00:00Z"),
  mark("werkstatt", "Projekte/Küche Lindqvist", "2026-11-27T09:00:00Z", true),
];

const row = (what: string, item: MarkedEntry): StartRow => ({ base: item.base, entry: item.entry, what, time: item.markedAt });
export const recent: StartRow[] = [
  row("opened", mark("werkstatt", "Projekte/Küche Lindqvist/Ansicht Front Eiche.jpg", "2026-12-02T09:02:00Z")),
  row("file.edit", mark("werkstatt", "Projekte/Küche Lindqvist/Materialliste.xlsx", "2026-12-02T08:15:00Z")),
  row("share.create", mark("werkstatt", "Projekte/Küche Lindqvist/Angebot 2026-118.pdf", "2026-12-02T07:31:00Z")),
  row("file.edit", mark("werkstatt", "Projekte/Küche Lindqvist/Notizen Kundentermin.md", "2026-12-01T16:40:00Z")),
  row("opened", mark("buero", "Einkauf/Lieferplan KW 50.pdf", "2026-12-01T12:00:00Z")),
  row("downloaded", mark("buero", "Personal/Arbeitsvertrag Vorlage.docx", "2026-12-01T10:12:00Z")),
  row("opened", mark("werkstatt", "Projekte/Küche Lindqvist/Fotos Baustelle", "2026-12-01T08:30:00Z", true)),
  row("opened", mark("werkstatt", "Projekte/Küche Lindqvist/Bestand Küche vorher.jpg", "2026-11-30T15:20:00Z")),
  row("file.upload", mark("home", "Belege November.zip", "2026-11-30T07:05:00Z")),
];

const news = (
  id: string,
  name: string | null,
  action: string,
  thing: string,
  time: string,
  target?: [string, string],
  kind: StartNews["actor"]["kind"] = "user",
): StartNews => ({
  id,
  actor: { kind, name },
  action,
  name: thing,
  directory: !thing.includes("."),
  target: target ? { baseId: target[0], path: target[1] } : null,
  time,
});
export const others: StartNews[] = [
  news("n1", "Felix Thal", "file.overwrite", "Ansicht Front Eiche.jpg", "2026-12-02T08:42:00Z", [
    "werkstatt",
    "Projekte/Küche Lindqvist/Ansicht Front Eiche.jpg",
  ]),
  {
    ...news("n2", "Jonas Kern", "file.upload", "Fotos Baustelle", "2026-12-02T07:12:00Z", [
      "werkstatt",
      "Projekte/Küche Lindqvist/Fotos Baustelle",
    ]),
    upload: {
      baseId: "werkstatt",
      files: [4471, 4472, 4473, 4474, 4475, 4476].map((number) => ({
        name: `IMG_${number}.jpg`,
        path: `Projekte/Küche Lindqvist/Fotos Baustelle/IMG_${number}.jpg`,
        directory: false,
        size: 5_100_000,
        modified: "2026-12-02T07:12:00Z",
        revision: `r${number}`,
      })),
    },
  },
  news("n6", null, "file.upload", "Maße Nische.pdf", "2026-12-01T19:30:00Z", ["werkstatt", "Eingang/Maße Nische.pdf"], "visitor"),
  news("n3", "Sami Yilmaz", "file.edit", "Preisliste 2027.xlsx", "2026-12-01T13:05:00Z", ["buero", "Einkauf/Preisliste 2027.xlsx"]),
  news("n4", "Jonas Kern", "item.trash", "Alter Entwurf.pdf", "2026-12-01T07:40:00Z"),
  news("n5", "Ada Renz", "share.create", "Lohnliste Okt.xlsx", "2026-12-01T06:20:00Z", ["buero", "Personal/Lohnliste Okt.xlsx"]),
];

/** The folders the sidebar's tree loads when a storage opens, by `baseId` and path. */
export const folders: Record<string, FileEntry[]> = {
  "werkstatt\u0000": ["Projekte", "Vorlagen", "Lager"].map((name) => ({
    name,
    path: name,
    directory: true,
    size: 0,
    modified: fixtureNow,
  })),
  "werkstatt\u0000Projekte": ["Küche Lindqvist", "Bad Oswald", "Treppe Winter"].map((name) => ({
    name,
    path: `Projekte/${name}`,
    directory: true,
    size: 0,
    modified: fixtureNow,
  })),
};

const props = (patch: Partial<FilesStartProps>): FilesStartProps => ({
  bases,
  issues: [],
  favorites,
  // six favorites came, one more than the row: more exist, and their number is known only under "Alle"
  favoriteCount: null,
  allFavorites: false,
  recent,
  news: others,
  shareCount: 12,
  now: fixtureNow,
  timeZone: "Europe/Berlin",
  ...patch,
});

export const startStates: Record<string, () => FilesStartProps> = {
  zuletzt: () => props({}),
  leer: () => props({ favorites: [], favoriteCount: 0, recent: [], news: [], shareCount: 0 }),
  // the FreeIPA storage could not be read, and neither could the changes of others
  // every favorite (`?favorites=all`): nine, so one stands alone in its row on the phone and is shown all the same
  alle: () =>
    props({
      allFavorites: true,
      favoriteCount: 9,
      favorites: [
        ...favorites,
        mark("buero", "Personal/Urlaubsplan 2027.xlsx", "2026-11-26T09:00:00Z"),
        mark("fotoarchiv", "2026/Werkstatt Fest.jpg", "2026-11-25T09:00:00Z"),
        mark("home", "Steuer/Belege 2026.pdf", "2026-11-24T09:00:00Z"),
      ],
    }),
  teilfehler: () => props({ news: null, issues: [{ area: "freeipa", code: "unavailable" }] }),
};
