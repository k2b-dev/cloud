import { afterEach, expect, setSystemTime, test } from "bun:test";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../packages/ui/test/ssr-test-plugin";
import { SPACE_NOW, spaceScreenProps } from "../src/frontend/[id]/_components/workspace/space-screen.fixture";

registerSsrTestPlugin({ dev: true, rootDir: import.meta.dir });
const { DetailPaneFixture } = await import("./detail-pane");
afterEach(() => setSystemTime());

for (const [locale, label, since, earlier] of [
  ["en", "Claimed", "since", "Oct 14, 2026"],
  ["de", "Übernommen", "seit", "14. Okt. 2026"],
] as const) {
  for (const [when, claimedAt, expected] of [
    ["today", "2026-10-15T06:48:00.000Z", "08:48"],
    ["today across UTC midnight", "2026-10-14T22:48:00.000Z", "00:48"],
    // The date is resolved in the reader's time zone too.
    ["earlier day", "2026-10-14T21:48:00.000Z", earlier],
  ] as const) {
    test(`${locale}: Claimed shows its sign, the name and ${when}`, () => {
      setSystemTime(new Date(SPACE_NOW));
      const state = spaceScreenProps("/app/spaces/Space1?view=list&item=Item05").state;
      if (state.kind !== "ok" || !state.selectedItemDetail) throw new Error("Expected detail fixture");
      const detail = state.selectedItemDetail;
      detail.item.claim!.claimedAt = claimedAt;
      detail.item.priority = "high";
      detail.item.estimatedDurationMinutes = 90;
      const html = renderToString(() =>
        createComponent(DetailPaneFixture, {
          detail: () => detail,
          canWrite: false,
          currentUserId: "reader",
          tags: detail.item.tags,
          locale,
          now: SPACE_NOW,
          dateConfig: { timeZone: "Europe/Berlin", locale },
        }),
      );
      const start = html.indexOf('class="it-dfacts"');
      const properties = html.slice(start, html.indexOf("</dl>", start));
      expect([...properties.matchAll(/<dt>([^<]*)<\/dt>/g)].map((match) => match[1])).toEqual(
        locale === "de"
          ? ["Status", "Zugewiesen", "Fällig", "Priorität", "Schätzung", "Tags", "Übernommen"]
          : ["Status", "Assigned", "Due", "Priority", "Estimate", "Tags", "Claimed"],
      );
      const claim = properties.slice(properties.indexOf(`<dt>${label}</dt>`));
      expect(claim).toContain("ti-hand-stop");
      expect(claim).toContain("Kim Example");
      expect(claim).toContain(`${since} ${expected}`);
      if (when === "earlier day") expect(claim).not.toContain("23:48");
    });
  }
}

test("the server's picture carries the title, escaped, and only a writer gets the field that changes it", () => {
  const state = spaceScreenProps("/app/spaces/Space1?view=list&item=Item05").state;
  if (state.kind !== "ok" || !state.selectedItemDetail) throw new Error("Expected detail fixture");
  const detail = state.selectedItemDetail;
  detail.item.title = "Shelves <b>A & B</b>";
  const heading = (canWrite: boolean) => {
    const html = renderToString(() =>
      createComponent(DetailPaneFixture, {
        detail: () => detail,
        canWrite,
        currentUserId: "reader",
        tags: detail.item.tags,
        locale: "de",
        now: SPACE_NOW,
        dateConfig: { timeZone: "Europe/Berlin", locale: "de" },
      }),
    );
    return html.match(/<h2[^>]*class="it-h1[^>]*>.*?<\/h2>/s)?.[0] ?? "";
  };
  expect(heading(true)).toMatch(
    /<span[^>]*contenteditable="plaintext-only"[^>]*aria-label="Titel"[^>]*>Shelves &lt;b>A &amp; B&lt;\/b><\/span>/,
  );
  expect(heading(false)).toContain("Shelves &lt;b>A &amp; B&lt;/b>");
  expect(heading(false)).not.toContain("contenteditable");
});
