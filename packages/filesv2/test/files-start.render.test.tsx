import { describe, expect, test } from "bun:test";
import { LocaleProvider } from "@k2b/ui";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import type { BaseSummary, MarkedEntry } from "../src/contracts";
import { current, entry } from "./history-fixtures";

await import("./solid-ssr-preload");

const { default: FilesStart, entrySign, FAVORITES_ROW } = await import("../src/frontend/start/FilesStart.island");
const { toNews } = await import("../src/frontend/start/start-page");
const { showsStart } = await import("../src/frontend/urls");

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

describe("Zuletzt, the start of Files", () => {
  test("only an address without storage, folder, file, search or view starts there", () => {
    expect(showsStart(new URLSearchParams())).toBe(true);
    expect(showsStart(new URLSearchParams("favorites=all"))).toBe(true);
    for (const query of ["base=b", "path=a", "file=a.pdf", "view=activity", "view=shares", "q=angebot"])
      expect(showsStart(new URLSearchParams(query))).toBe(false);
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

  test("each part says when it is empty or could not be read", () => {
    const html = render({ recent: null, news: null });
    expect(html).toContain("Noch keine Favoriten");
    expect(html).toContain("Dateien, die du öffnest oder herunterlädst, erscheinen hier.");
    expect(html).toContain("Was andere geändert haben, ließ sich nicht laden.");
    expect(render({ news: [] })).toContain("Seit gestern hat niemand sonst etwas in deinen Ablagen geändert.");
  });

  test("the sidebar names the start current and lists the storages", () => {
    const html = render();
    expect(html).toContain("Zuletzt");
    expect(html).toContain("Persönlich");
    expect(html).toContain('href="/app/filesv2?view=shares"');
  });

  test("a change of someone else becomes one sentence with its thing, linked while it is still there", () => {
    const moved = entry({
      action: "item.move",
      actor: { kind: "user", userId: "u-felix", name: "Felix Thal" },
      after: current("groups/vertrieb/Angebote/Angebot.pdf", { relativePath: "Angebote/Angebot.pdf", directory: false }),
    });
    const news = toNews(moved);
    expect(news?.actor.name).toBe("Felix Thal");
    expect(news?.action).toBe("item.move");
    expect(news?.target).toEqual({ baseId: "binding-1", path: "Angebote/Angebot.pdf" });
    expect(toNews(entry({ action: "item.move" }))).toBeNull();
    const html = render({ news: news ? [news] : [] });
    expect(html).toContain("Felix Thal");
    expect(html).toContain("hat verschoben:");
    expect(html).toContain("file=Angebote%2FAngebot.pdf");
  });

  test("a thing's sign follows its kind", () => {
    expect(entrySign({ name: "Angebot.pdf", directory: false })).toMatchObject({ icon: "file-type-pdf", kind: "PDF" });
    expect(entrySign({ name: "Fotos", directory: true })).toMatchObject({ icon: "folder" });
    expect(entrySign({ name: "README", directory: false })).toMatchObject({ icon: "file" });
  });
});
