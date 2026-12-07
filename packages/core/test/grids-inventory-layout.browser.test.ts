import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CodeRouteRequest, type CodeSdkBridge, codeFrameDocument, generateCodeSdk } from "@k2b/cloud/code";
import { CapabilityManifestSchema } from "@k2b/cloud/contracts";
import type { Browser } from "playwright";
import { z } from "zod";
import { launchBrowser, launchHookMs } from "../../ui/test/browser";
import { codeKitTokens } from "../scripts/code-kit-assets";

const origin = "https://inventory-layout.test";
const pages = new Map<string, string>();
const loanRows = [
  { id: 1, gegenstand: 1, person: "account:example", von: "2026-12-14", bis: "2027-01-15", zurueck_am: null, revision: 1 },
  { id: 2, gegenstand: 2, person: "account:example", von: "2026-12-08", bis: "2026-12-10", zurueck_am: "2026-12-11", revision: 1 },
];
let browser: Browser;
let css: string;
const fontPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
let fonts: string;
const moduleUrl = (source: string) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;

// Render the shipped template through its generated SDK. Only the record Query answers are fixture data;
// the HTML, localization, escaping and Code stylesheet remain the production implementations.
beforeAll(async () => {
  const fixture: unknown = await import(new URL("../../grids/src/code-acceptance.test-fixture.ts", import.meta.url).href);
  const { provider } = z.object({ provider: z.object({ manifest: CapabilityManifestSchema }) }).parse(fixture);
  const sourceModule: unknown = await import(new URL("../../grids/src/v2/templates/inventory-source.ts", import.meta.url).href);
  const { inventorySource } = z.object({ inventorySource: z.function({ input: [z.string()], output: z.string() }) }).parse(sourceModule);
  const generated = generateCodeSdk([provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.v2_base", id: "11111111-1111-4111-8111-111111111111" } },
  });
  for (const locale of ["de", "en"]) {
    const sdkUrl = moduleUrl(`${generated.runtime}\n// inventory layout ${locale}`);
    const runtime: {
      __codeSdk: { bind(bridge: CodeSdkBridge): void; run(entrypoint: string, input: CodeRouteRequest): Promise<unknown> };
    } = await import(sdkUrl);
    runtime.__codeSdk.bind({
      async call(_operation: string, input: unknown) {
        const { call } = z
          .object({
            call: z.object({ input: z.object({ table: z.string(), filters: z.array(z.object({ field: z.string() })).optional() }) }),
          })
          .parse(input);
        const rows =
          call.input.table === "gegenstaende"
            ? [{ id: 3, name: "Ersatzgerät mit Transportkoffer und zusätzlichem Zubehör" }]
            : call.input.filters?.some((filter) => filter.field === "gegenstand")
              ? []
              : call.input.filters?.some((filter) => filter.field === "zurueck_am")
                ? loanRows.filter((row) => row.zurueck_am === null)
                : loanRows;
        return {
          data: {
            rows,
            matching: rows.length,
            titles: {
              gegenstand: { "1": "Beispielbohrmaschine mit Transportkoffer und Ersatzakku", "2": "ProjektorTransportkofferMitZubehör" },
            },
            people: { "account:example": { name: "Alex Beispiel" } },
          },
        };
      },
    });
    const source = inventorySource(locale)
      .replace('from "@sdk"', `from ${JSON.stringify(sdkUrl)}`)
      .replace("const borrowerGroupIds: string[] = [];", 'const borrowerGroupIds: string[] = ["layout"];')
      .replace("const deskGroupIds: string[] = [];", 'const deskGroupIds: string[] = ["layout"];');
    await import(moduleUrl(new Bun.Transpiler({ loader: "ts" }).transformSync(source)));
    for (const path of ["/", "/returns"]) {
      const result = z.object({ kind: z.literal("html"), body: z.string() }).parse(
        await runtime.__codeSdk.run(`route:GET:${path}`, {
          codeId: "c_inventory_layout",
          path,
          method: "GET",
          query: "?key=11111111-2222-4333-8444-555555555555",
          params: {},
          body: "",
          contentType: "application/x-www-form-urlencoded",
          user: { id: "example", username: "example", name: "Alex Beispiel", kind: "user", groupIds: ["layout"], groupNames: [] },
        }),
      );
      pages.set(`${locale}:${path}`, result.body);
    }
  }
  const uiPackage = fileURLToPath(import.meta.resolve("@k2b/ui/package.json"));
  const v2 = await Bun.file(join(uiPackage, "..", "src/v2/v2.css")).text();
  css = codeKitTokens(v2) + (await Bun.file(new URL("../src/code/kit.port.css", import.meta.url)).text());
  fonts = (await Bun.file(fontPath).text()).replaceAll("./fonts/", origin + "/public/fonts/");
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => browser?.close());

for (const locale of ["de", "en"])
  for (const width of [390, 1440])
    for (const path of ["/", "/returns"])
      test(`inventory ${path} keeps all content inside the frame (${locale}, ${width})`, async () => {
        const context = await browser.newContext({ viewport: { width, height: 900 }, locale: locale === "de" ? "de-DE" : "en-US" });
        try {
          const page = await context.newPage();
          await page.route(`${origin}/**`, async (route) => {
            const name = new URL(route.request().url()).pathname;
            const headers = { "Access-Control-Allow-Origin": "*" };
            if (name === "/public/fonts.css") return route.fulfill({ contentType: "text/css", body: fonts, headers });
            if (name === "/public/code-kit/kit.css") return route.fulfill({ contentType: "text/css", body: css, headers });
            return route.fulfill({ path: join(fontPath, "..", "fonts", name.split("/").at(-1)!), headers });
          });
          await page.setContent(
            codeFrameDocument({
              body: pages.get(`${locale}:${path}`)!,
              locale,
              theme: "light",
              kit: { origin, css: origin + "/public/code-kit/kit.css" },
            }),
          );
          await page.evaluate(() => document.fonts.ready);
          expect(await page.locator("body").evaluate((body) => getComputedStyle(body).fontFamily)).toContain("Onest");
          expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
          const overflow = await page
            .locator("main, section, table, th, td, form, .row, .scroll, label, input, select, button")
            .evaluateAll((elements) =>
              elements.flatMap((element) => {
                if (!element.getClientRects().length) return [];
                const rect = element.getBoundingClientRect();
                const container = element.closest("section") ?? element.closest("main") ?? document.documentElement;
                const bounds = container.getBoundingClientRect();
                return element.scrollWidth > element.clientWidth + 1 || rect.left < bounds.left - 1 || rect.right > bounds.right + 1
                  ? [
                      {
                        element: element.tagName,
                        text: (element.textContent ?? "").trim().slice(0, 80),
                        width: element.clientWidth,
                        scroll: element.scrollWidth,
                        left: rect.left,
                        right: rect.right,
                        bounds: { left: bounds.left, right: bounds.right },
                      },
                    ]
                  : [];
              }),
            );
          expect(overflow).toEqual([]);
          if (path === "/") {
            expect(await page.getByRole("columnheader").allTextContents()).toEqual(
              locale === "de" ? ["Gegenstand", "Zeitraum"] : ["Item", "Period"],
            );
            expect(await page.locator(".inventory-return").allTextContents()).toEqual(
              locale === "de"
                ? ["Noch nicht zurückgegeben.", "Am 11.12.2026 zurückgegeben."]
                : ["Not returned yet.", "Returned on Dec 11, 2026."],
            );
          } else expect(await page.getByRole("button").count()).toBe(1);
        } finally {
          await context.close();
        }
      });
