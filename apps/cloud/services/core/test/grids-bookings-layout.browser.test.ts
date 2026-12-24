import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CodeRouteRequest, CodeRouteResponseSchema, type CodeSdkBridge, codeFrameDocument, generateCodeSdk } from "@k2b/cloud/code";
import { CapabilityManifestSchema } from "@k2b/cloud/contracts";
import type { Browser } from "playwright";
import { z } from "zod";
import { launchBrowser, launchHookMs, settled } from "../../../../../packages/ui/test/browser";
import { codeKitTokens } from "../scripts/code-kit-assets";

const origin = "https://bookings-layout.test";
const moduleUrl = (source: string) => `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
const visitor = { id: "example", username: "example", name: "Alex Beispiel", kind: "user" as const, groupIds: ["bookers"], groupNames: [] };
const pages = new Map<string, string>();
let browser: Browser;
let css: string;
let fonts: string;
const fontPath = fileURLToPath(import.meta.resolve("@k2b/ui/fonts/onest.css"));
const runtimes: Awaited<ReturnType<typeof runtimeFor>>[] = [];
let generated: ReturnType<typeof generateCodeSdk>;
let runtimeSequence = 0;
let bookingSource: (locale: string, timeZone: string) => string;
async function runtimeFor(locale: string, enabled = true, zone = "UTC") {
  const calls: unknown[] = [];
  let failure: number | undefined;
  let failureCode = "fixture_unavailable";
  const sdkUrl = moduleUrl(`${generated.runtime}\n// bookings ${locale} ${enabled} ${zone} ${++runtimeSequence}`);
  const runtime: { __codeSdk: { bind(bridge: CodeSdkBridge): void; run(entrypoint: string, input: CodeRouteRequest): Promise<unknown> } } =
    await import(sdkUrl);
  runtime.__codeSdk.bind({
    async call(operation, input) {
      calls.push(input);
      if (failure) throw { code: failureCode, status: failure, message: "Internal fixture failure" };
      const { call } = z.object({ call: z.object({ input: z.object({ table: z.string() }).passthrough() }) }).parse(input);
      if (operation.endsWith("create")) return { data: { record: { id: 2 } } };
      return {
        data: {
          rows:
            call.input.table === "ressourcen"
              ? [{ id: 1, name: "BesprechungsraumMitLangemNamenUndZusätzlichenAngaben" }]
              : [
                  {
                    id: 1,
                    ressource: 1,
                    person: "account:example",
                    zweck: "Planung <script>",
                    beginn: "2027-01-11T09:00:00Z",
                    ende: "2027-01-11T10:30:00Z",
                  },
                ],
          matching: 51,
          titles: { ressource: { "1": "BesprechungsraumMitLangemNamenUndZusätzlichenAngaben" } },
          people: {},
        },
      };
    },
  });
  const source = bookingSource(locale, zone)
    .replace('from "@sdk"', `from ${JSON.stringify(sdkUrl)}`)
    .replace('from "@k2b/stdlib"', `from ${JSON.stringify(import.meta.resolve("@k2b/stdlib"))}`)
    .replace(
      "const allowedGroupIds: string[] = [];",
      enabled ? 'const allowedGroupIds: string[] = ["bookers"];' : "const allowedGroupIds: string[] = [];",
    );
  await import(moduleUrl(new Bun.Transpiler({ loader: "ts" }).transformSync(source)));
  return {
    locale,
    calls,
    setFailure: (status?: number, code = "fixture_unavailable") => {
      failure = status;
      failureCode = code;
    },
    async run(method: "GET" | "POST" = "GET", body = "", query = "", user: CodeRouteRequest["user"] = visitor) {
      return CodeRouteResponseSchema.parse(
        await runtime.__codeSdk.run(method === "GET" ? "route:GET:/" : "route:POST:/book", {
          codeId: "c_booking_layout",
          method,
          path: method === "GET" ? "/" : "/book",
          query: query ? "?" + query : "",
          params: {},
          body,
          contentType: "application/x-www-form-urlencoded",
          user,
        }),
      );
    },
  };
}
beforeAll(async () => {
  const fixture: unknown = await import(new URL("../../grids/src/code-acceptance.test-fixture.ts", import.meta.url).href);
  const { provider } = z.object({ provider: z.object({ manifest: CapabilityManifestSchema }) }).parse(fixture);
  const source: unknown = await import(new URL("../../grids/src/v2/templates/booking-source.ts", import.meta.url).href);
  bookingSource = z
    .object({ bookingSource: z.function({ input: [z.string(), z.string()], output: z.string() }) })
    .parse(source).bookingSource;
  generated = generateCodeSdk([provider.manifest], {
    mode: "resource",
    owner: { kind: "resource", ref: { type: "grids.base", id: "11111111-1111-4111-8111-111111111111" } },
  });
  for (const locale of ["de", "en"]) {
    const runtime = await runtimeFor(locale);
    runtimes.push(runtime);
    const result = await runtime.run();
    if (result.kind !== "html") throw new Error("Expected booking HTML");
    pages.set(locale, result.body);
  }
  const uiPackage = fileURLToPath(import.meta.resolve("@k2b/ui/package.json"));
  css =
    codeKitTokens(await Bun.file(join(uiPackage, "..", "src/v2/v2.css")).text()) +
    (await Bun.file(new URL("../src/code/kit.port.css", import.meta.url)).text());
  fonts = (await Bun.file(fontPath).text()).replaceAll("./fonts/", origin + "/public/fonts/");
  browser = await launchBrowser();
}, launchHookMs);
afterAll(async () => browser?.close());

test("booking audience starts empty and every handler checks it before querying", async () => {
  const runtime = await runtimeFor("de", false);
  for (const method of ["GET", "POST"] as const) expect(await runtime.run(method)).toMatchObject({ kind: "json", status: 403 });
  expect(runtime.calls).toEqual([]);
  for (const runtime of runtimes) {
    runtime.calls.length = 0;
    for (const method of ["GET", "POST"] as const)
      expect(await runtime.run(method, "", "", null)).toMatchObject({ kind: "json", status: 403 });
    expect(runtime.calls).toEqual([]);
  }
});
test("booking reads are bounded, personal and paged before data is returned", async () => {
  for (const runtime of runtimes) {
    runtime.calls.length = 0;
    const page = await runtime.run("GET", "", "offset=50&resources=50");
    expect(runtime.calls).toHaveLength(2);
    expect(runtime.calls[0]).toMatchObject({
      call: {
        input: {
          table: "buchungen",
          limit: 50,
          offset: 50,
          filters: [{ field: "person", in: ["account:example"] }],
          sort: { field: "beginn", direction: "asc" },
        },
      },
    });
    expect(runtime.calls[1]).toMatchObject({
      call: { input: { table: "ressourcen", limit: 50, offset: 50, sort: { field: "name", direction: "asc" } } },
    });
    expect(page.kind).toBe("html");
    if (page.kind === "html") {
      expect(page.body).toContain("offset=0");
      expect(page.body).not.toContain("Planung <script>");
    }
    runtime.calls.length = 0;
    expect(await runtime.run("GET", "", "resources=100001")).toMatchObject({ status: 400 });
    expect(runtime.calls).toEqual([]);
  }
});
test("booking date input rejects invalid, missing and ambiguous wall times without writing", async () => {
  const runtime = await runtimeFor("de", true, "Europe/Berlin");
  for (const [start, end] of [
    ["2027-02-30T09:00", "2027-03-01T10:00"],
    ["2027-03-28T02:30", "2027-03-28T04:00"],
    ["2027-10-31T02:30", "2027-10-31T04:00"],
    ["2027-01-11T09:00", "2027-01-11T09:00"],
  ]) {
    const form = new URLSearchParams({
      resource: "1",
      purpose: "Planning",
      kind: "Besprechung",
      start: start!,
      end: end!,
      key: "11111111-2222-4333-8444-555555555555",
    });
    expect(await runtime.run("POST", form.toString())).toMatchObject({
      kind: "redirect",
      location: expect.stringContaining("error=INVALID"),
    });
  }
  expect(runtime.calls).toEqual([]);
  const result = await runtime.run(
    "POST",
    new URLSearchParams({
      resource: "1",
      purpose: "Planning",
      kind: "Besprechung",
      start: "2027-01-11T09:00",
      end: "2027-01-11T10:00",
      key: "11111111-2222-4333-8444-555555555555",
      person: "account:someone-else",
    }).toString(),
  );
  expect(result).toMatchObject({ kind: "redirect", location: "/?saved=1" });
  expect(runtime.calls).toHaveLength(1);
  expect(runtime.calls[0]).toMatchObject({
    call: { input: { values: { person: "account:example", beginn: "2027-01-11T08:00:00Z", ende: "2027-01-11T09:00:00Z" } } },
  });
});
test("booking failures retain refusals and expose a localized recovery with status 500", async () => {
  for (const runtime of runtimes) {
    try {
      for (const status of [403, 404, 503]) {
        runtime.setFailure(status);
        const answer = await runtime.run();
        expect(answer.status).toBe(status === 503 ? 500 : status);
        if (answer.kind === "html") {
          expect(answer.body).toContain('role="alert"');
          expect(answer.body).toContain('href="/"');
          expect(answer.body).toContain(runtime.locale === "de" ? "nicht bestätigt" : "could not be confirmed");
          expect(answer.body).not.toContain("Internal fixture failure");
        }
      }
    } finally {
      runtime.setFailure();
    }
  }
});
test("booking forms bound echoed input and recover from a stale resource", async () => {
  const runtime = await runtimeFor("de");
  const form = new URLSearchParams({
    resource: "1",
    purpose: "Planning",
    kind: "Besprechung",
    start: "2027-01-11T09:00",
    end: "2027-01-11T10:00",
    key: "11111111-2222-4333-8444-555555555555",
  });
  runtime.setFailure(400, "reference");
  expect(await runtime.run("POST", form.toString())).toMatchObject({
    kind: "redirect",
    location: expect.stringContaining("error=INVALID"),
  });
  runtime.setFailure();
  for (const field of ["resource", "purpose", "start", "end", "kind", "key"]) form.set(field, "x".repeat(8000));
  const result = await runtime.run("POST", form.toString());
  expect(result.kind).toBe("redirect");
  if (result.kind === "redirect") {
    expect(result.location.length).toBeLessThan(400);
    const restored = new URL(result.location, "https://example.test").searchParams;
    expect(restored.get("purpose")).toHaveLength(200);
    expect(restored.get("start")).toHaveLength(16);
    expect(restored.get("key")).toMatch(/^[0-9a-f-]{36}$/);
  }
});
for (const locale of ["de", "en"])
  for (const width of [390, 1440])
    test(`bookings fit without clipping (${locale}, ${width})`, async () => {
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
            body: pages.get(locale)!,
            locale,
            theme: "light",
            kit: { origin, css: origin + "/public/code-kit/kit.css" },
          }),
        );
        await settled(page);
        expect(await page.getByRole("heading", { level: 1 }).textContent()).toBe(locale === "de" ? "Meine Buchungen" : "My bookings");
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        expect(
          await page.locator("main, section, th, td, form, label, input, select, button").evaluateAll((elements) =>
            elements.flatMap((element) => {
              const r = element.getBoundingClientRect();
              return element.scrollWidth > element.clientWidth + 1 || r.right > innerWidth + 1 || r.left < -1 ? [element.tagName] : [];
            }),
          ),
        ).toEqual([]);
        expect(await page.getByRole("navigation").count()).toBe(2);
        if (width === 1440) {
          const resource = await page.locator("select[name=resource]").boundingBox();
          const start = await page.locator("input[name=start]").boundingBox();
          expect(start?.x).toBe(resource?.x);
        }
        expect(await page.getByRole("link", { name: locale === "de" ? "Weiter" : "Next" }).count()).toBe(2);
      } finally {
        await context.close();
      }
    });
