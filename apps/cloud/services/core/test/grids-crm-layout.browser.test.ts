import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CodeRouteRequest, CodeRouteResponseSchema, type CodeSdkBridge, codeFrameDocument, generateCodeSdk } from "@k2b/cloud/code";
import { CapabilityManifestSchema } from "@k2b/cloud/contracts";
import type { Browser } from "playwright";
import { z } from "zod";
import { launchBrowser, launchHookMs, settled } from "../../../../../packages/ui/test/browser";
import { codeKitTokens } from "../scripts/code-kit-assets";

const origin = "https://crm-layout.test";
const moduleUrl = (source: string) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const pages = new Map<string, string>();
const fontPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
let browser: Browser;
let css: string;
let fonts: string;

beforeAll(async () => {
  const { provider } = z
    .object({ provider: z.object({ manifest: CapabilityManifestSchema }) })
    .parse(await import(new URL("../../grids/src/code-acceptance.test-fixture.ts", import.meta.url).href));
  const { crmSource } = z
    .object({ crmSource: z.function({ input: [z.string()], output: z.string() }) })
    .parse(await import(new URL("../../grids/src/v2/templates/crm-source.ts", import.meta.url).href));
  const generated = generateCodeSdk([provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.base", id: "11111111-1111-4111-8111-111111111111" } },
  });
  for (const locale of ["de", "en"]) {
    const sdkUrl = moduleUrl(`${generated.runtime}\n// CRM ${locale}`);
    const runtime: {
      __codeSdk: { bind(bridge: CodeSdkBridge): void; run(entrypoint: string, input: CodeRouteRequest): Promise<unknown> };
    } = await import(sdkUrl);
    let mode = "ready";
    const calls: unknown[] = [];
    runtime.__codeSdk.bind({
      async call(operation, input) {
        calls.push(input);
        expect(operation).toBe("grids.records.list");
        if (mode === "failure") throw { code: "fixture_unavailable", status: 503, message: "Internal fixture detail" };
        return {
          data: {
            rows:
              mode === "empty"
                ? []
                : [
                    {
                      id: 1,
                      name: "Büroeinrichtung <script> & PlanungMitSehrLangemNamenOhneLeerzeichen",
                      firma: 1,
                      phase: mode === "renamed" ? "Verhandlung" : locale === "de" ? "Angebot" : "Proposal",
                      wert: mode === "large" ? 9007199254740991 : mode === "negative" ? -1 : 10001,
                      gewichteter_wert: 5001,
                      abschluss: "2027-01-11",
                    },
                    ...(mode === "large" ? [{ id: 2, name: "Second", phase: "Neu", wert: 9007199254740991, gewichteter_wert: 0 }] : []),
                  ],
            matching: mode === "empty" ? 0 : mode === "complete" ? 1 : mode === "counts" ? 1500 : 51,
            total: 60,
            titles: { firma: mode === "renamed" ? {} : { "1": "BeispielfirmaMitSehrLangemNamenOhneLeerzeichen" } },
            people: {},
          },
        };
      },
    });
    const source = crmSource(locale)
      .replace('from "@sdk"', `from ${JSON.stringify(sdkUrl)}`)
      .replace("const allowedGroupIds: string[] = [];", 'const allowedGroupIds: string[] = ["readers"];');
    await import(moduleUrl(new Bun.Transpiler({ loader: "ts" }).transformSync(source)));
    const run = async (query = "", groups = ["readers"]) =>
      CodeRouteResponseSchema.parse(
        await runtime.__codeSdk.run("route:GET:/", {
          codeId: "c_crm_layout",
          method: "GET",
          path: "/",
          query,
          params: {},
          body: "",
          contentType: "text/plain",
          user: { id: "example", username: "example", name: "Alex Beispiel", kind: "user", groupIds: groups, groupNames: [] },
        }),
      );
    expect(await run("", [])).toMatchObject({ status: 403 });
    for (const query of ["?offset=-1", "?offset=100001", "?offset=0.1", "?phase=unknown"])
      expect(await run(query)).toMatchObject({ status: 400 });
    expect(calls).toEqual([]);
    const phase = locale === "de" ? "Angebot" : "Proposal";
    const filtered = await run("?" + new URLSearchParams({ phase, offset: "50" }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      call: {
        input: {
          table: "deals",
          limit: 50,
          offset: 50,
          filters: [{ field: "phase", in: [phase] }],
          sort: { field: "abschluss", direction: "asc" },
        },
      },
    });
    expect(filtered.status).toBe(200);
    if (filtered.kind === "html") pages.set(`${locale}-filtered`, filtered.body);
    for (mode of ["ready", "empty", "failure", "large", "negative", "renamed", "counts", "complete"]) {
      const result = await run();
      expect(result.status).toBe(mode === "failure" ? 500 : 200);
      if (result.kind !== "html") throw new Error("Expected CRM HTML");
      expect(result.body).not.toContain("Internal fixture detail");
      if (mode === "failure") {
        expect(result.body).toContain('role="alert"');
        expect(result.body).toContain('href="/"');
      }
      if (mode === "large") expect(result.body).toContain(locale === "de" ? "180.143.985.094.819,82" : "180,143,985,094,819.82");
      if (mode === "negative") expect(result.body).toContain(locale === "de" ? "-0,01" : "-€0.01");
      if (mode === "ready") {
        expect(result.body).toContain(locale === "de" ? "100,01" : "100.01");
        expect(result.body).toContain(locale === "de" ? "1 von 51 Deals" : "1 of 51 deals");
        expect(result.body).toContain("offset=50");
        expect(result.body).toContain("&lt;script&gt;");
      }
      if (mode === "renamed") {
        expect(result.body).toContain("Verhandlung");
        expect(result.body).toContain("—");
        expect(result.body).not.toContain(">Firma<");
      }
      if (mode === "counts") expect(result.body).toContain(locale === "de" ? "1 von 1.500 Deals" : "1 of 1,500 deals");
      if (mode === "complete") {
        expect(result.body).toContain("1 Deal</p>");
        expect(result.body).not.toContain(locale === "de" ? "1 von" : "1 of");
      }
      pages.set(`${locale}-${mode}`, result.body);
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
      for (const state of ["ready", "filtered", "renamed", "empty", "failure"])
        test(`pipeline ${state} fits (${locale}, ${width}, ${theme})`, async () => {
          const context = await browser.newContext({ viewport: { width, height: 900 }, locale: locale === "de" ? "de-DE" : "en-US" });
          try {
            const page = await context.newPage();
            await page.route(`${origin}/**`, async (route) => {
              const path = new URL(route.request().url()).pathname;
              const headers = { "Access-Control-Allow-Origin": "*" };
              if (path === "/public/fonts.css") return route.fulfill({ contentType: "text/css", body: fonts, headers });
              if (path === "/public/code-kit/kit.css") return route.fulfill({ contentType: "text/css", body: css, headers });
              return route.fulfill({ path: join(fontPath, "..", "fonts", path.split("/").at(-1)!), headers });
            });
            await page.setContent(
              codeFrameDocument({
                body: pages.get(`${locale}-${state}`)!,
                locale,
                theme,
                kit: { origin, css: origin + "/public/code-kit/kit.css" },
              }),
            );
            await page.evaluate(async () => {
              await document.fonts.ready;
            });
            await settled(page);
            expect(await page.locator("body").evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Onest");
            expect(await page.locator("body").evaluate((el) => getComputedStyle(el).getPropertyValue("--k2-surface").trim())).not.toBe("");
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            expect(
              await page
                .locator("main, section, form, label, select, button, table, th, td, .pipeline-metric, .pipeline-phase, .pipeline-deal")
                .evaluateAll((elements) =>
                  elements.flatMap((element) => {
                    if (!element.getClientRects().length) return [];
                    const r = element.getBoundingClientRect();
                    return element.scrollWidth > element.clientWidth + 1 || r.right > innerWidth + 1 || r.left < -1
                      ? [element.className]
                      : [];
                  }),
                ),
            ).toEqual([]);
            expect(await page.getByRole("alert").count()).toBe(state === "failure" ? 1 : 0);
            if (state === "ready" || state === "filtered" || state === "renamed") {
              expect(await page.locator(".notice").count()).toBe(0);
              expect(await page.locator(".pipeline-metric").count()).toBe(2);
              expect(
                await page
                  .locator(".pipeline-metric")
                  .evaluateAll((elements) =>
                    elements.every((el) => getComputedStyle(el).borderTopWidth === "0px" && getComputedStyle(el).borderLeftWidth === "0px"),
                  ),
              ).toBe(true);
              expect(await page.locator(".pipeline-phase-table tbody tr").count()).toBe(state === "renamed" ? 6 : 5);
              if (state === "renamed") {
                const phase = page.locator(".pipeline-phase-table tbody tr").filter({ hasText: "Verhandlung" });
                expect(await phase.count()).toBe(1);
                expect(await phase.locator("td").nth(2).textContent()).toContain(locale === "de" ? "100,01" : "100.01");
              }
              expect(
                await page
                  .locator(".pipeline-phase-bar")
                  .evaluateAll((elements) =>
                    elements.every(
                      (el) =>
                        el.getBoundingClientRect().height <= 3 &&
                        el.getBoundingClientRect().width <= el.parentElement!.getBoundingClientRect().width + 1,
                    ),
                  ),
              ).toBe(true);
              expect(await page.locator(".pipeline-count").count()).toBe(1);
              expect(
                await page
                  .locator(".pipeline-deals td.number")
                  .first()
                  .evaluate((el) => getComputedStyle(el).textAlign),
              ).toBe(width === 390 ? "left" : "right");
              if (width === 1440) {
                expect(
                  await page.locator(".pipeline-deals").evaluate((table) => {
                    const phaseTable = document.querySelector(".pipeline-phase-table")!;
                    const headings = [...table.querySelectorAll("thead th")];
                    const weighted = document.createRange();
                    weighted.selectNodeContents(headings[3]!);
                    const closing = document.createRange();
                    closing.selectNodeContents(headings[4]!);
                    return {
                      sameRightEdge: Math.abs(table.getBoundingClientRect().right - phaseTable.getBoundingClientRect().right) < 1,
                      headerGap: closing.getBoundingClientRect().left - weighted.getBoundingClientRect().right >= 24,
                      dateAligned: [...table.querySelectorAll("tr > :last-child")].every(
                        (cell) =>
                          getComputedStyle(cell).textAlign === "right" && getComputedStyle(cell).fontVariantNumeric === "tabular-nums",
                      ),
                    };
                  }),
                ).toEqual({ sameRightEdge: true, headerGap: true, dateAligned: true });
              } else {
                expect(
                  await page
                    .locator(".pipeline-deal")
                    .evaluateAll((rows) => rows.every((row) => row.querySelectorAll(".pipeline-mobile-label").length === 4)),
                ).toBe(true);
              }
            }
          } finally {
            await context.close();
          }
        });
