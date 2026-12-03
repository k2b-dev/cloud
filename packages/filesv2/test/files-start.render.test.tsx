import { describe, expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { ActivityInput, type ActivityPage } from "../src/activity-contracts";
import type { BaseSummary, BasesResult, MarkedEntry } from "../src/contracts";
import { testActor, testCall } from "./files-call";
import { current, entry } from "./history-fixtures";

await import("./solid-ssr-preload");

const { default: FilesStart, entrySign, FAVORITES_ROW } = await import("../src/frontend/start/FilesStart.island");
const { loadStart, startOfYesterday, toNews } = await import("../src/frontend/start/start-page");
const { leavesWorkspace, parseActivityFilters, showsStart, startRedirect } = await import("../src/frontend/urls");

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

const render = (props: Partial<Parameters<typeof FilesStart>[0]> = {}) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(FilesStart, {
          bases: [base("b-home", "mira", "users"), werkstatt],
          issues: [],
          favorites: [],
          allFavorites: false,
          recent: [],
          news: [],
          now: "2026-12-02T15:00:00.000Z",
          timeZone: "Europe/Berlin",
          ...props,
        });
      },
    }),
  );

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
const service = (patch: { bases?: BasesResult; activity?: ActivityPage; failMarks?: boolean } = {}) => {
  const asked: unknown[] = [];
  return {
    asked,
    bases: async () => patch.bases ?? { items: [werkstatt], issues: [], editor: null },
    startMarks: async () => {
      if (patch.failMarks) throw new Error("unavailable");
      return { favorites: [], recent: [] };
    },
    activity: async (_call: unknown, input: unknown) => {
      asked.push(ActivityInput.parse(input));
      return patch.activity ?? page([]);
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

  test("the favorites stand as tiles in one row, with a way to all of them", () => {
    const favorites = Array.from({ length: FAVORITES_ROW + 1 }, (_, index) => mark(`Projekte/Datei ${index}.pdf`, "2026-12-01T10:00:00Z"));
    const html = render({ favorites });
    expect(html.match(/class="fz-tile"/g)?.length).toBe(FAVORITES_ROW);
    expect(html).toContain('href="/app/filesv2?favorites=all"');
    expect(html).toContain("Alle anzeigen");
    // the number of all favorites is read only when all are shown
    expect(html).not.toContain(`<em>${FAVORITES_ROW + 1}</em>`);
    const all = render({ favorites, allFavorites: true });
    expect(all.match(/class="fz-tile"/g)?.length).toBe(FAVORITES_ROW + 1);
    expect(all).toContain("Weniger anzeigen");
  });

  test("what was opened stands by day in the person's zone, a file opens beside its folder", () => {
    const html = render({
      recent: [
        mark("Projekte/Küche/Ansicht Front Eiche.jpg", "2026-12-02T09:02:00Z"),
        mark("Projekte/Küche/Materialliste.xlsx", "2026-12-01T22:30:00Z"),
        mark("Angebote", "2026-11-30T08:05:00Z", true),
      ],
    });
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
    const spring = render({ now: "2026-03-29T22:30:00.000Z", recent: [mark("Projekte/a.pdf", "2026-03-29T10:00:00Z")] });
    expect(spring).toContain("Gestern");
    expect(startOfYesterday(new Date("2026-03-29T22:30:00.000Z"), "Europe/Berlin").toISOString()).toBe("2026-03-28T23:00:00.000Z");
    // 26.10.2026 23:30 in Berlin, the day after the 25-hour day
    const autumn = render({ now: "2026-10-26T22:30:00.000Z", recent: [mark("Projekte/a.pdf", "2026-10-25T12:00:00Z")] });
    expect(autumn).toContain("Gestern");
    expect(startOfYesterday(new Date("2026-10-26T22:30:00.000Z"), "Europe/Berlin").toISOString()).toBe("2026-10-24T23:00:00.000Z");
  });

  test("each part says when it is empty or could not be read; a storage area that failed says so", () => {
    const html = render({ recent: null, news: null, issues: [{ area: "freeipa", code: "unavailable" }] });
    expect(html).toContain("Noch keine Favoriten");
    expect(html).toContain("Die zuletzt geöffneten Dateien ließen sich nicht laden.");
    expect(html).toContain("Was andere geändert haben, ließ sich nicht laden.");
    expect(html).toContain("Deine FreeIPA-Ablagen sind gerade nicht erreichbar und fehlen unten.");
    expect(render({ news: [] })).toContain("Seit gestern hat niemand sonst etwas in deinen Ablagen geändert.");
  });

  test("the sidebar names the start current and lists the storages; Activity of everyone opens without 400", () => {
    const html = render();
    expect(html).toContain("Zuletzt");
    expect(html).toContain("Persönlich");
    expect(html).toContain('href="/app/filesv2?view=shares"');
    const all = html.match(/href="(\/app\/filesv2\?view=activity)"/)?.[1];
    expect(all).toBe("/app/filesv2?view=activity");
    expect(parseActivityFilters(new URL(all!, "https://files.test").searchParams)).toEqual({});
  });

  test("a change of someone else becomes one sentence with its thing, linked by its storage's public id", () => {
    const moved = entry({
      action: "item.move",
      actor: { kind: "user", userId: "u-felix", name: "Felix Thal" },
      after: current("groups/vertrieb/Angebote/Angebot.pdf", { relativePath: "Angebote/Angebot.pdf", directory: false }),
    });
    const news = toNews(moved);
    expect(news?.actor.name).toBe("Felix Thal");
    expect(news?.target).toEqual({ baseId: "cloud:groups:vertrieb", path: "Angebote/Angebot.pdf" });
    expect(toNews(entry({ action: "item.move" }))).toBeNull();
    const html = render({ news: news ? [news] : [] });
    expect(html).toContain("hat verschoben:");
    expect(html).toContain("base=cloud%3Agroups%3Avertrieb&amp;path=Angebote&amp;file=Angebote%2FAngebot.pdf");
  });

  test("the loader reads everyone's changes since the start of yesterday, without own ones, each part on its own", async () => {
    const felix = entry({
      action: "file.edit",
      actor: { kind: "user", userId: "u-felix", name: "Felix Thal" },
      after: current("groups/vertrieb/a.pdf", { relativePath: "a.pdf", directory: false }),
    });
    const own = entry({ ...felix, actor: { kind: "user", userId: "u-self", name: "Ich" } });
    const reads = service({ activity: page([felix, own]) });
    const options = { now: "2026-03-29T22:30:00.000Z", timeZone: "Europe/Berlin", self: "u-self", allFavorites: false };
    const loaded = await loadStart(call, options, reads);
    // Activity takes no actor "all": everyone's changes are the request without one
    expect(reads.asked).toEqual([{ from: "2026-03-28T23:00:00.000Z", scope: "item", limit: 50 }]);
    expect(loaded?.news?.map((item) => item.actor.name)).toEqual(["Felix Thal"]);
    expect(loaded?.recent).toEqual([]);
    const failing = await loadStart(
      call,
      options,
      service({ failMarks: true, bases: { items: [werkstatt], issues: [{ area: "freeipa", code: "unavailable" }], editor: null } }),
    );
    expect(failing?.recent).toBeNull();
    expect(failing?.favorites).toEqual([]);
    expect(failing?.issues).toEqual([{ area: "freeipa", code: "unavailable" }]);
    expect(await loadStart(call, options, service({ bases: { items: [], issues: [], editor: null } }))).toBeNull();
  });

  test("a thing's sign follows its kind", () => {
    expect(entrySign({ name: "Angebot.pdf", directory: false })).toMatchObject({ icon: "file-type-pdf", kind: "PDF" });
    expect(entrySign({ name: "Fotos", directory: true })).toMatchObject({ icon: "folder" });
    expect(entrySign({ name: "README", directory: false })).toMatchObject({ icon: "file" });
  });
});
