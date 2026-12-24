import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODE_FRAME_SANDBOX, codeFrameDocument } from "@k2b/cloud/code";
import { type CodeCheckedVersionManifest, UserSchema } from "@k2b/cloud/contracts";
import * as server from "@k2b/cloud/server";
import { Hono } from "hono";
import { createComponent } from "solid-js";
import { renderToString } from "solid-js/web";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { stubConnections } from "../../../../../../scripts/fixtures/platform";
import type { CodePageLabel } from "./page-provenance-contracts";
import type { CodeRequestOwner } from "./requests";

const root = mkdtempSync(join(tmpdir(), "core-code-page-host-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
const { createCodeHostingRoutes } = await import("./hosting");
const { CODE_INITIAL_PAGE_SOURCE } = await import("./authoring-contracts");
const { buildCodePage } = await import("./page.test-source");
const { CodeRequestError } = await import("./requests");
const { Layout } = await import("@k2b/cloud/ssr");
const { withCoreStylesheet } = await import("@k2b/cloud/ssr/testing");
const { ssr } = await import("../config");
const railSnapshot = await import("@k2b/cloud/services/rail-snapshot");
const settingsMiddleware = await import("@k2b/cloud/server/middleware/settings");
const panelConsent = await import("@k2b/cloud/ssr/panel-consent");
const adminStatus = await import("@k2b/cloud/ssr/admin-status");
const { defaultRailPreferences } = await import("@k2b/cloud/contracts/rail-preferences");
// Hosting derives each page's opaque version value from the installation secret.
let secret: ReturnType<typeof stubConnections> | undefined;
beforeAll(() => {
  secret = stubConnections();
});
afterAll(() => secret?.mockRestore());
// What html`` makes of a page whose data tried to break out: escaped data, and markup the Code wrote itself that
// tries to close the frame. Neither may become markup of the Cloud page.
const body =
  '<title>&lt;script&gt;Workshop&lt;/script&gt;</title><main class="page"><h1>Workshop</h1><p>&lt;svg onload=alert(1)&gt;</p>' +
  '<form method="post" action="/find"><label class="field"><span>Barcode</span><input name="barcode"></label></form>' +
  '</main>"></iframe><script>alert("escaped")</script>';
const plainBody = "<title>Plain</title><p>Hello</p>";
/** The Cloud page without the frame's document: what the browser parses as the Cloud page's own markup. */
const cloudMarkup = (html: string) => html.replace(/\ssrcdoc="[^"]*"/, "");
const decoded = (value: string | undefined) =>
  value?.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&#39;", "'").replaceAll("&amp;", "&");
/** The wrapper's document as the browser parses it from the Cloud page: the outer `srcdoc` attribute, decoded. */
const wrapperOf = (html: string) => decoded(html.match(/\ssrcdoc="([^"]*)"/)?.[1]);
/** The frame's document inside the wrapper, decoded once more. */
const srcdoc = (html: string) => decoded(wrapperOf(html)?.match(/\ssrcdoc="([^"]*)"/)?.[1]);
test.each([200, 404, 500])("Core hosts a sandboxed page with its HTTP status (%s)", async (status) => {
  const rate = spyOn(server, "ratelimit").mockImplementation(({ id }) => ({
    id,
    check: async () => ({ limited: false, remaining: 1, resetIn: 1 }),
    checkOrThrow: async () => ({ limited: false, remaining: 1, resetIn: 1 }),
  }));
  const manifest: CodeCheckedVersionManifest = {
    version: 1,
    entry: "code.ts",
    entrypoints: [
      {
        kind: "route",
        entrypoint: "route:GET:/",
        route: { method: "GET", path: "/", public: true },
        cron: null,
        file: "code.ts",
        line: 1,
      },
    ],
    permissions: [],
    ai: false,
    policyRows: ["public_routes"],
    hashes: { source: "a".repeat(64), sdk: "b".repeat(64), bundle: "c".repeat(64) },
  };
  const router = new Hono()
    .use("*", async (c, next) => {
      c.set("runtime" as never, { apps: [] } as never);
      await next();
    })
    .route(
      "/",
      createCodeHostingRoutes({
        kit: async () => null,
        origin: async () => "https://cloud.test",
        version: async () => ({ versionId: "version", manifest, owner: { kind: "app" as const, appId: "probe" } }),
        request: async () => ({ kind: "html", status, body, reads: [] }),
      }),
    );
  try {
    const response = await router.request("https://cloud.test/code/c_page/");
    const html = await response.text();
    expect(response.status).toBe(status);
    expect(html.toLowerCase()).toContain("<!doctype html>");
    expect(html).toContain("data-code-page-frame");
    // The page is the frame's document: Cloud's policy first, then the page, decoded exactly from the attribute.
    expect(srcdoc(html)).toBe(codeFrameDocument({ body, locale: "en", theme: "light" }));
    // The wrapper of the Cloud origin holds the sandboxed frame and lets no frame navigate.
    expect(wrapperOf(html)).toContain(`sandbox="${CODE_FRAME_SANDBOX}"`);
    expect(wrapperOf(html)).toContain(`content="frame-src 'none'"`);
    expect(CODE_FRAME_SANDBOX).not.toContain("allow-same-origin");
    expect(CODE_FRAME_SANDBOX).not.toContain("allow-top-navigation");
    expect(CODE_FRAME_SANDBOX).not.toContain("allow-popups");
    // Outside the attribute, nothing of the page is markup of the Cloud page.
    const outside = cloudMarkup(html);
    expect(outside).not.toContain("alert(");
    expect(outside).not.toContain('name="barcode"');
    expect(outside.match(/<\/iframe>/g)).toHaveLength(1);
    // The Cloud page keeps the frame on its own document: it may not navigate to another site.
    // The Cloud page keeps its own frames, such as the side panel; the wrapper alone bounds the Code frame.
    expect(response.headers.get("Content-Security-Policy") ?? "").not.toContain("frame-src");
    expect(html).not.toContain('name="_csrf"');
    expect(response.headers.get("Set-Cookie")).toBeNull();
    expect(response.headers.get("X-Code-CSRF")).toBeNull();
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    const head = await router.request("https://cloud.test/code/c_page/", { method: "HEAD" });
    expect(head.status).toBe(status);
    expect(await head.text()).toBe("");
    // G1: a person who opens a page that read data they may not read gets the shared no-access page, never the frame.
    const refused = new Hono()
      .use("*", async (c, next) => {
        c.set("runtime" as never, { apps: [] } as never);
        await next();
      })
      .route(
        "/",
        createCodeHostingRoutes({
          kit: async () => null,
          origin: async () => "https://cloud.test",
          version: async () => ({ versionId: "version", manifest, owner: { kind: "app" as const, appId: "probe" } }),
          request: async () => ({
            kind: "html",
            status: 200,
            body: "<title>Umsatz geheim</title>",
            reads: [{ kind: "target", ref: { type: "pulse.base", id: "Base01" } }],
          }),
          checkReads: async () => "forbidden",
        }),
      );
    const page = await refused.request("https://cloud.test/code/c_page/", { headers: { Accept: "text/html" } });
    expect(page.status).toBe(403);
    const refusal = await page.text();
    expect(refusal).toContain("No access");
    expect(refusal).not.toContain("Umsatz geheim");
    expect(refusal).not.toContain("Base01");
    expect(refusal).not.toContain("<iframe");
  } finally {
    rate.mockRestore();
  }
});

test("the cld code init page runs through the SDK's html tag and escapes its data", async () => {
  const source = CODE_INITIAL_PAGE_SOURCE.replace(
    "const allowedGroupIds: string[] = [];",
    'const allowedGroupIds: string[] = ["fixture-group"];',
  );
  const page = await buildCodePage(source, {
    id: "visitor",
    username: "visitor",
    groupIds: ["fixture-group"],
    groupNames: ["Team"],
    kind: "user",
    name: "Visitor",
  });
  for (const part of ['class="stats"', 'class="table"', 'method="post"', 'name="customer"', "<title>Orders</title>"])
    expect(page).toContain(part);
  expect(page).toContain("Café Morgen");
  expect(page).toContain("€18,420.00");
});

describe("Code pages in the Cloud layout", () => {
  const person = UserSchema.parse({
    id: "22222222-2222-4222-8222-222222222222",
    uid: "mmuster",
    roles: ["user"],
    provider: "local",
    profile: "user",
    givenname: "Mia",
    sn: "Muster",
    displayName: "Mia Muster",
    mail: "mia.muster@example.test",
    avatarHash: null,
    ipa: null,
    accountExpires: null,
    lastLoginLocal: null,
    memberofGroup: [],
    memberofGroupIds: [],
    manages: [],
    managesGroupIds: [],
  });
  // Invented installation: Core with the Code routes and the legal pages, an app every visitor may open, and one
  // only signed-in people see.
  const runtime = {
    apps: [
      {
        id: "core",
        name: "Core",
        routes: ["/code", "/impressum"],
        legalLinks: [{ label: "Imprint", href: "/impressum" }],
      },
      {
        id: "fixture-probe",
        name: "Questions probe",
        icon: "ti ti-help",
        routes: ["/app/fixture-probe"],
        nav: { href: "/app/fixture-probe", section: "primary" },
      },
      {
        id: "payroll-probe",
        name: "Payroll probe",
        icon: "ti ti-cash",
        routes: ["/app/payroll-probe"],
        nav: { href: "/app/payroll-probe", section: "primary", requiresAuth: true },
        searchLinks: [{ label: "Salaries", href: "/app/payroll-probe/search" }],
      },
    ],
  };
  const route = (layout?: "plain", isPublic = true) => ({
    method: "GET" as const,
    path: "/",
    public: isPublic,
    ...(layout ? { layout } : {}),
  });
  const host = (
    signedIn: boolean,
    layout?: "plain",
    options: {
      viewer?: typeof person;
      isPublic?: boolean;
      fails?: { code: string; status: 404 | 503 };
      owner?: CodeRequestOwner;
    } = {},
  ) => {
    const viewer = options.viewer ?? person;
    const manifest: CodeCheckedVersionManifest = {
      version: 1,
      entry: "code.ts",
      entrypoints: [
        { kind: "route", entrypoint: "route:GET:/", route: route(layout, options.isPublic), cron: null, file: "code.ts", line: 1 },
      ],
      permissions: [],
      ai: false,
      policyRows: options.isPublic === false ? [] : ["public_routes"],
      hashes: { source: "a".repeat(64), sdk: "b".repeat(64), bundle: "c".repeat(64) },
    };
    return new Hono<server.AuthContext>()
      .use("*", async (c, next) => {
        c.set("runtime" as never, runtime as never);
        c.set("settings" as never, { app: { name: "Probe Cloud" } } as never);
        if (signedIn) {
          c.set("user", viewer);
          c.set("actor", { kind: "user", user: viewer });
          c.set("accessSubject", { type: "user", userId: viewer.id });
          c.set("credentialKind", "session");
          c.set("sessionToken", "fixture-session");
        }
        await next();
      })
      .get("/impressum", ...ssr((c) => () => createComponent(Layout, { c, title: "Imprint", children: "Imprint text" })))
      .route(
        "/",
        createCodeHostingRoutes({
          kit: async () => null,
          origin: async () => "https://cloud.test",
          version: async () => {
            if (options.fails) throw new CodeRequestError(options.fails.code, options.fails.status);
            return {
              versionId: "v_hidden",
              manifest,
              owner: options.owner ?? { kind: "person" as const, userId: "22222222-2222-4222-8222-222222222222", name: "owner-hidden" },
            };
          },
          request: async () => ({ kind: "html", status: 200, body, reads: [] }),
        }),
      );
  };
  const shellData = (html: string) => {
    const json = html.match(/<script id="cloud-shell-data" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
    return json ? (JSON.parse(json) as Record<string, unknown>) : undefined;
  };
  const withRateLimit = async (run: () => Promise<void>) => {
    const spies = [
      spyOn(server, "ratelimit").mockImplementation(({ id }) => ({
        id,
        check: async () => ({ limited: false, remaining: 1, resetIn: 1 }),
        checkOrThrow: async () => ({ limited: false, remaining: 1, resetIn: 1 }),
      })),
      // A members' route reads the member's groups for the page's `c.user`.
      spyOn(server, "getEffectiveGroups").mockResolvedValue([]),
      spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
      spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
      spyOn(panelConsent, "preloadPanelConsent").mockResolvedValue(undefined),
      spyOn(adminStatus, "preloadAdminCodeApprovals").mockResolvedValue(undefined),
    ];
    try {
      // Beside a current Core, which serves v2.css, as in production: the Empfang frame, never its older-Core fallback.
      await withCoreStylesheet(run);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  };

  test("a failed Cloud shell stays 500 when the Code returns a successful page", async () => {
    await withRateLimit(async () => {
      const failure = new Error("Shell preload failed");
      spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockRejectedValue(failure);
      const errors: Error[] = [];
      const router = host(true, undefined, { isPublic: false }).onError((error, c) => {
        errors.push(error);
        return c.text("Shell render failed", 500);
      });
      const response = await router.request("https://cloud.test/code/c_page/");
      expect(errors).toEqual([failure]);
      expect(response.status).toBe(500);
      expect(await response.text()).toBe("Shell render failed");
    });
  });

  /** The feat/code label: the footer right after the frame, never inside it, with the pill in the first HTML. */
  const expectLabelOutsideFrame = (html: string, pill = "Self-built page", madeWith = "Made with") => {
    // After the frame and its bridge; in the visitor frame, the card's head row before the frame.
    expect(html).toMatch(
      /<\/iframe><solid-island[^>]*data-file="PageFrame\.island\.tsx"[^>]*>[\s\S]*?<\/solid-island><div class="code-page-provenance" data-code-provenance><solid-island|data-frame="reception"[^>]*><div class="code-page-provenance" data-code-provenance><solid-island[^>]*data-file="PageProvenance\.island\.tsx"[\s\S]*?<\/solid-island><\/div><iframe/,
    );
    expect(srcdoc(html)).not.toContain("code-page-provenance");
    expect(html.match(/data-code-provenance(?![-\w])/g)).toHaveLength(1);
    const label = html.slice(html.indexOf("data-code-provenance"));
    expect(label).toContain(pill);
    // The card is a closed dialog beside the pill; a press opens it once the island runs.
    expect(label).toContain('aria-haspopup="dialog"');
    expect(label).toContain('popover="manual"');
    expect(label).not.toContain(madeWith);
    expect(label).toContain('data-variant="wordmark"');
    // Printing keeps the label: the print region is the host around frame and label.
    expect(html.match(/data-print-region/g)).toHaveLength(1);
    expect(html).toMatch(/<div class="code-page-host" data-code-page-host[^>]*data-print-region/);
  };
  /** The props of every island in the page, as the browser receives them. */
  const islandProps = (html: string) =>
    [...html.matchAll(/<solid-island[^>]*><!--ssr-props:([^>]*)-->/g)].map(
      (match) =>
        JSON.parse(match[1]!) as {
          t: { p?: { k?: string[]; v?: unknown[] } };
        },
    );

  test("every variant carries the feat/code label outside the frame, in the reader's language", () =>
    withRateLimit(async () => {
      for (const [signedIn, layout, isPublic] of [
        [true, undefined, false],
        [true, undefined, true],
        [false, undefined, true],
        [false, "plain", true],
        [true, "plain", true],
      ] as const) {
        const html = await (await host(signedIn, layout, { isPublic }).request("https://cloud.test/code/c_page/")).text();
        // A member reads whose page it is (F26); a visitor without an account only that someone built it.
        expectLabelOutsideFrame(html, signedIn ? "Page of " : "Self-built page");
      }
      const german = await (await host(false).request("https://cloud.test/code/c_page/", { headers: { "Accept-Language": "de" } })).text();
      expectLabelOutsideFrame(german, "Selbst gebaute Seite", "Erstellt mit");
      expect(german).toContain("Keine Passwörter oder Wiederherstellungscodes eingeben.");
    }));

  test("a members' route shows the page in the workspace with the member's rail and profile", () =>
    withRateLimit(async () => {
      const html = await (await host(true, undefined, { isPublic: false }).request("https://cloud.test/code/c_page/")).text();
      expect(html).not.toContain("data-reception");
      expect(html).toContain('data-frame="workspace"');
      expect(html).toContain('data-layout-authenticated="true"');
      expect(html).toContain("layout-rail");
      expect(html).toContain("data-code-page-frame");
      // One main landmark: the page sits in the layout's.
      expect(cloudMarkup(html).match(/<main\b/g)).toHaveLength(1);
      expect(shellData(html)?.profile).toMatchObject({ name: "Mia Muster" });
    }));

  test("the phone header names the page, or the Cloud without a title, never the hosting app (Rundgang #64)", () =>
    withRateLimit(async () => {
      const headerTitle = (html: string) => html.match(/<span class="layout-header-title[^"]*"[^>]*>([^<]*)</)?.[1];
      const html = await (await host(true, undefined, { isPublic: false }).request("https://cloud.test/code/c_page/")).text();
      expect(headerTitle(html)).toBe("&lt;script>Workshop&lt;/script>");
      expect(headerTitle(html)).not.toBe("Core");
    }));

  /** The Empfang frame of the visitor pages: the operator's plate, the page as a card in the document column. */
  const expectReception = (html: string) => {
    expect(html).toMatch(/<main class="minimal-layout-main ?" data-reception="document" data-align="start"/);
    expect(html).toContain('<p class="minimal-reception-house">Probe Cloud</p>');
    expect(html).toMatch(/<div class="minimal-reception-task"><div class="code-page-host" data-code-page-host[^>]*data-frame="reception"/);
    // The label is the card's head row: in the markup before the frame, so it is read and reached first.
    expect(html.indexOf("data-code-provenance")).toBeLessThan(html.indexOf("data-code-page-frame"));
    // No Cloud chrome: no header, rail, navigation or shell data; one main landmark, the frame's.
    for (const chrome of ["data-layout-header", "data-layout-authenticated", "layout-rail", "cloud-shell-data"])
      expect(html).not.toContain(chrome);
    expect(cloudMarkup(html).match(/<main\b/g)).toHaveLength(1);
    // The frame's footer with the legal links, the language and the theme.
    expect(html).toMatch(/<footer class="minimal-layout-footer" data-ui="v2" data-reception/);
    expect(html).toContain('href="/impressum"');
    // The label and the frame's notices are v1 islands: the page links global.css, which holds the frame's v2 rules too.
    expect(html).toMatch(/<link rel="stylesheet" href="\/public\/global\.css/);
    expect(html).not.toContain("/public/v2.css");
  };

  test("an iframe keeps the member page and its label, omits a second workspace and still checks admission", () =>
    withRateLimit(async () => {
      const url = "https://cloud.test/code/c_page/";
      const embedded = { headers: { Accept: "text/html", "Sec-Fetch-Dest": "iframe" } };
      const page = await host(true, undefined, { isPublic: false }).request(url, embedded);
      expect(page.headers.get("Vary")).toContain("Sec-Fetch-Dest");
      const html = await page.text();
      expect(html).toContain('data-frame="workspace"');
      expect(html).toContain("data-code-page-frame");
      expect(html).toContain("data-code-provenance");
      expect(html).not.toContain("data-layout-authenticated");
      expect(shellData(html)).toBeUndefined();
      expectReception(await (await host(true).request(url, embedded)).text());
      const guest = UserSchema.parse({ ...person, profile: "guest" });
      const closed = await host(true, undefined, { viewer: guest, isPublic: false }).request(url, embedded);
      const missing = await host(true).request(url + "gone", embedded);
      for (const response of [closed, missing]) {
        expect(response.status).toBe(404);
        const message = await response.text();
        expect(message).toContain("This page is not available right now");
        expect(message).not.toContain("data-layout-authenticated");
        expect(message).not.toContain("data-code-page-frame");
      }
    }));

  test("a public route stands in the Empfang frame for every viewer: a member sees exactly what a visitor sees", () =>
    withRateLimit(async () => {
      const visitor = await (await host(false).request("https://cloud.test/code/c_page/?week=45")).text();
      const member = await (await host(true).request("https://cloud.test/code/c_page/?week=45")).text();
      for (const html of [visitor, member]) {
        expectReception(html);
        // Neither the member's account nor the installation's members-only apps appear, and nobody is sent to sign in.
        for (const secret of ["Mia Muster", "mmuster", "Payroll probe", "payroll-probe", "Salaries", "fixture-session", "v_hidden"])
          expect(html).not.toContain(secret);
        expect(html).not.toContain("/auth/login");
      }
      // The pages differ only in the label: a member reads whose page it is (F26), a visitor that someone built it.
      const withoutLabel = (html: string) =>
        html
          .replace(/<solid-island[^>]*data-file="PageProvenance\.island\.tsx"[\s\S]*?<\/solid-island>/, "")
          .replace(/<!--ssr-props:[^>]*-->/g, "");
      expect(withoutLabel(member)).toBe(withoutLabel(visitor));
    }));

  test("anonymous visitors get the Empfang frame that reveals nothing beyond the label's seed", () =>
    withRateLimit(async () => {
      const router = host(false);
      const html = await (await router.request("https://cloud.test/code/c_page/?week=45")).text();
      expectReception(html);
      expect(html).toContain("data-code-page-frame");
      for (const secret of ["Payroll probe", "payroll-probe", "Salaries", "Mia", "fixture-session", "v_hidden", "owner-hidden"])
        expect(html).not.toContain(secret);
      // The page reaches the browser once, as the frame's document; no island carries it a second time.
      const islands = islandProps(html);
      expect(islands.filter((island) => island.t.p?.k?.includes("document"))).toHaveLength(0);
      // The bridge gets what it needs to send requests back as this visitor, nothing else.
      const bridge = islands.filter((island) => island.t.p?.k?.includes("csrf"));
      expect(bridge).toHaveLength(1);
      expect(bridge[0]!.t.p!.k).toEqual(["codeId", "csrf", "locale", "title", "owner"]);
      // The label's island gets exactly the contract's seed and what the pill needs. For a visitor without an account
      // the seed names nobody: no owner, automation title, version number or account appears in it or in the HTML.
      const label = islands.filter((island) => island.t.p?.k?.includes("provenance"));
      expect(label).toHaveLength(1);
      expect(label[0]!.t.p!.k).toEqual(["provenance", "codeId", "locale", "scripts"]);
      const seed = JSON.stringify(label[0]!.t.p!.v);
      for (const key of ["label", "version", "path", "cloudName"]) expect(seed).toContain(`"${key}"`);
      expect(seed).toContain('"anonymous"');
      expect(seed).toContain("Probe Cloud");
      for (const secret of ["owner-hidden", "v_hidden", "Mia", "Payroll probe"]) {
        expect(seed).not.toContain(secret);
        expect(html).not.toContain(secret);
      }
      // Nothing beyond the seed: no owner kind, automation, report or viewer travels to the island.
      for (const key of ["person", "resource", "owner", "automation", "report", "viewer"]) expect(seed).not.toContain(`"${key}"`);
      // The pill says only that someone built the page; the card's facts load per viewer on its first opening.
      expect(html).toContain("Self-built page");
      expect(html).toContain("Someone built this page themselves");
      expect(html).not.toContain("This page belongs to");
    }));

  test("visitors read an app's or a resource's page by its owner, a person's page only as self-built", () =>
    withRateLimit(async () => {
      const kindTitle = spyOn(server, "codeOwnerKindTitle").mockImplementation(async (owner) =>
        owner.kind === "app" ? "Kulturhaus Orga" : "Mailbox",
      );
      try {
        const page = async (owner: CodeRequestOwner) =>
          (await host(false, undefined, { owner }).request("https://cloud.test/code/c_page/")).text();
        const resource = await page({ kind: "resource", ref: { type: "mail.mailbox", id: "Mb4g00" } });
        expect(resource).toContain("Page · Mailbox");
        expect(resource).not.toContain("Self-built page");
        expect(resource).not.toContain("Mb4g00");
        const app = await page({ kind: "app", appId: "kulturhaus" });
        expect(app).toContain("Page of Kulturhaus Orga");
        const own = await page({ kind: "person", userId: "22222222-2222-4222-8222-222222222222", name: "owner-hidden" });
        expect(own).toContain("Self-built page");
        expect(own).not.toContain("owner-hidden");
        for (const html of [resource, app, own]) expectReception(html);
      } finally {
        kindTitle.mockRestore();
      }
    }));

  test("a person who opens a missing, paused or closed page reads one Cloud page; scripts and the frame's host keep the code", () =>
    withRateLimit(async () => {
      const opened = { headers: { Accept: "text/html,application/xhtml+xml", "Accept-Language": "de" } };
      const guest = UserSchema.parse({ ...person, id: "33333333-3333-4333-8333-333333333333", uid: "gast", profile: "guest" });
      const gone = { code: "code_route_not_found", status: 404 } as const;
      // The same guest on a paused or removed Code and on a page only members may open: nothing tells them apart.
      const missing = await host(true, undefined, { viewer: guest, fails: gone }).request("https://cloud.test/code/c_page/", opened);
      const closed = await host(true, undefined, { viewer: guest, isPublic: false }).request("https://cloud.test/code/c_page/", opened);
      const unknownPath = await host(true).request("https://cloud.test/code/c_page/elsewhere", opened);
      expect([missing.status, closed.status, unknownPath.status]).toEqual([404, 404, 404]);
      const html = await missing.text();
      expect(await closed.text()).toBe(html);
      for (const page of [html, await unknownPath.text()]) {
        expect(page).toContain("Diese Seite ist gerade nicht erreichbar");
        expect(page).toContain("Vielleicht ist sie pausiert, der Link stimmt nicht mehr, oder sie ist nicht für dich freigegeben.");
        expect(page).toContain('href="/"');
        expect(page).toContain("Zur Startseite");
        expect(page).toContain("data-layout-header");
        expect(page).not.toContain("code_");
        expect(page).not.toContain("data-code-page-frame");
      }
      expect(missing.headers.get("content-type")).toContain("text/html");
      expect(missing.headers.get("cache-control")).toContain("no-store");
      // A busy Code offers to open the same page again, in the reader's language.
      const busy = await host(false, undefined, { fails: { code: "code_request_busy", status: 503 } }).request(
        "https://cloud.test/code/c_page/?week=45",
        { headers: { Accept: "text/html" } },
      );
      expect(busy.status).toBe(503);
      const busyHtml = await busy.text();
      expect(busyHtml).toContain("This page is not available right now");
      expect(busyHtml).toContain("Try again in a moment.");
      expect(busyHtml).toContain('href="/code/c_page/?week=45"');
      // Requests that are not a navigation keep the stable JSON contract.
      // An API client, a script's fetch (`*/*`), JSON clients and the frame's host: never the page.
      const requests: Record<string, string>[] = [
        {},
        { Accept: "*/*" },
        { Accept: "application/json" },
        { Accept: "text/html", "X-Code-Page": "frame" },
      ];
      for (const headers of requests) {
        const answer = await host(true, undefined, { viewer: guest, fails: gone }).request("https://cloud.test/code/c_page/", { headers });
        expect(answer.status).toBe(404);
        expect(await answer.json()).toEqual({ code: "code_route_not_found" });
      }
      const closedFetch = await host(true, undefined, { viewer: guest, isPublic: false }).request("https://cloud.test/code/c_page/");
      expect(closedFetch.status).toBe(403);
      expect(await closedFetch.json()).toEqual({ code: "code_members_only" });
    }));

  test("a route with layout plain renders the page alone, public or not, as before", () =>
    withRateLimit(async () => {
      for (const [signedIn, isPublic] of [
        [false, true],
        [true, true],
        [true, false],
      ] as const) {
        const html = await (await host(signedIn, "plain", { isPublic }).request("https://cloud.test/code/c_page/")).text();
        expect(html).toContain("data-code-page-frame");
        expect(html).toContain('data-frame="plain"');
        expect(html).not.toContain("data-reception");
        expect(html).not.toContain("minimal-reception-plate");
        expect(html).not.toContain("data-layout-header");
        expect(html).not.toContain("layout-rail");
        expect(html).not.toContain("cloud-shell-data");
        expect(cloudMarkup(html).match(/<main\b/g)).toHaveLength(1);
      }
    }));
});

describe("the feat/code label in the first HTML", () => {
  const seed = (label: CodePageLabel) => ({ label, version: "v".repeat(32), path: "/", cloudName: "Möbel Beispiel Cloud" });
  const render = async (page: string, label: CodePageLabel, locale = "en", scripts = false) => {
    const { default: CodePageHost } = await import("./PageHost");
    return renderToString(() =>
      createComponent(CodePageHost, {
        document: codeFrameDocument({ body: page, locale, theme: "light" }),
        title: "Page",
        scripts,
        codeId: "c_page",
        csrf: "session-bound",
        locale,
        provenance: seed(label),
      }),
    );
  };
  /** The pill: the trigger button of the label's card. */
  const pill = (html: string) => html.match(/<button[^>]*code-page-provenance__pill[\s\S]*?<\/button>/)?.[0] ?? "";
  const password = (html: string) => html.match(/<span class="code-page-provenance__password"[^>]*>/)?.[0];
  const noForm = plainBody;

  test("the pill names the page for each label, grammar-free for a resource, in both languages", async () => {
    const cases: [CodePageLabel, string, string, string, string][] = [
      [
        { kind: "anonymous" },
        "Self-built page",
        "Someone built this page themselves",
        "Selbst gebaute Seite",
        "Diese Seite hat jemand selbst gebaut",
      ],
      [
        { kind: "person", name: "Lea Muster" },
        "Page of Lea Muster",
        "This page belongs to Lea Muster",
        "Seite von Lea Muster",
        "Diese Seite gehört zu Lea Muster",
      ],
      [{ kind: "app", name: "Mail" }, "Page of Mail", "This page belongs to Mail", "Seite von Mail", "Diese Seite gehört zu Mail"],
      [
        { kind: "resource", type: "Postfach" },
        "Page · Postfach",
        "This page belongs to: Postfach",
        "Seite · Postfach",
        "Diese Seite gehört zu: Postfach",
      ],
    ];
    for (const [label, en, enTitle, de, deTitle] of cases) {
      const english = await render(noForm, label);
      expect(pill(english)).toContain(en);
      expect(english).toContain(enTitle);
      const german = await render(noForm, label, "de");
      expect(pill(german)).toContain(de);
      expect(german).toContain(deTitle);
      expect(german).toContain("Möbel Beispiel Cloud");
      // The card's facts are not in the first HTML; only its placeholders and the three promises are.
      expect(german).toContain("Von Cloud geprüft");
      expect(german).not.toContain("Automation öffnen");
      expect(german).not.toContain("Seite melden");
    }
  });

  test("one wordmark in the trigger, with a separate disclosure only for pages that run scripts", async () => {
    for (const scripts of [true, false]) {
      const html = await render(noForm, { kind: "anonymous" }, "de", scripts);
      expect(pill(html)).toContain('data-variant="wordmark"');
      expect(html.match(/data-variant="wordmark"/g)).toHaveLength(1);
      expect(html).not.toContain("Erstellt mit");
      expect(html).toContain('aria-label="Schließen"');
      expect(html.includes("Daten können die Cloud verlassen")).toBe(scripts);
      expect(html).toContain("Nicht geprüft");
      expect(html).toContain("Keine Passwörter oder Wiederherstellungscodes eingeben.");
    }
  });

  test("the host includes the visitor warning before the owner so a frame change can reveal it immediately", async () => {
    // Presence in the markup is independent of page content. The active frame controls visibility.
    for (const page of [noForm, body, "<p>Hi</p><svg onload=\"document.body.append(document.createElement('input'))\"></svg>"]) {
      const html = await render(page, { kind: "person", name: "Lea Muster" });
      expect(password(html)).toBeDefined();
      expect(pill(html)).toContain("Do not enter passwords here");
      expect(pill(html).indexOf("Do not enter passwords here")).toBeLessThan(pill(html).indexOf("Page of Lea Muster"));
    }
    expect(pill(await render(noForm, { kind: "anonymous" }, "de"))).toContain("Hier keine Passwörter eingeben");
    expect(pill(await render(noForm, { kind: "anonymous" }, "de"))).toContain("Keine Passwörter");
  });
});
