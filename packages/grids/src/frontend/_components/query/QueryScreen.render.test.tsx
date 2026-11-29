import { describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import "../ssr-test-plugin";

const { default: QueryScreen } = await import("./QueryScreen");
const { LocaleProvider } = await import("@k2b/ui");
const { FAILED_RUN, queryFixture, savedQueryFixture } = await import("./query.browser-fixture");

const render = (props: Parameters<typeof QueryScreen>[0]) =>
  renderToString(() =>
    createComponent(LocaleProvider, {
      locale: "de",
      get children() {
        return createComponent(QueryScreen, props);
      },
    }),
  );

// The server renders what the first render shows: the saved query's result with its share and total, the editor of
// a new query, a failed run with its way out. No loader stands where the result belongs.
describe("the query screen on the server", () => {
  test("a saved query renders its result, its share and its total in the ported body", () => {
    const html = render(savedQueryFixture("plain", new URLSearchParams()));
    expect(html).toContain('class="gq-query"');
    expect(html).toContain("Umsatz je Monteur");
    expect(html.replaceAll("\u00a0", " ")).toContain('aria-label="41 % von Umsatz"');
    expect(html).toContain("Summe");
    expect(html).toContain("aus 22 Datensätzen");
    expect(html).not.toContain('data-k2-part="Loading"');
    // reading: the editor stays closed until Bearbeiten
    expect(html).not.toContain('aria-label="GQL-Abfrage"');
  });

  test("a changed text in the address opens the editor over the faded last result", () => {
    const html = render(savedQueryFixture("plain", new URLSearchParams({ q: "from table Aufträge\ngroup by Montuer" })));
    expect(html).toContain('aria-label="GQL-Abfrage"');
    expect(html).toContain("gq-faded");
    expect(html).toContain("Letztes Ergebnis von gerade eben bleibt stehen, bis die Abfrage läuft");
  });

  test("a new query opens with the editor and one way forward", () => {
    const html = render(queryFixture("plain", new URLSearchParams()));
    expect(html).toContain('aria-label="GQL-Abfrage"');
    expect(html).toContain("Schreib eine Abfrage, um ihre Zeilen zu sehen");
    expect(html).toContain("Beispiel einsetzen");
  });

  test("a failed saved query says why at its line and offers the editor", () => {
    const html = render({ ...savedQueryFixture("plain", new URLSearchParams()), initialPreview: FAILED_RUN });
    expect(html).toContain("gq-qfail");
    expect(html).toContain("Zeile 3:");
    expect(html).toContain("„Montuer“ gibt es in Aufträge nicht.");
  });
});
