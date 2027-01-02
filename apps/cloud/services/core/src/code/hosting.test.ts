import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODE_REQUEST_LIMITS, type CodeContext, type CodeRouteResponse, CodeRouteResponseSchema, generateCodeSdk } from "@k2b/cloud/code";
import { type CodeCheckedVersionManifest, type User, UserSchema } from "@k2b/cloud/contracts";
import type { AuthContext, RequestActor } from "@k2b/cloud/server";
import * as server from "@k2b/cloud/server";
import { Hono } from "hono";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { factsOfSort } from "../../../../../../scripts/fixtures/service-account-facts";
import * as downloads from "./file-download";
import { CodeRouteReadsUnavailable, type checkCodeRouteReads } from "./page-reads";
import type { CodeRouteAnswer, requestCodeRoute } from "./requests";
import { checkCodeCsrf, codeCsrf } from "./route-security";

const root = mkdtempSync(join(tmpdir(), "core-code-hosting-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
const { createCodeHostingRoutes, readCodeRequestBody } = await import("./hosting");

const codeId = "c_routehost";
const id = "11111111-1111-4111-8111-111111111111";
const person = UserSchema.parse({
  id,
  uid: "visitor",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Test",
  sn: "Person",
  displayName: "Test Person",
  mail: null,
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});
const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
});
function hosting(
  isPublic = false,
  signed = false,
  response: CodeRouteResponse | ((input: Parameters<typeof requestCodeRoute>[0]) => Promise<CodeRouteResponse>) = {
    kind: "json",
    status: 200,
    body: '{"returned":true}',
  },
  personalOwner: string | null = null,
  visitor: User = person,
  workload?: Extract<RequestActor, { kind: "service_account" }>,
  reads: CodeRouteAnswer["reads"] = [],
  checkReads?: typeof checkCodeRouteReads,
) {
  const rate = spyOn(server, "ratelimit").mockImplementation(({ id }) => ({
    id,
    check: async () => ({ limited: false, remaining: 1, resetIn: 1 }),
    checkOrThrow: async () => ({ limited: false, remaining: 1, resetIn: 1 }),
  }));
  const groups = spyOn(server, "getEffectiveGroups").mockResolvedValue([{ id: "group", name: "Group" }]);
  restores.push(
    () => rate.mockRestore(),
    () => groups.mockRestore(),
  );
  const route = { method: "ALL" as const, path: "/", public: isPublic };
  const manifest: CodeCheckedVersionManifest = {
    version: 1,
    entry: "code.ts",
    entrypoints: [{ kind: "route", entrypoint: "route:ALL:/", route, cron: null, file: "code.ts", line: 1 }],
    permissions: [],
    ai: false,
    policyRows: isPublic ? ["public_routes"] : [],
    hashes: { source: "a".repeat(64), sdk: "b".repeat(64), bundle: "c".repeat(64) },
  };
  const calls: Parameters<typeof requestCodeRoute>[0][] = [];
  const router = new Hono<AuthContext>();
  // Test the route after the same resolved authority that the framework supplies.
  if (signed || workload)
    router.use("*", async (c, next) => {
      c.set("actor", workload ?? { kind: "user", user: visitor });
      c.set(
        "accessSubject",
        workload ? { type: "service_account", serviceAccountId: workload.serviceAccount.id } : { type: "user", userId: visitor.id },
      );
      c.set("credentialKind", workload ? "api_key" : "session");
      c.set("sessionToken", "fixture-session");
      return next();
    });
  router.route(
    "/",
    createCodeHostingRoutes({
      kit: async () => null,
      origin: async () => "https://cloud.test",
      version: async () => ({
        versionId: "version",
        manifest,
        owner: personalOwner
          ? { kind: "person" as const, userId: personalOwner, name: "Lea Muster" }
          : { kind: "app" as const, appId: "probe" },
      }),
      request: async (input) => {
        calls.push(input);
        return { reads, ...(typeof response === "function" ? await response(input) : response) };
      },
      ...(checkReads ? { checkReads } : {}),
    }),
  );
  return { router, calls, rate, groups, manifest };
}
test("author routes cannot shadow the reserved native download path", async () => {
  const signed = hosting(false, true);
  signed.manifest.entrypoints[0]!.route!.path = "/:segment/:token";
  const ticket = spyOn(downloads, "takeCodeDownload").mockResolvedValue(null);
  restores.push(() => ticket.mockRestore());
  const response = await signed.router.request(`/code/${codeId}/~download/missing`);
  expect(response.status).toBe(404);
  expect(ticket).toHaveBeenCalledTimes(1);
  expect(signed.calls).toHaveLength(0);
  // The formerly colliding author segment remains an ordinary author route.
  expect((await signed.router.request(`/code/${codeId}/_download/own`)).status).toBe(200);
  expect(signed.calls).toHaveLength(1);
});
test("signed-in pages receive only the visitor projection; unsigned requests never reach the runner", async () => {
  const privatePage = hosting();
  expect((await privatePage.router.request(`/code/${codeId}/`)).status).toBe(401);
  expect(privatePage.calls).toHaveLength(0);
  const signed = hosting(false, true);
  const response = await signed.router.request(`/code/${codeId}/`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ returned: true });
  expect(signed.calls[0]?.request.user).toEqual({
    id,
    username: "visitor",
    groupIds: ["group"],
    groupNames: ["Group"],
    kind: "user",
    name: "Test Person",
  });
  expect(JSON.stringify(signed.calls)).not.toContain("fixture-session");
  expect(response.headers.get("cache-control")).toContain("no-store");
});
test("Core carries resolved visitor locale and zone into the SDK without forwarding cookies", async () => {
  for (const isPublic of [false, true]) {
    const sdk = await import(
      `data:text/javascript;base64,${Buffer.from(generateCodeSdk([], { mode: "personal" }).runtime + `\n// locale ${isPublic}`).toString("base64")}`
    );
    sdk.app.all(
      "/",
      (c: CodeContext) =>
        c.json({
          locale: c.locale,
          timeZone: c.timeZone,
          visitor: c.user?.id ?? null,
          cookie: c.req.raw.headers.get("cookie"),
          authorization: c.req.raw.headers.get("authorization"),
        }),
      { public: isPublic },
    );
    const page = hosting(isPublic, true, async (input) =>
      CodeRouteResponseSchema.parse(await sdk.__codeSdk.run(input.entrypoint, input.request)),
    );
    const router = new Hono<AuthContext & { Variables: { settings: { app: { locale: string; timezone: string } } } }>();
    router.use("*", async (c, next) => {
      c.set("settings", { app: { locale: "en-GB", timezone: "Pacific/Auckland" } });
      return next();
    });
    router.route("/", page.router);
    for (const [headers, expected] of [
      [
        { Cookie: "cloud.locale=de-CH; cloud.timezone=Europe/Berlin; session_token=private" },
        { locale: "de-CH", timeZone: "Europe/Berlin" },
      ],
      [
        { "X-Cloud-Locale": "en-US", Cookie: "cloud.locale=de; cloud.timezone=Invalid/Zone" },
        { locale: "en-US", timeZone: "Pacific/Auckland" },
      ],
      [{}, { locale: "en-GB", timeZone: "Pacific/Auckland" }],
    ] as const) {
      const response = await router.request(`/code/${codeId}/`, { headers, method: isPublic ? "POST" : "GET" });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ...expected, visitor: isPublic ? null : id, cookie: null, authorization: null });
      expect(page.calls.at(-1)?.request).toMatchObject(expected);
      expect(JSON.stringify(page.calls.at(-1))).not.toContain("session_token");
    }
  }
});

test("a Code's root without its slash moves to the slash, so the page's relative addresses stay below the Code", async () => {
  const signed = hosting(false, true);
  for (const method of ["GET", "HEAD"]) {
    const response = await signed.router.request(`/code/${codeId}?week=45`, { method });
    expect(response.status).toBe(308);
    expect(response.headers.get("location")).toBe(`/code/${codeId}/?week=45`);
  }
  expect(signed.calls).toHaveLength(0);
  expect((await signed.router.request(`/code/${codeId}/`)).status).toBe(200);
});
test("a browser visitor without a session goes to sign-in and comes back to the page; requests keep the stable code", async () => {
  const privatePage = hosting();
  const opened = await privatePage.router.request(`/code/${codeId}/?week=45`, { headers: { Accept: "text/html" } });
  expect(opened.status).toBe(302);
  expect(opened.headers.get("location")).toBe(`/auth/login?redirectTo=${encodeURIComponent(`/code/${codeId}/?week=45`)}`);
  const frame = await privatePage.router.request(`/code/${codeId}/`, { headers: { Accept: "text/html", "X-Code-Page": "frame" } });
  expect(frame.status).toBe(401);
  expect(await frame.json()).toEqual({ code: "code_sign_in_required" });
  expect((await privatePage.router.request(`/code/${codeId}/`, { method: "POST", headers: { Accept: "text/html" } })).status).toBe(401);
  expect(privatePage.calls).toHaveLength(0);
});
test("each member provider reaches the handler as a stable, minimal visitor identity", async () => {
  for (const profile of ["user"] as const) {
    for (const provider of ["local", "ipa"] as const) {
      const visitor = UserSchema.parse({
        ...person,
        profile,
        provider,
        displayName: "Visitor Name",
        mail: "private@example.test",
        ipa:
          provider === "ipa"
            ? {
                uidNumber: 1234,
                phone: null,
                employeeType: null,
                mobile: null,
                address: { street: null, postalCode: null, city: null, state: null },
                passwordExpires: null,
                lastLoginIpa: null,
                syncedAt: null,
                sshPublicKeys: ["private-directory-value"],
                sshFingerprints: [],
              }
            : null,
      });
      const page = hosting(false, true, undefined, null, visitor);
      for (let attempt = 0; attempt < 2; attempt++) {
        expect((await page.router.request(`/code/${codeId}/`, { headers: { "X-Provider-Token": "provider-secret" } })).status).toBe(200);
        expect(page.calls[attempt]?.request.user).toEqual({
          id,
          username: "visitor",
          groupIds: ["group"],
          groupNames: ["Group"],
          kind: profile,
          name: "Visitor Name",
        });
      }
      const payload = JSON.stringify(page.calls);
      for (const secret of ["fixture-session", "provider-secret", "private@example.test", "private-directory-value"])
        expect(payload).not.toContain(secret);
    }
  }
});
test("guests are refused on every page that is not public, for every method, before the Code is asked", async () => {
  // The rule reads only the visitor's profile: owner kind and owner never enter it.
  const guest = UserSchema.parse({ ...person, profile: "guest", roles: ["guest"] });
  const variants: Record<string, string>[] = [{}, { Accept: "text/html" }, { Accept: "text/html", "X-Code-Page": "frame" }];
  const page = hosting(false, true, undefined, null, guest);
  const groupLookups = page.groups.mock.calls.length;
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]) {
    for (const headers of variants) {
      // A guest who opens the page reads the Cloud's "not available" page instead (`page-host.render.test.ts`).
      if (method === "GET" && headers.Accept === "text/html" && !headers["X-Code-Page"]) continue;
      const response = await page.router.request(`/code/${codeId}/`, {
        method,
        headers: { ...headers, "X-Code-CSRF": codeCsrf("fixture-session", codeId) },
      });
      expect(response.status).toBe(403);
      if (method !== "HEAD") expect(await response.json()).toEqual({ code: "code_members_only" });
    }
  }
  expect(page.calls).toHaveLength(0);
  expect(page.groups.mock.calls.length).toBe(groupLookups);
  // A member on the same page reaches the handler.
  const member = hosting(false, true);
  expect((await member.router.request(`/code/${codeId}/`)).status).toBe(200);
  expect(member.calls).toHaveLength(1);
  // A public route stays open to a guest, anonymous as for everyone.
  const publicPage = hosting(true, true, undefined, null, guest);
  expect((await publicPage.router.request(`/code/${codeId}/`)).status).toBe(200);
  expect(publicPage.calls[0]?.request.user).toBeNull();
});
test("service accounts and agents cannot become page visitors", async () => {
  for (const kind of ["user_delegated", "resource_bound", "standalone", "agent", "code"] as const) {
    const workload: Extract<RequestActor, { kind: "service_account" }> = {
      kind: "service_account",
      serviceAccount: {
        id: "account",
        name: "Account",
        ...factsOfSort(kind),
        status: "active",
        appId: null,
        resourceType: null,
        resourceId: null,
        createdBy: null,
        createdAt: "2026-11-08T00:00:00Z",
      },
      delegatedUser: null,
      scopes: [],
    };
    const privatePage = hosting(false, false, undefined, null, person, workload);
    expect((await privatePage.router.request(`/code/${codeId}/`)).status).toBe(401);
    expect(privatePage.calls).toHaveLength(0);
    const publicPage = hosting(true, false, undefined, null, person, workload);
    expect((await publicPage.router.request(`/code/${codeId}/`)).status).toBe(200);
    expect(publicPage.calls[0]?.request.user).toBeNull();
  }
});
test("signed-in visitors share a bounded request budget by UID before runner admission", async () => {
  const page = hosting(false, true);
  const keys: string[] = [];
  page.rate.mockImplementation(({ id }) => ({
    id,
    check: async (key: string) => {
      keys.push(key);
      return { limited: true, remaining: 0, resetIn: 60 };
    },
    checkOrThrow: async () => ({ limited: true, remaining: 0, resetIn: 60 }),
  }));
  const response = await page.router.request(`/code/${codeId}/`);
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("60");
  expect(keys).toEqual([`user:${person.id}`]);
  expect(page.calls).toHaveLength(0);
});
test("public handlers are anonymous even for signed-in people and return exactly Code data", async () => {
  const page = hosting(true, true);
  const response = await page.router.request(`/code/${codeId}/`);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ returned: true });
  expect(page.calls[0]?.request.user).toBeNull();
  expect(page.rate).toHaveBeenCalled();
});
test("POST, PUT, PATCH and DELETE require a CSRF token bound to this session and Code", async () => {
  const page = hosting(false, true);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const token of [undefined, codeCsrf("other-session", codeId), codeCsrf("fixture-session", "other-code")]) {
      expect((await page.router.request(`/code/${codeId}/`, { method, headers: token ? { "X-Code-CSRF": token } : {} })).status).toBe(403);
    }
    expect(
      (await page.router.request(`/code/${codeId}/`, { method, headers: { "X-Code-CSRF": codeCsrf("fixture-session", codeId) } })).status,
    ).toBe(200);
  }
  expect(page.calls).toHaveLength(4);
});
/** What hosting answers the frame's host for a page with this HTML: Cloud's document, the title and the CSRF token. */
/** A frame answer names where the answering route's pages stand: a public route in the visitor frame. */
const frameAnswer = (body: string, csrf: string | null, frame: "workspace" | "reception" | "plain" = "reception") => ({
  document: expect.stringContaining(body),
  scripts: false,
  title: expect.any(String),
  csrf,
  frame,
});
test.each(["json", "text"] as const)("%s frame answers preserve status and escape their body", async (kind) => {
  for (const status of [200, 404, 500, 204, 205, 304]) {
    const body = '<script>alert("example")</script>';
    const page = hosting(false, true, { kind, status, body });
    const response = await page.router.request(`/code/${codeId}/`, { headers: { "X-Code-Page": "frame" } });
    expect(response.status).toBe(status);
    expect(response.headers.get("X-Code-Page")).toBe("frame");
    if ([204, 205, 304].includes(status)) expect(await response.text()).toBe("");
    else {
      const answer = await response.json();
      expect(answer.document).not.toContain(body);
      expect(answer).toMatchObject(frameAnswer("&lt;script&gt;", expect.any(String), "workspace"));
    }
    const head = await page.router.request(`/code/${codeId}/`, { method: "HEAD", headers: { "X-Code-Page": "frame" } });
    expect(head.status).toBe(status);
    expect(await head.text()).toBe("");
  }
});

test("HTML error statuses reach frame, raw and HEAD responses with the recovery body", async () => {
  const body = '<title>Try again</title><p role="alert">Please try again.</p>';
  for (const status of [404, 500]) {
    for (const marker of ["frame", "raw"]) {
      const page = hosting(false, true, { kind: "html", status, body });
      const response = await page.router.request(`/code/${codeId}/`, { headers: { "X-Code-Page": marker } });
      expect(response.status).toBe(status);
      if (marker === "frame") expect(await response.json()).toMatchObject(frameAnswer(body, expect.any(String), "workspace"));
      else expect(await response.text()).toBe(body);
      const head = await page.router.request(`/code/${codeId}/`, { method: "HEAD", headers: { "X-Code-Page": marker } });
      expect(head.status).toBe(status);
      expect(await head.text()).toBe("");
    }
  }
  const denied = hosting(
    false,
    true,
    { kind: "html", status: 500, body },
    null,
    person,
    undefined,
    [{ kind: "target", ref: { type: "example.record", id: "private" } }],
    async () => "forbidden",
  );
  const response = await denied.router.request(`/code/${codeId}/`, { headers: { "X-Code-Page": "frame" } });
  expect(response.status).toBe(403);
  expect(await response.text()).not.toContain(body);
});
test("public forms need no CSRF token or binding cookie, even with a browser session", async () => {
  const body = "<title>Saved</title><p>Saved</p>";
  for (const signed of [false, true]) {
    const page = hosting(true, signed, { kind: "html", status: 200, body });
    for (const method of ["GET", "POST"]) {
      const response = await page.router.request(`/code/${codeId}/`, {
        method,
        headers: { "X-Code-Page": "frame", "Content-Type": "application/x-www-form-urlencoded", cookie: "__Host-code-page-csrf=stale" },
        ...(method === "POST" ? { body: new URLSearchParams({ value: "one" }) } : {}),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(response.headers.get("X-Code-CSRF")).toBeNull();
      expect(await response.json()).toEqual(frameAnswer(body, null));
    }
    expect(page.calls[1]?.request.body).toBe("value=one");
    expect(page.calls.every((call) => call.request.user === null)).toBe(true);
    expect(page.groups).not.toHaveBeenCalled();
    expect(JSON.stringify(page.calls)).not.toContain("fixture-session");
    expect(JSON.stringify(page.calls)).not.toContain("stale");
  }
});

test("hosting keeps route paths consistent for current and earlier SDK request helpers", async () => {
  for (const earlier of [false, true]) {
    const runtimePath = join(root, `path-sdk-${earlier}.mjs`);
    const runtime = generateCodeSdk([], { mode: "personal" }).runtime;
    // Earlier immutable bundles read the URL pathname instead of the decoded middleware path.
    const earlierRuntime = runtime.replace("req: { raw, path,", "req: { raw, path: new URL(raw.url).pathname,");
    expect(earlierRuntime).not.toBe(runtime);
    writeFileSync(runtimePath, earlier ? earlierRuntime : runtime);
    const sdk = await import(runtimePath);
    sdk.app.use(async (c: CodeContext, next: () => Promise<Response>) => {
      if (c.req.path.startsWith("/returns")) return c.json({ path: c.req.path, error: "forbidden" }, 403);
      return next();
    });
    sdk.app.get("/returns", (c: CodeContext) => c.json({ path: c.req.path }), { public: true });
    sdk.app.get(
      "/items/:id",
      (c: CodeContext) =>
        c.json({
          path: c.req.path,
          id: c.req.param("id"),
          query: new URL(c.req.raw.url).search,
          pathname: new URL(c.req.raw.url).pathname,
          fragment: new URL(c.req.raw.url).hash,
        }),
      { public: true },
    );
    sdk.app.get("/:page", (c: CodeContext) => c.json({ path: c.req.path }), { public: true });
    sdk.app.get("/", (c: CodeContext) => c.json({ path: c.req.path }), { public: true });
    sdk.app.use("/x", (c: CodeContext) => c.json({ path: c.req.path, error: "forbidden" }, 403));
    sdk.app.get("/x/:page", (c: CodeContext) => c.json({ path: c.req.path }), { public: true });
    const page = hosting(true, false, async (input) =>
      CodeRouteResponseSchema.parse(await sdk.__codeSdk.run(input.entrypoint, input.request)),
    );
    page.manifest.entrypoints = sdk.__codeSdk.entries().map((entry: CodeCheckedVersionManifest["entrypoints"][number]) => ({
      ...entry,
      file: "code.ts",
      line: 1,
    }));
    // The dynamic route still matches; hosting canonicalizes its parameter before even an earlier SDK sees it.
    const guarded = await page.router.request(`/code/${codeId}/%72eturns?keep=%2f+%25`);
    expect(guarded.status).toBe(403);
    expect(await guarded.json()).toEqual({ path: "/returns", error: "forbidden" });
    expect(page.calls[0]?.request).toMatchObject({ path: "/returns", params: { page: "returns" }, query: "?keep=%2f+%25" });
    for (const id of [codeId, codeId.replace("_", "%5f")]) {
      for (const path of ["/returns", "/%72eturns", "/%72eturns/", "/x/returns"]) {
        const response = await page.router.request(`/code/${id}${path}`);
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({
          path: path === "/x/returns" ? path : path.endsWith("/") ? "/returns/" : "/returns",
          error: "forbidden",
        });
        expect(page.calls.at(-1)?.codeId).toBe(codeId);
      }
      const literal = await page.router.request(`/code/${id}/%2572eturns?keep=%2f+%25`);
      expect(literal.status).toBe(200);
      expect(await literal.json()).toEqual({ path: earlier ? "/%2572eturns" : "/%72eturns" });
      expect(page.calls.at(-1)?.request).toMatchObject({ params: { page: "%72eturns" }, query: "?keep=%2f+%25" });
      const home = await page.router.request(`/code/${id}/`);
      expect(home.status).toBe(200);
      expect(await home.json()).toEqual({ path: "/" });
    }
    // With no dynamic fallback, the encoded static segment is refused before dispatch to either SDK.
    page.manifest.entrypoints = page.manifest.entrypoints.filter((entry) => entry.route?.path !== "/:page" && entry.route?.path !== "/");
    const calls = page.calls.length;
    expect((await page.router.request(`/code/${codeId}/%72eturns`)).status).toBe(404);
    expect(page.calls).toHaveLength(calls);
    for (const value of ["a b€", "%2F", "%3F", "%23", "%25", "?", "#", "%"]) {
      const encoded = encodeURIComponent(value);
      const response = await page.router.request(`/code/${codeId}/items/${encoded}?keep=%2f+%25`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        path: earlier ? `/items/${encoded}` : `/items/${value}`,
        id: value,
        query: "?keep=%2f+%25",
        pathname: `/items/${encoded}`,
        fragment: "",
      });
    }
    const accepted = page.calls.length;
    for (const path of ["/items/a%2Fb", "/items/a%5Cb", "/items/%ZZ", "/items/%2e", "/items/%2e%2e"]) {
      expect((await page.router.request(`/code/${codeId}${path}`)).status).toBe(404);
    }
    expect(page.calls).toHaveLength(accepted);
  }
});

test("external public webhook POSTs cross hosting and SDK middleware without browser metadata", async () => {
  const runtimePath = join(root, "webhook-sdk.mjs");
  writeFileSync(runtimePath, generateCodeSdk([], { mode: "personal" }).runtime);
  const sdk = await import(runtimePath);
  const visited: string[] = [];
  sdk.app.use(async (c: CodeContext, next: () => Promise<Response>) => {
    visited.push(new URL(c.req.raw.url).pathname);
    if (!new URL(c.req.raw.url).pathname.startsWith("/hooks/") && !c.user) return c.json({ error: "forbidden" }, 403);
    return next();
  });
  sdk.app.post("/hooks/json", async (c: CodeContext) => c.json({ body: await c.req.json(), user: c.user }), { public: true });
  sdk.app.post("/hooks/text", async (c: CodeContext) => c.json({ body: await c.req.text(), user: c.user }), { public: true });
  sdk.app.post("/private", (c: CodeContext) => c.text("signed in"));
  sdk.app.post("/outside", (c: CodeContext) => c.text("unexpected"), { public: true });
  const page = hosting(true, false, async (input) =>
    CodeRouteResponseSchema.parse(await sdk.__codeSdk.run(input.entrypoint, input.request)),
  );
  page.manifest.entrypoints = sdk.__codeSdk
    .entries()
    .map((entry: { kind: "route"; entrypoint: string; route: { method: "POST"; path: string; public: boolean }; cron: null }) => ({
      ...entry,
      file: "code.ts",
      line: 1,
    }));
  for (const contentType of ["application/json", "application/json; charset=utf-8"]) {
    const response = await page.router.request(`/code/${codeId}/hooks/json`, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: '{"id":"evt_1"}',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ body: { id: "evt_1" }, user: null });
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("X-Code-CSRF")).toBeNull();
    expect(page.calls.at(-1)?.request.contentType).toBe("application/json");
  }
  for (const contentType of ["application/json; charset=utf-8", "application/x-www-form-urlencoded"]) {
    const body = contentType.startsWith("application/json") ? '{"id":"evt_2"}' : "id=evt_2";
    const response = await page.router.request(`/code/${codeId}/hooks/text`, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ body, user: null });
  }
  const oversized = await page.router.request(`/code/${codeId}/hooks/json`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: "x".repeat(CODE_REQUEST_LIMITS.publicBodyBytes) }),
  });
  expect(oversized.status).toBe(413);
  expect(page.calls).toHaveLength(4);
  expect(visited).toEqual(["/hooks/json", "/hooks/json", "/hooks/text", "/hooks/text"]);
  expect((await page.router.request(`/code/${codeId}/private`, { method: "POST" })).status).toBe(401);
  expect(visited).toHaveLength(4);
  const refused = await page.router.request(`/code/${codeId}/outside`, { method: "POST" });
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({ error: "forbidden" });
});
test("public page responses cannot authorize private form actions; opening a private page supplies its session token", async () => {
  const body = "<title>Mixed routes</title>";
  const page = hosting(true, true, { kind: "html", status: 200, body });
  page.manifest.entrypoints = [true, false].map((isPublic) => ({
    kind: "route",
    entrypoint: `route:ALL:/${isPublic ? "public" : "private"}`,
    route: { method: "ALL", path: isPublic ? "/public" : "/private", public: isPublic },
    file: "code.ts",
    line: 1,
    cron: null,
  }));
  const open = (path: string) => page.router.request(`/code/${codeId}/${path}`, { headers: { "X-Code-Page": "frame" } });
  const submit = (path: string, token?: string) =>
    page.router.request(`/code/${codeId}/${path}`, {
      method: "POST",
      headers: { "X-Code-Page": "frame", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(token ? { _csrf: token } : {}),
    });
  expect(await (await open("public")).json()).toEqual(frameAnswer(body, null));
  expect((await submit("private")).status).toBe(403);
  expect(page.calls).toHaveLength(1);
  const privatePage = await open("private");
  const token = privatePage.headers.get("X-Code-CSRF")!;
  expect(token).toBe(codeCsrf("fixture-session", codeId));
  expect((await submit("private", token)).status).toBe(200);
  expect(await (await submit("public", token)).json()).toEqual(frameAnswer(body, null));
  expect((await submit("private")).status).toBe(403);
  expect(page.calls).toHaveLength(4);
});
test("streamed bodies, not only advertised sizes, stay within the request budget", async () => {
  const request = new Request("https://cloud.example/", {
    method: "POST",
    body: new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(8));
        c.enqueue(new Uint8Array(8));
        c.close();
      },
    }),
  });
  await expect(readCodeRequestBody(request, 10, new AbortController().signal)).rejects.toThrow("code_request_size_limit");
  expect(checkCodeCsrf(undefined, codeId, "x")).toBe(false);
});
test("foreign redirects fail; own redirects remain inside this Code", async () => {
  const foreign = hosting(false, true, { kind: "redirect", status: 303, location: "https://evil.example" });
  expect((await foreign.router.request(`/code/${codeId}/`)).status).toBe(503);
  const own = hosting(false, true, { kind: "redirect", status: 303, location: "/next" });
  expect((await own.router.request(`/code/${codeId}/`)).headers.get("Location")).toBe(`/code/${codeId}/next`);
});

test("hosting middleware leaves neighbouring Core pages alone", async () => {
  const page = hosting();
  page.router.get("/me", (c) => c.text("Profile", 200, { "Cache-Control": "private" }));
  const response = await page.router.request("/me");
  expect(response.headers.get("Cache-Control")).toBe("private");
  expect(response.headers.get("X-Code-CSRF")).toBeNull();
});
test("public overload returns 429 without dispatching", async () => {
  const page = hosting(true);
  page.rate.mockImplementation(({ id }) => ({
    id,
    check: async () => ({ limited: true, remaining: 0, resetIn: 60_000 }),
    checkOrThrow: async () => ({ limited: true, remaining: 0, resetIn: 60_000 }),
  }));
  for (const method of ["GET", "POST"]) {
    const response = await page.router.request(`/code/${codeId}/`, { method });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
  }
  expect(page.calls).toHaveLength(0);
});

test("invalid UTF-8 and an expanded form never reach a handler", async () => {
  const page = hosting(false, true);
  const headers = { "X-Code-CSRF": codeCsrf("fixture-session", codeId) };
  expect((await page.router.request(`/code/${codeId}/`, { method: "POST", headers, body: new Uint8Array([0xff]) })).status).toBe(400);
  expect(
    (
      await page.router.request(`/code/${codeId}/`, {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/x-www-form-urlencoded" },
        body: `x=${"!".repeat(3000)}`,
      })
    ).status,
  ).toBe(413);
  expect(page.calls).toHaveLength(0);
});

test("a cancelled request stops waiting on a dependency before dispatch", async () => {
  const router = new Hono<AuthContext>();
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let dispatched = false;
  router.route(
    "/",
    createCodeHostingRoutes({
      kit: async () => null,
      origin: async () => "https://cloud.test",
      version: () => {
        entered();
        return new Promise(() => {});
      },
      request: async () => {
        dispatched = true;
        return { kind: "text", status: 200, body: "x", reads: [] };
      },
    }),
  );
  const cancel = new AbortController();
  const result = router.request(new Request(`https://cloud.test/code/${codeId}/`, { signal: cancel.signal }));
  await waiting;
  cancel.abort();
  expect((await result).status).toBe(504);
  expect(dispatched).toBe(false);
});

test("personal Code pages open for every signed-in person; public pages have no visitor identity", async () => {
  const other = "22222222-2222-4222-8222-222222222222";
  const foreign = hosting(false, true, undefined, other);
  const refused = await foreign.router.request(`/code/${codeId}/`);
  expect(refused.status).toBe(200);
  expect(foreign.calls[0]?.request.user?.id).toBe(id);
  expect((await hosting(false, false, undefined, id).router.request(`/code/${codeId}/`)).status).toBe(401);
  const owner = hosting(false, true, undefined, id);
  expect((await owner.router.request(`/code/${codeId}/`)).status).toBe(200);
  expect(owner.calls[0]?.request.user).toEqual({
    id,
    username: "visitor",
    groupIds: ["group"],
    groupNames: ["Group"],
    kind: "user",
    name: "Test Person",
  });
  const open = hosting(true, true, undefined, other);
  expect((await open.router.request(`/code/${codeId}/`)).status).toBe(200);
  expect(open.calls[0]?.request.user).toBeNull();
});

test("the frame's host receives Cloud's document only from hosting, never Code JSON shaped like one", async () => {
  const body = "<title>Workshop &amp; Co</title><p>Ready</p><form><input name=q></form>";
  const page = hosting(false, true, { kind: "html", status: 200, body });
  const answer = await page.router.request(`/code/${codeId}/`, { headers: { "X-Code-Page": "frame" } });
  expect(answer.headers.get("X-Code-Page")).toBe("frame");
  expect(answer.headers.get("Vary")).toContain("X-Code-Page");
  const frame: { document: string; title: string; csrf: string | null } = await answer.json();
  expect(frame).toEqual({ ...frameAnswer(body, codeCsrf("fixture-session", codeId), "workspace"), title: "Workshop & Co" });
  // Cloud's policy stands in front of the page's first byte.
  expect(frame.document.indexOf("Content-Security-Policy")).toBeLessThan(frame.document.indexOf("<body>"));
  expect(frame.document).toContain("connect-src 'none'");
  // Code JSON shaped like an answer is data: a link or form that gets it shows it as text in Cloud's own document.
  const spoof = hosting(false, true, {
    kind: "json",
    status: 200,
    body: JSON.stringify({ document: "<script>alert(1)</script>", csrf: "x" }),
  });
  const data = await spoof.router.request(`/code/${codeId}/`, { headers: { "X-Code-Page": "frame" } });
  const shown: { document: string } = await data.json();
  expect(shown.document).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(shown.document).not.toContain("<script>alert(1)");
  // A page's own fetch reads its HTML as text, never as a document of the Cloud origin.
  const raw = await page.router.request(`/code/${codeId}/`, { headers: { "X-Code-Page": "raw" } });
  expect(raw.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  expect(raw.headers.get("X-Code-Answer")).toBe("html");
  expect(await raw.text()).toBe(body);
});

test("a file a route answers with is always a sandboxed download, whoever asks for it", async () => {
  const file = hosting(false, true, {
    kind: "file",
    status: 200,
    name: "Bestellungen März.csv",
    type: "text/html",
    body: Buffer.from("<script>alert(1)</script>").toString("base64"),
  });
  for (const headers of [{}, { Accept: "text/html" }, { "X-Code-Page": "raw" }] as Record<string, string>[]) {
    const response = await file.router.request(`/code/${codeId}/`, { headers });
    expect(response.headers.get("Content-Disposition")).toBe(
      `attachment; filename="Bestellungen M_rz.csv"; filename*=UTF-8''Bestellungen%20M%C3%A4rz.csv`,
    );
    expect(response.headers.get("Content-Security-Policy")).toBe("sandbox; default-src 'none'");
    expect(await response.text()).toBe("<script>alert(1)</script>");
  }
  const odd = hosting(false, true, { kind: "file", status: 200, name: "x", type: "not a type", body: "" });
  expect((await odd.router.request(`/code/${codeId}/`)).headers.get("Content-Type")).toBe("application/octet-stream");
});

test("a submit through the frame's host still needs the CSRF field of this session and Code", async () => {
  const page = hosting(false, true, { kind: "html", status: 200, body: "<title>Saved</title>" });
  const post = (fields: Record<string, string>) =>
    page.router.request(`/code/${codeId}/`, {
      method: "POST",
      headers: { "X-Code-Page": "frame", "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields),
    });
  expect((await post({ value: "one" })).status).toBe(403);
  expect((await post({ _csrf: codeCsrf("other-session", codeId), value: "one" })).status).toBe(403);
  expect(page.calls).toHaveLength(0);
  const accepted = await post({ _csrf: codeCsrf("fixture-session", codeId), value: "one" });
  expect(accepted.status).toBe(200);
  expect(accepted.headers.get("X-Code-Page")).toBe("frame");
  expect(page.calls[0]?.request.body).toBe("value=one");
});

// The no-access page itself is rendered in page-host.render.test.ts, which supplies the SSR runtime.
test("G1: hosting asks the read check with the visitor and route before anything leaves", async () => {
  const reads: CodeRouteAnswer["reads"] = [{ kind: "target", ref: { type: "pulse.base", id: "Base01" } }];
  const asked: Parameters<typeof checkCodeRouteReads>[0][] = [];
  const allowed = hosting(false, true, undefined, null, person, undefined, reads, async (input) => {
    asked.push(input);
    return "deliver";
  });
  expect((await allowed.router.request(`/code/${codeId}/`)).status).toBe(200);
  expect(asked[0]?.reads).toEqual(reads);
  expect(asked[0]?.route.public).toBe(false);
  expect(asked[0]?.visitor?.accessSubject).toEqual({ type: "user", userId: id });

  const refused = hosting(
    false,
    true,
    { kind: "json", status: 200, body: '{"secret":42}' },
    null,
    person,
    undefined,
    reads,
    async () => "forbidden",
  );
  const json = await refused.router.request(`/code/${codeId}/`);
  expect(json.status).toBe(403);
  expect(await json.json()).toEqual({ code: "code_page_access_denied" });

  const publicPage = hosting(true, false, undefined, null, person, undefined, reads, async (input) => {
    asked.push(input);
    return "forbidden";
  });
  expect((await publicPage.router.request(`/code/${codeId}/`)).status).toBe(403);
  expect(asked.at(-1)?.visitor).toBeNull();
  expect(asked.at(-1)?.route.public).toBe(true);

  const unavailable = hosting(false, true, undefined, null, person, undefined, reads, async () => {
    throw new CodeRouteReadsUnavailable("reader down");
  });
  const failed = await unavailable.router.request(`/code/${codeId}/`);
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({ code: "code_page_access_unavailable" });
});

test("only signed, script-enabled private POST routes accept a bounded file and keep its bytes out of the run input", async () => {
  const page = hosting(false, true);
  const path = `/code/${codeId}/`;
  const bytes = new Uint8Array([0, 255, 1, 128]);
  const headers = {
    "Content-Type": "application/octet-stream",
    "X-Code-Upload-Bytes": String(bytes.length),
    "X-Code-CSRF": codeCsrf("fixture-session", codeId),
  };
  const post = { method: "POST", headers, body: bytes };
  expect((await page.router.request(path, post)).status).toBe(415);
  page.manifest.entrypoints[0]!.route!.scripts = true;
  const visitor = hosting(true, true);
  visitor.manifest.entrypoints[0]!.route!.scripts = true;
  expect((await visitor.router.request(path, post)).status).toBe(415);
  expect((await page.router.request(path, { ...post, headers: { ...headers, "X-Code-CSRF": "" } })).status).toBe(403);
  expect(
    (
      await page.router.request(path, {
        ...post,
        headers: { ...headers, "X-Code-Upload-Bytes": String(CODE_REQUEST_LIMITS.uploadBytes + 1) },
      })
    ).status,
  ).toBe(413);
  expect(page.calls).toHaveLength(0);
  expect((await page.router.request(path, post)).status).toBe(200);
  expect(page.calls[0]?.request).toMatchObject({ body: "", user: { id }, upload: { uploadId: expect.any(String), size: 4 } });
  expect(new Uint8Array(await new Response(page.calls[0]?.uploadBody).arrayBuffer())).toEqual(bytes);
});
