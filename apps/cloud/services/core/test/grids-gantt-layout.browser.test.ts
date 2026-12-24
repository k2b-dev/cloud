import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CodeRouteRequest, type CodeSdkBridge, codeFrameDocument, generateCodeSdk } from "@k2b/cloud/code";
import { CapabilityManifestSchema } from "@k2b/cloud/contracts";
import type { Browser, Page } from "playwright";
import { z } from "zod";
import { launchBrowser, launchHookMs, settled } from "../../../../../packages/ui/test/browser";
import { codeKitTokens } from "../scripts/code-kit-assets";

const FIXTURE_NOW = "2026-12-09T12:00:00Z";
const origin = "https://gantt-layout.test";
const monthRanges: Record<string, { start: string; end: string }> = {
  "short-last-month": { start: "2026-07-01", end: "2027-01-02" },
  "short-first-month": { start: "2026-07-30", end: "2027-02-28" },
  "skipped-january": { start: "2026-08-01", end: "2027-04-30" },
  "sixty-years": { start: "2026-01-01", end: "2085-12-31" },
};
const pages = new Map<string, string>();
let browser: Browser;
let css: string;
const fontPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
let fonts: string;
const moduleUrl = (source: string) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;

async function expectTickSpacing(page: Page) {
  await settled(page);
  const overlaps = await page.locator(".gantt-ticks").evaluateAll((scales) =>
    scales.flatMap((scale) => {
      const ticks = [...scale.querySelectorAll(".gantt-tick")]
        .filter((tick) => tick.getClientRects().length)
        .map((tick) => {
          const rect = tick.getBoundingClientRect();
          return { text: tick.textContent, left: rect.left, right: rect.right };
        })
        .sort((a, b) => a.left - b.left);
      return ticks.flatMap((tick, index) => {
        const next = ticks[index + 1];
        return next && tick.right > next.left ? [{ scale: scale.getAttribute("data-scale"), tick, next }] : [];
      });
    }),
  );
  expect(overlaps).toEqual([]);
}

beforeAll(async () => {
  const { provider } = z
    .object({ provider: z.object({ manifest: CapabilityManifestSchema }) })
    .parse(await import(new URL("../../grids/src/code-acceptance.test-fixture.ts", import.meta.url).href));
  const { ganttSource } = z
    .object({ ganttSource: z.function({ input: [z.string()], output: z.string() }) })
    .parse(await import(new URL("../../grids/src/v2/templates/gantt-source.ts", import.meta.url).href));
  const generated = generateCodeSdk([provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.base", id: "11111111-1111-4111-8111-111111111111" } },
  });
  for (const locale of ["de", "en"]) {
    const sdkUrl = moduleUrl(`${generated.runtime}\n// Gantt layout ${locale}`);
    const runtime: {
      __codeSdk: { bind(bridge: CodeSdkBridge): void; run(entrypoint: string, input: CodeRouteRequest): Promise<unknown> };
    } = await import(sdkUrl);
    let mode = "ready";
    let calls = 0;
    runtime.__codeSdk.bind({
      async call(_operation: string, input: unknown) {
        const {
          call: { input: query },
        } = z
          .object({
            call: z.object({
              input: z.object({
                table: z.string(),
                limit: z.number(),
                offset: z.number(),
                filters: z.array(z.object({ field: z.string(), in: z.array(z.unknown()) })).optional(),
              }),
            }),
          })
          .parse(input);
        calls++;
        expect(query.limit).toBe(50);
        expect(query.offset).toBe(0);
        if (mode === "failure") throw new Error("Private fixture detail");
        const monthRange = monthRanges[mode];
        const rows =
          mode === "empty"
            ? []
            : query.table === "projekte"
              ? [{ id: 1, name: "Büroumzug mit gemeinsamer Planung und sehr langem Projektnamen" }]
              : query.table === "aufgaben"
                ? monthRange
                  ? [
                      {
                        id: 1,
                        name: "Planung abstimmen",
                        status: locale === "de" ? "Erledigt" : "Done",
                        start: monthRange.start,
                        faellig: monthRange.start,
                      },
                      {
                        id: 2,
                        name: "Umsetzung",
                        status: locale === "de" ? "In Arbeit" : "In progress",
                        start: monthRange.start,
                        faellig: monthRange.end,
                      },
                      {
                        id: 3,
                        name: "Abnahme",
                        status: locale === "de" ? "Geplant" : "Planned",
                        start: monthRange.end,
                        faellig: monthRange.end,
                      },
                    ]
                  : mode === "weeks" || mode === "months"
                    ? [
                        {
                          id: 1,
                          name: "Planung abstimmen",
                          status: locale === "de" ? "Erledigt" : "Done",
                          start: mode === "weeks" ? "2026-12-01" : "2026-07-01",
                          faellig: mode === "weeks" ? "2026-12-05" : "2026-07-31",
                        },
                        {
                          id: 2,
                          name: "Umsetzung",
                          status: locale === "de" ? "In Arbeit" : "In progress",
                          start: mode === "weeks" ? "2026-12-06" : "2026-08-01",
                          faellig: mode === "weeks" ? "2026-12-15" : "2027-02-28",
                        },
                        {
                          id: 3,
                          name: "Abnahme",
                          status: locale === "de" ? "Geplant" : "Planned",
                          start: mode === "weeks" ? "2026-12-16" : "2027-03-01",
                          faellig: mode === "weeks" ? "2026-12-21" : "2027-03-31",
                        },
                      ]
                    : mode === "long"
                      ? [
                          {
                            id: 1,
                            name: "Five years",
                            status: locale === "de" ? "In Arbeit" : "In progress",
                            start: "2026-01-01",
                            faellig: "2030-12-31",
                          },
                          {
                            id: 2,
                            name: "One day at the right edge",
                            status: locale === "de" ? "Geplant" : "Planned",
                            start: "2030-12-31",
                            faellig: "2030-12-31",
                          },
                        ]
                      : mode === "invalid"
                        ? [{ id: 1, name: "Reversed task", status: "Geplant", start: "2026-12-15", faellig: "2026-12-11" }]
                        : [
                            {
                              id: 1,
                              name: "Ausstattung und Transport für den gemeinsamen Büroumzug vorbereiten",
                              status: locale === "de" ? "In Arbeit" : "In progress",
                              start: "2026-12-07",
                              faellig: "2026-12-08",
                              zustaendig: "account:example",
                            },
                            {
                              id: 2,
                              name: "SchreibtischLieferungMitAußergewöhnlichLangemNamenOhneLeerzeichen",
                              status: locale === "de" ? "Erledigt" : "Done",
                              start: "2026-12-10",
                              faellig: "2026-12-14",
                            },
                            {
                              id: 3,
                              name: "Noch ohne Termine",
                              status: "Geplant",
                              start: null,
                              faellig: null,
                              zustaendig: "account:deleted",
                            },
                            {
                              id: 4,
                              name: "Abschluss",
                              status: locale === "de" ? "Geplant" : "Planned",
                              start: "2026-12-14",
                              faellig: "2026-12-14",
                            },
                          ]
                : [{ id: 1, vorgaenger: 1, nachfolger: 2 }];
        if (query.table === "aufgaben") expect(query.filters).toEqual([{ field: "projekt", in: [1] }]);
        if (query.table === "abhaengigkeiten")
          expect(query.filters).toEqual([
            {
              field: "nachfolger",
              in:
                mode === "long"
                  ? [1, 2]
                  : mode === "invalid"
                    ? [1]
                    : mode === "weeks" || mode === "months" || monthRanges[mode]
                      ? [1, 2, 3]
                      : [1, 2, 3, 4],
            },
          ]);
        return {
          data: {
            rows,
            matching: mode === "empty" ? 0 : 51,
            total: 51,
            titles: { vorgaenger: { "1": "Ausstattung $& vorbereiten" }, nachfolger: { "2": "Schreibtische $& {before} liefern" } },
            people: { "account:example": { name: "Alex Beispiel" }, "account:deleted": { name: "account:deleted" } },
          },
        };
      },
    });
    await import(
      moduleUrl(
        new Bun.Transpiler({ loader: "ts" }).transformSync(
          ganttSource(locale)
            .replace(/new Date\(\)/g, `new Date(${JSON.stringify(FIXTURE_NOW)})`)
            .replace('from "@sdk"', `from ${JSON.stringify(sdkUrl)}`)
            .replace("const allowedGroupIds: string[] = [];", 'const allowedGroupIds: string[] = ["layout"];'),
        ),
      )
    );
    const request = (groups = ["layout"], query = ""): CodeRouteRequest => ({
      codeId: "c_gantt_layout",
      method: "GET",
      path: "/",
      query,
      params: {},
      body: "",
      contentType: "text/plain",
      user: { id: "example", username: "example", name: "Alex Beispiel", kind: "user", groupIds: groups, groupNames: [] },
    });
    expect(await runtime.__codeSdk.run("route:GET:/", request([]))).toMatchObject({ kind: "json", status: 403 });
    expect(calls).toBe(0);
    expect(await runtime.__codeSdk.run("route:GET:/", request(["layout"], "?offset=-1"))).toMatchObject({ kind: "json", status: 400 });
    expect(calls).toBe(0);
    for (mode of ["ready", "empty", "failure", "long", "invalid", "weeks", "months", ...Object.keys(monthRanges)]) {
      const result = z
        .object({ kind: z.literal("html"), body: z.string(), status: z.number() })
        .parse(await runtime.__codeSdk.run("route:GET:/", request()));
      expect(result.status).toBe(mode === "failure" ? 500 : 200);
      expect(result.body).not.toContain("Private fixture detail");
      if (mode === "ready") {
        expect(result.body).toContain("Alex Beispiel");
        expect(result.body.match(/class="gantt-bar"/g)).toHaveLength(3);
        expect(result.body).toContain(locale === "de" ? "Gelöschte Person" : "Deleted person");
        expect(result.body).not.toContain("account:deleted");
        expect(result.body).toContain(
          locale === "de"
            ? "Schreibtische $&amp; {before} liefern hängt von Ausstattung $&amp; vorbereiten ab."
            : "Schreibtische $&amp; {before} liefern depends on Ausstattung $&amp; vorbereiten.",
        );
        expect(result.body).toContain("offset=50");
        expect(result.body).toContain("projects=50");
        expect(result.body).toContain("dependencies=50");
      }
      pages.set(`${locale}:${mode}`, result.body);
      if (process.env.CODE_TEMPLATE_ARTIFACTS && (mode === "weeks" || mode === "months" || monthRanges[mode])) {
        await Bun.write(join(process.env.CODE_TEMPLATE_ARTIFACTS, `${locale}-${mode}.html`), result.body);
      }
    }
  }
  const uiPackage = fileURLToPath(import.meta.resolve("@k2b/ui/package.json"));
  css =
    codeKitTokens(await Bun.file(join(uiPackage, "..", "src/v2/v2.css")).text()) +
    (await Bun.file(new URL("../src/code/kit.port.css", import.meta.url)).text());
  fonts = (await Bun.file(fontPath).text()).replaceAll("./fonts/", origin + "/public/fonts/");
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => browser?.close());

for (const locale of ["de", "en"])
  for (const width of [390, 1440])
    for (const theme of ["light", "dark"] as const)
      for (const mode of ["ready", "empty", "failure", "long", "invalid", "weeks", "months", ...Object.keys(monthRanges)])
        test(`Gantt ${mode} keeps its content and bars in the frame (${locale}, ${width}, ${theme})`, async () => {
          const context = await browser.newContext({
            viewport: { width, height: 900 },
            colorScheme: theme,
            locale: locale === "de" ? "de-DE" : "en-US",
          });
          try {
            const page = await context.newPage();
            await page.route(origin + "/**", (route) => {
              const path = new URL(route.request().url()).pathname;
              if (path === "/public/code-kit/style.css") return route.fulfill({ contentType: "text/css", body: css });
              if (path === "/public/fonts.css") return route.fulfill({ contentType: "text/css", body: fonts });
              if (path.startsWith("/public/fonts/")) return route.fulfill({ path: join(fontPath, "..", "fonts", path.slice(14)) });
              return route.fulfill({
                contentType: "text/html",
                body: codeFrameDocument({
                  body: pages.get(`${locale}:${mode}`)!,
                  locale,
                  theme,
                  kit: { origin, css: origin + "/public/code-kit/style.css" },
                }),
              });
            });
            await page.goto(origin + "/");
            await page.evaluate(() => document.fonts.ready);
            await settled(page);
            expect(await page.locator("body").evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Onest");
            expect(await page.locator("body").evaluate((el) => getComputedStyle(el).getPropertyValue("--k2-surface").trim())).not.toBe("");
            expect(await page.getByRole("heading", { level: 1 }).textContent()).toBe(
              mode === "failure"
                ? locale === "de"
                  ? "Projektplan nicht verfügbar"
                  : "Project timeline unavailable"
                : locale === "de"
                  ? "Projektplan"
                  : "Project timeline",
            );
            expect(
              await page.locator("main,form,label,select,button,.gantt-task,.gantt-track,.gantt-name,nav").evaluateAll((elements) =>
                elements
                  .filter((element) => element.getClientRects().length)
                  .flatMap((element) => {
                    const rect = element.getBoundingClientRect();
                    return rect.left < -1 || rect.right > innerWidth + 1 || element.scrollWidth > element.clientWidth + 1
                      ? [element.className]
                      : [];
                  }),
              ),
            ).toEqual([]);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            // Every fixture and width checks adjacent visible labels in each scale.
            await expectTickSpacing(page);
            if (["ready", "long", "weeks", "months"].includes(mode) || monthRanges[mode]) {
              expect(
                await page.locator(".gantt-bar").evaluateAll((elements) =>
                  elements.every((element) => {
                    const bar = element.getBoundingClientRect(),
                      track = element.parentElement!.getBoundingClientRect();
                    return bar.width >= 4 && bar.left >= track.left - 1 && bar.right <= track.right + 1;
                  }),
                ),
              ).toBe(true);
              const ticks = await page.locator(".gantt-tick:visible").evaluateAll((elements) =>
                elements
                  .map((element) => {
                    const rect = element.getBoundingClientRect();
                    return { left: rect.left, right: rect.right, size: parseFloat(getComputedStyle(element).fontSize) };
                  })
                  .sort((a, b) => a.left - b.left),
              );
              expect(ticks.every((tick) => tick.size >= 12)).toBe(true);
              expect(ticks.length).toBeLessThanOrEqual(width === 390 ? 4 : 14);
              expect(await page.locator(".gantt-tick").count()).toBeLessThanOrEqual(54);
              expect(await page.locator('.gantt-axis[data-today="true"]').count()).toBe(1);
              expect(await page.locator(".gantt-after").first().textContent()).toBe(
                (locale === "de" ? "nach: " : "after: ") + "Ausstattung $& vorbereiten",
              );
              const grid = page.locator(".gantt-axis > .gantt-grid:visible");
              const expected =
                mode === "long" || mode === "months" || monthRanges[mode] ? "month" : mode === "weeks" && width === 390 ? "week" : "day";
              expect(await grid.count()).toBe(1);
              expect(await grid.getAttribute("data-scale")).toBe(expected);
              expect(await grid.evaluate((el) => getComputedStyle(el).backgroundImage)).not.toBe("none");
              expect(
                await page
                  .locator(".gantt-calendar")
                  .evaluateAll((tracks) => tracks.every((track) => getComputedStyle(track).backgroundImage === "none")),
              ).toBe(true);
              if (expected !== "day") {
                expect(await page.locator('.gantt-grid[data-scale="day"]:visible').count()).toBe(0);
                expect(await grid.evaluate((el) => getComputedStyle(el).backgroundImage.split("linear-gradient").length - 1)).toBe(1);
                // Every boundary continues through the header, with the label inside its interval.
                expect(
                  await page
                    .locator(".gantt-grid:visible")
                    .evaluateAll((elements) => new Set(elements.map((element) => getComputedStyle(element).backgroundImage)).size),
                ).toBe(1);
                expect(
                  await page.locator(".gantt-tick:visible").evaluateAll((elements) =>
                    elements.every((element) => {
                      const track = element.parentElement!.getBoundingClientRect();
                      const label = element.getBoundingClientRect();
                      if (!(element instanceof HTMLElement)) return false;
                      const percent = Number(element.style.left.match(/([\d.]+)%/)?.[1]);
                      const inset = label.left - track.left - (track.width * percent) / 100;
                      const expectedInset = parseFloat(getComputedStyle(document.documentElement).fontSize) / 4;
                      return (
                        Math.abs(inset - expectedInset) < 0.1 &&
                        label.right <= track.right + 1 &&
                        label.width <= (element.textContent?.length ?? 0) * 8
                      );
                    }),
                  ),
                ).toBe(true);
              }
              if (expected === "month") {
                // Four gradient stops per calendar boundary: two line-coloured and two transparent.
                const range =
                  monthRanges[mode] ??
                  (mode === "months" ? { start: "2026-07-01", end: "2027-03-31" } : { start: "2026-01-01", end: "2030-12-31" });
                const start = range.start.split("-").map(Number),
                  end = range.end.split("-").map(Number);
                const monthCount = (end[0]! - start[0]!) * 12 + end[1]! - start[1]! + 1;
                const boundaries = Math.ceil(monthCount / Math.max(1, Math.ceil(monthCount / 60)));
                const monthGrid = await page
                  .locator("section.section")
                  .first()
                  .evaluate((element) => (element instanceof HTMLElement ? element.style.getPropertyValue("--gantt-month-grid") : ""));
                expect(monthGrid.match(/var\(--k2-line\)/g)).toHaveLength(2 * boundaries);
                expect(monthGrid.match(/(?:var\(--k2-line\)|transparent) (?:calc\()?\d/g)).toHaveLength(4 * boundaries);
              }
              if (mode === "short-last-month") {
                expect(await page.locator('.gantt-ticks[data-scale="month"] > .gantt-tick:visible').allTextContents()).not.toContain(
                  locale === "de" ? "Jan. 2027" : "Jan 2027",
                );
              }
              if (mode === "short-first-month" && width === 1440) {
                const labels = await page.locator('.gantt-ticks[data-scale="month"] > .gantt-tick:visible').allTextContents();
                expect(labels[0]).toBe(locale === "de" ? "Aug. 2026" : "Aug 2026");
                expect(labels).not.toContain(locale === "de" ? "Juli 2026" : "Jul 2026");
              }
              if (mode === "skipped-january") {
                expect(await page.locator('.gantt-ticks[data-scale="month"] > .gantt-tick:visible').allTextContents()).toContain(
                  locale === "de" ? "Feb. 2027" : "Feb 2027",
                );
              }
              if (mode === "sixty-years") {
                const labels = await page.locator('.gantt-ticks[data-scale="month"] > .gantt-tick:visible').allTextContents();
                expect(labels.length).toBeGreaterThan(1);
                expect(labels.every((label) => /20\d{2}/.test(label))).toBe(true);
              }
              if (mode === "months") {
                expect(await page.locator('.gantt-ticks[data-scale="month"] > .gantt-tick:visible').allTextContents()).toEqual(
                  width === 390
                    ? locale === "de"
                      ? ["Juli 2026", "Okt.", "Jan. 2027"]
                      : ["Jul 2026", "Oct", "Jan 2027"]
                    : locale === "de"
                      ? ["Juli 2026", "Sept.", "Nov.", "Jan. 2027", "März"]
                      : ["Jul 2026", "Sep", "Nov", "Jan 2027", "Mar"],
                );
              }
              if (mode === "months" && width === 1440) {
                // The same nine-month project changes mode when its actual track gains room.
                // This guards measured width rather than a fixed project-duration cutoff.
                await page.locator("main").evaluate((el) => {
                  el.style.maxWidth = "none";
                });
                await page.setViewportSize({ width: 2800, height: 900 });
                await settled(page);
                expect(await page.locator(".gantt-axis > .gantt-grid:visible").getAttribute("data-scale")).toBe("week");
                expect(await page.locator('.gantt-axis[data-today="true"]').count()).toBe(1);
                await expectTickSpacing(page);
              }
            }
            if (mode === "ready") {
              expect(
                await page
                  .locator(".gantt-bar")
                  .evaluateAll((elements) => new Set(elements.map((el) => getComputedStyle(el).backgroundColor)).size),
              ).toBe(3);
              expect(await page.getByRole("navigation").count()).toBe(3);
              expect(
                await page
                  .getByText(locale === "de" ? "Noch kein vollständiger Zeitraum eingetragen." : "No complete period recorded.")
                  .count(),
              ).toBe(1);
            }
            if (mode === "invalid") {
              expect(await page.getByText(locale === "de" ? "Zeitraum ungültig" : "Invalid period", { exact: true }).count()).toBe(1);
              expect(await page.locator(".gantt-bar").count()).toBe(0);
              expect(await page.locator('.gantt-axis[data-today="true"]').count()).toBe(0);
            }
            if (mode === "failure") expect(await page.getByRole("alert").count()).toBe(1);
          } finally {
            await context.close();
          }
        });
