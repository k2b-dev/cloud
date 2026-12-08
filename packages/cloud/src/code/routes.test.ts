import { expect, test } from "bun:test";
import { CodeRouteSchema, codeOwnPath, codeRouteHref, matchCodeRoute } from "../contracts/code-routes";
import { analyzeCode } from "./checker-analysis";
import { generateCodeSdk } from "./generator";
import { type CodeRouteRequest, CodeRouteRequestSchema } from "./request-contract";
import { sdkFixture } from "./sdk.test-fixture";

const sdk = generateCodeSdk([sdkFixture()], {
  mode: "resource",
  owner: { kind: "resource", ref: { type: "work-shop.workshop", id: "owner" } },
});
const analyze = (source: string) => analyzeCode({ sdk, entry: "code.ts", aiOperations: [], files: { "code.ts": source } });
test("the native download segment cannot be declared by an author", () => {
  expect(CodeRouteSchema.safeParse({ method: "GET", path: "/~download/:token", public: false }).success).toBe(false);
  expect(analyze('import { app } from "@sdk"; app.get("/~download/:token", c => c.text("shadow"));').diagnostics.length).toBeGreaterThan(0);
  expect(CodeRouteSchema.safeParse({ method: "GET", path: "/_download/:token", public: false }).success).toBe(true);
});
test("routes are checked entrypoints; public exposure is explicit and permissions name their handler", () => {
  const result = analyze(`import { app, work_shop } from "@sdk";
app.get("/items/:id", async c => c.json(await work_shop.workshop("one").item.create({ title: c.req.param("id"), idempotencyKey: "one" })), { public: true });
app.post("/items", c => c.redirect("/"));`);
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints.map((e) => e.route)).toEqual([
    { method: "GET", path: "/items/:id", page: false, public: true },
    { method: "POST", path: "/items", page: false, public: false },
  ]);
  expect(result.permissions[0]?.entrypoints).toEqual(["route:GET:/items/:id"]);
});
test("a route renders its pages without the Cloud layout only when it says layout plain, checked and at runtime alike", async () => {
  const source = `import { app } from "@sdk";
app.get("/survey", c => c.text("x"), { public: true, layout: "plain" });
app.get("/alone", c => c.text("x"), { layout: "plain" });
app.get("/", c => c.text("x"));`;
  const result = analyze(source);
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints.map((e) => e.route)).toEqual([
    { method: "GET", path: "/survey", page: false, public: true, layout: "plain" },
    { method: "GET", path: "/alone", page: false, public: false, layout: "plain" },
    { method: "GET", path: "/", page: false, public: false },
  ]);
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(sdk.runtime).toString("base64")}`);
  runtime.app.get("/survey", () => new Response(), { public: true, layout: "plain" });
  runtime.app.get("/", () => new Response());
  expect(runtime.__codeSdk.entries().map((entry: { route: unknown }) => entry.route)).toEqual([
    { method: "GET", path: "/survey", public: true, layout: "plain" },
    { method: "GET", path: "/", public: false },
  ]);
});
test("audience owner-data is an explicit literal option, checked and at runtime alike (G1)", async () => {
  const source = `import { app } from "@sdk";
app.get("/report", c => c.text("x"), { audience: "owner-data" });
app.get("/", c => c.text("x"));`;
  const result = analyze(source);
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints.map((e) => e.route)).toEqual([
    { method: "GET", path: "/report", page: false, public: false, audience: "owner-data" },
    { method: "GET", path: "/", page: false, public: false },
  ]);
  // A fresh module: the layout test above registered routes on the shared one.
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(`${sdk.runtime}\n// G1`).toString("base64")}`);
  runtime.app.get("/report", () => new Response(), { audience: "owner-data" });
  expect(runtime.__codeSdk.entries().map((entry: { route: unknown }) => entry.route)).toEqual([
    { method: "GET", path: "/report", public: false, audience: "owner-data" },
  ]);
  const computed = analyze(`import { app } from "@sdk";
const audience = "owner-data";
app.get("/a", c => c.text("x"), { audience });
app.get("/b", c => c.text("x"), { audience: "everyone" });`);
  expect(computed.diagnostics.filter((diagnostic) => diagnostic.code === "code_static_route")).toHaveLength(2);
});
test("route options other than literal public and layout plain fail closed", () => {
  const options = [
    '{ layout: "full" }',
    "{ layout: kind }",
    "{ public: true, public: false }",
    '{ public: true, label: "x" }',
    "{ ...more }",
    "{ scripts: false }",
    "{ scripts: grant }",
  ];
  const result = analyze(`import { app } from "@sdk";
const kind = "plain";
const more = { public: true };
const grant = true;
${options.map((option, index) => `app.get("/r${index}", c => c.text("x"), ${option});`).join("\n")}`);
  expect(result.diagnostics.filter((diagnostic) => diagnostic.code === "code_static_route")).toHaveLength(options.length);
  expect(result.entrypoints).toEqual([]);
});
test("a page's own scripts are asked for with the literal scripts: true, and the route says so", () => {
  const result = analyze(`import { app, html } from "@sdk";
app.get("/", () => html\`<title>Page</title>\`, { scripts: true });`);
  expect(result.diagnostics).toEqual([]);
  expect(result.entrypoints.map((entry) => entry.route)).toEqual([{ method: "GET", path: "/", public: false, page: true, scripts: true }]);
});
test("computed exposure, unsafe paths, nested and duplicate registrations fail closed", () => {
  for (const registration of [
    'app.get("/", c => c.text("x"), { public: Boolean(1) });',
    'app.get("/../outside", c => c.text("x"));',
    'app.get("https://example.com", c => c.text("x"));',
    'function f() { app.get("/", c => c.text("x")); }',
    'app.get("/", c => c.text("x")); app.get("/", c => c.text("y"));',
  ])
    expect(analyze(`import { app } from "@sdk"; ${registration}`).diagnostics.length).toBeGreaterThan(0);
});
test("all methods, root and params share the checked route grammar", () => {
  const route = CodeRouteSchema.parse({ method: "GET", path: "/items/:id", public: false });
  expect(matchCodeRoute(route, "HEAD", "/items/a%20b")).toEqual({ id: "a b" });
  for (const path of ["/items/a/b", "/items/%2fother", "/items/%2e%2e", "/items/%ZZ"])
    expect(matchCodeRoute(route, "GET", path)).toBeNull();
  expect(matchCodeRoute(route, "POST", "/items/one")).toBeNull();
});
test("literal segments may name files, never the dot segments", () => {
  for (const path of ["/export.csv", "/vendor/chart.min.js", "/.well-known", "/a..b"])
    expect(CodeRouteSchema.safeParse({ method: "GET", path, public: false }).success).toBe(true);
  for (const path of ["/.", "/..", "/a/../b", "/a/./b", "/./", "/a/.."])
    expect(CodeRouteSchema.safeParse({ method: "GET", path, public: false }).success).toBe(false);
  const route = CodeRouteSchema.parse({ method: "GET", path: "/export.csv", public: false });
  expect(matchCodeRoute(route, "GET", "/export.csv")).toEqual({});
  expect(matchCodeRoute(route, "GET", "/exportXcsv")).toBeNull();
});
test("static route segments match exactly while parameter data is decoded once", () => {
  const route = { method: "GET" as const, path: "/returns/:id", public: false };
  expect(matchCodeRoute(route, "GET", "xreturns/one")).toBeNull();
  expect(matchCodeRoute({ ...route, path: "/" }, "GET", "")).toBeNull();
  expect(matchCodeRoute(route, "GET", "/%72eturns/one")).toBeNull();
  // Exact matching also applies if the declaration grammar later admits reserved characters.
  expect(matchCodeRoute({ ...route, path: "/@returns/:id" }, "GET", "/%40returns/one")).toBeNull();
  expect(matchCodeRoute(route, "GET", "/returns/a%20b%E2%82%AC")).toEqual({ id: "a b€" });
  for (const value of ["%2F", "%3F", "%23", "%25"])
    expect(matchCodeRoute(route, "GET", `/returns/${encodeURIComponent(value)}`)).toEqual({ id: value });
});
test("redirects resolve within the Code namespace and cannot escape through URL tricks", () => {
  expect(codeOwnPath("c_one", "/items?q=one")).toBe("/code/c_one/items?q=one");
  expect(codeOwnPath("c_one", "/code/c_one/items")).toBe("/code/c_one/items");
  for (const path of ["//evil.test", "https://evil.test", "/../admin", "/%2E%2e/admin", "/x%2fy", "/x\\y", "/code/c_two/"])
    expect(() => codeOwnPath("c_one", path)).toThrow();
});
test("a Code-relative route path is appended under its Code, also under /code/; anything else has no URL", () => {
  expect(codeRouteHref("c_one", "/")).toBe("/code/c_one/");
  expect(codeRouteHref("c_one", "/items/")).toBe("/code/c_one/items/");
  expect(codeRouteHref("c_one", "/code/import")).toBe("/code/c_one/code/import");
  expect(codeRouteHref("c_one", "/code/c_one/items")).toBe("/code/c_one/code/c_one/items");
  expect(codeRouteHref("c one", "/x")).toBe("/code/c%20one/x");
  const foreign = ["", "x", "//evil.test", "https://evil.test", "/../admin", "/%2E%2e/admin"];
  for (const path of [...foreign, "/x%2fy", "/x\\y", "/x?q=1", "/x#a", "/a b", "/%E0"]) expect(codeRouteHref("c_one", path)).toBeNull();
});
test("SDK runtime routes return description responses without cookies, HTML or arbitrary headers", async () => {
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(sdk.runtime).toString("base64")}`);
  runtime.app.get("/items/:id", (c: { user: unknown; req: { param(name: string): string }; json(value: unknown): Response }) =>
    c.json({ user: c.user, id: c.req.param("id") }),
  );
  const result = await runtime.__codeSdk.run("route:GET:/items/:id", {
    method: "GET",
    path: "/items/a",
    query: "",
    contentType: "text/plain",
    body: "",
    params: { id: "a" },
    user: {
      id: "visitor",
      username: "visitor",
      groupIds: [],
      groupNames: [],
      kind: "guest",
      name: "Visitor",
      token: "must-not-reach-handler",
    },
  });
  expect(result).toEqual({
    kind: "json",
    status: 200,
    body: JSON.stringify({
      user: { id: "visitor", username: "visitor", groupIds: [], groupNames: [], kind: "guest", name: "Visitor" },
      id: "a",
    }),
  });
  runtime.app.get("/public", (c: { user: unknown; json(value: unknown): Response }) => c.json(c.user), { public: true });
  expect(
    await runtime.__codeSdk.run("route:GET:/public", {
      method: "GET",
      path: "/public",
      query: "",
      contentType: "text/plain",
      body: "",
      params: {},
      user: { id: "visitor" },
    }),
  ).toEqual({ kind: "json", status: 200, body: "null" });
});

test("route requests accept only explicit visitor fields and never incoming headers or cookies", () => {
  const request = {
    codeId: "c_one",
    method: "GET",
    path: "/",
    query: "",
    contentType: "text/plain",
    body: "",
    params: {},
    user: { id: "visitor", username: "visitor", groupIds: [], groupNames: [], kind: "user", name: "Visitor" },
  } satisfies CodeRouteRequest;
  expect(CodeRouteRequestSchema.parse(request).user).toEqual(request.user);
  expect(CodeRouteRequestSchema.parse({ ...request, locale: "de-CH", timeZone: "Europe/Berlin" })).toMatchObject({
    locale: "de-CH",
    timeZone: "Europe/Berlin",
  });
  for (const key of ["locale", "timeZone"]) expect(CodeRouteRequestSchema.safeParse({ ...request, [key]: 42 }).success).toBe(false);
  expect(CodeRouteRequestSchema.parse({ ...request, user: null }).user).toBeNull();
  expect(CodeRouteRequestSchema.safeParse({ ...request, headers: { authorization: "browser-credential" } }).success).toBe(false);
  expect(CodeRouteRequestSchema.safeParse({ ...request, cookies: { session_token: "browser-credential" } }).success).toBe(false);
  for (const user of [
    { ...request.user, kind: "agent" },
    { ...request.user, kind: "service_account" },
    { ...request.user, provider: "provider-secret" },
    { ...request.user, token: "provider-secret" },
  ])
    expect(CodeRouteRequestSchema.safeParse({ ...request, user }).success).toBe(false);
});

test("SDK visitor metadata stays per invocation, with deterministic defaults for older queued requests", async () => {
  expect(analyze('import { app } from "@sdk"; app.get("/", c => c.json({ locale: c.locale, timeZone: c.timeZone }));').diagnostics).toEqual(
    [],
  );
  const runtime = await import(`data:text/javascript;base64,${Buffer.from(sdk.runtime + "\n// visitor metadata").toString("base64")}`);
  runtime.app.get("/", (c: { locale: string; timeZone: string; json(value: unknown): Response }) =>
    c.json({ locale: c.locale, timeZone: c.timeZone }),
  );
  const request = { codeId: "c_one", method: "GET", path: "/", query: "", params: {}, contentType: "text/plain", body: "", user: null };
  for (const metadata of [{ locale: "de-CH", timeZone: "Europe/Berlin" }, { locale: "en-US", timeZone: "America/New_York" }, {}]) {
    const response = await runtime.__codeSdk.run("route:GET:/", { ...request, ...metadata });
    expect(JSON.parse(response.body)).toEqual({ locale: "en", timeZone: "UTC", ...metadata });
  }
});

test("personal Code registers private and public routes like resource Code", () => {
  for (const options of ["", ", { public: true }"]) {
    const result = analyzeCode({
      sdk: generateCodeSdk([], { mode: "personal" }),
      entry: "code.ts",
      aiOperations: [],
      files: { "code.ts": `import { app } from "@sdk"; app.get("/", c => c.text("x")${options});` },
    });
    expect(result.diagnostics).toEqual([]);
    expect(result.entrypoints.map((entry) => entry.route)).toEqual([{ method: "GET", path: "/", page: false, public: options !== "" }]);
  }
});

test("checked manifests bind route descriptors and public classification", async () => {
  const { CodeCheckedVersionManifestSchema } = await import("../contracts/code-version");
  const manifest = {
    version: 1,
    entry: "code.ts",
    entrypoints: [
      { kind: "route", entrypoint: "route:GET:/", route: { method: "GET", path: "/", public: true }, cron: null, file: "code.ts", line: 1 },
    ],
    permissions: [],
    ai: false,
    policyRows: [],
    hashes: { source: "a".repeat(64), sdk: "b".repeat(64), bundle: "c".repeat(64) },
  };
  expect(CodeCheckedVersionManifestSchema.safeParse(manifest).success).toBe(false);
  expect(CodeCheckedVersionManifestSchema.safeParse({ ...manifest, policyRows: ["public_routes"] }).success).toBe(true);
  for (const entry of [
    { ...manifest.entrypoints[0], route: undefined },
    { ...manifest.entrypoints[0], kind: "manual" },
  ])
    expect(CodeCheckedVersionManifestSchema.safeParse({ ...manifest, entrypoints: [entry], policyRows: ["public_routes"] }).success).toBe(
      false,
    );
});

test("checked manifests bind owner-data routes to their own classification", async () => {
  const { CodeCheckedVersionManifestSchema } = await import("../contracts/code-version");
  const manifest = {
    version: 1,
    entry: "code.ts",
    entrypoints: [
      {
        kind: "route",
        entrypoint: "route:GET:/",
        route: { method: "GET", path: "/", public: false, audience: "owner-data" },
        cron: null,
        file: "code.ts",
        line: 1,
      },
    ],
    permissions: [],
    ai: false,
    policyRows: [],
    hashes: { source: "a".repeat(64), sdk: "b".repeat(64), bundle: "c".repeat(64) },
  };
  expect(CodeCheckedVersionManifestSchema.safeParse(manifest).success).toBe(false);
  expect(CodeCheckedVersionManifestSchema.safeParse({ ...manifest, policyRows: ["public_routes"] }).success).toBe(false);
  expect(CodeCheckedVersionManifestSchema.safeParse({ ...manifest, policyRows: ["owner_data"] }).success).toBe(true);
});
