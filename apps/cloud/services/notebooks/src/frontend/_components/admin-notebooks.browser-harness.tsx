import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import AdminNotebooksScreen, { type AdminNotebookDetail, type AdminNotebookPrincipal, type AdminNotebookRow } from "./AdminNotebooksScreen";

/** The moment the invented activity was read; every relative time counts from it. */
const now = "2026-11-26T10:00:00.000Z";
const hoursAgo = (hours: number) => new Date(Date.parse(now) - hours * 3_600_000).toISOString();

/**
 * A notebook's changes on each of the last 30 days, invented but steady: a weekly rhythm at its own `level`, quiet at
 * the weekends, and nothing before the day it last went quiet (`quietFor` days ago).
 */
const changes = (index: number, level: number, quietFor = 0) =>
  Array.from({ length: 30 }, (_, day) => {
    const ago = 29 - day;
    if (ago < quietFor || level === 0) return 0;
    const weekend = (day + index) % 7 >= 5;
    return weekend ? ((day + index) % 3 === 0 ? 1 : 0) : Math.max(0, Math.round(level * (0.6 + ((day * 7 + index * 13) % 10) / 10)));
  });

/** Invented people and groups of an installation; a notebook's access takes them in turn. */
const principals: AdminNotebookPrincipal[] = [
  ...["Ada Renz", "Jana Berger", "Tom Ochs", "Lena Hartwig", "Mira Sander", "Sami Yilmaz", "Felix Thal", "Jonas Kern"].map(
    (name, index): AdminNotebookPrincipal => ({
      kind: "user",
      id: `00000000-0000-4000-a000-${String(index).padStart(12, "0")}`,
      name,
      avatarHash: null,
    }),
  ),
  { kind: "group", id: "00000000-0000-4000-b000-000000000001", name: "Lager", avatarHash: null },
  { kind: "group", id: "00000000-0000-4000-b000-000000000002", name: "Buchhaltung", avatarHash: null },
];
/** The worst case's people and groups: a name past 45 signs, one letter, Japanese, Arabic, Vietnamese and a long group. */
const worstPrincipals: AdminNotebookPrincipal[] = principals.map((principal, index) => {
  const name = [
    "Maximiliane Konstanze Freifrau von Hohenberg-Schwarzenfels",
    "Q",
    "山田 花子",
    "عبد الرحمن بن محمد الهاشمي",
    "Nguyễn Thị Phương Thảo",
  ][index];
  if (name) return { ...principal, name };
  return principal.kind === "group" ? { ...principal, name: "Arbeitsgruppe Qualitätssicherung Wareneingang Standort Nord" } : principal;
});
/** Who an invented notebook's access takes in turn: the worst notebooks (`wc…`) take the worst people. */
const castOf = (shortId: string) => (shortId.startsWith("wc") ? worstPrincipals : principals);
/** The first who have access, people first, as the server sends them. */
const accessOf = (index: number, count: number, cast: AdminNotebookPrincipal[]) =>
  Array.from({ length: Math.min(3, count) }, (_, place) => cast[(index * 3 + place) % cast.length]!).sort(
    (a, b) => Number(a.kind !== "user") - Number(b.kind !== "user"),
  );

type Fixture = AdminNotebookRow & { changesPerDay: number[]; description: string | null };
type Tuple = readonly [string, string | null, number, number, number, number, number | null];
const fixtures = (tuples: readonly Tuple[], prefix: string): Fixture[] =>
  tuples.map(([name, icon, permissionCount, noteCount, level, quietFor, lastHours], index) =>
    withChanges({
      id: `${prefix === "8000" ? "nb" : "wc"}${String(index).padStart(4, "0")}`,
      name,
      icon,
      permissionCount,
      noteCount,
      lastActivityAt: lastHours === null ? null : hoursAgo(lastHours),
      access: accessOf(index, permissionCount, prefix === "8000" ? principals : worstPrincipals),
      // "Ein Eintrag": exactly one change, today
      changesPerDay: name === "Ein Eintrag" ? [...Array(29).fill(0), 1] : changes(index, level, quietFor),
      description: index % 3 === 0 ? "Abläufe, Stationen und Schichten, gepflegt vom Team." : null,
    }),
  );
/** A row's changes of 30 days, as the loader sums them from the same statement. */
function withChanges(row: Omit<Fixture, "changes">): Fixture {
  return { ...row, changes: row.changesPerDay.reduce((sum, value) => sum + value, 0) };
}

/** Invented notebooks: enough to fill a page, with one that nobody can reach and some gone quiet. */
const rows = fixtures(
  [
    ["Handbuch Lager", "ti ti-forklift", 6, 148, 9, 0, 2],
    ["Projekt Hallenumbau", "ti ti-building", 4, 63, 6, 0, 5],
    ["Einkauf 2027", "ti ti-shopping-cart", 3, 41, 3, 0, 26],
    ["Onboarding", "ti ti-school", 12, 27, 2, 0, 50],
    ["Altes Wiki", "ti ti-archive", 0, 312, 0, 0, 24 * 212],
    ["Qualitätssicherung", "ti ti-checklist", 5, 86, 4, 0, 4],
    ["Fuhrpark", "ti ti-truck", 2, 19, 1, 3, 24 * 3 + 2],
    ["Team Vertrieb", "ti ti-users", 7, 104, 7, 0, 1],
    ["Buchhaltung", "ti ti-calculator", 4, 58, 3, 0, 20],
    ["Personal", "ti ti-id-badge", 3, 35, 1, 6, 24 * 6 + 4],
    ["IT-Betrieb", "ti ti-server", 6, 77, 5, 0, 3],
    ["Marketing", "ti ti-speakerphone", 5, 44, 2, 0, 28],
    ["Kundendienst", "ti ti-headset", 9, 129, 8, 0, 1],
    ["Arbeitssicherheit", "ti ti-shield-check", 8, 22, 1, 12, 24 * 12],
    ["Lieferantenbewertung", "ti ti-star", 2, 12, 0, 0, 24 * 48],
    ["Messe 2027", "ti ti-presentation", 4, 31, 3, 0, 7],
    ["Produktion Linie 2", "ti ti-settings-automation", 6, 93, 6, 0, 2],
    ["Reisekosten", "ti ti-plane", 3, 9, 0, 0, 24 * 95],
    ["Betriebsrat", "ti ti-gavel", 2, 26, 1, 9, 24 * 9 + 6],
    ["Nachhaltigkeit", "ti ti-leaf", 3, 15, 0, 0, 24 * 61],
    ["Ideen", "ti ti-bulb", 11, 54, 2, 0, 30],
    ["Recht", "ti ti-scale", 2, 18, 0, 0, null],
    ["Standort Nord", "ti ti-map-pin", 4, 23, 1, 2, 24 * 2 + 3],
    ["Archiv 2025", "ti ti-box", 1, 402, 0, 0, 24 * 330],
  ],
  "8000",
);

/**
 * `?data=worst`: the worst an installation realistically holds, spread over the first rows: a name at the API's limit
 * of 120 signs, an address as a name, one letter, emoji, Japanese, Arabic and Vietnamese, the worst people (above), five-digit access counts and notes, a
 * notebook whose activity reaches back to no event and has no icon, and figures in the ten thousands.
 */
const worstRows = fixtures(
  [
    [
      "Qualitätsmanagementhandbuch für die Zertifizierung nach DIN EN ISO 9001:2015 – Standort Nord, Werk II, Halle 3 (Entw.)",
      "ti ti-checklist",
      14,
      1048,
      40,
      0,
      1,
    ],
    ["https://wiki.northwind-industries-holdings.example.com/spaces/QM/pages/migration", "ti ti-world", 3, 77, 6, 0, 3],
    ["Q", "ti ti-letter-q", 1, 1, 1, 0, 26],
    ["🚀🎉 Launch Q1 🎯", "ti ti-rocket", 6, 18, 9, 0, 2],
    ["製品開発ロードマップ 2027 – 第三四半期の計画と課題", "ti ti-map", 4, 230, 3, 0, 50],
    ["دليل الموظفين الجدد", "ti ti-book", 0, 0, 0, 0, 24 * 400],
    ["Alle Mitarbeitenden", "ti ti-users", 12480, 48213, 18000, 0, 0],
    ["Sổ tay quy trình nhập kho và kiểm tra chất lượng", "ti ti-notebook", 5, 64, 2, 0, 9],
    ["Ein Eintrag", null, 1, 1, 0, 0, 3],
  ],
  "9000",
);

/** The figures as the server counts them over the given notebooks: the counts of the views. */
const summaryOf = (of: Fixture[]) => ({
  total: of.length,
  orphaned: of.filter((row) => row.permissionCount === 0).length,
  active: of.filter((row) => row.changesPerDay.some((value) => value > 0)).length,
});
/** The worst case's installation: tens of thousands of notebooks. */
const worstSummary = { total: 12847, orphaned: 1204, active: 9302 };
/** The rows of a view, as the server filters them: nobody can reach them, or no change in the window. */
const inView = (of: Fixture[], view: string | null) =>
  view === "noaccess"
    ? of.filter((row) => row.permissionCount === 0)
    : view === "quiet"
      ? of.filter((row) => !row.changesPerDay.some((value) => value > 0))
      : of;

/** What the server sends for the open notebook (`?open=`): its access, who writes in it and its history. */
/** `historyVisible: false`: the reader holds no grant on the notebook, so its history (which names notes) stays out. */
const detailOf = (row: Fixture | undefined, historyVisible = true): AdminNotebookDetail | undefined => {
  if (!row) return undefined;
  const index = Number(row.id.slice(2));
  const cast = castOf(row.id);
  const people = cast.filter((principal) => principal.kind === "user");
  const access: AdminNotebookDetail["access"] = Array.from({ length: Math.min(row.permissionCount, 6) }, (_, place) => ({
    principal: cast[(index * 3 + place) % cast.length]!,
    permission: place === 0 ? "admin" : place % 2 ? "write" : "read",
  }));
  // "Handbuch Lager" also has an entry that gives nothing now
  if (row.id === "nb0000")
    access[5] = {
      principal: { kind: "service_account", id: "00000000-0000-4000-8000-00000000a11e", name: "Nachtimport", avatarHash: null },
      permission: "write",
      atRest: true,
    };
  // a busy notebook has its regular writers; one with a single change (or none known) has one writer or none
  const total = row.changesPerDay.reduce((sum, value) => sum + value, 0);
  const writers =
    total > 10
      ? people
          .slice(0, 4)
          .map((person, place) => ({ ...person, changes: [42, 17, 6, 1][place]!, lastAt: hoursAgo([2, 5, 30, 200][place]!) }))
      : total > 0
        ? [{ ...people[1]!, changes: total, lastAt: row.lastActivityAt ?? hoursAgo(1) }]
        : [];
  const notes = ["Wareneingang", "Schichtplan Dezember", "Inventur 2026", "Stapler-Einweisung"];
  return {
    shortId: row.id,
    name: row.name,
    icon: row.icon,
    description: row.description ?? (row.permissionCount === 0 ? "Abgelöst durch das neue Handbuch, seit April unverändert." : null),
    createdAt: "2025-10-02T08:00:00.000Z",
    noteCount: row.noteCount,
    lastActivityAt: row.lastActivityAt,
    changesPerDay: row.changesPerDay,
    access,
    accessTotal: row.permissionCount,
    historyVisible,
    writers,
    history: !historyVisible
      ? []
      : writers.length > 1
        ? [
            ["note.edited", 0, 2],
            ["comment.created", 1, 5],
            ["note.created", 0, 26],
            ["note.edited", 2, 30],
            ["callout.changed", 3, 200],
          ].map(([action, who, hours], place) => ({
            id: String(place),
            actor: people[who as number]!,
            action: action as string,
            subject: action === "callout.changed" ? "Rezept" : notes[place % notes.length]!,
            at: hoursAgo(hours as number),
          }))
        : row.lastActivityAt === null
          ? []
          : [{ id: "0", actor: writers[0] ?? people[4]!, action: "note.edited", subject: notes[0]!, at: row.lastActivityAt }],
  };
};

const root = document.getElementById("root");
if (root) {
  const params = new URLSearchParams(location.search);
  const locale = params.get("lang") === "en" ? "en" : "de";
  const empty = params.get("empty") === "1";
  const data = params.get("data");
  document.documentElement.lang = locale;
  // `?data=one`: an installation with one notebook, every count at 1
  const all = empty ? [] : data === "worst" ? worstRows : data === "one" ? worstRows.slice(-1) : rows;
  const viewParam = params.get("view");
  const view = viewParam === "noaccess" || viewParam === "quiet" ? viewParam : undefined;
  const multiple = params.get("pages") === "2";
  const page = params.get("page") === "2" ? 2 : 1;
  const shown = multiple
    ? Array.from({ length: page === 2 ? 24 : 100 }, (_, i) => {
        const index = (page - 1) * 100 + i;
        return { ...rows[0]!, id: "nb" + String(index).padStart(4, "0"), name: "Archiv " + index };
      })
    : inView(all, view ?? null);
  render(
    () => (
      <LocaleProvider locale={locale}>
        <AdminNotebooksScreen
          nav={{
            title: "Administration",
            icon: "settings",
            groups: [
              {
                label: "Apps",
                items: [
                  { label: "Mail", icon: "mail", href: "/admin/mail" },
                  { label: "Notizbücher", icon: "note", href: "/admin/notebooks", current: true },
                  { label: "Dateien", icon: "folder", href: "/admin/files" },
                ],
              },
            ],
          }}
          color="#eab308"
          initial={{ items: shown, page, total: multiple ? 124 : shown.length, hasMore: multiple && page === 1 }}
          search={params.get("search") ?? ""}
          view={view}
          summary={data === "worst" ? worstSummary : summaryOf(all)}
          // `?history=hidden`: the reader holds no grant on the open notebook
          detail={detailOf(
            all.find((row) => row.id === params.get("open")),
            params.get("history") !== "hidden",
          )}
          dateConfig={{ timeZone: "Europe/Berlin", locale, firstDayOfWeek: 1 }}
          now={now}
        />
      </LocaleProvider>
    ),
    root,
  );
}
