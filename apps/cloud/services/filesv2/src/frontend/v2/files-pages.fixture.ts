import type { ShareAccessCounts } from "../../activity-contracts";
import type { ShareView, TrashEntry } from "../../contracts";
import type { FilesSharesProps } from "../shares/shares-model";
import { bases, fixtureNow, quick } from "../start/files-start.fixture";
import type { FilesTrashProps } from "../trash/trash-model";

// The trash and the shares on v2 with invented, dense data (cloud-dev/files-v2-mockup v4, images 19 and 18).

const werkstatt = bases.find((base) => base.id === "werkstatt")!;
const trashed = (
  id: string,
  original: string,
  deletedAt: string,
  deletedBy: string,
  directory = false,
  state: TrashEntry["state"] = "trashed",
): TrashEntry => ({ id, original, name: original.split("/").at(-1)!, directory, deletedAt, deletedBy, state });
export const trashEntries: TrashEntry[] = [
  trashed("t1", "Projekte/Küche Lindqvist/Angebote/Alter Entwurf.pdf", "2026-12-02T07:40:00Z", "Jonas Kern"),
  trashed("t2", "Projekte/Bad Oswald/Alte Fotos", "2026-12-01T15:02:00Z", "Felix Thal", true),
  trashed("t3", "Projekte/Küche Lindqvist/Materialliste alt.xlsx", "2026-12-01T08:50:00Z", "Sami Yilmaz", false, "pending"),
  trashed("t4", "Projekte/Treppe Winter/Skizze Variante B.png", "2026-11-28T10:00:00Z", "Mira Sommer"),
  trashed("t5", "Vorlagen/Angebot Entwurf 3.docx", "2026-11-24T10:00:00Z", "Ada Renz"),
  trashed("t6", "Projekte/Küche Lindqvist/Rundgang alt.mp4", "2026-11-20T10:00:00Z", "Jonas Kern"),
];

const trashProps = (patch: Partial<FilesTrashProps>): FilesTrashProps => ({
  bases,
  issues: [],
  base: werkstatt,
  page: { entries: trashEntries, next: null },
  shareCount: 7,
  quick,
  now: fixtureNow,
  timeZone: "Europe/Berlin",
  ...patch,
});

const share = (
  id: string,
  title: string,
  patch: Partial<ShareView> & Pick<ShareView, "kind" | "items" | "scope" | "accessCount">,
): ShareView => ({
  id,
  passwordProtected: false,
  url: null,
  title,
  note: null,
  publicNote: null,
  base: { id: werkstatt.id, name: werkstatt.name, kind: werkstatt.kind },
  createdBy: "Mira Sommer",
  createdAt: "2026-12-01T09:00:00Z",
  expiresAt: null,
  state: "active",
  lastAccessedAt: null,
  maxFileSize: 0,
  maxTotalSize: 0,
  showUploadNames: false,
  ...patch,
});
const kitchen = "Projekte/Küche Lindqvist";
export const shareItems: ShareView[] = [
  share("s1", "Fotos für Werkstatt", { kind: "inbox", items: [], scope: `${kitchen}/Fotos Baustelle`, accessCount: 14 }),
  share("s2", "Front für Kundin", {
    kind: "download",
    items: [`${kitchen}/Ansicht Front Eiche.jpg`],
    scope: kitchen,
    accessCount: 3,
    expiresAt: "2026-12-15T12:00:00Z",
    publicNote: "Hier die Front in Eiche geölt, wie besprochen. Viele Grüße aus der Werkstatt.",
  }),
  share("s3", "Angebot Küche Lindqvist", {
    kind: "download",
    items: [`${kitchen}/Angebot 2026-118.pdf`],
    scope: kitchen,
    accessCount: 1,
    passwordProtected: true,
    expiresAt: "2026-12-05T10:00:00Z",
  }),
  share("s4", "Unterlagen Steuerberatung", {
    kind: "download",
    items: ["Büro/Steuer/Bilanz.pdf", "Büro/Steuer/Belege.pdf", "Büro/Steuer/Kasse.xlsx", "Büro/Steuer/Notizen.docx"],
    scope: "Büro/Steuer",
    accessCount: 0,
    passwordProtected: true,
    expiresAt: "2026-12-03T12:00:00Z",
  }),
  share("s5", "Pläne Hochschrank", {
    kind: "download",
    items: ["Projekte/Treppe Winter/Skizze Hochschrank.png"],
    scope: "Projekte/Treppe Winter",
    accessCount: 7,
    expiresAt: "2026-12-31T22:00:00Z",
  }),
  share("s6", "Rechnungen Lieferanten", { kind: "inbox", items: [], scope: "Büro/Eingang Rechnungen", accessCount: 52 }),
  share("s7", "Preisliste 2027", {
    kind: "download",
    items: ["Einkauf/Preisliste 2027.xlsx"],
    scope: "Einkauf",
    accessCount: 0,
    expiresAt: "2027-01-20T22:00:00Z",
  }),
  share("s8", "Aufmaß für Monteur", {
    kind: "download",
    items: [`${kitchen}/Aufmaß Küche Lindqvist.dxf`],
    scope: kitchen,
    accessCount: 4,
    state: "expired",
    expiresAt: "2026-11-30T22:00:00Z",
  }),
  share("s9", "Belege Oktober", { kind: "inbox", items: [], scope: "Büro/Belege Oktober", accessCount: 9, state: "revoked" }),
  share("s10", "Entwurf Bad", {
    kind: "download",
    items: ["Projekte/Bad Oswald/Entwurf.pdf"],
    scope: "Projekte/Bad Oswald",
    accessCount: 2,
    state: "expired",
    expiresAt: "2026-11-20T22:00:00Z",
  }),
  share("s11", "Fotos Abnahme", {
    kind: "download",
    items: ["Projekte/Treppe Winter/Abnahme"],
    scope: "Projekte/Treppe Winter",
    accessCount: 11,
    state: "revoked",
  }),
  share("s12", "Lohnliste", {
    kind: "download",
    items: ["Büro/Personal/Lohnliste Okt.xlsx"],
    scope: "Büro/Personal",
    accessCount: 1,
    state: "expired",
    expiresAt: "2026-11-02T22:00:00Z",
  }),
];

const day = (date: string, pages: number, downloads: number) => ({
  date: `${date}T00:00:00Z`,
  granularity: "day" as const,
  pages,
  pageNetworks: null,
  downloads,
  passwordFailed: 0,
  knownNetworks: null,
  overflow: false,
});
export const frontAccess: ShareAccessCounts = {
  from: "2026-11-03",
  to: "2026-12-02",
  timeline: { items: [day("2026-11-07", 1, 0), day("2026-11-12", 2, 1), day("2026-12-02", 2, 1)], next: null },
  pageNetworks: 2,
  pages: 5,
  downloads: 2,
  passwordFailed: 0,
  networks: { known: 2, incomplete: false, overflow: false, items: [], next: null, rolledUp: false },
};

const sharesProps = (patch: Partial<FilesSharesProps>): FilesSharesProps => ({
  bases,
  issues: [],
  page: { items: shareItems, next: null },
  shareCount: 7,
  quick,
  tab: "active",
  open: null,
  access: null,
  openEntries: [],
  q: "",
  now: fixtureNow,
  timeZone: "Europe/Berlin",
  ...patch,
});

export const trashStates: Record<string, () => FilesTrashProps> = {
  papierkorb: () => trashProps({}),
  "papierkorb-leer": () => trashProps({ page: { entries: [], next: null } }),
  // an entry whose former place nobody recorded
  "papierkorb-ohne-ort": () => trashProps({ page: { entries: [{ ...trashEntries[5]!, original: null }], next: null } }),
};
export const sharesStates: Record<string, () => FilesSharesProps> = {
  freigaben: () => sharesProps({}),
  "freigabe-ohne-ablage": () => sharesProps({ bases: [], open: shareItems[0]!, access: frontAccess }),
  "freigaben-ablagenfehler": () => sharesProps({ bases: null }),
  "freigabe-aufruffehler": () => sharesProps({ open: shareItems[1]!, access: null }),
  "freigabe-offen": () =>
    sharesProps({
      open: shareItems[1]!,
      access: frontAccess,
      openEntries: [
        {
          name: "Ansicht Front Eiche.jpg",
          path: `${kitchen}/Ansicht Front Eiche.jpg`,
          directory: false,
          size: 4_200_000,
          modified: "2026-12-01T08:00:00Z",
          revision: "r-front",
        },
      ],
    }),
  // a link with more than a window holds: four entries and a long note, so its page scrolls and its head goes away
  "freigabe-lang": () =>
    sharesProps({
      open: {
        ...shareItems[3]!,
        publicNote:
          "Hier die Unterlagen für den Jahresabschluss: die Bilanz, die Belege des vierten Quartals, das Kassenbuch und meine Notizen zu den offenen Posten. Die Belege sind nach Monat sortiert, die Kasse ist bis zum 30. November abgeschlossen. Bei Fragen zu einzelnen Buchungen rufen Sie gern in der Werkstatt an, am besten vormittags. Den Link gibt es bis morgen Mittag, danach schicke ich bei Bedarf einen neuen.",
      },
      access: frontAccess,
    }),
  "freigaben-suche": () => sharesProps({ q: "Angebot" }),
  "freigaben-beendet": () => sharesProps({ tab: "ended" }),
  "freigaben-leer": () => sharesProps({ page: { items: [], next: null }, shareCount: 0 }),
  "freigaben-kein-treffer": () => sharesProps({ q: "Lagerhalle" }),
};
