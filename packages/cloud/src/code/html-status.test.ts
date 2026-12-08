import { expect, test } from "bun:test";
import type { CodeContext } from "./authoring-types";
import { analyzeCode } from "./checker-analysis";
import { generateCodeSdk } from "./generator";
import { CodeRouteResponseSchema } from "./request-contract";

const sdk = generateCodeSdk([], { mode: "personal" });
const request = { codeId: "c_html", method: "GET", path: "/", query: "", params: {}, body: "", contentType: "text/plain", user: null };

test("HTML status passes through the SDK without changing escaping or the original page", async () => {
  const module = await import(`data:text/javascript;base64,${Buffer.from(sdk.runtime).toString("base64")}`);
  const page = module.html`<h1>${"<example>"}</h1>`;
  module.app.get("/", (c: CodeContext) => c.html(page, 500));
  module.app.get("/not-found", (c: CodeContext) => c.html(page, 404));
  module.app.get("/original", () => page);
  module.app.get("/default", (c: CodeContext) => c.html(page));
  for (const [path, status] of [
    ["/", 500],
    ["/not-found", 404],
    ["/original", 200],
    ["/default", 200],
  ] as const) {
    expect(CodeRouteResponseSchema.parse(await module.__codeSdk.run(`route:GET:${path}`, { ...request, path }))).toEqual({
      kind: "html",
      status,
      body: "<h1>&lt;example&gt;</h1>",
    });
  }
  for (const [index, value] of ["text", { text: "<h1>fake</h1>" }].entries()) {
    const path = `/fake-${index}`;
    module.app.get(path, (c: CodeContext) => Reflect.apply(c.html, c, [value, 500]));
    await expect(module.__codeSdk.run(`route:GET:${path}`, { ...request, path })).rejects.toMatchObject({ code: "code_invalid_response" });
  }
});

test("HTML statuses follow the response bounds and always allow a body", async () => {
  const module = await import(`data:text/javascript;base64,${Buffer.from(sdk.runtime + "\n// status bounds").toString("base64")}`);
  for (const [index, status] of [199, 600, 500.5, NaN, 204, 205, ...Array.from({ length: 100 }, (_, index) => 300 + index)].entries()) {
    const path = `/invalid-${index}`;
    module.app.get(path, (c: CodeContext) => c.html(module.html`<p>Invalid</p>`, status));
    await expect(module.__codeSdk.run(`route:GET:${path}`, { ...request, path })).rejects.toMatchObject({ code: "code_invalid_response" });
    expect(CodeRouteResponseSchema.safeParse({ kind: "html", status, body: "<p>Invalid</p>" }).success).toBe(false);
  }
  for (const status of [200, 201, 299, 400, 404, 500, 599]) {
    const path = `/valid-${status}`;
    module.app.get(path, (c: CodeContext) => c.html(module.html`<p>Valid</p>`, status));
    expect(CodeRouteResponseSchema.parse(await module.__codeSdk.run(`route:GET:${path}`, { ...request, path }))).toEqual({
      kind: "html",
      status,
      body: "<p>Valid</p>",
    });
  }
  const result = analyzeCode({
    sdk,
    entry: "code.ts",
    aiOperations: [],
    files: {
      "code.ts": 'import { app, html } from "@sdk"; app.get("/", c => c.html(html`<p>Try again</p>`, 500)); export default app;',
    },
  });
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints[0]?.route?.page).toBe(true);
});
