import { afterAll, beforeAll, expect, test } from "bun:test";
import { compileCapabilityManifest as compileCapabilities } from "@k2b/cloud/capabilities/testing";
import { defineCapabilities } from "@k2b/cloud/contracts/capabilities";
import { ok } from "@k2b/stdlib";
import type { Browser, Page } from "playwright";
import { z } from "zod";
import { launchBrowser, pageErrors } from "../../../../../../packages/ui/test/browser";
import type { ChatWorkspaceSnapshot, SaveChatWorkspaceInput } from "../chat-workspace";

const apps = ["sketches", "proposals"].map((appId) => ({
  appId,
  appName: appId,
  appIcon: "ti ti-note",
  appDescription: "Independent fixture provider",
  manifest: compileCapabilities(
    appId,
    defineCapabilities({
      protocolVersion: 2,
      types: { item: { title: "Item", description: "Provider item", reader: "item.read" } },
      queries: {
        "item.read": {
          title: "Read",
          description: "Read an item",
          input: z.object({ id: z.string().describe("Item ID") }).strict(),
          data: z.unknown(),
          openWorld: false,
          run: async () => ok({ data: {} }),
        },
      },
      actions: {},
    }),
  ),
}));
let browser: Browser;
let server: ReturnType<typeof Bun.serve>;
let available = true;
let stored: ChatWorkspaceSnapshot;
const requests: string[] = [];
const reset = () => {
  available = true;
  stored = { revision: 0, state: { tabs: [], layout: null, front: null } };
};
beforeAll(async () => {
  const build = Bun.spawn(
    ["bun", new URL("../frontend/workspace-browser-build.ts", import.meta.url).pathname, "../chat-code/resources.browser-harness.tsx"],
    { stdout: "pipe", stderr: "pipe" },
  );
  const code = await new Response(build.stdout).text();
  if (await build.exited) throw new Error(await new Response(build.stderr).text());
  const tailwind = (
    await import(Bun.resolveSync("bun-plugin-tailwind", new URL("../../../../../../packages/cloud/", import.meta.url).pathname))
  ).default;
  const stylesheets = ["../styles/app.css", "../../../../../../packages/cloud/src/styles/global.css"];
  const styles = await Promise.all(
    stylesheets.map(async (entry) => {
      const build = await Bun.build({ entrypoints: [new URL(entry, import.meta.url).pathname], plugins: [tailwind] });
      if (!build.success) throw new AggregateError(build.logs, `Styles failed: ${entry}`);
      return build.outputs[0]!.text();
    }),
  );
  const uiDist = new URL("../../../../../../packages/ui/dist/", import.meta.url);
  const fonts = await Promise.all(
    ["onest.css", "tabler.css"].map(async (name) => (await Bun.file(new URL(name, uiDist)).text()).replaceAll("url(./", "url(/ui/")),
  );
  const css = [...fonts, "@layer properties, theme, base, components, utilities;", ...styles].join("\n");
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      requests.push(`${request.method} ${url.pathname}`);
      if (url.pathname === "/bundle.js") return new Response(code, { headers: { "content-type": "text/javascript" } });
      if (url.pathname === "/app.css") return new Response(css, { headers: { "content-type": "text/css" } });
      if (url.pathname.startsWith("/ui/")) return new Response(Bun.file(new URL(url.pathname.slice(4), uiDist)));
      if (url.pathname === "/workspace") {
        if (request.method === "PUT") {
          const input = (await request.json()) as SaveChatWorkspaceInput;
          stored = { state: input.state, revision: input.revision + 1 };
          return Response.json({ conflict: false, revision: stored.revision });
        }
        return Response.json(stored);
      }
      if (url.pathname === "/api/capabilities/v1/catalog") return Response.json({ protocolVersion: 2, apps, page: { hasMore: false } });
      if (url.pathname.startsWith("/api/capabilities/v1/queries/")) {
        if (!available) return Response.json({ code: "FORBIDDEN", message: "Unavailable" }, { status: 403 });
        const app = url.pathname.includes("/sketches/") ? "sketches" : "proposals";
        const { input } = (await request.json()) as { input: { id: string } };
        const href = `/app/${app}/items/${input.id}`;
        return Response.json({
          data: { privateProviderData: "must not escape" },
          refs: [{ type: `${app}.item`, id: input.id, title: `${app} current title`, preview: "Provider summary", revision: "3" }],
          links: [{ rel: "open", href }, ...(app === "sketches" ? [{ rel: "frame", href: `${href}/panel` }] : [])],
        });
      }
      return new Response(
        `<!doctype html><html lang="en" class="light"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/app.css"><body class="k2b-ui"><div id="root" style="position:fixed;inset:0;display:flex;flex-direction:column"></div><script type="module" src="/bundle.js"></script>`,
        { headers: { "content-type": "text/html" } },
      );
    },
  });
  browser = await launchBrowser({ serveShellCatalog: true });
}, 120_000);
afterAll(async () => {
  await browser?.close();
  server?.stop(true);
});

// Ten WebKit runs (30 cases with this budget): p50 3.901 s, p95 4.356 s, max 4.563 s.
// Max + one 5 s action budget rounds up to 10 s; individual locators retain 5 s.
const roundtripTimeout = 10_000;

// The tab shows the provider's frame once its page says that it is ready. That load has the test's own limit, not the
// 5 s of a control (#6799).
const frameReady = (page: Page) => page.locator(".assistant-resource-tab[data-state='ready']").waitFor({ timeout: 0 });

test("the first resource card reserves its final height while the provider read is pending", async () => {
  reset();
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/capabilities/v1/queries/sketches/item.read", async (route) => {
    await gate;
    await route.continue();
  });
  try {
    await page.goto(`${server.url.href}?resource=sketches.item&resourceId=one`);
    const pending = page.getByRole("region", { name: "Results" }).getByRole("status");
    await pending.waitFor();
    expect(await pending.textContent()).toBe("Resource");
    const before = await pending.boundingBox();
    release();
    const ready = page.getByRole("button", { name: "sketches current title" });
    await ready.waitFor();
    expect((await ready.boundingBox())?.height).toBe(before?.height);
  } finally {
    release();
    await page.close();
  }
});

test(
  "an off-origin reader route shows a recoverable error without creating a frame",
  async () => {
    reset();
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    try {
      await page.goto(server.url.href);
      await page.getByRole("button", { name: "sketches current title" }).waitFor();
      await page.route("**/api/capabilities/v1/queries/sketches/item.read", (route) =>
        route.fulfill({
          json: {
            data: {},
            refs: [{ type: "sketches.item", id: "one", title: "Reader title" }],
            links: [
              { rel: "open", href: "/app/sketches/items/one" },
              { rel: "frame", href: "https://outside.example/panel" },
            ],
          },
        }),
      );
      await page.getByRole("button", { name: "sketches current title" }).click();
      await page.locator(".assistant-resource-tab[data-state='failed']").waitFor();
      expect(await page.locator(".assistant-resource-tab iframe").count()).toBe(0);
      expect(await page.locator(".assistant-resource-tab").getByRole("button", { name: "Try again" }).count()).toBe(1);
      await page.unroute("**/api/capabilities/v1/queries/sketches/item.read");
      await page.locator(".assistant-resource-tab").getByRole("button", { name: "Try again" }).click();
      await frameReady(page);
      await page.frameLocator(".assistant-resource-tab iframe").getByRole("textbox").waitFor();
    } finally {
      await page.close();
    }
  },
  roundtripTimeout,
);

test(
  "a provider result opens its own frame, survives reload and keeps unsaved provider work",
  async () => {
    reset();
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    try {
      await page.goto(server.url.href);
      await page.getByRole("button", { name: "sketches current title" }).click();
      await frameReady(page);
      const frame = page.frameLocator(".assistant-resource-tab iframe");
      await frame.getByRole("textbox", { name: "Provider text" }).fill("unfinished");
      expect(await page.locator("[data-cloud-panel-frame]").count()).toBe(0);
      expect(await page.locator(".cloud-panel__frame").count()).toBe(0);
      await frame.getByRole("textbox").press("Escape");
      await page.locator("[data-cloud-panel-leave='blocked']").waitFor();
      expect(await frame.getByRole("textbox").inputValue()).toBe("unfinished");
      if (process.env.ASSISTANT_SCREENSHOT_DIR)
        await page.screenshot({ path: `${process.env.ASSISTANT_SCREENSHOT_DIR}/resource-draft-light-1280.png` });
      await frame.getByRole("button", { name: "Save provider" }).click();
      await page.evaluate(() => window.saveResourceWorkspace());
      expect(stored.state.tabs.length).toBe(1);
      expect(stored.state.tabs[0]!.key).toBe(JSON.stringify(["resource", "chat", "sketches.item", "one"]));
      expect(JSON.stringify(stored)).not.toContain("/panel");
      await page.reload();
      await frameReady(page);
      await page.frameLocator(".assistant-resource-tab iframe").getByRole("textbox", { name: "Provider text" }).waitFor();
      expect(await page.locator(".assistant-resource-tab iframe").count()).toBe(1);
      expect(errors).toEqual([]);
    } catch (error) {
      throw new Error(JSON.stringify({ body: await page.locator("body").textContent(), errors, requests }), { cause: error });
    } finally {
      await page.close();
    }
  },
  roundtripTimeout,
);

test("a second app without a frame gets a summary and a top-level provider link", async () => {
  reset();
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = pageErrors(page);
  try {
    await page.goto(server.url.href);
    await page.getByRole("button", { name: "proposals current title" }).click();
    const link = page.getByRole("link", { name: "Open", exact: true });
    await link.waitFor();
    expect(await link.getAttribute("href")).toBe("/app/proposals/items/two");
    expect(await link.getAttribute("target")).toBe("_top");
    expect(await page.locator(".assistant-resource-tab__summary").textContent()).toContain("Provider summary");
    expect(await page.locator(".assistant-resource-tab iframe").count()).toBe(0);
    expect(await page.locator("body").textContent()).not.toContain("must not escape");
    expect(errors).toEqual([]);
  } catch (error) {
    throw new Error(JSON.stringify({ body: await page.locator("body").textContent(), errors, requests }), { cause: error });
  } finally {
    await page.close();
  }
});

test(
  "reload reauthorizes a stored tab, hides a revoked resource and permits a fresh retry",
  async () => {
    reset();
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const errors = pageErrors(page);
    try {
      await page.goto(server.url.href);
      await page.getByRole("button", { name: "sketches current title" }).click();
      await frameReady(page);
      await page.frameLocator(".assistant-resource-tab iframe").getByRole("textbox").waitFor();
      available = false;
      await page.reload();
      await page.locator(".assistant-resource-tab[data-state='failed']").waitFor();
      expect(await page.locator(".assistant-resource-tab iframe").count()).toBe(0);
      expect(await page.getByRole("region", { name: "Results" }).getByRole("button", { name: "sketches current title" }).count()).toBe(0);
      available = true;
      await page.locator(".assistant-resource-tab").getByRole("button", { name: "Try again" }).click();
      await frameReady(page);
      await page.frameLocator(".assistant-resource-tab iframe").getByRole("textbox").waitFor();
      expect(errors).toEqual([]);
    } catch (error) {
      throw new Error(JSON.stringify({ body: await page.locator("body").textContent(), errors, requests }), { cause: error });
    } finally {
      await page.close();
    }
  },
  roundtripTimeout,
);
