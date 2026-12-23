import type { BaseSummary, MarkedEntry, QuickPlace } from "../../contracts";
import type { FilesStartProps, StartRow } from "./start-model";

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

/** The folders the person marked, the sidebar's quick access (files-leicht v3). */
export const quick: QuickPlace[] = [
  { baseId: "werkstatt", path: "Projekte/Bad Oswald", name: "Bad Oswald" },
  { baseId: "werkstatt", path: "Projekte/Küche Lindqvist", name: "Küche Lindqvist" },
  { baseId: "werkstatt", path: "Vorlagen", name: "Vorlagen" },
];

const props = (patch: Partial<FilesStartProps>): FilesStartProps => ({
  bases,
  issues: [],
  favorites,
  // six favorites came, one more than the row: more exist, and their number is known only under "Alle"
  favoriteCount: null,
  changesFailed: false,
  allFavorites: false,
  recent,
  shareCount: 12,
  quick,
  now: fixtureNow,
  timeZone: "Europe/Berlin",
  ...patch,
});

export const startStates: Record<string, () => FilesStartProps> = {
  zuletzt: () => props({}),
  leer: () => props({ favorites: [], favoriteCount: 0, recent: [], shareCount: 0, quick: [] }),
  "alle-leer": () => props({ allFavorites: true, favorites: [], favoriteCount: 0, quick: [] }),
  // one read brings the favorites and the opened files
  fehler: () => props({ favorites: null, recent: null, quick: [] }),
  "aenderungen-fehler": () => props({ changesFailed: true }),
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
  teilfehler: () => props({ issues: [{ area: "freeipa", code: "unavailable" }] }),
};
