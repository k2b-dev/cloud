import { expect, test } from "bun:test";
import type { HtmlFn } from "@k2b/ssr";
import { Hono } from "hono";
import { nextGeneration } from "../services/session/generation";
import { createStatusPreservingSsrHandler } from "./status-preserving-ssr";

type Page = { title?: string };

const html: HtmlFn<Page> = async (render, page) =>
  new Response(`<title>${page?.title ?? ""}</title>${render()}`, {
    headers: { "Content-Type": "text/html; charset=utf-8", "X-Rendered": "yes" },
  });

const ssr = createStatusPreservingSsrHandler(html);

test("SSR render functions preserve status and headers set through Hono", async () => {
  const app = new Hono().get(
    "/missing",
    ...ssr((context) => {
      context.status(404);
      context.header("Cache-Control", "no-store");
      context.get("page").title = "Missing";
      return () => "Not found";
    }),
  );

  const response = await app.request("/missing");
  expect(response.status).toBe(404);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-rendered")).toBe("yes");
  expect(await response.text()).toBe("<title>Missing</title>Not found");
});

test("SSR redirects remain passthrough responses", async () => {
  const app = new Hono().get("/old", ...ssr((context) => context.redirect("/new")));

  const response = await app.request("/old");
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("/new");
  expect(response.headers.get("Server-Timing") ?? "").not.toContain("ssr_render");
});

test("measures each rendered phase once while retaining middleware headers", async () => {
  const app = new Hono().get(
    "/",
    ...ssr((context) => {
      context.header("Server-Timing", "custom;dur=1");
      return () => "Page";
    }),
  );
  const response = await app.request("/");
  expect(await response.text()).toContain("Page");
  const timing = response.headers.get("Server-Timing")!;
  for (const phase of ["custom", "ssr_data", "ssr_finalize", "ssr_render"]) {
    expect(timing.match(new RegExp(`${phase};dur=`, "g"))).toHaveLength(1);
  }
});

test("awaits async page preparation before rendering and skips redirects", async () => {
  let preparations = 0;
  const prepared = createStatusPreservingSsrHandler(html, async (c) => {
    await Promise.resolve();
    preparations++;
    c.get("page").title = "Prepared snapshot";
  });
  const app = new Hono().get("/page", ...prepared(() => () => "Page")).get("/redirect", ...prepared((c) => c.redirect("/page")));
  expect(await (await app.request("/page")).text()).toBe("<title>Prepared snapshot</title>Page");
  expect((await app.request("/redirect")).status).toBe(302);
  expect(preparations).toBe(1);
});

test("rendered documents default to private, no-store so Back revalidates signed-in state", async () => {
  const app = new Hono()
    .get("/page", ...ssr(() => () => "Page"))
    .get(
      "/own",
      ...ssr((context) => {
        context.header("Cache-Control", "public, max-age=60");
        return () => "Public page";
      }),
    )
    .get("/old", ...ssr((context) => context.redirect("/page")));

  expect((await app.request("/page")).headers.get("cache-control")).toBe("private, no-store");
  expect((await app.request("/own")).headers.get("cache-control")).toBe("public, max-age=60");
  expect((await app.request("/old")).headers.get("cache-control")).toBeNull();
});

test("a rendered page names the session generation its request carried, and a page without one names none", async () => {
  const app = new Hono().get("/", ...ssr(() => () => "Page")).get(
    "/signed-in",
    ...ssr((context) => {
      // A sign-in during this request starts a new generation; the page still names the one it was requested under.
      nextGeneration(context);
      return () => "Welcome";
    }),
  );
  expect((await app.request("/", { headers: { Cookie: "cloud_sg=g1" } })).headers.get("nav-generation")).toBe("g1");
  expect((await app.request("/")).headers.has("nav-generation")).toBe(false);
  const signedIn = await app.request("/signed-in", { headers: { Cookie: "cloud_sg=g1" } });
  const fresh = signedIn.headers.get("set-cookie")?.match(/cloud_sg=([^;]+)/)?.[1];
  expect(fresh).toMatch(/^[a-f0-9]{32}$/);
  expect(signedIn.headers.get("nav-generation")).toBe("g1");
  expect(fresh).not.toBe("g1");
});
