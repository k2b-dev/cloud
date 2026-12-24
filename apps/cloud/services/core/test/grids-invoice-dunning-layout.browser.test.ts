import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CodeRouteRequest, CodeRouteResponseSchema, type CodeSdkBridge, codeFrameDocument, generateCodeSdk } from "@k2b/cloud/code";
import { CapabilityManifestSchema } from "@k2b/cloud/contracts";
import type { Browser } from "playwright";
import { z } from "zod";
import { launchBrowser, launchHookMs, settled } from "../../../../../packages/ui/test/browser";
import { codeKitTokens } from "../scripts/code-kit-assets";

const origin = "https://dunning-layout.test";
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
  const { invoiceSource } = z
    .object({ invoiceSource: z.function({ input: [z.string()], output: z.string() }) })
    .parse(await import(new URL("../../grids/src/v2/templates/invoice-source.ts", import.meta.url).href));
  const generated = generateCodeSdk([provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.base", id: "11111111-1111-4111-8111-111111111111" } },
  });
  for (const locale of ["de", "en"]) {
    const sdkUrl = moduleUrl(`${generated.runtime}\n// Dunning ${locale}`);
    const runtime: {
      __codeSdk: { bind(bridge: CodeSdkBridge): void; run(entrypoint: string, input: CodeRouteRequest): Promise<unknown> };
    } = await import(sdkUrl);
    let mode = "ready";
    let now = "2026-12-09T12:00:00Z";
    const calls: unknown[] = [];
    runtime.__codeSdk.bind({
      async call(operation, input) {
        calls.push(input);
        expect(operation).toBe("grids.records.list");
        if (mode === "failure") throw new Error("Internal detail must stay private");
        const {
          call: { input: query },
        } = z
          .object({
            call: z.object({ input: z.object({ table: z.string(), filters: z.array(z.object({ field: z.string() }).passthrough()) }) }),
          })
          .parse(input);
        const related = query.table === "mahnstatus" || query.filters.some((f) => f.field === "reverses_id");
        return {
          data: {
            rows:
              mode === "empty"
                ? []
                : query.table === "mahnstatus"
                  ? [
                      {
                        id: 1,
                        rechnung: 2,
                        stufe: locale === "de" ? "1. Mahnung" : "First dunning notice",
                        naechster_schritt: "Zahlung <script> klären und eine Rückmeldung vereinbaren.",
                      },
                    ]
                  : related
                    ? [{ id: 4, reverses_id: 3 }]
                    : [
                        {
                          id: 1,
                          nr: "RE-00001",
                          kunde: 1,
                          faellig: mode === "dst" ? "2026-10-24" : "2026-12-01",
                          offen: mode === "large" ? 9007199254740991 : 6900,
                        },
                        { id: 2, nr: "RE-00002", kunde: 2, faellig: "2026-11-28", offen: 11900 },
                        { id: 3, nr: "RE-REVERSED", kunde: 1, faellig: "2026-11-01", offen: 11900 },
                      ],
            matching: mode === "empty" ? 0 : related ? (mode === "truncated" ? 51 : 1) : 51,
            total: 60,
            titles: { kunde: { "1": "Küche Lindqvist", "2": "BeispielfirmaMitSehrLangemNamenOhneLeerzeichen" } },
            people: {},
          },
        };
      },
    });
    // Pin the source clock while keeping request time zones real.
    const clockUrl = moduleUrl(`export const clock = { now: ${JSON.stringify(now)} };`);
    const { clock } = await import(clockUrl);
    const source = invoiceSource(locale)
      .replace('from "@sdk"', `from ${JSON.stringify(sdkUrl)}`)
      .replace("const allowedGroupIds: string[] = [];", 'const allowedGroupIds: string[] = ["readers"];')
      .replace(/new Date\(\)/g, "new Date(clock.now)");
    await import(
      moduleUrl(new Bun.Transpiler({ loader: "ts" }).transformSync(`import { clock } from ${JSON.stringify(clockUrl)};\n${source}`))
    );
    const run = async (query = "", groups = ["readers"], timeZone = "Europe/Berlin") =>
      CodeRouteResponseSchema.parse(
        await runtime.__codeSdk.run("route:GET:/mahnliste", {
          codeId: "c_dunning_layout",
          method: "GET",
          path: "/mahnliste",
          query,
          params: {},
          body: "",
          contentType: "text/plain",
          timeZone,
          locale,
          user: { id: "example", username: "example", name: "Alex Beispiel", kind: "user", groupIds: groups, groupNames: [] },
        }),
      );
    expect(await run("", [])).toMatchObject({ status: 403 });
    for (const query of ["?offset=-1", "?offset=100001", "?offset=0.1"]) expect(await run(query)).toMatchObject({ status: 400 });
    expect(calls).toEqual([]);
    const result = await run("?offset=50");
    expect(result.status).toBe(200);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toMatchObject({
      call: {
        input: {
          table: "rechnungen",
          limit: 50,
          offset: 50,
          filters: [
            { field: "state", in: ["final"] },
            { field: "offen", min: 1 },
            { field: "faellig", max: "2026-12-08" },
          ],
          sort: { field: "faellig", direction: "asc" },
        },
      },
    });
    expect(calls[1]).toMatchObject({
      call: {
        input: {
          table: "rechnungen",
          limit: 50,
          filters: [
            { field: "reverses_id", in: [1, 2, 3] },
            { field: "state", in: ["final"] },
          ],
        },
      },
    });
    expect(calls[2]).toMatchObject({
      call: { input: { table: "mahnstatus", limit: 50, filters: [{ field: "rechnung", in: [1, 2, 3] }] } },
    });
    for (mode of ["ready", "large", "empty", "failure", "truncated", "dst"]) {
      calls.length = 0;
      clock.now = mode === "dst" ? "2026-10-25T23:30:00Z" : now;
      const response = await run();
      expect(response.status).toBe(mode === "failure" || mode === "truncated" ? 500 : 200);
      if (response.kind !== "html") throw new Error("Expected dunning HTML");
      expect(response.body).not.toContain("Internal detail");
      expect(response.body).not.toContain("RE-REVERSED");
      if (mode === "empty") expect(calls).toHaveLength(1);
      if (mode === "large") expect(response.body).toContain(locale === "de" ? "90.071.992.547.409,91" : "90,071,992,547,409.91");
      if (mode === "ready") {
        expect(response.body).toContain(locale === "de" ? "69,00" : "69.00");
        expect(response.body).toContain("<span>8</span>");
        expect(response.body).toContain("<span>11</span>");
        expect(response.body).toContain("&lt;script&gt;");
        expect(response.body).toContain("offset=50");
        expect(response.body).toContain(locale === "de" ? "Stand 09.12.2026" : "As of Dec 9, 2026");
        expect(response.body).not.toContain(" · Europe/Berlin");
      }
      if (mode === "dst") {
        expect(response.body).toContain("<span>2</span>");
        expect(calls[0]).toMatchObject({
          call: {
            input: {
              filters: [
                { field: "state", in: ["final"] },
                { field: "offen", min: 1 },
                { field: "faellig", max: "2026-10-25" },
              ],
            },
          },
        });
      }
      pages.set(`${locale}-${mode}`, response.body);
    }
    mode = "failure";
    const retry = await run("?offset=50");
    expect(retry).toMatchObject({ status: 500 });
    if (retry.kind === "html") expect(retry.body).toContain('href="/mahnliste?offset=50"');
    mode = "ready";
    clock.now = "2026-12-08T23:30:00Z";
    calls.length = 0;
    const western = await run("", ["readers"], "America/New_York");
    if (western.kind === "html") expect(western.body).toContain(locale === "de" ? "Stand 08.12.2026" : "As of Dec 8, 2026");
    expect(calls[0]).toMatchObject({
      call: {
        input: {
          filters: [
            { field: "state", in: ["final"] },
            { field: "offen", min: 1 },
            { field: "faellig", max: "2026-12-07" },
          ],
        },
      },
    });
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
      for (const state of ["ready", "large", "empty", "failure"])
        test(`dunning ${state} fits (${locale}, ${width}, ${theme})`, async () => {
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
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
            expect(
              await page.locator("main, table, td, span, nav").evaluateAll((elements) =>
                elements.flatMap((el) => {
                  if (!el.getClientRects().length) return [];
                  const rect = el.getBoundingClientRect();
                  return el.scrollWidth > el.clientWidth + 1 || rect.left < -1 || rect.right > innerWidth + 1
                    ? [el.className || el.tagName]
                    : [];
                }),
              ),
            ).toEqual([]);
            expect(await page.getByRole("heading").count()).toBe(1);
            expect(await page.getByRole("alert").count()).toBe(state === "failure" ? 1 : 0);
            if (state === "ready" || state === "large") {
              if (width === 390) {
                expect(
                  await page.locator(".dunning-table tbody tr").evaluateAll((rows) =>
                    rows.every((row, index) => {
                      const style = getComputedStyle(row);
                      return (
                        style.borderBottomWidth === "0px" &&
                        (index === 0 ? style.borderTopWidth === "0px" : parseFloat(style.borderTopWidth) > 0) &&
                        [...row.querySelectorAll("td")].every(
                          (cell) => getComputedStyle(cell).borderTopWidth === "0px" && getComputedStyle(cell).borderBottomWidth === "0px",
                        )
                      );
                    }),
                  ),
                ).toBe(true);
              } else {
                expect(
                  await page.locator(".dunning-table tbody tr").evaluateAll((rows) =>
                    rows.every((row) => {
                      const days = row.querySelector("td:nth-child(4) span")!.getBoundingClientRect();
                      const stage = row.querySelector("td:nth-child(5) span")!.getBoundingClientRect();
                      return stage.left - days.right >= 24;
                    }),
                  ),
                ).toBe(true);
              }
            }
          } finally {
            await context.close();
          }
        });
