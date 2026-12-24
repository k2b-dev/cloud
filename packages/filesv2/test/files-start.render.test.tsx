import { describe, expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { ActivityInput, type ActivityPage } from "../src/activity-contracts";
import type { BaseSummary, BasesResult, MarkedEntry } from "../src/contracts";
import { testActor, testCall } from "./files-call";
import { current, entry } from "./history-fixtures";

await import("./solid-ssr-preload");

const { default: FilesStart } = await import("../src/frontend/start/FilesStart.island");
const { entrySign } = await import("../src/frontend/v2/entry-sign");
const { FAVORITES_ROW } = await import("../src/frontend/start/start-model");
const { loadStart, recentRows } = await import("../src/frontend/start/start-page");
const { startMessages, startName } = await import("../src/frontend/start/start-messages");
const { leavesWorkspace, showsStart, startRedirect } = await import("../src/frontend/urls");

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
const werkstatt = base("b-werk", "werkstatt");
const mark = (path: string, markedAt: string, directory = false): MarkedEntry => ({
  base: { id: werkstatt.id, name: werkstatt.name, kind: "groups", area: "cloud" },
  entry: { name: path.split("/").at(-1)!, path, directory, size: 1024, modified: markedAt },
  markedAt,
});
type Row = NonNullable<Parameters<typeof FilesStart>[0]["recent"]>[number];
const row = (path: string, time: string, directory = false, what = "opened"): Row => {
  const { base, entry } = mark(path, time, directory);
  return { base, entry, what, time };
};

const render = (props: Partial<Parameters<typeof FilesStart>[0]> = {}) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(FilesStart, {
          bases: [base("b-home", "mira", "users"), werkstatt],
          issues: [],
          favorites: [],
          favoriteCount: 0,
          allFavorites: false,
          recent: [],
          changesFailed: false,
          shareCount: null,
          quick: [],
          now: "2026-12-02T15:00:00.000Z",
          timeZone: "Europe/Berlin",
          ...props,
        });
      },
    }),
  );

/** The markup without the hydration marks between its parts. */
const bare = (html: string) => html.replace(/<!--[^>]*-->/g, "");
const page = (items: ActivityPage["items"]): ActivityPage => ({
  items,
  next: null,
  visibleCount: items.length,
  batches: [],
  exhausted: true,
  scanLimitReached: false,
  searchLimitReached: false,
});
/** A service as the loader uses it; Activity checks its input against the reader's own schema. */
const service = (
  patch: {
    bases?: BasesResult;
    own?: ActivityPage;
    recent?: MarkedEntry[];
    failMarks?: boolean;
    failShares?: boolean;
    failOwn?: boolean;
  } = {},
) => {
  const asked: unknown[] = [];
  return {
    asked,
    bases: async () => patch.bases ?? { items: [werkstatt], issues: [], editor: null },
    startMarks: async () => {
      if (patch.failMarks) throw new Error("unavailable");
      return { favorites: [], favoriteCount: 0, recent: patch.recent ?? [] };
    },
    activity: async (_call: unknown, input: unknown) => {
      const parsed = ActivityInput.parse(input);
      asked.push(parsed);
      if (patch.failOwn) throw new Error("unavailable");
      return patch.own ?? page([]);
    },
    quickAccess: async () => [{ baseId: "b", path: "Projekte/Halle", name: "Halle" }],
    activeShareCount: async () => {
      if (patch.failShares) throw new Error("unavailable");
      return 12;
    },
  };
};
const call = testCall(testActor);

describe("Zuletzt, the start of Files", () => {
  test("only an address without storage, folder, file, search or view starts there", () => {
    expect(showsStart(new URLSearchParams())).toBe(true);
    expect(showsStart(new URLSearchParams("favorites=all"))).toBe(true);
    for (const query of ["base=b", "path=a", "file=a.pdf", "view=activity", "view=shares", "q=angebot"])
      expect(showsStart(new URLSearchParams(query))).toBe(false);
  });

  test("the favorites page and unknown views lead to Zuletzt; the old workspace never draws them", () => {
    expect(startRedirect(new URLSearchParams("view=favorites"))).toBe("/app/filesv2?favorites=all");
    expect(startRedirect(new URLSearchParams("view=foo"))).toBe("/app/filesv2");
    expect(startRedirect(new URLSearchParams("view=foo&base=b&path=a"))).toBe("/app/filesv2?base=b&path=a");
    for (const view of ["activity", "shares", "trash", "edit", "recent"])
      expect(startRedirect(new URLSearchParams(`view=${view}`))).toBeNull();
    expect(leavesWorkspace(new URLSearchParams("view=favorites"))).toBe(true);
    expect(leavesWorkspace(new URLSearchParams("view=foo&base=b"))).toBe(true);
    expect(leavesWorkspace(new URLSearchParams("base=b"))).toBe(false);
  });

  test("the favorites stand as tiles in one row with their pictures, counted, with a way to all of them", () => {
    const favorites = Array.from({ length: FAVORITES_ROW + 1 }, (_, index) => mark(`Projekte/Datei ${index}.pdf`, "2026-12-01T10:00:00Z"));
    // more than the row: only the row and one more were checked, so neither head nor link carries a number
    const html = render({ favorites, favoriteCount: null });
    expect(html.match(/class="fz-tile"/g)?.length).toBe(FAVORITES_ROW);
    expect(html).toContain('href="/app/filesv2?favorites=all"');
    expect(bare(html)).toContain(">Alle anzeigen<");
    expect(bare(html)).not.toMatch(/Favoriten\s*<em>/);
    // all of them fit the row: the number is exact, and no link is needed
    const few = render({ favorites: favorites.slice(0, 4), favoriteCount: 4 });
    expect(bare(few)).toMatch(/Favoriten\s*<em>4<\/em>/);
    expect(bare(few)).not.toContain(">Alle anzeigen<");
    // a PDF shows its first page from the preview service, versioned; a file the service does not draw keeps its sign
    expect(html).toContain(
      'src="/api/filesv2/bases/b-werk/preview?path=Projekte%2FDatei+0.pdf&amp;rev=fs%3A2026-12-01T10%3A00%3A00Z%3A1024&amp;size=small"',
    );
    expect(render({ favorites: [mark("Aufmaß.dxf", "2026-12-01T10:00:00Z")], favoriteCount: 1 })).not.toContain("/preview?");
    const all = render({ favorites, favoriteCount: FAVORITES_ROW + 1, allFavorites: true });
    expect(bare(all)).toMatch(new RegExp(`Favoriten\\s*<em>${FAVORITES_ROW + 1}</em>`));
    expect(all.match(/class="fz-tile"/g)?.length).toBe(FAVORITES_ROW + 1);
    expect(all).toContain("Weniger anzeigen");
    // only the first row beside "Alle n anzeigen" may give way on the phone; the list of all never hides a favorite
    expect(html).toContain("data-first-row");
    expect(all).not.toContain("data-first-row");
  });

  test("the page of every favorite is called so: in the sidebar, for assistive technology and in the browser's tab", () => {
    const current = (html: string) =>
      bare(html)
        .match(/<a[^>]*aria-current="page"[^>]*>[\s\S]*?<\/a>/g)
        ?.map((link) => link.replace(/<[^>]*>/g, ""));
    const areas = (html: string) =>
      [...html.matchAll(/data-k2-part="(?:Pane|Canvas)"[^>]*aria-label="([^"]*)"/g)].map(([, label]) => label);
    const { t } = startMessages.resolve(["de"]);
    for (const [allFavorites, name] of [
      [true, "Favoriten"],
      [false, "Zuletzt"],
    ] as const) {
      const html = render({ allFavorites });
      expect(new Set(current(html))).toEqual(new Set([name]));
      expect(areas(html)).toEqual([name, name]);
      expect(startName(t, allFavorites)).toBe(name);
    }
  });

  test("what was opened or changed stands by day in the person's zone with what was done; a file opens beside its folder", () => {
    const html = render({
      recent: [
        row("Projekte/Küche/Ansicht Front Eiche.jpg", "2026-12-02T09:02:00Z"),
        row("Projekte/Küche/Materialliste.xlsx", "2026-12-01T22:30:00Z", false, "file.edit"),
        row("Angebote", "2026-11-30T08:05:00Z", true),
      ],
    });
    expect(html).toContain('<span class="fz-what">bearbeitet</span>');
    // the place leads with its storage's sign, a group here
    expect(bare(html)).toMatch(/<span class="fz-place"><i class="ti ti-users k2-icon"/);
    // the phone's one line: what, when, the folder
    expect(html).toContain("geöffnet · 10:02 · Küche");
    expect(html).toContain("/api/filesv2/bases/b-werk/preview?path=Projekte%2FK%C3%BCche%2FAnsicht+Front+Eiche.jpg");
    const today = html.indexOf("Heute");
    const yesterday = html.indexOf("Gestern");
    expect(today).toBeGreaterThan(-1);
    expect(yesterday).toBeGreaterThan(today);
    // 22:30 UTC on 1.12. is 23:30 in Berlin, still yesterday; 08:05 UTC on 30.11. stands under its weekday
    expect(html).toContain("23:30");
    expect(html).toMatch(/Montag, 30\.11\./);
    expect(html).toContain(
      `href="/app/filesv2?base=b-werk&amp;path=Projekte%2FK%C3%BCche&amp;file=Projekte%2FK%C3%BCche%2FAnsicht+Front+Eiche.jpg"`,
    );
    expect(html).toContain(`href="/app/filesv2?base=b-werk&amp;path=Angebote"`);
    expect(html).toContain("Werkstatt › Küche");
  });

  test("yesterday is the calendar day before, also right after both clock changes", () => {
    // 30.03.2026 00:30 in Berlin, the night after the 23-hour day: 24 hours back would be 28.03.
    const spring = render({ now: "2026-03-29T22:30:00.000Z", recent: [row("Projekte/a.pdf", "2026-03-29T10:00:00Z")] });
    expect(spring).toContain("Gestern");
    // 25.10.2026 23:30 in Berlin, late on the 25-hour day: 24 hours back is still 25.10., yesterday is 24.10.
    const autumn = render({ now: "2026-10-25T22:30:00.000Z", recent: [row("Projekte/a.pdf", "2026-10-24T12:00:00Z")] });
    expect(autumn).toContain("Gestern");
  });

  test("each part says when it is empty; a storage area that failed says so", () => {
    const html = render({ issues: [{ area: "freeipa", code: "unavailable" }] });
    // the favorites are one section of the page: one quiet line under their heading; the page's own place has the motif
    expect(html).toContain("Markiere Dateien oder Ordner in ihren Details mit dem Stern.");
    expect(html).toContain("Dateien, die du öffnest oder herunterlädst, erscheinen hier.");
    expect(html.match(/data-k2-part="Illustration"/g)).toHaveLength(1);
    expect(html).toContain("Deine FreeIPA-Ablagen sind gerade nicht erreichbar und fehlen unten.");
  });

  test("the sidebar keeps the personal activity link, without a second feed", () => {
    const html = render({ shareCount: 12 });
    // "Neu" leads to the person's own storage, the trash to the trash of every storage; the shares carry their count
    expect(html).toContain('href="/app/filesv2?base=b-home"');
    expect(html).toContain('href="/app/filesv2?view=trash"');
    expect(html).toContain("data-primary");
    expect(html).toContain("Papierkorb");
    expect(bare(html)).toMatch(/Freigaben[\s\S]{0,200}>12</);
    expect(html).toContain("Zuletzt");
    expect(html).toContain("Persönlich");
    expect(html).toContain('href="/app/filesv2?view=shares"');
    expect(html).toContain("view=activity");
    expect(html).not.toContain("Neu von anderen");
  });

  test("without a personal storage there is no 'Neu', never another storage in its place; the trash stays", () => {
    const machine: BaseSummary = { ...base("b-robot", "robot", "users"), owner: { name: "Scanner", kind: "agent" } };
    for (const bases of [[werkstatt], [machine, werkstatt]]) {
      const html = render({ bases });
      expect(html).not.toContain("data-primary");
      // the trash shows the trash of the storages there are, one at a time
      expect(html).toContain('href="/app/filesv2?view=trash"');
    }
  });

  test("Recent only requests personal activity and works when one part fails", async () => {
    const reads = service({ own: page([]) });
    const options = { now: "2026-03-29T22:30:00.000Z", timeZone: "Europe/Berlin", allFavorites: false };
    const loaded = await loadStart(call, options, reads);
    expect(reads.asked).toEqual([{ actor: "me", scope: "item", limit: 50 }]);
    expect(loaded?.shareCount).toBe(12);
    expect(loaded).not.toHaveProperty("news");
    expect(loaded?.recent).toEqual([]);
    const failing = await loadStart(
      call,
      options,
      service({ failMarks: true, bases: { items: [werkstatt], issues: [{ area: "freeipa", code: "unavailable" }], editor: null } }),
    );
    expect(failing?.recent).toBeNull();
    expect(failing?.favorites).toBeNull();
    // one read brings favorites and opened files: its failure says so once, never as two empty lists
    const lost = render(failing!);
    expect(lost).toContain("Deine Favoriten und letzten Dateien konnten nicht geladen werden.");
    expect(lost).toContain("Erneut versuchen");
    expect(lost.match(/data-k2-part="Illustration"/g)).toHaveLength(1);
    expect(lost).not.toContain("Markiere Dateien oder Ordner");
    expect(lost).not.toContain("erscheinen hier");
    expect(failing?.issues).toEqual([{ area: "freeipa", code: "unavailable" }]);
    expect((await loadStart(call, options, service({ failShares: true })))?.shareCount).toBeNull();
    // Own changes that could not be read are said to be missing; the opened files stay, and an empty list claims nothing.
    const partly = await loadStart(call, options, service({ failOwn: true, recent: [mark("Aufmaß.dxf", "2026-12-01T10:00:00Z")] }));
    expect(partly).toMatchObject({ changesFailed: true, recent: [{ what: "opened" }] });
    expect(render({ recent: partly!.recent, changesFailed: true })).toContain("Deine letzten Änderungen ließen sich nicht laden.");
    const nothing = render({ recent: [], changesFailed: true });
    expect(nothing).toContain("Deine letzten Änderungen konnten nicht geladen werden.");
    expect(nothing).not.toContain("erscheinen hier");
    expect(await loadStart(call, options, service({ bases: { items: [], issues: [], editor: null } }))).toBeNull();
  });

  test("a row says the newer of opening and one's own change; trashed and unreachable things stay out", () => {
    const vertrieb = { ...werkstatt, id: "cloud:groups:vertrieb", name: "vertrieb" };
    const opened = {
      ...mark("Angebote/a.pdf", "2026-12-02T09:00:00Z"),
      base: { id: vertrieb.id, name: "vertrieb", kind: "groups" as const, area: "cloud" as const },
    };
    const edited = entry({
      action: "file.edit",
      time: "2026-12-02T10:00:00.000Z",
      after: current("groups/vertrieb/Angebote/a.pdf", { relativePath: "Angebote/a.pdf", directory: false }),
    });
    const older = entry({ ...edited, time: "2026-12-02T08:00:00.000Z" });
    const trashed = entry({ ...edited, action: "item.trash", time: "2026-12-02T11:00:00.000Z" });
    const elsewhere = entry({ ...edited, after: current("groups/vertrieb/b.pdf", { directory: false }) });
    expect(recentRows([opened], [edited, trashed, elsewhere], [vertrieb]).map((item) => [item.entry.path, item.what])).toEqual([
      ["Angebote/a.pdf", "file.edit"],
    ]);
    expect(recentRows([opened], [older], [vertrieb]).map((item) => item.what)).toEqual(["opened"]);
    // a saved file reads as downloaded, in its row and in the phone's line
    const saved = { ...opened, kind: "downloaded" as const };
    expect(recentRows([saved], [older], [vertrieb]).map((item) => item.what)).toEqual(["downloaded"]);
    const html = render({ recent: recentRows([saved], [], [vertrieb]) });
    expect(html).toContain('<span class="fz-what">heruntergeladen</span>');
    // a change in a storage the person no longer reaches has no row
    expect(recentRows([], [edited], [werkstatt])).toEqual([]);
    // an upload whose file someone trashed since would lead to "not found": the reader found its place empty
    const uploaded = current("groups/vertrieb/Angebote/b.pdf", { relativePath: "Angebote/b.pdf", directory: false });
    if (uploaded.visibility !== "full") throw new Error("Expected full fixture");
    const lost = entry({ ...edited, action: "file.upload", after: { ...uploaded, source: "snapshot", gone: true } });
    expect(recentRows([], [edited, lost], [vertrieb]).map((item) => item.entry.path)).toEqual(["Angebote/a.pdf"]);
  });

  test("an administrator's own changes, which Activity gives as snapshots naming their storage, have their rows", async () => {
    const vertrieb = { ...werkstatt, id: "cloud:groups:vertrieb", name: "vertrieb" };
    // as the reader projects an administrator's rows: source "snapshot", the storage named by its current binding
    const side = current("groups/vertrieb/Angebote/a.pdf", { relativePath: "Angebote/a.pdf", directory: false });
    const adminOwn = entry({
      action: "file.edit",
      time: "2026-12-02T10:00:00.000Z",
      after: { ...side, source: "snapshot" } as typeof side,
    });
    const loaded = await loadStart(
      call,
      { now: "2026-12-02T15:00:00.000Z", timeZone: "Europe/Berlin", allFavorites: false },
      service({ bases: { items: [vertrieb], issues: [], editor: null }, own: page([adminOwn]) }),
    );
    expect(loaded?.recent?.map((item) => [item.base.id, item.entry.path, item.what])).toEqual([
      ["cloud:groups:vertrieb", "Angebote/a.pdf", "file.edit"],
    ]);
  });

  test("a thing's sign follows its kind", () => {
    expect(entrySign({ name: "Angebot.pdf", directory: false })).toMatchObject({ icon: "file-type-pdf", kind: "PDF" });
    expect(entrySign({ name: "Fotos", directory: true })).toMatchObject({ icon: "folder" });
    expect(entrySign({ name: "README", directory: false })).toMatchObject({ icon: "file" });
  });
});
