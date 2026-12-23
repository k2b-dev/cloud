import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { Hono } from "hono";
import { fromJSON } from "seroval";
import { createComponent } from "solid-js";
import { registerSsrTestPlugin } from "../../../ui/test/ssr-test-plugin";
import type { PageOptions } from "../_internal/define-app";
import type { RuntimeContext } from "./runtime";

const root = mkdtempSync(resolve(tmpdir(), "cloud-panel-layout-render-"));
registerSsrTestPlugin({ dev: true, rootDir: root });

process.once("exit", () => rmSync(root, { recursive: true, force: true }));
const { defineApp } = await import("../_internal/define-app");
const { default: PanelLayout } = await import("./PanelLayout");
const { useLocale } = await import("@k2b/ui");
const options = {
  id: "fixture",
  name: "Fixture",
  icon: "ti ti-box",
  description: "Fixture",
  baseUrl: "http://fixture:3000",
  routes: ["/app/fixture"],
  panel: { href: "/app/fixture/panel/?base=1", label: "Fixture panel", icon: "ti ti-box" },
};
const app = defineApp(options);
type Environment = { Variables: { runtime: RuntimeContext; page: PageOptions } };
const Child = () => `Inherited locale: ${useLocale()()}`;
const server = new Hono<Environment>()
  .use(async (c, next) => {
    // A trailing slash is a valid declaration; the gateway and the panel check read it canonically.
    c.set("runtime", {
      apps: c.req.query("missing")
        ? []
        : [
            {
              ...options,
              panel: c.req.query("noPanel") ? undefined : options.panel,
              routes: c.req.query("slash") ? ["/app/fixture/"] : options.routes,
              appearance: { accent: "#0f766e", primary: c.req.query("primary") === "ai" ? "ai" : undefined },
            },
          ],
    });
    await next();
  })
  .get(
    "/app/fixture/panel",
    ...app.ssr<Environment>(
      (c) => () =>
        createComponent(PanelLayout, {
          c,
          title: "Fixture lookup",
          ui: c.req.query("ui") === "v2" ? "v2" : undefined,
          get children() {
            return createComponent(Child, {});
          },
        }),
    ),
  );

for (const locale of ["en", "de"])
  test(`PanelLayout has one runtime, provider, title, theme and inherited ${locale} locale`, async () => {
    const response = await server.request("/app/fixture/panel", { headers: { "Accept-Language": locale, Cookie: "theme=dark" } });
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("referrer-policy")).toBe("same-origin");
    expect(html).toContain("<title>Fixture lookup</title>");
    expect(html).toContain(`lang="${locale}" class="dark"`);
    expect(html).toMatch(/class="cloud-panel-page" data-cloud-panel-page(?:="")? data-panel-provider="fixture"/);
    expect(html).toContain(`Inherited locale: ${locale}`);
    expect(html.match(/<solid-island\b/g)).toHaveLength(1);
    expect(html).toContain("PanelRuntime");
    for (const absent of [
      "ShellRuntime",
      "layout-rail",
      "layout-header",
      "layout-footer",
      "cloud-panel__card",
      "cloud-shell-data",
      "cloud-announcement",
    ])
      expect(html).not.toContain(absent);
  });

test("PanelLayout names its provider when the app declares its route with a trailing slash", async () => {
  const response = await server.request("/app/fixture/panel?slash=1");
  expect(await response.text()).toMatch(/data-panel-provider="fixture"/);
});

const runtimeProps = (html: string): unknown => fromJSON(JSON.parse(html.match(/<!--ssr-props:([^>]*)-->/)?.[1] ?? ""));

test("a provider panel document takes its own app's primary colour", async () => {
  for (const primary of [undefined, "ai"]) {
    const response = await server.request(`/app/fixture/panel${primary ? "?primary=ai" : ""}`);
    expect(response.status).toBe(200);
    const body = (await response.text()).match(/<body\b[^>]*>/)?.[0] ?? "";
    expect(body.includes('data-k2b-primary="ai"')).toBe(primary === "ai");
  }
});

test("PanelLayout ui=v2 makes the panel page the v2 scope and puts its app's v2 colour and inks on the body", async () => {
  const v2 = await (await server.request("/app/fixture/panel?ui=v2")).text();
  expect(v2).toMatch(/class="cloud-panel-page k2-ui" data-cloud-panel-page(?:="")? data-ui="v2" data-panel-provider="fixture"/);
  const body = v2.match(/<body\b[^>]*>/)?.[0] ?? "";
  expect(body).toContain("app-accent-scope");
  expect(body).toContain("--app-accent:#0f766e");
  expect(body).toMatch(/--app-v2-ink-light:#[0-9a-f]{6};--app-v2-ink-dark:#[0-9a-f]{6}/);
  // Both generations inherit the declared app accent; v2 scope and inks remain opt-in.
  const v1 = await (await server.request("/app/fixture/panel")).text();
  expect(v1).toMatch(/class="cloud-panel-page" data-cloud-panel-page(?:="")? data-panel-provider/);
  const v1Body = v1.match(/<body\b[^>]*>/)?.[0] ?? "";
  expect(v1Body).toContain("app-accent-scope");
  expect(v1Body).toContain("--app-accent:#0f766e");
  expect(v1Body).not.toContain("--app-v2-ink");
});

test("PanelLayout passes the declared panel pathname as the runtime scope", async () => {
  const html = await (await server.request("/app/fixture/panel?slash=1")).text();
  expect(runtimeProps(html)).toEqual({ renderedTimeZone: "UTC", provider: "fixture", scope: "/app/fixture/panel/" });
});

for (const query of ["noPanel=1", "missing=1"])
  test(`PanelLayout has no runtime scope when ${query}`, async () => {
    const html = await (await server.request(`/app/fixture/panel?${query}`)).text();
    expect(runtimeProps(html)).toEqual({
      renderedTimeZone: "UTC",
      provider: query === "missing=1" ? undefined : "fixture",
      scope: undefined,
    });
  });

test("PanelLayout embeds exactly the validated first URL context, escaping script content", async () => {
  const { withPanelContext } = await import("../contracts/panel-context");
  const { readPanelContext } = await import("./panel-context");
  const context = {
    v: 1 as const,
    seq: 0,
    pageId: "11111111-1111-4111-8111-111111111111",
    app: "mail",
    scope: { type: "mail.mailbox", id: "</script>" },
    open: [{ type: "mail.message", id: "</script>" }],
  };
  const path = withPanelContext("/app/fixture/panel?base=1", context);
  const response = await server.request(path);
  const html = await response.text();
  const embedded = html.match(/<script id="cloud-panel-context" type="application\/json">([^<]*)<\/script>/)?.[1];
  expect(embedded).toBeDefined();
  expect(JSON.parse(embedded!)).toEqual(context);
  expect(embedded).not.toContain("</script>");
  expect(readPanelContext({ req: { raw: { url: `https://cloud.test${path}` } } })).toEqual(context);
  expect(readPanelContext({ req: { raw: { url: "invalid" } } })).toBeNull();
  const forged = await (await server.request("/app/fixture/panel?cloud_panel_context=%7B%22token%22:%22secret%22%7D")).text();
  expect(forged).toContain('id="cloud-panel-context" type="application/json">null</script>');
});
