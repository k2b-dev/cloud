import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFibelApp, defaultPlugins, robotsTxt } from "@k2b/fibel";
import { openApiPages } from "@k2b/fibel/openapi";
import { Hono } from "hono";

test("one Fibel shell serves Markdown, a custom view and the API under a Hono subroute", async () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-docs-mount-"));
  try {
    mkdirSync(join(root, "docs/en"), { recursive: true });
    writeFileSync(join(root, "docs/en/index.md"), "# Guide\n\nStart here.");
    const document = {
      openapi: "3.1.0",
      info: { title: "Books", version: "1.0" },
      paths: { "/books": { get: { summary: "Find books", responses: { "200": { description: "Found" } } } } },
    };
    const fibel = await createFibelApp({
      root,
      siteUrl: "https://docs.example",
      title: "Library",
      locales: [{ code: "en", label: "English" }],
      routing: { basePath: "/docs" },
      plugins: defaultPlugins({ layout: { reader: true } }),
      pages: [
        {
          path: "/demo",
          title: "Demo",
          description: "An embedded demo",
          content: "Try it",
          render: ({ content }) => `<article>${content.html}</article>`,
        },
        ...openApiPages({ apis: [{ id: "books", path: "/api", document }] }),
      ],
    });
    const app = new Hono();
    app.get("/", (c) => c.text("Host homepage"));
    app.get("/robots.txt", (c) => c.text(robotsTxt([fibel], { disallow: ["/admin"] })));
    app.all("/docs/*", (c) => fibel.fetch(c.req.raw));

    expect(await (await app.request("/")).text()).toBe("Host homepage");
    expect((await app.request("/docs")).headers.get("location")).toBe("/docs/en");
    const robots = await (await app.request("/robots.txt")).text();
    expect(robots).toContain("Disallow: /admin");
    expect(robots).toContain("Allow: /docs/_fibel/*.css");
    expect(robots).toContain("Allow: /docs/_fibel/*.js");
    expect(robots).toContain("Sitemap: https://docs.example/docs/sitemap.xml");
    expect((await app.request("/en/api")).status).toBe(404);
    for (const [path, content] of [
      ["", "Start here."],
      ["/demo", "Try it"],
      ["/api?op=GET+%2Fbooks", "Find books"],
    ]) {
      const response = await app.request(`/docs/en${path}`);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).toContain(content);
      expect(body.match(/<header class="fibel-topbar/g)).toHaveLength(1);
      expect(body.match(/<footer/g)).toHaveLength(1);
      expect(body).toContain('href="/docs/en/demo"');
      expect(body).toContain('href="/docs/en/api"');
      expect(body).toContain("/docs/_fibel/styles.css");
    }
    expect((await app.request("/docs/_fibel/styles.css")).status).toBe(200);
    const client = await app.request("/docs/_fibel/client.js");
    expect(client.headers.get("content-type")).toContain("javascript");
    expect((await client.text()).length).toBeGreaterThan(0);
    expect(await (await app.request("/docs/en/api.md")).text()).toContain("/docs/en/api?op=GET+%2Fbooks");
    expect(await (await app.request("/docs/en/api?format=openapi")).json()).toEqual(document);
    const fragment = await app.request("/docs/en/api?op=GET+%2Fbooks&detail=1");
    expect(fragment.headers.get("x-fibel-fragment")).toBe("operation");
    expect(await fragment.text()).toContain("Find books");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
