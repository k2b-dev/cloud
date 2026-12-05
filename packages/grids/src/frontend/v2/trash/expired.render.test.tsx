import { describe, expect, test } from "bun:test";
import { createComponent, type JSX } from "solid-js";
import { renderToString } from "solid-js/web";
import "../../_components/ssr-test-plugin";

const { default: ExpiredScreen } = await import("./ExpiredScreen.island.tsx");
const { LocaleProvider } = await import("@k2b/ui");
const { WERKSTATT_BASE, SWITCHER, FIXTURE_NOW, FIXTURE_TIME_ZONE } = await import("../_fixtures/bases");
const { expiredFixture } = await import("../_fixtures/expired");
const render = (children: () => JSX.Element, locale = "de") =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale,
      get children() {
        return children();
      },
    }),
  ).replace(/<!--[^>]*-->/g, "");
const props = { base: WERKSTATT_BASE, bases: SWITCHER, now: FIXTURE_NOW, timeZone: FIXTURE_TIME_ZONE };

describe("Grids review of expired drafts, initial HTML", () => {
  test("the server draws the drafts with their titles, the count and days without this year's year", () => {
    const html = render(() => createComponent(ExpiredScreen, { ...props, page: expiredFixture() }));
    expect(html).toContain("Angebot · Küche Lindqvist");
    expect(html).toContain("10 Entwürfe · 2 gesperrt");
    // a day of the year the page was drawn in leaves its year out; an older one keeps it
    expect(html).toContain("Rechnungen · gelöscht am 25.08. · Frist seit 23.11.");
    expect(html).toContain("Rechnungen · gelöscht am 12.12.2025 · Frist seit 12.03.");
    expect(html).not.toContain("Datensatz");
    expect(html).not.toContain('data-k2-part="Loading"');
  });

  test("a reader gets the list without a way to choose, and an empty review says where periods are set", () => {
    const read = render(() =>
      createComponent(ExpiredScreen, { ...props, base: { ...WERKSTATT_BASE, permission: "read" }, page: expiredFixture() }),
    );
    expect(read).toContain("Vernichten kann, wer die Base verwaltet.");
    expect(read).not.toContain("auswählen");
    const empty = render(
      () => createComponent(ExpiredScreen, { ...props, page: { ...expiredFixture(), entries: [], remaining: 0, held: 0 } }),
      "en",
    );
    expect(empty).toContain("No draft has reached its period");
    expect(empty).toContain("To retention");
  });
});
