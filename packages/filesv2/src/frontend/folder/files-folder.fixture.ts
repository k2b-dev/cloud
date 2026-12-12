import type { FileEntry, SearchHit } from "../../contracts";
import { bases, fixtureNow, others } from "../start/files-start.fixture";
import { type FilesFolderProps, type FolderLayout, TREE_RESTART } from "./folder-model";
import { folderQuery, folderSearchQuery } from "./folder-query";

// A folder on v2 with invented, dense data (cloud-dev/files-v2-mockup v4, image 01): the states the browser test draws.

const werkstatt = bases.find((base) => base.id === "werkstatt")!;
const folder = "Projekte/Küche Lindqvist";
/** The open folder's path in its storage. */
export const folderPath = folder;
const people = { felix: "Felix Thal", jonas: "Jonas Kern", mira: "Mira Sommer", sami: "Sami Yilmaz" } as const;
const entry = (
  name: string,
  modified: string,
  author: keyof typeof people,
  options: { size?: number; directory?: boolean; links?: number; in?: string; favorite?: boolean } = {},
): FileEntry => ({
  name,
  path: `${options.in ?? folder}/${name}`,
  directory: options.directory ?? false,
  size: options.size ?? 0,
  modified,
  revision: `r-${name}`,
  facts: {
    author: { userId: `u-${author}`, name: people[author] },
    links: options.links ?? 0,
    ...(options.favorite ? { favorite: true } : {}),
  },
});
export const folderEntries: FileEntry[] = [
  entry("Aufmaß", "2026-12-02T07:10:00Z", "felix", { directory: true }),
  entry("Fotos Baustelle", "2026-12-01T14:22:00Z", "jonas", { directory: true }),
  entry("Angebote", "2026-11-21T10:00:00Z", "mira", { directory: true }),
  entry("Ansicht Front Eiche.jpg", "2026-12-02T08:42:00Z", "felix", { size: 4_200_000, links: 1 }),
  entry("Angebot 2026-118.pdf", "2026-12-02T07:31:00Z", "mira", { size: 312_000, links: 1 }),
  entry("Aufmaß Küche Lindqvist.dxf", "2026-12-01T16:05:00Z", "felix", { size: 1_800_000 }),
  entry("Bestand Küche vorher.jpg", "2026-12-01T14:20:00Z", "jonas", { size: 5_600_000 }),
  entry("Materialliste.xlsx", "2026-12-01T10:48:00Z", "sami", { size: 48_000, favorite: true }),
  entry("Muster Arbeitsplatte Granit.jpg", "2026-11-22T10:00:00Z", "felix", { size: 3_100_000 }),
  entry("Fenster Nordseite.jpg", "2026-11-19T10:00:00Z", "jonas", { size: 2_700_000 }),
  entry("Skizze Hochschrank.png", "2026-11-22T11:00:00Z", "mira", { size: 640_000 }),
  entry("Notizen Kundentermin.md", "2026-11-20T09:00:00Z", "mira", { size: 3_000 }),
  entry("Rundgang Aufmaß.mp4", "2026-11-20T15:00:00Z", "jonas", { size: 164_000_000 }),
];

const directories = (path: string, names: string[]) =>
  names.map((name) => ({ name, path: path ? `${path}/${name}` : name, directory: true, size: 0, modified: fixtureNow }));

const props = (layout: FolderLayout, patch: Partial<FilesFolderProps> = {}): FilesFolderProps => ({
  bases,
  issues: [],
  editor: null,
  shareCount: 7,
  base: werkstatt,
  path: folder,
  directory: { base: werkstatt, path: folder, items: folderEntries, next: null, actions: { create: true }, readme: null },
  missing: null,
  links: { count: 2, end: { at: "2026-12-05T12:00:00Z", count: 1 } },
  people: {
    people: ["Felix Thal", "Jonas Kern", "Sami Yilmaz", "Mira Sommer"].map((name, index) => ({ id: `u-${index}`, name })),
    total: 6,
  },
  search: null,
  refused: null,
  open: [],
  file: null,
  news: others.slice(0, 4),
  readme: {
    entry: { ...entry("README.md", "2026-11-20T09:00:00Z", "mira", { size: 3_000 }), actions: { write: true, move: true, share: true } },
    text: "Einbauküche Eiche geölt, Montage in KW 51. Ansprechpartnerin vor Ort ist Petra Lindqvist.\n\n- Aufmaß ist final\n- Angebot 2026-118 kam unterschrieben zurück\n- Fronten 19 mm, Griffleisten schwarz\n",
  },
  tree: [
    ["werkstatt\u0000", { items: directories("", ["Projekte", "Vorlagen", "Lager"]), next: null }],
    ["werkstatt\u0000Projekte", { items: directories("Projekte", ["Küche Lindqvist", "Bad Oswald", "Treppe Winter"]), next: null }],
  ],
  state: folderQuery("de").reset(),
  layout,
  now: fixtureNow,
  timeZone: "Europe/Berlin",
  ...patch,
});

/** The hits of "Angebot" below the folder (image 10), each in the folder it lies in. */
export const searchHits: SearchHit[] = [
  entry("Angebot 2026-118.pdf", "2026-12-02T07:31:00Z", "mira", { size: 312_000, links: 1 }),
  entry("Angebot Arbeitsplatte Granit.pdf", "2026-11-22T10:00:00Z", "felix", { size: 1_100_000, in: `${folder}/Angebote` }),
  entry("Angebot Elektro Nachtrag.pdf", "2026-11-19T10:00:00Z", "sami", { size: 204_000, in: `${folder}/Angebote` }),
].map((hit): SearchHit => ({ ...hit, highlight: [[0, 7]] }));
/** The second page of the hits, which the island loads at the list's end. */
export const searchMore: SearchHit[] = [
  { ...entry("Rückfragen zum Angebot.docx", "2026-11-10T10:00:00Z", "mira", { size: 22_000, in: `${folder}/Aufmaß` }), highlight: [] },
];
/** The second page of the folder, for the tiles' "Weitere laden". */
export const folderMore: FileEntry[] = [entry("Zuschnitt Wange links.jpg", "2026-11-18T10:00:00Z", "felix", { size: 2_200_000 })];
/** The things of "Aufmaß" in levels: a first page with more to come, and its second page. */
export const levelFirst: FileEntry[] = [
  entry("Pläne", "2026-12-01T08:00:00Z", "felix", { directory: true, in: `${folder}/Aufmaß` }),
  entry("Skizze Ecke.png", "2026-12-01T09:00:00Z", "felix", { size: 400_000, in: `${folder}/Aufmaß` }),
];
/** The things of "Aufmaß/Pläne", a level below a level. */
export const plans: FileEntry[] = [entry("Plan A.pdf", "2026-12-01T10:00:00Z", "mira", { size: 90_000, in: `${folder}/Aufmaß/Pläne` })];
/** A folder whose continuation the server never takes again (409 cursor_invalid on every try). */
export const staleFolder = "Projekte/Bad Oswald";
export const staleEntries: FileEntry[] = [
  entry("Bad Ansicht.jpg", "2026-12-01T10:00:00Z", "jonas", { size: 300_000, in: staleFolder }),
  entry("Fliesen.pdf", "2026-12-01T11:00:00Z", "mira", { size: 80_000, in: staleFolder }),
];
/** Seven folders side by side, more than the address keeps open. */
export const sevenFolders: FileEntry[] = Array.from({ length: 7 }, (_, index) =>
  entry(`Raum ${index + 1}`, "2026-12-01T10:00:00Z", "felix", { directory: true }),
);
/** A folder inside "Raum 1", for levels inside levels at the address's budget. */
export const roomNook: FileEntry[] = [entry("Nische", "2026-12-01T10:00:00Z", "felix", { directory: true, in: `${folder}/Raum 1` })];
export const levelMore: FileEntry[] = [
  entry("Skizze Wand.png", "2026-12-01T09:30:00Z", "felix", { size: 410_000, in: `${folder}/Aufmaß` }),
];

const search = (q: string, items: SearchHit[] | null, next: string | null = null): FilesFolderProps["search"] => ({
  q,
  result: items && {
    base: werkstatt,
    path: folder,
    items,
    next,
    query: q,
    scope: "tree",
    total: items.length + (next ? searchMore.length : 0),
    truncated: false,
  },
});
const searched = (q: string) => ({ ...folderSearchQuery("de").reset(), search: q });

/** The file open beside the folder in image 02: a photo with one earlier version and what happened to it. */
const openFile = folderEntries.find((item) => item.name === "Ansicht Front Eiche.jpg")!;

export const folderStates: Record<string, () => FilesFolderProps> = {
  ordner: () => props("list"),
  // a file open beside its folder (image 02)
  "ordner-datei": () =>
    props("list", {
      file: {
        path: openFile.path,
        gone: false,
        entry: { ...openFile, actions: { write: true, move: true, share: true } },
        favorite: false,
        versions: [{ id: "v1", created: "2026-12-01T16:12:00Z", size: 4_000_000, pinned: false, comment: "vor dem Ölen", author: null }],
        history: others.slice(0, 3),
      },
    }),
  // a file the address names that is not there anymore
  "ordner-datei-weg": () => props("list", { file: { path: `${folder}/Weg.pdf`, gone: true } }),
  "ordner-raster": () => props("grid"),
  "ordner-baum": () => props("tree"),
  // a grid whose folder has a second page
  "ordner-raster-mehr": () =>
    props("grid", {
      directory: { base: werkstatt, path: folder, items: folderEntries, next: "p2", actions: { create: true }, readme: null },
    }),
  // levels in an order of the person's own: a folder's things load in the same order
  "ordner-baum-geaendert": () => props("tree", { state: { ...folderQuery("de").reset(), sort: { field: "modified", direction: "desc" } } }),
  // the way down to the folder stands alone where its folders were not read: they load beside it
  "ordner-tief": () =>
    props("list", {
      tree: [
        ["werkstatt\u0000", { items: directories("", ["Projekte", "Vorlagen", "Lager"]), next: null }],
        ["werkstatt\u0000Projekte", { items: [{ name: "Küche Lindqvist", path: folder }], next: TREE_RESTART }],
      ],
    }),
  // a folder whose next page the server no longer takes (409 cursor_invalid): it starts again from the first
  "ordner-alter-cursor": () =>
    props("list", {
      directory: {
        base: werkstatt,
        path: folder,
        items: folderEntries.slice(0, 3),
        next: "stale",
        actions: { create: true },
        readme: null,
      },
    }),
  "ordner-ewig-alter-cursor": () =>
    props("list", {
      path: staleFolder,
      directory: {
        base: werkstatt,
        path: staleFolder,
        items: staleEntries,
        next: "stale-forever",
        actions: { create: true },
        readme: null,
      },
    }),
  "ordner-baum-sieben": () =>
    props("tree", {
      directory: { base: werkstatt, path: folder, items: sevenFolders, next: null, actions: { create: true }, readme: null },
    }),
  // levels open in the address: the server read their first pages, so a reload shows them open again
  "ordner-baum-offen": () => props("tree", { open: [[`${folder}/Aufmaß`, { items: levelFirst, next: "c2" }]] }),
  // the states of the place (images 11 and 12): an empty folder, a kind that leaves nothing, a folder the person may not
  // read, one that is not there, and one whose storage does not answer (the browser asks again and fails)
  "ordner-leer": () =>
    props("list", { directory: { base: werkstatt, path: folder, items: [], next: null, actions: { create: true }, readme: null } }),
  "ordner-leer-art": () =>
    props("list", {
      directory: { base: werkstatt, path: folder, items: [], next: null, actions: { create: true }, readme: null },
      state: { ...folderQuery("de").reset(), filters: { type: "files" } },
    }),
  "ordner-gesperrt": () => props("list", { directory: null, missing: "denied" }),
  "ordner-weg": () => props("list", { directory: null, missing: "gone" }),
  // the server reads the README with the folder: without the folder, none; what changed and the links fail alone
  "ordner-fehler": () => props("list", { directory: null, readme: null }),
  // a level open in the address that the server could not read: it stands open and loads its start in the browser
  "ordner-baum-offen-fehler": () => props("tree", { open: [[`${folder}/Aufmaß`, { items: [], next: TREE_RESTART }]] }),
  // a search Files does not take (more than eight words): the folder shows itself whole and says why
  "suche-zu-lang": () => props("list", { refused: "eins zwei drei vier fünf sechs sieben acht neun" }),
  suche: () => props("list", { directory: null, search: search("Angebot", searchHits, "s2"), state: searched("Angebot") }),
  "suche-leer": () => props("list", { directory: null, search: search("Wendeltreppe", []), state: searched("Wendeltreppe") }),
  // the search could not be read on the server: the island asks again
  "suche-fehler": () => props("list", { directory: null, search: search("Angebot", null), state: searched("Angebot") }),
};
