import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text as streamText } from "node:stream/consumers";
import type { CodeFrameKit } from "@k2b/cloud/code";
import { type CodeCheckedVersionManifest, UserSchema } from "@k2b/cloud/contracts";
import { defaultRailPreferences } from "@k2b/cloud/contracts/rail-preferences";
import * as server from "@k2b/cloud/server";
import tailwind from "bun-plugin-tailwind";
import { Hono } from "hono";
import type { Browser, Frame, Page } from "playwright";
import { launchBrowser, pageErrors, settled } from "../../../../../../packages/ui/test/browser";
import { plexPreloads } from "../../../../../../packages/ui/test/plex-preloads";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";
import { stubConnections } from "../../../../../../scripts/fixtures/platform";
import { deliveryKit } from "./delivery-kit.test-fixture";

// Where a Code page stands, in Chromium, as hosting sends it: a public route in the Empfang frame of the visitor pages
// for every viewer (a signed-in member too), a `layout: "plain"` route alone, a members' route in the workspace. The
// frame's bridge runs, so the frame takes its page's height as in production. Pictures with CLOUD_CODE_FRAME_SHOTS.
const root = mkdtempSync(join(tmpdir(), "core-code-page-frames-browser-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { createCodeHostingRoutes } = await import("./hosting");
const { withCoreStylesheet } = await import("@k2b/cloud/ssr/testing");
const { buildCodeKitAssets } = await import("../../scripts/code-kit-assets");
const { buildFontAssets } = await import("../../scripts/font-assets");
const { buildTablerIconAssets } = await import("../../scripts/tabler-assets");
const railSnapshot = await import("@k2b/cloud/services/rail-snapshot");
const settingsMiddleware = await import("@k2b/cloud/server/middleware/settings");
const panelConsent = await import("@k2b/cloud/ssr/panel-consent");
const adminStatus = await import("@k2b/cloud/ssr/admin-status");
const shots = process.env.CLOUD_CODE_FRAME_SHOTS;

/** Invented member of an invented installation. */
const member = UserSchema.parse({
  id: "44444444-4444-4444-8444-444444444444",
  uid: "ekern",
  roles: ["user"],
  provider: "local",
  profile: "user",
  givenname: "Eva",
  sn: "Kern",
  displayName: "Eva Kern",
  mail: "eva.kern@example.test",
  avatarHash: null,
  ipa: null,
  accountExpires: null,
  lastLoginLocal: null,
  memberofGroup: [],
  memberofGroupIds: [],
  manages: [],
  managesGroupIds: [],
});

// The survey template's own stylesheet (Code authoring skill and Fibel, kept identical by checker.test.ts), so the
// pictures show the look the template gives a page on the visitor card.
const templateStyle = (
  await Bun.file(resolve(import.meta.dir, "../../../assistant/src/skills/code-authoring/templates/survey.md")).text()
).match(/<style>[\s\S]*?<\/style>/)?.[0];
if (!templateStyle) throw new Error("The survey template has no <style>");
// A public survey in the template's markup, answered in place; a plain information screen; a page only members open.
const survey = `<title>Umfrage: Programm 2027</title>
${templateStyle}
<main class="page narrow"><h1>Umfrage: Programm 2027</h1>
<p class="muted">Welche Abende sollen wir öfter machen? Dauert etwa zwei Minuten, ohne Namen.</p>
<form method="post" action="./">
<fieldset class="field"><legend>Wie oft warst du 2026 bei uns?</legend><div class="choices">
<label><input type="radio" name="oft" value="1">Einmal</label><label><input type="radio" name="oft" value="2" checked>Zwei- bis fünfmal</label><label><input type="radio" name="oft" value="3">Öfter</label></div></fieldset>
<fieldset class="field"><legend>Was sollen wir öfter machen? <small class="muted">mehrere möglich</small></legend><div class="choices">
<label><input type="checkbox" name="mehr" value="konzerte">Konzerte</label><label><input type="checkbox" name="mehr" value="lesungen" checked>Lesungen</label><label><input type="checkbox" name="mehr" value="film" checked>Filmabende</label><label><input type="checkbox" name="mehr" value="workshops">Workshops</label></div></fieldset>
<label class="field"><span>Dein Vorschlag <small class="muted">optional</small></span><textarea name="vorschlag" placeholder="Was fehlt dir im Programm?"></textarea></label>
<button class="btn primary" type="submit">Absenden</button></form></main>`;
const thanks = `<title>Umfrage: Programm 2027</title>${templateStyle}<main class="page narrow"><h1 id="done">Danke!</h1>
<p class="muted">Deine Antworten sind angekommen. Du kannst die Seite jetzt schließen.</p></main>`;
const board = `<title>Heute im Kulturhaus</title>
<style>body{background:#0b1220;color:#e5e7eb}.b{padding:40px 48px}h1{font:600 34px/40px var(--k2-font);color:#fff}
.w{color:#94a3b8;margin-top:6px}.ev{display:grid;grid-template-columns:110px 1fr auto;gap:20px;align-items:baseline;padding:18px 0;border-bottom:1px solid #1e293b}
.ev:last-child{border-bottom:0}.t{font:600 24px/28px var(--k2-font);color:#fff}.n{font:600 22px/28px var(--k2-font);color:#f1f5f9}.r{color:#94a3b8;margin-top:2px}
.l{margin-top:28px}.badge{font:500 13px/20px var(--k2-font);padding:2px 10px;border-radius:999px;background:#14532d;color:#bbf7d0}.badge.full{background:#3f1d1d;color:#fecaca}
@media (max-width:1023px){.b{padding:24px 16px}h1{font-size:26px;line-height:32px}.ev{grid-template-columns:64px 1fr;gap:12px}.ev .badge{grid-column:2;justify-self:start}.t{font-size:18px}.n{font-size:17px;line-height:22px}}</style>
<div class="b"><h1>Heute im Kulturhaus</h1><p class="w">Montag, 30. November · aktualisiert 18:02</p><div class="l">${[
  ["18:30", "Chorprobe Kammerchor", "Saal 2", "Offen", ""],
  ["19:00", "Lesung: Neue Stimmen aus dem Viertel", "Bibliothek", "Noch 12 Plätze", ""],
  ["19:30", "Siebdruck-Workshop", "Werkstatt", "Ausgebucht", " full"],
  ["20:00", "Filmabend: Kurzfilme der Filmschule", "Kino", "Offen", ""],
]
  .map(
    ([t, n, r, b, full]) =>
      `<div class="ev"><span class="t">${t}</span><div><div class="n">${n}</div><div class="r">${r}</div></div><span class="badge${full}">${b}</span></div>`,
  )
  .join("")}</div></div>`;
// A members' page with own links into the other frames and two forms that a public route answers: in place, and by
// a redirect to the public survey. A public page and a plain sign that link back.
const internal = `<title>Lager</title><main class="page"><h1>Lager</h1><p>Nur für Mitglieder.</p>
<p><a id="to-public" href="./">Umfrage</a> <a id="to-plain" href="./schild">Schild</a></p>
<form method="post" action="./gaestebuch"><button id="gaestebuch" type="submit">Eintragen</button></form>
<form method="post" action="./weiter"><button id="weiter" type="submit">Weiter</button></form></main>`;
const hello = '<title>Hallo</title><main class="page"><h1>Hallo</h1><a id="to-lager" href="./lager">Lager</a></main>';
const sign = '<title>Schild</title><main class="page"><h1>Schild</h1><a id="to-public" href="./">Umfrage</a></main>';
const signed = '<title>Eingetragen</title><main class="page"><h1 id="done">Eingetragen</h1></main>';

const route = (method: "GET" | "POST", path: string, options: { public: boolean; layout?: "plain"; scripts?: true }) => ({
  kind: "route" as const,
  entrypoint: `route:${method}:${path}`,
  route: { method, path, ...options },
  cron: null,
  file: "code.ts",
  line: 1,
});
const manifest: CodeCheckedVersionManifest = {
  version: 1,
  entry: "code.ts",
  entrypoints: [
    route("GET", "/simple", { public: false }),
    route("GET", "/lieferung", { public: false, scripts: true }),
    route("POST", "/beleg", { public: false, scripts: true }),
    route("POST", "/annahme", { public: false }),
    route("GET", "/quittung", { public: false }),
    route("GET", "/", { public: true }),
    route("POST", "/", { public: true }),
    route("GET", "/tafel", { public: true, layout: "plain" }),
    route("GET", "/lager", { public: false }),
    route("GET", "/hallo", { public: true }),
    route("GET", "/schild", { public: true, layout: "plain" }),
    route("POST", "/gaestebuch", { public: true }),
    route("POST", "/weiter", { public: true }),
  ],
  permissions: [],
  ai: false,
  policyRows: ["public_routes", "page_scripts"],
  hashes: { source: "a".repeat(64), sdk: "b".repeat(64), bundle: "c".repeat(64) },
};
const pages: Record<string, string> = {
  "GET /simple":
    '<main class="k2-page"><form action="./annahme" method="post"><label class="k2-field">Lager<input class="k2-input" name="site" value="N"></label><button class="k2-btn">Prüfen</button></form></main>',
  "GET /": survey,
  "POST /": thanks,
  "GET /tafel": board,
  "GET /lager": internal,
  "GET /hallo": hello,
  "GET /schild": sign,
  "POST /gaestebuch": signed,
};
/** Every route call, as `METHOD /path`: a POST must run exactly once. */
const calls: string[] = [];

const runtime = {
  apps: [
    {
      id: "core",
      name: "Core",
      routes: ["/code", "/impressum"],
      legalLinks: [
        { label: "Impressum", href: "/impressum" },
        { label: "Datenschutz", href: "/datenschutz" },
        { label: "Nutzungsbedingungen", href: "/nutzungsbedingungen" },
      ],
    },
    { id: "grids", name: "Grids", icon: "ti ti-table", routes: ["/app/grids"], nav: { href: "/app/grids", section: "primary" } },
    { id: "lager-probe", name: "Lager probe", icon: "ti ti-box", routes: ["/app/lager"], nav: { href: "/app/lager", section: "primary" } },
  ],
};
/** Who opens the page; the cookie of the test's tab names it. */
let signedIn = false;
let origin = "";
let kit: CodeFrameKit;
let delivery: Awaited<ReturnType<typeof deliveryKit>>;
let nextVersion = false;
const { deliveryBase } = await import(new URL("../../../grids/src/frontend/v2/code/base-page.test-fixture.ts", import.meta.url).href);
const grids = deliveryBase();
const hosting = () =>
  new Hono<server.AuthContext>()
    .use("*", async (c, next) => {
      c.set("runtime" as never, runtime as never);
      c.set("settings" as never, { app: { name: "Kulturhaus Cloud" } } as never);
      if (signedIn) {
        c.set("user", member);
        c.set("actor", { kind: "user", user: member });
        c.set("accessSubject", { type: "user", userId: member.id });
        c.set("credentialKind", "session");
        c.set("sessionToken", "fixture-session");
      }
      await next();
    })
    .route("/", grids.routes)
    .route(
      "/",
      createCodeHostingRoutes({
        kit: async () => kit,
        origin: async () => origin,
        version: async () => ({
          versionId: nextVersion ? "v_next" : "v_fixture",
          manifest: nextVersion
            ? { ...manifest, entrypoints: [...manifest.entrypoints, route("GET", "/hinweis", { public: false, scripts: true })] }
            : manifest,
          // An invented organisation's app owns the page: visitors and members read its name.
          owner: { kind: "app" as const, appId: "kulturhaus-orga" },
        }),
        request: async ({ request, entrypoint, uploadBody }) => {
          calls.push(`${request.method} ${request.path}`);
          if (["/lieferung", "/annahme", "/beleg", "/quittung", "/hinweis"].includes(request.path))
            return delivery.run(entrypoint, request, uploadBody);
          if (request.method === "POST" && request.path === "/weiter") return { kind: "redirect", status: 303, location: "/", reads: [] };
          return { kind: "html", status: 200, body: pages[`${request.method} ${request.path}`] ?? "<p>?</p>", reads: [] };
        },
      }),
    );

let browser: Browser;
let httpServer: ReturnType<typeof Bun.serve>;
const css = { app: "", global: "", grids: "" };
let bridge = "";
/** The Plex faces of the page the test opens now, preloaded as Cloud's head does (one value serves one page). */
let plex: ReturnType<typeof plexPreloads> | undefined;
const spies: Array<{ mockRestore(): void }> = [];
beforeAll(async () => {
  // Hosting derives each page's opaque version value from the installation secret.
  delivery = await deliveryKit(root);
  spies.push(grids, delivery, stubConnections());
  spies.push(
    spyOn(server, "ratelimit").mockImplementation(({ id }) => ({
      id,
      check: async () => ({ limited: false, remaining: 1, resetIn: 1 }),
      checkOrThrow: async () => ({ limited: false, remaining: 1, resetIn: 1 }),
    })),
    spyOn(server, "getEffectiveGroups").mockResolvedValue([]),
    spyOn(server, "codeOwnerKindTitle").mockResolvedValue("Kulturhaus Orga"),
    spyOn(railSnapshot, "readRailSnapshot").mockResolvedValue(defaultRailPreferences()),
    spyOn(settingsMiddleware, "preloadLayoutAnnouncements").mockResolvedValue(undefined),
    spyOn(panelConsent, "preloadPanelConsent").mockResolvedValue(undefined),
    spyOn(adminStatus, "preloadAdminCodeApprovals").mockResolvedValue(undefined),
  );
  const styles = [
    resolve(import.meta.dir, "../styles/app.css"),
    resolve(import.meta.dir, "../../../../../../packages/cloud/src/styles/global.css"),
    resolve(import.meta.dir, "../../../grids/src/styles/app.css"),
  ];
  const built = await Promise.all(styles.map((entry) => Bun.build({ entrypoints: [entry], plugins: [tailwind] })));
  for (const build of built) if (!build.success) throw new AggregateError(build.logs, "Could not compile the stylesheets.");
  const [appCss, globalCss, gridsCss] = await Promise.all(built.map((build) => build.outputs[0]!.text()));
  if (appCss === undefined || globalCss === undefined || gridsCss === undefined) throw new Error("Missing compiled stylesheet");
  Object.assign(css, { app: appCss, global: globalCss, grids: gridsCss });
  // The bridge island over its server markup, with the props the server wrote, as the island runtime mounts it.
  const ui = resolve(import.meta.dir, "../../../../../../packages/ui");
  const { transformAsync } = await import(Bun.resolveSync("@babel/core", `${ui}/`));
  const typescript = (await import(Bun.resolveSync("@babel/preset-typescript", `${ui}/`))).default;
  const solid = (await import(Bun.resolveSync("babel-preset-solid", `${ui}/`))).default;
  const entry = resolve(import.meta.dir, "page-frames.browser-entry.ts");
  const fixture = `import { createComponent } from "solid-js";
import { render } from "solid-js/web";
import { fromJSON } from "seroval";
import Bridge from "./PageFrame.island";
const island = document.querySelector('solid-island[data-file="PageFrame.island.tsx"]');
const comment = [...island.childNodes].find((node) => node.nodeType === 8 && node.nodeValue.startsWith("ssr-props:"));
const props = fromJSON(JSON.parse(comment.nodeValue.slice("ssr-props:".length)));
island.textContent = "";
render(() => createComponent(Bridge, props), island);`;
  const bundle = await Bun.build({
    entrypoints: [entry],
    files: { [entry]: fixture },
    target: "browser",
    conditions: ["browser"],
    format: "iife",
    plugins: [
      {
        name: "code-page-dom",
        setup(builder) {
          builder.onLoad({ filter: /\.tsx$/ }, async ({ path }) => {
            const transformed = await transformAsync(await Bun.file(path).text(), {
              filename: path,
              babelrc: false,
              configFile: false,
              presets: [typescript, [solid, { generate: "dom", hydratable: false }]],
            });
            return { contents: transformed.code, loader: "js" };
          });
        },
      },
    ],
  });
  if (!bundle.success) throw new AggregateError(bundle.logs, "Could not compile the bridge");
  bridge = await bundle.outputs[0]!.text();
  const publicDir = join(root, "public");
  const files = await buildCodeKitAssets(publicDir);
  await buildFontAssets(publicDir);
  await buildTablerIconAssets(publicDir);
  const app = hosting();
  httpServer = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path === "/client.js") return new Response(bridge, { headers: { "Content-Type": "text/javascript" } });
      if (path === "/public/global.css") return new Response(css.global, { headers: { "Content-Type": "text/css" } });
      if (path === "/public/grids/app.css") return new Response(css.grids, { headers: { "Content-Type": "text/css" } });
      if (path === "/public/core/app.css") return new Response(css.app, { headers: { "Content-Type": "text/css" } });
      // Core's own default logo, as `/branding/logo` serves it without an uploaded one
      if (path === "/branding/logo")
        return new Response(Bun.file(resolve(import.meta.dir, "../../../../../../packages/cloud/public/logo.svg")));
      // The kit and the typeface, as Core's static files answer them: public, with CORS for the opaque frame.
      if (path.startsWith("/public/")) {
        // fonts.css only once the preloaded faces are served, so the first frame shows Plex
        if (path === "/public/fonts.css") await plex?.ready;
        const file = Bun.file(join(root, path));
        if (!(await file.exists())) return new Response("", { status: 404 });
        plex?.served(request.url);
        const headers = { "Access-Control-Allow-Origin": "*", "Content-Type": file.type };
        // Pictures only: the page's opaque frame fetches the faces anew for each page, and `optional` keeps the
        // fallback when they miss its first frame; the pictures compare the layout in the typeface the page asks for.
        if (shots && path === "/public/fonts.css")
          return new Response((await file.text()).replace(/font-display:\s*optional/g, "font-display:block"), { headers });
        return new Response(file, { headers });
      }
      if (path.startsWith("/app/grids/")) {
        const response = await app.fetch(request);
        return new Response((await response.text()).replace("</head>", '<link rel="stylesheet" href="/public/grids/app.css"></head>'), {
          status: response.status,
          headers: { "Content-Type": "text/html" },
        });
      }
      if (!path.startsWith("/code/")) return new Response("", { status: 404 });
      const response = await app.fetch(request);
      if (!response.headers.get("Content-Type")?.includes("text/html")) return response;
      // The page as the server sent it, with the bridge in place of the island runtime; the frame's srcdoc holds a
      // </body> of its own, so the script goes before the page's last one.
      const sent = (await response.text()).replace("</head>", `${plex?.links ?? ""}</head>`);
      const end = sent.lastIndexOf("</body>");
      const html = `${sent.slice(0, end)}<script src="/client.js"></script>${sent.slice(end)}`;
      const headers = new Headers(response.headers);
      headers.delete("Content-Length");
      return new Response(html, { status: response.status, headers });
    },
  });
  origin = `http://127.0.0.1:${httpServer.port}`;
  const url = (file: string) => `${origin}/public/code-kit/${file}`;
  kit = { origin, css: url(files.css), html: url(files.html), elements: url(files.elements), script: url(files.script) };
  if (shots) mkdirSync(shots, { recursive: true });
  browser = await launchBrowser();
}, 120_000);
afterAll(async () => {
  await browser?.close();
  await httpServer?.stop(true);
  for (const spy of spies.splice(0)) spy.mockRestore();
});

type Opened = { tab: Page; frame: () => Promise<Frame> };
/** Opens a Code page in German beside a current Core, waits until the frame took its page's height. */
const open = async (path: string, width: number, height: number, as: "visitor" | "member", theme: "light" | "dark" = "light") => {
  signedIn = as === "member";
  plex = plexPreloads(`${origin}/public/fonts/`);
  const tab = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1, colorScheme: theme });
  await tab.setExtraHTTPHeaders({ "Accept-Language": "de" });
  const errors = pageErrors(tab);
  const response = await tab.goto(`${origin}/code/c_kultur${path}`);
  if (response?.status() !== 200) throw new Error(`${path} answered ${response?.status()}`);
  await tab.evaluate(() => document.fonts.ready);
  await tab
    .waitForFunction(() => Boolean(document.querySelector<HTMLIFrameElement>("iframe[data-code-page-frame]")?.style.height), null, {
      timeout: 10_000,
    })
    .catch((error: unknown) => {
      throw new Error(`the frame took no height: ${errors.join(" | ")}`, { cause: error });
    });
  // The page's frame sits inside the Cloud's wrapper; the bridge may have replaced it, so the live one counts. The bridge
  // shows an answer in a new frame element, so for a moment there is none: a read waits for the next one (#6168).
  const frame = async () => {
    for (const started = performance.now(); performance.now() - started < 5000; await Bun.sleep(50)) {
      const live = tab
        .frames()
        .filter((candidate) => !candidate.isDetached() && candidate.parentFrame() && candidate.parentFrame() !== tab.mainFrame())
        .at(-1);
      if (live) return live;
    }
    throw new Error("the wrapper held no page frame for 5 s");
  };
  // the page's own typeface, which the frame loads from the Cloud's fonts.css
  await (await frame()).waitForFunction(() => [...document.fonts].some((face) => face.family.includes("Plex")));
  await (await frame()).evaluate(async () => {
    await Promise.all(["400 14px", "600 18px", "600 13px"].map((font) => document.fonts.load(`${font} "Onest"`)));
    await document.fonts.ready;
  });
  await settled(tab);
  return { tab, frame } satisfies Opened;
};
const box = (tab: Page, selector: string) =>
  tab.evaluate((query) => {
    const found = document.querySelector(query)?.getBoundingClientRect();
    return found ? { top: found.top, bottom: found.bottom, left: found.left, right: found.right, width: found.width } : null;
  }, selector);
const shoot = async (tab: Page, name: string) => {
  if (!shots) return;
  // fixed wait: pictures only; a nested frame repaints its swapped typeface a moment after its faces report loaded
  await Bun.sleep(1000);
  await tab.screenshot({ path: join(shots, `${name}.png`) });
};

describe("where a Code page stands", () => {
  for (const [width, height, column] of [
    [1440, 900, 640],
    [390, 844, 358],
  ] as const)
    test(
      `a public route at ${width}: the Empfang frame, the page as a card in the document column, the label under it`,
      () =>
        withCoreStylesheet(async () => {
          const { tab, frame } = await open("/", width, height, "visitor");
          try {
            await shoot(tab, `30-umfrage-light-${width}`);
            expect(await tab.locator("[data-layout-header], [data-layout-authenticated], .layout-rail").count()).toBe(0);
            expect(await tab.textContent(".minimal-reception-house")).toBe("Kulturhaus Cloud");
            const col = (await box(tab, ".minimal-reception-col"))!;
            const card = (await box(tab, ".code-page-host"))!;
            const page = (await box(tab, "iframe[data-code-page-frame]"))!;
            const row = (await box(tab, "[data-code-provenance] .code-page-provenance__pill"))!;
            const owner = (await box(tab, "[data-code-provenance] .code-page-provenance__owner"))!;
            const warning = (await box(tab, "[data-code-provenance] [data-code-provenance-warning]"))!;
            const plate = (await box(tab, ".minimal-reception-plate"))!;
            expect(col.width).toBe(column);
            expect(card.left).toBe(col.left);
            expect(card.right).toBe(col.right);
            // The card took its page's height, not its waiting height, and draws its edge on the frame's surface.
            const frameHeight = await (await frame()).evaluate(() => document.documentElement.scrollHeight);
            expect(Math.abs(page.bottom - page.top - frameHeight)).toBeLessThanOrEqual(1);
            expect(page.bottom - page.top).toBeGreaterThan(384);
            const edge = await tab.evaluate(() => {
              const style = getComputedStyle(document.querySelector(".code-page-host")!);
              return { radius: style.borderTopLeftRadius, shadow: style.boxShadow };
            });
            expect(edge.radius).not.toBe("0px");
            expect(edge.shadow).not.toBe("none");
            // The label is the card's head row, the page right under it, and nothing of the label under the page: a
            // visitor reads the warning before the first field. Whose page it is on the left, the warning on the right
            // (on the phone under it). Visitors read an app's name, as members do.
            expect(plate.bottom).toBeLessThan(card.top);
            expect(Math.abs(row.top - card.top)).toBeLessThanOrEqual(1);
            expect(row.left).toBe(card.left);
            expect(row.right).toBe(card.right);
            expect(page.top).toBeGreaterThanOrEqual(row.bottom - 1);
            expect(Math.abs(page.bottom - card.bottom)).toBeLessThanOrEqual(1);
            expect(await tab.textContent("[data-code-provenance-warning]")).toContain("Hier keine Passwörter eingeben");
            expect(await tab.textContent("[data-code-provenance] .code-page-provenance__owner")).toContain("Seite von Kulturhaus Orga");
            expect(owner.left).toBeLessThan(warning.left + 1);
            if (width >= 1024) expect(Math.round(warning.right)).toBeGreaterThanOrEqual(Math.round(card.right - 13));
            else expect(warning.top).toBeGreaterThanOrEqual(owner.bottom - 1);
            expect(await tab.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
            // The plate right under the frame's top edge, as on the frame's other tall pages (40 px on the phone).
            expect(Math.round(plate.top)).toBe(width < 1024 ? 40 : 64);
            // The frame's footer with the legal links, the language and the theme follows the page; at 1440 the
            // survey and the footer fit the first window, as in the mockup.
            const footer = (await box(tab, "footer.minimal-layout-footer"))!;
            expect(footer.top).toBeGreaterThanOrEqual(card.bottom);
            expect(await tab.locator("footer.minimal-layout-footer nav a").allTextContents()).toEqual([
              "Impressum",
              "Datenschutz",
              "Nutzungsbedingungen",
            ]);
            expect(await tab.locator("footer.minimal-layout-footer [data-footer-preferences]").count()).toBe(1);
            if (width >= 1024) expect(footer.bottom).toBeLessThanOrEqual(height);
            // The template's own look: 24 px inside the card (16 on the phone), the browser's choices in the accent
            // colour, a text field for a few lines.
            const look = await (await frame()).evaluate(() => ({
              title: document.querySelector("h1")!.getBoundingClientRect().left,
              accent: getComputedStyle(document.querySelector("input[type=checkbox]")!).accentColor,
              field: document.querySelector("textarea")!.getBoundingClientRect().height,
            }));
            expect(Math.round(look.title)).toBe(width < 1024 ? 16 : 24);
            expect(look.accent).toBe("rgb(37, 99, 235)");
            expect(look.field).toBeGreaterThanOrEqual(84);
            // Sending the form shows the answer in the same frame; the plate keeps its place, the address its page.
            await (await frame()).click("button[type=submit]");
            for (const started = performance.now(); performance.now() - started < 5000; await Bun.sleep(100))
              if (
                (await frame()
                  .then((live) => live.textContent("#done", { timeout: 200 }))
                  .catch(() => null)) === "Danke!"
              )
                break;
            expect(await (await frame()).textContent("#done")).toBe("Danke!");
            await settled(tab);
            await shoot(tab, `32-umfrage-danke-light-${width}`);
            expect((await box(tab, ".minimal-reception-plate"))!.top).toBe(plate.top);
            expect(new URL(tab.url()).pathname).toBe("/code/c_kultur/");
            // A reload opens the same page in the same frame.
            await tab.reload();
            await tab.waitForFunction(() =>
              Boolean(document.querySelector<HTMLIFrameElement>("iframe[data-code-page-frame]")?.style.height),
            );
            expect(await tab.locator("main[data-reception='document']").count()).toBe(1);
            expect((await box(tab, ".minimal-reception-plate"))!.top).toBe(plate.top);
          } finally {
            await tab.close();
          }
        }),
      30_000,
    );

  test(
    "a signed-in member who opens a public route gets the same Empfang frame, never the workspace",
    () =>
      withCoreStylesheet(async () => {
        const visitor = await open("/", 1440, 900, "visitor");
        const memberView = await open("/", 1440, 900, "member");
        try {
          expect(await memberView.tab.locator("main[data-reception='document'] .code-page-host[data-frame='reception']").count()).toBe(1);
          expect(await memberView.tab.locator("[data-layout-authenticated], .layout-rail, [data-layout-header]").count()).toBe(0);
          expect(await memberView.tab.content()).not.toContain("Eva Kern");
          for (const selector of [".minimal-reception-plate", ".minimal-reception-col", "iframe[data-code-page-frame]", "footer"])
            expect(await box(memberView.tab, selector)).toEqual(await box(visitor.tab, selector));
          // An app's page: the member, like the visitor, reads whose page it is.
          expect(await memberView.tab.textContent("[data-code-provenance]")).toContain("Kulturhaus Orga");
        } finally {
          await visitor.tab.close();
          await memberView.tab.close();
        }
      }),
    30_000,
  );

  test(
    "in dark the card and the frame's surface turn dark together",
    () =>
      withCoreStylesheet(async () => {
        const { tab } = await open("/", 1440, 900, "visitor", "dark");
        try {
          const colours = await tab.evaluate(() => ({
            card: getComputedStyle(document.querySelector(".code-page-host")!).backgroundColor,
            main: getComputedStyle(document.querySelector("main[data-reception]")!, "::before").backgroundColor,
          }));
          expect(colours.card).toBe(colours.main);
          expect(colours.card).not.toBe("rgb(255, 255, 255)");
        } finally {
          await tab.close();
        }
      }),
    30_000,
  );

  for (const [width, height] of [
    [1440, 900],
    [390, 844],
  ] as const)
    test(
      `a plain public route at ${width}: the page fills the window, only the label's pill floats over it`,
      () =>
        withCoreStylesheet(async () => {
          const { tab } = await open("/tafel", width, height, "visitor");
          try {
            await shoot(tab, `33-code-plain-light-${width}`);
            expect(await tab.locator(".minimal-reception-plate, [data-reception], [data-layout-header], footer").count()).toBe(0);
            const card = (await box(tab, "iframe[data-code-page-frame]"))!;
            expect(card.left).toBe(0);
            expect(card.width).toBe(width);
            // the page runs to the window's bottom edge: no strip under it
            expect(card.top).toBe(0);
            expect(card.bottom).toBeGreaterThanOrEqual(height);
            const pill = (await box(tab, "[data-code-provenance] .code-page-provenance__pill"))!;
            expect(width - pill.right).toBeLessThanOrEqual(16);
            expect(width - pill.right).toBeGreaterThanOrEqual(8);
            expect(pill.bottom).toBeLessThanOrEqual(height - 12);
            await tab.locator("[data-code-provenance-warning]").waitFor({ state: "hidden" });
            await tab.locator(".code-page-provenance__owner").waitFor({ state: "visible" });
            // Only the pill covers the page: the label paints no strip or fade, the pill its own surface and edge.
            const paint = await tab.evaluate(() => {
              const label = document.querySelector("[data-code-provenance]")!;
              const pillStyle = getComputedStyle(label.querySelector(".code-page-provenance__pill")!);
              return {
                strip: getComputedStyle(label).backgroundColor,
                fade: getComputedStyle(label, "::before").display,
                pill: pillStyle.backgroundColor,
                edge: pillStyle.boxShadow,
                hit: document.elementFromPoint(8, innerHeight - 20)?.tagName,
              };
            });
            expect(paint.strip).toBe("rgba(0, 0, 0, 0)");
            expect(paint.fade).toBe("none");
            expect(paint.pill).toBe("rgb(255, 255, 255)");
            expect(paint.edge).not.toBe("none");
            // beside the pill, the page itself takes the pointer
            expect(paint.hit).toBe("IFRAME");
          } finally {
            await tab.close();
          }
        }),
      30_000,
    );

  test(
    "a members' route stands in the workspace, unchanged",
    () =>
      withCoreStylesheet(async () => {
        const { tab } = await open("/lager", 1440, 900, "member");
        try {
          expect(await tab.locator("[data-layout-authenticated='true']").count()).toBe(1);
          expect(await tab.locator(".k2b-app-workspace__main .code-page-host[data-frame='workspace']").count()).toBe(1);
          const badge = tab.locator(".code-page-provenance__pill");
          await badge.locator('[data-variant="wordmark"]').waitFor({ state: "visible" });
          const footer = (await box(tab, "[data-code-provenance]"))!;
          const button = (await box(tab, ".code-page-provenance__pill"))!;
          expect(footer.right - button.right).toBeLessThanOrEqual(17);
          expect(await tab.locator("[data-reception], .minimal-reception-plate").count()).toBe(0);
        } finally {
          await tab.close();
        }
      }),
    30_000,
  );
  /** Where the page stands now: its frame, whether the label comes before the page, and which Cloud frame is drawn. */
  const standing = (tab: Page) =>
    tab.evaluate(() => {
      const host = document.querySelector(".code-page-host")!;
      const label = host.querySelector(":scope > [data-code-provenance]")!;
      const page = host.querySelector(":scope > iframe[data-code-page-frame]")!;
      return {
        frame: host.getAttribute("data-frame"),
        labelFirst: Boolean(label.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING),
        reception: document.querySelector("main[data-reception]") !== null,
        workspace: document.querySelector("[data-layout-authenticated]") !== null,
        // set before an action: gone only after a whole new page
        same: (window as { __samePage?: boolean }).__samePage === true,
      };
    });
  const mark = (tab: Page) => tab.evaluate(() => Object.assign(window, { __samePage: true }));
  /** Follows an own link or form inside the page and waits until the page at `path` stands with its frame's height. */
  const follow = async (opened: Opened, selector: string, path: string) => {
    await mark(opened.tab);
    await (await opened.frame()).click(selector);
    await opened.tab.waitForURL(`${origin}/code/c_kultur${path}`);
    await opened.tab.waitForFunction(() => {
      const page = document.querySelector<HTMLIFrameElement>("iframe[data-code-page-frame]");
      return Boolean(page?.style.height) && !(window as { __samePage?: boolean }).__samePage;
    });
    await settled(opened.tab);
  };

  test(
    "an own link into another frame opens the whole page in its route's frame, the label in its safe place",
    () =>
      withCoreStylesheet(async () => {
        const chain = async (start: string, steps: [string, string, "workspace" | "reception" | "plain"][]) => {
          const opened = await open(start, 1440, 900, "member");
          try {
            for (const [selector, path, frame] of steps) {
              await follow(opened, selector, path);
              const now = await standing(opened.tab);
              expect(now).toEqual({
                frame,
                labelFirst: frame === "reception",
                reception: frame === "reception",
                workspace: frame === "workspace",
                same: false,
              });
            }
          } finally {
            await opened.tab.close();
          }
        };
        // workspace → plain → visitor frame
        await chain("/lager", [
          ["#to-plain", "/schild", "plain"],
          ["#to-public", "/", "reception"],
        ]);
        // visitor frame → workspace → visitor frame
        await chain("/hallo", [
          ["#to-lager", "/lager", "workspace"],
          ["#to-public", "/", "reception"],
        ]);
      }),
    60_000,
  );

  test(
    "a form whose answer stands in another frame runs once: a redirect opens the answered page, an answer in place shows here with the label first",
    () =>
      withCoreStylesheet(async () => {
        // Redirect after the POST: the answered page by GET, as a whole page in the visitor frame.
        calls.length = 0;
        const redirected = await open("/lager", 1440, 900, "member");
        try {
          await follow(redirected, "#weiter", "/");
          expect(await standing(redirected.tab)).toEqual({
            frame: "reception",
            labelFirst: true,
            reception: true,
            workspace: false,
            same: false,
          });
          expect(calls.filter((call) => call === "POST /weiter")).toHaveLength(1);
        } finally {
          await redirected.tab.close();
        }
        // Answered in place: the answer exists only here, so it shows in this page, never sent again; the label moves
        // before it, so "no passwords" stands before any field of a page meant for visitors.
        calls.length = 0;
        const inPlace = await open("/lager", 1440, 900, "member");
        try {
          await mark(inPlace.tab);
          await (await inPlace.frame()).click("#gaestebuch");
          for (const started = performance.now(); performance.now() - started < 5000; await Bun.sleep(100))
            if (
              (await inPlace
                .frame()
                .then((live) => live.textContent("#done", { timeout: 200 }))
                .catch(() => null)) === "Eingetragen"
            )
              break;
          expect(await (await inPlace.frame()).textContent("#done")).toBe("Eingetragen");
          expect(new URL(inPlace.tab.url()).pathname).toBe("/code/c_kultur/lager");
          expect(await standing(inPlace.tab)).toEqual({
            frame: "reception",
            labelFirst: true,
            reception: false,
            workspace: true,
            same: true,
          });
          expect(calls.filter((call) => call === "POST /gaestebuch")).toHaveLength(1);
        } finally {
          await inPlace.tab.close();
        }
      }),
    60_000,
  );

  // #6168: the bridge shows an answer in a new frame element (`PageFrame.island.tsx`), so for a moment the wrapper holds
  // no page frame. A read of the page while it waits for an answer counts that moment as "not yet".
  test(
    "a read of the page waits while the bridge replaces its frame",
    () =>
      withCoreStylesheet(async () => {
        const opened = await open("/", 1440, 900, "visitor");
        try {
          const wrapper = opened.tab.frames().find((candidate) => candidate.parentFrame() === opened.tab.mainFrame())!;
          // the bridge's swap, held open for 300 ms: the old frame leaves, a new one with the same page follows
          await wrapper.evaluate(() => {
            const inner = document.querySelector("iframe")!;
            const parent = inner.parentElement!;
            const next = inner.cloneNode() as HTMLIFrameElement;
            inner.remove();
            setTimeout(() => parent.append(next), 300);
          });
          let label: string | null = null;
          for (const started = performance.now(); performance.now() - started < 5000 && !label; await Bun.sleep(100))
            label = await opened
              .frame()
              .then((live) => live.textContent("button[type=submit]", { timeout: 200 }))
              .catch(() => null);
          expect(label?.trim()).toBeTruthy();
        } finally {
          await opened.tab.close();
        }
      }),
    30_000,
  );
});

test(
  "the base admits only its own published page and Core serves a single workspace",
  () =>
    withCoreStylesheet(async () => {
      signedIn = true;
      const tab = await browser.newPage();
      tab.setDefaultTimeout(5000);
      try {
        expect((await tab.goto(origin + grids.denied))?.status()).toBe(403);
        expect((await tab.goto(origin + grids.missing))?.status()).toBe(404);
        expect(await tab.locator('iframe[src*="/code/"]').count()).toBe(0);
        expect((await tab.goto(origin + grids.address))?.status()).toBe(200);
        const owner = tab.frameLocator('iframe[src*="/code/"]');
        await owner.locator("[data-code-provenance]").waitFor();
        expect(await owner.locator("[data-layout-authenticated]").count()).toBe(0);
        expect(await tab.locator("[data-layout-authenticated]").count()).toBe(1);
        await shoot(tab, "delivery-grids");
      } finally {
        await tab.close();
      }
    }),
  30000,
);

// Observe registration in the shipped bundle so adding a tag requires adding an interaction here.
const exercised = [
  "k2-select",
  "k2-combobox",
  "k2-date-input",
  "k2-date-time-input",
  "k2-money",
  "k2-file-drop",
  "k2-markdown-editor",
  "k2-dialog",
  "k2-copy",
  "k2-table",
  "k2-chart",
  "k2-disclosure",
  "k2-tabs",
  "k2-menu",
].sort();

for (const embedded of [false, true])
  for (const width of [1440, 728, 390]) {
    const theme = (width === 390) === embedded ? "dark" : "light";
    const name = `delivery-${embedded ? "grids" : "code"}-${theme}-${width}`;
    test(
      `delivery kit ${name}`,
      () =>
        withCoreStylesheet(async () => {
          signedIn = true;
          delivery.submissions.length = delivery.uploads.length = 0;
          const tab = await browser.newPage({
            viewport: { width, height: 900 },
            locale: "de-DE",
            colorScheme: theme,
            hasTouch: width === 390,
          });
          tab.setDefaultTimeout(5000);
          await tab.context().addCookies([{ url: origin, name: "theme", value: theme }]);
          await tab.addInitScript((today) => {
            // Pin the date fields without replacing animation frames or timers in the nested documents.
            globalThis.Date = new Proxy(Date, {
              construct: (target, args) => Reflect.construct(target, args.length ? args : [today]),
              apply: (target) => new target(today).toString(),
              get: (target, key) => (key === "now" ? () => today : Reflect.get(target, key)),
            });
            const define = customElements.define.bind(customElements);
            const registered: string[] = [];
            customElements.define = (name, ctor, options) => {
              if (name.startsWith("k2-")) registered.push(name);
              define(name, ctor, options);
            };
            Object.assign(window, { registered });
          }, Date.parse("2026-12-16T12:00:00Z"));
          try {
            await tab.goto(origin + (embedded ? grids.address : "/code/c_kultur/lieferung"));
            const host = embedded ? tab.frameLocator('iframe[src*="/code/"]') : tab;
            const frame = host.frameLocator("iframe[data-code-page-frame]").frameLocator("iframe");
            const at = (sel: string) => frame.locator(sel);
            const text = (value: string) => frame.getByText(value, { exact: true }).first();
            await at("k2-copy button").waitFor();
            await shoot(tab, name);
            expect(await at("html").evaluate(() => Reflect.get(window, "registered").sort())).toEqual(exercised);
            expect(await at("html").evaluate(() => Object.keys(Reflect.get(window, "ui")).sort())).toEqual([
              "confirm",
              "dismiss",
              "prompt",
              "toast",
            ]);
            expect(await at("html").getAttribute("data-theme")).toBe(theme);
            expect(
              await at("html").evaluate(
                (root) => getComputedStyle(root).backgroundColor === getComputedStyle(document.body).backgroundColor,
              ),
            ).toBe(true);
            expect(await at("body").evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Onest");
            expect(
              await at("k2-copy i")
                .first()
                .evaluate((el) => getComputedStyle(el, "::before").content),
            ).not.toBe("none");
            expect(await at("html").evaluate((el) => el.scrollWidth <= innerWidth)).toBe(true);
            await text("Aktionen").click();
            await text("Über die Lieferung").click({ trial: true });
            await shoot(tab, name + "-menu");
            await text("Über die Lieferung").click();
            await text("Beispiel ohne Speicherung.").waitFor();
            await tab.keyboard.press("Escape");
            // Escape returns focus before the exiting dialog and its menu leave the document.
            await at('[role="dialog"], [role="menu"]').first().waitFor({ state: "detached" });
            expect(
              await at("k2-menu button")
                .first()
                .evaluate((button) => button === document.activeElement),
            ).toBe(true);
            await text("Aktionen").click();
            await text("Referenz ergänzen").click();
            await at('[role="dialog"] input').fill("WE-1042");
            await tab.keyboard.press("Enter");
            await at(".k2-toast-text").filter({ hasText: "Referenz übernommen" }).waitFor();
            const editor = at("k2-markdown-editor textarea");
            expect(await editor.inputValue()).toBe("WE-1042");
            await at('[type="reset"]').click();
            await at(".k2-toast-text").filter({ hasText: "Referenz übernommen" }).waitFor({ state: "hidden" });
            expect(await editor.inputValue()).toBe("");
            await at("form > .row [type=submit]").click();
            await text("Bitte ein Lager auswählen.").waitFor();
            expect(delivery.submissions).toEqual([]);

            if (width === 390) await text("Bestand").tap();
            else await text("Bestand").click();
            await at("k2-table th button").last().click();
            expect(await at("tbody tr:first-child td:first-child").innerText()).toBe("Teller");
            await at("k2-table input").fill("Tasse");
            expect(await at("tbody tr:visible td:first-child").allTextContents()).toEqual(["Tasse"]);
            await text("Vorwoche").click();
            await at("k2-chart svg").first().waitFor();
            expect(await at("k2-chart").evaluate((el) => Reflect.get(el, "data")[0].value)).toBe(7);
            await at("k2-disclosure button").click();
            await text("Jeweils zum Wochenschluss.").waitFor();
            await shoot(tab, name + "-stock");

            await text("Beleg").click();
            await at("#upload").click();
            await text("Bitte eine Datei wählen.").waitFor();
            await at("k2-file-drop input[type=file]").setInputFiles({
              name: "receipt.txt",
              mimeType: "text/plain",
              buffer: Buffer.from("Ware"),
            });
            await at("#upload").click();
            await text("Bestätigen").click();
            await at("#result a").waitFor();
            const pending = tab.waitForEvent("download");
            await at("#result a").click();
            const download = await pending;
            expect(download.suggestedFilename()).toBe("WE-1042.txt");
            const stream = await download.createReadStream();
            expect(await streamText(stream)).toBe("WE-1042 · 4 Bytes");
            expect(delivery.uploads).toEqual(["Ware"]);

            await text("Erfassung").click();
            await at("k2-select[name=site] button").first().click();
            await text("Nord").click();
            await at("k2-select[multiple] button").first().click();
            await text("Teller").click();
            await tab.keyboard.press("Escape");
            await at("k2-combobox input").first().fill("Firma");
            await at("k2-money input").fill("12,34");
            await at("k2-date-input input").first().fill("16.12.2026");
            await at("k2-date-time-input input").first().fill("17.12.2026");
            await at("k2-date-time-input input").last().fill("13:30");
            await editor.fill("Eiche");
            await editor.selectText();
            await at(".k2b-markdown-editor__tool").first().click();
            await at("k2-money").evaluate((el) => el.setAttribute("disabled", ""));
            expect(await at("form").evaluate((el) => el instanceof HTMLFormElement && new FormData(el).has("amount"))).toBe(false);
            await at("k2-money").evaluate((el) => el.removeAttribute("disabled"));
            await at("form > .row [type=submit]").click();
            await text("Lieferung geprüft").waitFor();
            expect(delivery.submissions).toHaveLength(1);
            expect([...new URLSearchParams(delivery.submissions[0])]).toEqual([
              ["supplier", "Firma"],
              ["site", "N"],
              ["items", "Tasse"],
              ["items", "Teller"],
              ["amount", "12.34"],
              ["day", "2026-12-16"],
              ["start", "2026-12-17T13:30"],
              ["note", "**Eiche**"],
            ]);
            await tab.reload();
            await at("k2-copy button").waitFor();
            expect(delivery.submissions).toHaveLength(1);
            await at("k2-copy button").hover();
            await at("k2-copy").evaluate((el) => {
              for (const type of ["copy", "copy-error"])
                el.addEventListener(type, (event) => {
                  if (event instanceof CustomEvent) el.setAttribute("data-copied", event.detail);
                });
            });
            await at("k2-copy button").focus();
            await tab.keyboard.press("Enter");
            await at('k2-copy[data-copied="WE-1042"]').waitFor();
            if (embedded && width === 1440) {
              const orders = tab
                .getByRole("navigation")
                .getByRole("link", { name: /Aufträge/ })
                .first();
              await tab.route(origin + grids.table, (route) => route.fulfill({ contentType: "text/html", body: "<main>Orders</main>" }));
              await orders.click();
              await tab.waitForURL(origin + grids.table);
              expect(await tab.getByRole("main").innerText()).toBe("Orders");
              expect(delivery.submissions).toHaveLength(1);
            }
          } catch (error) {
            await shoot(tab, name + "-error");
            throw error;
          } finally {
            await tab.close();
          }
        }),
      90000,
    );
  }

test(
  "delivery version adds a dynamic component on reload while the script-free control keeps its styles and form",
  () =>
    withCoreStylesheet(async () => {
      signedIn = true;
      const tab = await browser.newPage();
      tab.setDefaultTimeout(5000);
      try {
        expect((await tab.goto(origin + "/code/c_kultur/hinweis"))?.status()).toBe(404);
        nextVersion = true;
        await tab.reload();
        const frame = tab.frameLocator("iframe[data-code-page-frame]").frameLocator("iframe");
        expect(await frame.locator("k2-copy button").innerText()).toContain("WE-1042");
        await tab.goto(origin + "/code/c_kultur/simple");
        await frame.locator(".k2-btn").waitFor();
        expect(await frame.locator(".k2-btn").evaluate((el) => getComputedStyle(el).height)).toBe("36px");
        expect(await frame.locator("body").evaluate(() => !!customElements.get("k2-copy"))).toBe(false);
        await frame.locator("button").click();
        await frame.getByText("Lieferung geprüft").waitFor();
      } finally {
        nextVersion = false;
        await tab.close();
      }
    }),
  30000,
);
