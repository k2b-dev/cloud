import { describe, expect, test } from "bun:test";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../_harness/ssr-test-plugin";

const { default: TrashScreen } = await import("./TrashScreen.island.tsx");
const { LocaleProvider } = await import("@k2b/ui");
const { WERKSTATT_BASE, SWITCHER, FIXTURE_TIME_ZONE } = await import("../_fixtures/bases");
const { trashFixture, TRASH_TABLE } = await import("../_fixtures/trash");
const render = (children: () => JSX.Element, locale = "de") =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return children();
      },
    }),
  ).replace(/<!--[^>]*-->/g, "");

describe("Grids trash initial HTML", () => {
  test("renders the authorized records, names and deletion times without a first-load placeholder", () => {
    const page = trashFixture();
    console.info(
      "Trash fixture payload bytes",
      new TextEncoder().encode(
        JSON.stringify({ base: WERKSTATT_BASE, bases: SWITCHER, table: TRASH_TABLE, page, timeZone: FIXTURE_TIME_ZONE }),
      ).byteLength,
    );
    const html = render(() =>
      createComponent(TrashScreen, { base: WERKSTATT_BASE, bases: SWITCHER, table: TRASH_TABLE, page, timeZone: FIXTURE_TIME_ZONE }),
    );
    expect(html).toContain(page.entries[0]!.name);
    expect(html).toContain("Anna Roth");
    expect(html).toContain("Gelöscht am");
    expect(html).toContain("Wiederherstellen");
    expect(html).toContain("12 Entwürfe");
    expect(html).not.toContain('data-k2-part="Loading"');
    expect(html).not.toContain("k2-skeleton");
  });
  test("capped totals use localized wording rather than claiming an exact count", () => {
    for (const [locale, count] of [
      ["de", "Mehr als 1.000 Entwürfe"],
      ["en", "More than 1,000 drafts"],
    ]) {
      const html = render(
        () =>
          createComponent(TrashScreen, {
            base: WERKSTATT_BASE,
            bases: SWITCHER,
            table: TRASH_TABLE,
            page: { ...trashFixture(), total: 1000, totalCapped: true },
            timeZone: FIXTURE_TIME_ZONE,
          }),
        locale,
      );
      expect(html).toContain(count!);
    }
  });
  test("renders read-only and empty snapshots on the server and uses the request locale", () => {
    const html = render(() =>
      createComponent(TrashScreen, {
        base: { ...WERKSTATT_BASE, permission: "read" },
        bases: SWITCHER,
        table: TRASH_TABLE,
        page: trashFixture(false, "read"),
        timeZone: FIXTURE_TIME_ZONE,
      }),
    );
    expect(html).not.toContain("Weitere Aktionen:");
    expect(html).not.toContain(">Wiederherstellen<");
    const empty = render(
      () => createComponent(TrashScreen, { bases: [], page: { entries: [], next: null }, timeZone: FIXTURE_TIME_ZONE }),
      "en",
    );
    expect(empty).toContain("There is no base in the trash.");
    expect(empty).toContain('data-name="done"');
    const menu = empty.match(/<script[^>]*data-cloud-workspace-navigation[^>]*>(.*?)<\/script>/)?.[1];
    expect(menu).toContain('"href":"/app/grids"');
    expect(menu).toContain('"href":"/app/grids/papierkorb"');
    expect(empty).not.toContain('data-k2-part="Loading"');
  });
});
