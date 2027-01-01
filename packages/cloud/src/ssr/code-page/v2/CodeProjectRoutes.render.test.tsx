import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { renderedText, withoutComments } from "../../../../../../scripts/fixtures/rendered-markup";
import { registerSsrTestPlugin } from "../../../../../ui/test/ssr-test-plugin";
import { codePageFixture } from "../code-page.fixture";
import type { CodePageAutomation, CodePageData, CodePageReady } from "../data";

const root = mkdtempSync(resolve(tmpdir(), "cloud-code-routes-render-"));
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
registerSsrTestPlugin({ dev: true, rootDir: root });

const { default: CodeProject } = await import("./CodeProject");
const { linkedRoutes, routeKind } = await import("../launch");
const { LocaleProvider } = await import("@k2b/ui");

const html = (data: CodePageData, locale = "de") =>
  withoutComments(
    renderToString(() =>
      createComponent(LocaleProvider, {
        locale,
        get children() {
          return createComponent(CodeProject, { data });
        },
      }),
    ),
  );

/** The routes fixture (mockup code-ueberall v4, Grids › Werkstatt) with its state changed. */
const routes = (patch: Partial<CodePageReady> = {}, locale = "de"): CodePageData => {
  const base = codePageFixture("routes", locale);
  if (base.state.kind !== "ready") throw new Error("Expected a ready fixture");
  return { ...base, state: { ...base.state, ...patch } };
};
const words = (markup: string) => renderedText(markup, " ").replace(/\s+/g, " ").trim();
/** One group of the table: its head row's words and each route row's cells. */
const groups = (markup: string) =>
  [...markup.matchAll(/<tr[^>]* class="cp-routes-grp" data-group="([^"]+)"[^>]*>(.*?)(?=<tr[^>]* class="cp-routes-grp"|<\/tbody>)/g)].map(
    (group) => ({
      id: group[1],
      head: words(group[2]!.split("</tr>")[0]!),
      rows: [...group[2]!.matchAll(/<tr[^>]* data-entrypoint="([^"]+)"[^>]*>(.*?)<\/tr>/g)].map((row) => ({
        entrypoint: row[1],
        cells: [...row[2]!.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((cell) => words(cell[1]!.replaceAll("<wbr>", ""))),
        html: row[2]!,
      })),
    }),
  );
const lead = (markup: string) => words(markup.match(/<p class="cp-routes-lead"[^>]*>(.*?)<\/p>/)![1]!);

describe("Routes tab", () => {
  test("member labels state platform conditions for GET and POST without inferring an audience", () => {
    for (const locale of ["de", "en"]) {
      const member = locale === "de" ? "angemeldet, ohne Gäste; Code kann einschränken" : "signed in, no guests; Code may restrict";
      const page = member + (locale === "de" ? " · Daten nur mit Leserecht" : " · data only with read access");
      const publicLabel = locale === "de" ? "alle, ohne Anmeldung" : "everyone, without sign-in";
      const rows = groups(html(routes({}, locale), locale)).flatMap((group) => group.rows);
      for (const row of rows) {
        const label = row.entrypoint === "route:POST:/zahlung" ? publicLabel : row.entrypoint!.startsWith("route:GET:") ? page : member;
        expect(row.cells[2]).toBe(label);
      }
      const overview = html({ ...routes({}, locale), tab: "overview" }, locale);
      expect(words(overview)).toContain(page);
      expect(words(overview)).not.toContain(locale === "de" ? "alle Angemeldeten" : "everyone signed in");
    }
  });
  test("owner-data pages use the member wording on Routes and Overview", () => {
    for (const locale of ["de", "en"]) {
      const state = routes({}, locale).state as CodePageReady;
      const data = routes(
        {
          automations: state.automations!.map((item) =>
            item.route?.method === "GET" ? { ...item, route: { ...item.route, audience: "owner-data" } } : item,
          ),
        },
        locale,
      );
      const member = locale === "de" ? "angemeldet, ohne Gäste; Code kann einschränken" : "signed in, no guests; Code may restrict";
      const rows = groups(html(data, locale))
        .flatMap((group) => group.rows)
        .filter((row) => row.entrypoint!.startsWith("route:GET:"));
      expect(rows).toHaveLength(4);
      expect(rows.every((row) => row.cells[2] === member)).toBe(true);
      const overview = words(html({ ...data, tab: "overview" }, locale));
      expect(overview).toContain(member);
      expect(overview).not.toContain(locale === "de" ? "Daten nur mit Leserecht" : "data only with read access");
    }
  });
  test("groups the routes as v4: pages and downloads, forms and API, webhooks, each with its number and hint", () => {
    const markup = html(routes());
    expect(groups(markup).map((group) => group.head)).toEqual([
      "Seiten und Downloads 3 Öffnet man im Browser.",
      "Formulare und API 2 Rufen die Seiten des Codes auf.",
      "Webhooks 1 Rufen andere Dienste von außen auf.",
    ]);
    expect(groups(markup).map((group) => group.rows.map((row) => row.entrypoint))).toEqual([
      ["route:GET:/rechnung", "route:GET:/mahnliste", "route:GET:/offen.csv"],
      ["route:POST:/rechnung/:id/ausstellen", "route:GET:/daten/offen"],
      ["route:POST:/zahlung"],
    ]);
    // Columns: method and path, what, access, calls, failures, deed. The phone line under the path repeats the access.
    const [pages, input, hooks] = groups(markup);
    expect(pages!.rows[0]!.cells).toEqual([
      "GET /rechnung angemeldet, ohne Gäste; Code kann einschränken · Daten nur mit Leserecht",
      "Rechnung ausstellen",
      "angemeldet, ohne Gäste; Code kann einschränken · Daten nur mit Leserecht",
      "38",
      "–",
      "Öffnen",
    ]);
    expect(input!.rows[0]!.cells.slice(1, 5)).toEqual([
      "„Ausstellen“ auf der Seite",
      "angemeldet, ohne Gäste; Code kann einschränken",
      "11",
      "–",
    ]);
    expect(hooks!.rows[0]!.cells.slice(1, 5)).toEqual(["Zahlungseingang von der Bank", "alle, ohne Anmeldung", "17", "2"]);
    expect(hooks!.rows[0]!.html).toMatch(/<td class="cp-routes-end cp-routes-hp cp-routes-num" data-bad[^>]*>2<\/td>/);
    expect(words(markup.match(/<thead>(.*?)<\/thead>/)![1]!)).toBe("Methode und Pfad Was Zugriff Aufrufe Fehler Weitere");
  });

  test("marks public routes, and only those", () => {
    const markup = html(routes());
    const marked = groups(markup).flatMap((group) =>
      group.rows.filter((row) => row.html.includes("data-public")).map((row) => row.entrypoint),
    );
    expect(marked).toEqual(["route:POST:/zahlung"]);
    // A public page is marked as well and stays with the pages.
    const state = routes().state as CodePageReady;
    const publicPage = html(
      routes({
        automations: state.automations!.map((item) =>
          item.entrypoint === "route:GET:/mahnliste" ? { ...item, route: { ...item.route!, public: true } } : item,
        ),
      }),
    );
    const pages = groups(publicPage)[0]!;
    expect(pages.rows.filter((row) => row.html.includes("data-public")).map((row) => row.entrypoint)).toEqual(["route:GET:/mahnliste"]);
  });

  test("each route gets its deed: open a page, download a file, copy a public URL, nothing for private input", () => {
    const rows = groups(html(routes())).flatMap((group) => group.rows);
    const deed = (entrypoint: string) =>
      rows.find((row) => row.entrypoint === entrypoint)!.html.match(/<td class="cp-routes-end">(.*?)<\/td>$/)![1]!;
    expect(deed("route:GET:/rechnung")).toContain('href="/code/c_3mfa/rechnung"');
    expect(deed("route:GET:/offen.csv")).toContain('href="/code/c_3mfa/offen.csv"');
    expect(words(deed("route:GET:/offen.csv"))).toBe("Herunterladen");
    expect(deed("route:POST:/zahlung")).toContain('aria-label="URL kopieren"');
    expect(deed("route:POST:/rechnung/:id/ausstellen")).toBe("");
    expect(deed("route:GET:/daten/offen")).toBe("");
  });

  test("the overview's Seiten lists pages with Öffnen and checked downloads with Herunterladen (mockup v4 overview)", () => {
    const markup = html({ ...routes(), tab: "overview" });
    const start = markup.indexOf("<h2>Seiten");
    const pages = markup.slice(start, markup.indexOf("</table>", start));
    const rows = [...pages.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].slice(1).map((row) => row[1]!);
    // Name and path lead each row, its deed ends it.
    expect(
      rows.map((row) => {
        const text = words(row);
        return [text.split(" /")[0], text.split(" ").at(-1)];
      }),
    ).toEqual([
      ["Rechnung ausstellen", "Öffnen"],
      ["Mahnliste", "Öffnen"],
      ["Offene Rechnungen als CSV", "Herunterladen"],
    ]);
    expect(rows[2]).toContain('<a class="cp-rowact" href="/code/c_3mfa/offen.csv" download>');
    expect(rows[2]).toContain("ti-download");
    expect(words(pages)).toContain("Seiten 3");
    // Without the checker's fact (an older version) the CSV route is data: it stays on the Routes tab only.
    const state = routes().state as CodePageReady;
    const older = html({
      ...routes({
        automations: state.automations!.map((item) =>
          item.route?.download ? { ...item, route: { ...item.route, download: undefined } } : item,
        ),
      }),
      tab: "overview",
    });
    expect(words(older.slice(older.indexOf("<h2>Seiten")))).not.toContain("Herunterladen");
  });

  test("a download with a named segment gets no URL: no link to its literal path, and the overview leaves it out", () => {
    const state = routes().state as CodePageReady;
    const invoice: CodePageAutomation = {
      entrypoint: "route:GET:/rechnung/:id",
      title: "Rechnung als PDF",
      kind: "route",
      route: { method: "GET", path: "/rechnung/:id", public: false, page: false, download: true },
      cron: null,
      isNew: false,
      lastRun: null,
    };
    const automations = [...state.automations!, invoice];
    // The server's projection, as the loader builds it.
    const items = linkedRoutes(state.code.id, automations);
    expect(items.map((item) => item.entrypoint)).toContain("route:GET:/offen.csv");
    expect(items.map((item) => item.entrypoint)).not.toContain("route:GET:/rechnung/:id");
    const data = routes({ automations, routeLinks: { base: `/code/${state.code.id}`, items } });
    // Routes tab: the route stands under Seiten und Downloads, without a deed; nothing points at ":id".
    const row = groups(html(data))
      .find((group) => group.id === "pages")!
      .rows.find((item) => item.entrypoint === "route:GET:/rechnung/:id")!;
    expect(row.html.match(/<td class="cp-routes-end">(.*?)<\/td>$/)![1]).toBe("");
    const overview = html({ ...data, tab: "overview" });
    expect(overview).not.toContain("/rechnung/:id");
    expect(overview).not.toContain("Rechnung als PDF");
    expect(words(overview.slice(overview.indexOf("<h2>Seiten")))).toContain("Seiten 3");
  });

  test("without projected route URLs: no open, no download, no copy and no base, though the routes and counts stand", () => {
    // As the loader serves a viewer outside the page-link selection: no page links and no route URLs.
    const state = routes().state as CodePageReady;
    const markup = html(
      routes({
        pages: { ...state.pages!, homeUrl: null, pages: [] },
        automations: state.automations!.map(({ pageLink: _, ...item }) => item),
        routeLinks: null,
      }),
    );
    const rows = groups(markup).flatMap((group) => group.rows);
    expect(rows).toHaveLength(6);
    expect(rows.every((row) => !/<a |<button/.test(row.html))).toBe(true);
    expect(markup).not.toContain("/code/c_3mfa");
    expect(lead(markup)).toBe("Aufrufe und Fehler der letzten 7 Tage.");
    // The groups stay the same for every viewer: they come from the manifest, not from the viewer's links.
    expect(groups(markup).map((group) => group.rows.length)).toEqual([3, 2, 1]);
  });

  test("leaves out an empty group", () => {
    const state = routes().state as CodePageReady;
    const markup = html(routes({ automations: state.automations!.filter((item) => item.entrypoint !== "route:POST:/zahlung") }));
    expect(groups(markup).map((group) => group.id)).toEqual(["pages", "input"]);
  });

  test("the lead names the routes' base for editors and the seven days; readers do not see the Code ID", () => {
    expect(lead(html(routes()))).toBe("Alle Routen unter /code/c_3mfa . Aufrufe und Fehler der letzten 7 Tage.");
    const reader = html(routes({ permission: "reader" }));
    expect(lead(reader)).toBe("Aufrufe und Fehler der letzten 7 Tage.");
    expect(reader).not.toContain("/code/c_3mfa<");
  });

  test("a truncated count says so, and the routes Core left out show no number, never zero", () => {
    const counts = (routes().state as CodePageReady).routeCounts!;
    const markup = html(
      routes({ routeCounts: { items: counts.items.filter((item) => item.entrypoint !== "route:POST:/zahlung"), truncated: true } }),
    );
    expect(markup).toContain('data-counts="truncated"');
    expect(lead(markup)).toContain("Gezählt sind nur die ersten 5 Routen; die übrigen zeigen keine Zahl.");
    const hook = groups(markup)[2]!.rows[0]!;
    expect(hook.cells.slice(3, 5)).toEqual(["", ""]);
    // Counted routes keep their numbers.
    expect(groups(markup)[0]!.rows[0]!.cells.slice(3, 5)).toEqual(["38", "–"]);
  });

  test("counts Core could not read leave every number out and say so; the routes still show", () => {
    const markup = html(routes({ routeCounts: null }));
    expect(markup).toContain('data-counts="failed"');
    expect(lead(markup)).toContain("Aufrufe und Fehler lassen sich gerade nicht zählen.");
    const rows = groups(markup).flatMap((group) => group.rows);
    expect(rows).toHaveLength(6);
    expect(rows.every((row) => row.cells[3] === "" && row.cells[4] === "")).toBe(true);
  });

  test("an unreadable manifest is an error with Try again and no table, never “no routes”", () => {
    const markup = html(routes({ automations: null, routeCounts: undefined }));
    expect(words(markup)).toContain("Die Routen lassen sich gerade nicht laden.");
    expect(words(markup)).toContain("Erneut versuchen");
    expect(markup).not.toContain("cp-routes-t");
    expect(words(markup)).not.toContain("Dieser Code hat keine Routen.");
  });

  test("English uses the same terms", () => {
    const markup = html(routes({}, "en"), "en");
    expect(groups(markup).map((group) => group.head.replace(/ \d+ .*/, ""))).toEqual(["Pages and downloads", "Forms and API", "Webhooks"]);
    expect(lead(markup)).toBe("All routes under /code/c_3mfa . Calls and failures over the last 7 days.");
  });
});

describe("routeKind", () => {
  const route = (method: string, path: string, extra: Partial<NonNullable<CodePageAutomation["route"]>> = {}, pageLink = false) =>
    routeKind({
      entrypoint: `route:${method}:${path}`,
      kind: "route",
      route: { method, path, public: false, ...extra },
      ...(pageLink ? { pageLink: { entrypoint: "x", title: null, path, isRoot: false, href: `/code/c/${path}` } } : {}),
      cron: null,
      isNew: false,
      lastRun: null,
    });
  test("reads what a route is from the checked manifest only", () => {
    expect(route("GET", "/", {}, true)).toBe("page");
    expect(route("GET", "/liste", { page: true })).toBe("page");
    // Unknown on older versions: a GET without a file name counts as a page, as the v1 page says.
    expect(route("GET", "/liste")).toBe("page");
    // A download is what the checker proved answers with a file, never a guess from the path: a JSON route named
    // /data.json is data, a file route without an extension is a download, and an older version without the fact is data.
    expect(route("GET", "/export", { page: false, download: true })).toBe("download");
    expect(route("GET", "/data.json", { page: false })).toBe("data");
    expect(route("GET", "/export.csv", { page: false })).toBe("data");
    expect(route("POST", "/export", { page: false, download: true })).toBe("input");
    expect(route("GET", "/daten", { page: false })).toBe("data");
    expect(route("GET", "/daten", { page: false, public: true })).toBe("data");
    expect(route("POST", "/senden")).toBe("input");
    expect(route("POST", "/hook", { public: true })).toBe("webhook");
    expect(route("ALL", "/hook", { public: true })).toBe("webhook");
    expect(route("ALL", "/form", { page: true, public: true })).toBe("page");
  });
});
