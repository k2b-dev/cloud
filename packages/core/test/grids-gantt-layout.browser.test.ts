import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CodeRouteRequest, type CodeSdkBridge, codeFrameDocument, generateCodeSdk } from "@k2b/cloud/code";
import { CapabilityManifestSchema } from "@k2b/cloud/contracts";
import type { Browser } from "playwright";
import { z } from "zod";
import { launchBrowser, launchHookMs, settled } from "../../ui/test/browser";
import { codeKitTokens } from "../scripts/code-kit-assets";

const origin = "https://gantt-layout.test";
const pages = new Map<string, string>();
let browser: Browser;
let css: string;
const fontPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
let fonts: string;
const moduleUrl = (source: string) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;

beforeAll(async () => {
  const { provider } = z
    .object({ provider: z.object({ manifest: CapabilityManifestSchema }) })
    .parse(await import(new URL("../../grids/src/code-acceptance.test-fixture.ts", import.meta.url).href));
  const { ganttSource } = z
    .object({ ganttSource: z.function({ input: [z.string()], output: z.string() }) })
    .parse(await import(new URL("../../grids/src/v2/templates/gantt-source.ts", import.meta.url).href));
  const generated = generateCodeSdk([provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.v2_base", id: "11111111-1111-4111-8111-111111111111" } },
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
        const rows =
          mode === "empty"
            ? []
            : query.table === "projekte"
              ? [{ id: 1, name: "Büroumzug mit gemeinsamer Planung und sehr langem Projektnamen" }]
              : query.table === "aufgaben"
                ? [
                    {
                      id: 1,
                      name: "Ausstattung und Transport für den gemeinsamen Büroumzug vorbereiten",
                      status: "In Arbeit",
                      start: "2026-12-07",
                      faellig: "2026-12-08",
                      zustaendig: "account:example",
                    },
                    {
                      id: 2,
                      name: "SchreibtischLieferungMitAußergewöhnlichLangemNamenOhneLeerzeichen",
                      status: "Geplant",
                      start: "2026-12-10",
                      faellig: "2026-12-14",
                    },
                    { id: 3, name: "Noch ohne Termine", status: "Geplant", start: null, faellig: null },
                  ]
                : [{ id: 1, vorgaenger: 1, nachfolger: 2 }];
        if (query.table === "aufgaben") expect(query.filters).toEqual([{ field: "projekt", in: [1] }]);
        if (query.table === "abhaengigkeiten") expect(query.filters).toEqual([{ field: "nachfolger", in: [1, 2, 3] }]);
        return {
          data: {
            rows,
            matching: mode === "empty" ? 0 : 51,
            total: 51,
            titles: { vorgaenger: { "1": "Ausstattung vorbereiten" }, nachfolger: { "2": "Schreibtische liefern" } },
            people: { "account:example": { name: "Alex Beispiel" } },
          },
        };
      },
    });
    await import(
      moduleUrl(
        new Bun.Transpiler({ loader: "ts" }).transformSync(
          ganttSource(locale)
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
    for (mode of ["ready", "empty", "failure"]) {
      const result = z
        .object({ kind: z.literal("html"), body: z.string(), status: z.number() })
        .parse(await runtime.__codeSdk.run("route:GET:/", request()));
      expect(result.status).toBe(mode === "failure" ? 500 : 200);
      expect(result.body).not.toContain("Private fixture detail");
      if (mode === "ready") {
        expect(result.body).toContain("Alex Beispiel");
        expect(result.body.match(/class="gantt-bar"/g)).toHaveLength(2);
        expect(result.body).toContain("offset=50");
        expect(result.body).toContain("projects=50");
        expect(result.body).toContain("dependencies=50");
      }
      pages.set(`${locale}:${mode}`, result.body);
    }
  }
  const uiPackage = fileURLToPath(import.meta.resolve("@k2b/ui/package.json"));
  css =
    codeKitTokens(await Bun.file(join(uiPackage, "..", "src/v2/v2.css")).text()) +
    (await Bun.file(new URL("../src/code/kit.port.css", import.meta.url)).text());
  fonts = (await Bun.file(fontPath).text()).replaceAll("./fonts/", origin + "/fonts/");
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => browser?.close());

for (const locale of ["de", "en"])
  for (const width of [390, 1440])
    for (const mode of ["ready", "empty", "failure"])
      test(`Gantt ${mode} keeps its content and bars in the frame (${locale}, ${width})`, async () => {
        const context = await browser.newContext({ viewport: { width, height: 900 }, locale: locale === "de" ? "de-DE" : "en-US" });
        try {
          const page = await context.newPage();
          await page.route(origin + "/**", (route) => {
            const path = new URL(route.request().url()).pathname;
            if (path === "/kit.css") return route.fulfill({ contentType: "text/css", body: css });
            if (path === "/onest.css") return route.fulfill({ contentType: "text/css", body: fonts });
            if (path.startsWith("/fonts/")) return route.fulfill({ path: join(fontPath, "..", "fonts", path.slice(7)) });
            return route.fulfill({
              contentType: "text/html",
              body: codeFrameDocument({
                body: pages.get(`${locale}:${mode}`)!,
                locale,
                theme: "light",
                kit: { origin, css: origin + "/kit.css" },
              }),
            });
          });
          await page.goto(origin + "/");
          await page.evaluate(() => document.fonts.ready);
          await settled(page);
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
          if (mode === "ready") {
            expect(
              await page.locator(".gantt-bar").evaluateAll((elements) =>
                elements.every((element) => {
                  const bar = element.getBoundingClientRect(),
                    track = element.parentElement!.getBoundingClientRect();
                  return bar.width > 0 && bar.left >= track.left - 1 && bar.right <= track.right + 1;
                }),
              ),
            ).toBe(true);
            expect(await page.getByRole("navigation").count()).toBe(3);
            expect(
              await page
                .getByText(locale === "de" ? "Noch kein vollständiger Zeitraum eingetragen." : "No complete period recorded.")
                .count(),
            ).toBe(1);
          }
          if (mode === "failure") expect(await page.getByRole("alert").count()).toBe(1);
        } finally {
          await context.close();
        }
      });
