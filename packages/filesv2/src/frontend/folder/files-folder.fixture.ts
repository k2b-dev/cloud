import type { FileEntry } from "../../contracts";
import { bases, fixtureNow } from "../start/files-start.fixture";
import type { FilesFolderProps, FolderLayout } from "./folder-model";
import { folderQuery } from "./folder-query";

// A folder on v2 with invented, dense data (cloud-dev/files-v2-mockup v4, image 01): the states the browser test draws.

const werkstatt = bases.find((base) => base.id === "werkstatt")!;
const folder = "Projekte/Küche Lindqvist";
const people = { felix: "Felix Thal", jonas: "Jonas Kern", mira: "Mira Sommer", sami: "Sami Yilmaz" } as const;
const entry = (
  name: string,
  modified: string,
  author: keyof typeof people,
  options: { size?: number; directory?: boolean; links?: number } = {},
): FileEntry => ({
  name,
  path: `${folder}/${name}`,
  directory: options.directory ?? false,
  size: options.size ?? 0,
  modified,
  revision: `r-${name}`,
  facts: { author: { userId: `u-${author}`, name: people[author] }, links: options.links ?? 0 },
});
export const folderEntries: FileEntry[] = [
  entry("Aufmaß", "2026-12-02T07:10:00Z", "felix", { directory: true }),
  entry("Fotos Baustelle", "2026-12-01T14:22:00Z", "jonas", { directory: true }),
  entry("Angebote", "2026-11-21T10:00:00Z", "mira", { directory: true }),
  entry("Ansicht Front Eiche.jpg", "2026-12-02T08:42:00Z", "felix", { size: 4_200_000, links: 1 }),
  entry("Angebot 2026-118.pdf", "2026-12-02T07:31:00Z", "mira", { size: 312_000, links: 1 }),
  entry("Aufmaß Küche Lindqvist.dxf", "2026-12-01T16:05:00Z", "felix", { size: 1_800_000 }),
  entry("Bestand Küche vorher.jpg", "2026-12-01T14:20:00Z", "jonas", { size: 5_600_000 }),
  entry("Materialliste.xlsx", "2026-12-01T10:48:00Z", "sami", { size: 48_000 }),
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
  shareCount: 7,
  base: werkstatt,
  path: folder,
  directory: { base: werkstatt, path: folder, items: folderEntries, next: null, actions: { create: true }, readme: null },
  search: null,
  news: null,
  readme: null,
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

export const folderStates: Record<string, () => FilesFolderProps> = {
  ordner: () => props("list"),
  "ordner-raster": () => props("grid"),
  "ordner-baum": () => props("tree"),
};
