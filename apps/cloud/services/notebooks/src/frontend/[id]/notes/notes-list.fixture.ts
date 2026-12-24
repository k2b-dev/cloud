import { NOTES_PER_PAGE } from "../../../lib/notes-list";
import type { PageEditor, PageListEntry } from "../../../service/page-list";
import type { NotebookContext } from "../_components/sidebar/types";
import type { NotesState } from "./query";

/** Invented sample data for the notes list: render and browser tests. Times relative to a fixed now. */
export const NOTES_NOW = "2026-11-20T12:00:00.000Z";
const at = (hoursAgo: number) => new Date(Date.parse(NOTES_NOW) - hoursAgo * 3_600_000).toISOString();

const titles = [
  ["Tourenplanung KW 48", "Montag Nord, Dienstag Süd. Zwei Fahrer im Urlaub, Ersatz klären.", ["logistik", "planung"]],
  ["Lieferant Holzwerk Brandt", "Lieferzeit 3 Wochen, Mindestmenge 40 Platten, Ansprechpartner Herr Brandt.", ["lieferanten"]],
  ["Onboarding Lager", "Erster Tag: Schlüssel, Sicherheitsunterweisung, Scanner einrichten.", ["team", "onboarding"]],
  ["Preisliste 2027", "Neue Preise ab Januar, Rabattstaffel für Händler angepasst.", ["vertrieb"]],
  ["Retouren Oktober", "17 Retouren, davon 9 Transportschäden. Verpackung prüfen.", ["logistik", "qualität"]],
  ["Messe Leipzig", "Stand 4B, Aufbau Mittwoch, Prospekte bis Freitag bestellen.", ["vertrieb", "planung"]],
  ["Inventur Checkliste", "Zählteams, Zählzettel, Sperrlager, Abgleich mit dem Bestand.", ["lager"]],
  ["Besprechung Montag", "Krankenstand, Urlaubsplanung Dezember, neue Hubwagen.", ["team"]],
  ["Gabelstapler Wartung", "TÜV fällig im März, Batterie tauschen.", ["lager", "wartung"]],
  ["Kundenanfrage Kraus", "Sonderanfertigung 2,40 m, Angebot bis Donnerstag.", ["vertrieb"]],
] as const;

const people: PageEditor[] = [
  { kind: "user", id: "u-ada", name: "Ada Renz", avatarHash: null },
  { kind: "user", id: "u-jonas", name: "Jonas Kern", avatarHash: null },
  { kind: "user", id: "u-mira", name: "Mira Solberg", avatarHash: null },
  { kind: "user", id: "u-sami", name: "Sami Yilmaz", avatarHash: null },
  { kind: "service_account", id: "s-import", name: "Import Lager", avatarHash: null },
];
/** Who changed a note lately: one to all five people, the last one first, varied by the note's number. */
const editorsOf = (index: number): PageEditor[] =>
  Array.from({ length: ((index * 3) % 5) + 1 }, (_, offset) => people[(index + offset) % people.length]!);

/** Realistic notes: dense rows with previews and tags; `count` repeats them with numbered titles (the huge sample). */
export const sampleNotes = (count: number = titles.length): PageListEntry[] =>
  Array.from({ length: count }, (_, index) => {
    const [title, preview, tags] = titles[index % titles.length]!;
    const round = Math.floor(index / titles.length);
    return {
      shortId: `N${String(index).padStart(5, "0")}`,
      title: round === 0 ? title : `${title} (${round + 1})`,
      preview,
      tags: [...tags],
      createdAt: at(index * 7 + 30),
      updatedAt: at(index * 3 + 1),
      lockedAt: index === 3 ? at(100) : null,
      parentId: null,
      hasChildren: false,
      attachmentCount: index % 4,
      editors: index % 7 === 6 ? [] : editorsOf(index),
    };
  });

/** The worst case: a title without breaks, a preview of one long word, many tags, no preview. */
export const worstNotes = (): PageListEntry[] => [
  {
    shortId: "W00001",
    title: "Statikberechnungsnachweisprüfungsergebnisprotokollzusammenfassung_final_v12_wirklich_final",
    preview: "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichenherstellungsbetriebsleitungsassistenz".repeat(2),
    tags: ["a", "sehr-langer-tag-name-ohne-ende", "研究", "🧪"],
    createdAt: at(2),
    updatedAt: at(1),
    lockedAt: null,
    parentId: null,
    hasChildren: false,
    attachmentCount: 0,
    editors: Array.from({ length: 8 }, (_, index) => ({
      kind: "user" as const,
      id: `u-long-${index}`,
      name: index === 0 ? "Maximiliane Alexandra von Hohenzollern-Sigmaringen-Wittelsbach" : `Person ${index + 1}`,
      avatarHash: null,
    })),
  },
  {
    shortId: "W00002",
    title: "A",
    preview: null,
    tags: [],
    createdAt: at(900),
    updatedAt: at(800),
    lockedAt: null,
    parentId: null,
    hasChildren: false,
    attachmentCount: 0,
    editors: [],
  },
  {
    shortId: "W00003",
    title: "https://intranet.northwind-industries-holdings.example.com/lager/wareneingang/protokolle/2026/kw48/export?format=pdf",
    preview: null,
    tags: ["研究"],
    createdAt: at(30),
    updatedAt: at(3),
    lockedAt: at(3),
    parentId: null,
    hasChildren: false,
    attachmentCount: 0,
    editors: [
      { kind: "user", id: "u-li", name: "李小龍", avatarHash: null },
      { kind: "user", id: "u-jo", name: "Jo", avatarHash: null },
    ],
  },
  {
    shortId: "W00004",
    title: "🧪 Versuchsreihe Kühlhaus – Ergebnisse 研究 مختبر",
    preview: "Temperaturkurven",
    tags: ["🧪", "labor"],
    createdAt: at(60),
    updatedAt: at(24 * 400),
    lockedAt: null,
    parentId: null,
    hasChildren: false,
    attachmentCount: 0,
    editors: [
      {
        kind: "service_account",
        id: "s-import",
        name: "bartholomew.fitzgerald@northwind-industries-holdings.example.com",
        avatarHash: null,
      },
    ],
  },
  ...sampleNotes(),
];

/** Non-Latin text: Japanese, Chinese, Arabic (right to left) and Vietnamese titles, tags and people, one-letter names. */
export const intlNotes = (): PageListEntry[] =>
  (
    [
      [
        "倉庫の棚卸し手順書（二〇二六年度版・東京第三物流センター）",
        "棚番号ごとに数量を確認し、差異は担当者に報告する。",
        ["倉庫", "手順"],
        "山田太郎",
      ],
      ["供应商评估报告：华东区域冷链运输服务商综合比较", "交货准时率、温控记录和价格三项指标。", ["供应商"], "王小明"],
      [
        "خطة توزيع المستودع للربع الأول من العام القادم",
        "مراجعة المخزون الأسبوعية مع فريق النقل.",
        ["مستودع", "تخطيط"],
        "فاطمة الزهراء عبد الرحمن بن سعيد آل مكتوم",
      ],
      [
        "Kế hoạch kiểm kê kho hàng quý bốn năm hai nghìn không trăm hai mươi sáu",
        "Đếm hàng theo từng kệ, đối chiếu với sổ sách.",
        ["kho-hàng"],
        "Nguyễn Thị Phương Thảo",
      ],
      ["B", "X", ["x"], "Q"],
      ["🚚📦🧾", "😀", ["🚚"], "🙂"],
    ] as const
  ).map(([title, preview, tags, name], index) => ({
    shortId: `I${String(index).padStart(5, "0")}`,
    title,
    preview,
    tags: [...tags],
    createdAt: at(index * 5 + 20),
    updatedAt: at(index * 2 + 1),
    lockedAt: index === 2 ? at(4) : null,
    parentId: null,
    hasChildren: false,
    attachmentCount: 0,
    editors: [{ kind: "user" as const, id: `u-intl-${index}`, name, avatarHash: null }],
  }));

/** Filters and orders like `notebooksService.pages.list`; favorites are the notes with an even number. */
export const filterNotes = (all: PageListEntry[], state: NotesState, page: number, favorites: readonly string[]) => {
  const search = state.search?.toLowerCase();
  const tag = state.filters.tag;
  const favorite = state.filters.favorite;
  const rows = all
    .filter((note) => (favorite === undefined ? true : favorites.includes(note.shortId) === favorite))
    .filter((note) => !tag || note.tags.includes(tag))
    .filter((note) => !search || note.title.toLowerCase().includes(search) || (note.preview ?? "").toLowerCase().includes(search))
    .sort((left, right) => {
      const field = state.sort.field;
      const key = (entry: PageListEntry) =>
        field === "title"
          ? entry.title
          : field === "editor"
            ? entry.editors[0]?.name
            : field === "created"
              ? entry.createdAt
              : entry.updatedAt;
      const a = key(left),
        b = key(right);
      if (field === "editor" && (!a || !b)) return Number(!a) - Number(!b);
      const cmp = field === "attachments" ? left.attachmentCount - right.attachmentCount : (a ?? "").localeCompare(b ?? "", "de");
      return cmp * (state.sort.direction === "asc" ? 1 : -1) || left.title.localeCompare(right.title, "de");
    });
  return { total: rows.length, items: rows.slice((page - 1) * NOTES_PER_PAGE, page * NOTES_PER_PAGE) };
};

export const tagsOf = (all: PageListEntry[]) =>
  [...new Set(all.flatMap((note) => note.tags))]
    .sort()
    .map((tag) => ({ tag, count: all.filter((note) => note.tags.includes(tag)).length }));

/** A writer's context of the sample notebook "Lager & Logistik" (or a longer name) with a small tree. */
export const notesContext = (all: PageListEntry[], permission: "read" | "write" = "write", name = "Lager & Logistik"): NotebookContext => {
  const tree = all.slice(0, 6).map((note, index) => ({
    id: note.shortId,
    parentId: null,
    title: note.title,
    position: index + 1,
    hasChildren: false,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    lockedAt: note.lockedAt,
  }));
  return {
    notebook: {
      id: "Lager1",
      name,
      description: null,
      icon: "ti ti-forklift",
      homepageNoteId: null,
      defaultPresentationMode: "write",
      defaultNoteTitleTemplate: "",
      noteDeletePermission: "write",
      createdBy: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    sidebarTree: { total: all.length, levels: [{ parentId: null, total: tree.length, offset: 0, items: tree }], expandedIds: [] },
    sidebarList: null,
    selectedNoteId: null,
    userId: "user01",
    settings: { lastNoteId: null, richMode: "rich", treeSort: "title" },
    navigationHidden: false,
    fullWidth: false,
    permission,
    attachmentCount: 12,
    favoriteNoteIds: [],
    tags: tagsOf(all),
    pageTemplates: [],
    workspaceCursor: null,
    dateConfig: { locale: "de", timeZone: "Europe/Berlin" },
    sidebarFilter: {},
  };
};
