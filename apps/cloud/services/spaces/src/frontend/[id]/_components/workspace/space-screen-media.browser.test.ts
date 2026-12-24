import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Route } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, phone, type View, wide } from "../../../../../test/v2-screen-browser";
import { spaceOpener } from "./space-screen.browser-open";
import { itemDetail, spaceScreenProps } from "./space-screen.fixture";

// A video attached to a task plays in the shared Lightbox of the v2 detail, as on main (v1's item-detail browser
// suite): its row shows a decoded first frame, the player takes the focus, the whole reel stays in view, the content
// route is read in ranges, and a video the browser cannot play says so without dropping the focus to the page.
const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const open = spaceOpener(screen);

const media: Record<string, { bytes: Uint8Array<ArrayBuffer>; type: string }> = {
  Reel01: {
    bytes: new Uint8Array(
      readFileSync(resolve(import.meta.dir, "../../../../../../../../../packages/ui/test/media/portrait-180x320.webm")),
    ),
    type: "video/webm",
  },
  Broken: { bytes: new TextEncoder().encode("This is no video at all."), type: "video/quicktime" },
};
const attachment = (id: string, filename: string) => ({
  id,
  filename,
  mimeType: media[id]!.type,
  sizeBytes: media[id]!.bytes.length,
  kind: "file" as const,
  createdAt: "2026-10-14T10:00:00.000Z",
});
const reel = attachment("Reel01", "Reel for approval.webm");
const broken = attachment("Broken", "Broken.mov");

/** The detail of "Clear out shelf B" with the attachments, and the content route with ranges, as the server serves it. */
const serving = (attachments: ReturnType<typeof attachment>[]) => {
  const ranges: (string | null)[] = [];
  const api = (url: URL, route: Route) => {
    if (url.pathname === "/api/spaces/Space1/items/Item01/detail") {
      const item = spaceScreenProps("/app/spaces/Space1").state.itemsResult.items.find((entry) => entry.id === "Item01")!;
      return { ...itemDetail(item), attachments };
    }
    const content = url.pathname.match(/^\/api\/spaces\/Space1\/items\/Item01\/attachments\/(\w+)\/content$/);
    const file = content && media[content[1]!];
    if (!file) return undefined;
    const range = /^bytes=(\d+)-(\d*)$/.exec(route.request().headers().range ?? "");
    ranges.push(range?.[0] ?? null);
    const headers = { "content-type": file.type, "accept-ranges": "bytes" };
    if (!range) return new Response(file.bytes, { headers });
    const start = Number(range[1]);
    const end = Math.min(range[2] ? Number(range[2]) : file.bytes.length - 1, file.bytes.length - 1);
    return new Response(file.bytes.subarray(start, end + 1), {
      status: 206,
      headers: { ...headers, "content-range": `bytes ${start}-${end}/${file.bytes.length}` },
    });
  };
  return { api, ranges };
};

for (const view of [wide, phone])
  test(`${view.name}: task resources have distinct open and remove targets and a missing target stays unlinked`, async () => {
    const createdAt = "2026-10-14T10:00:00.000Z";
    const source = spaceScreenProps("/app/spaces/Space1").state.itemsResult.items.find((entry) => entry.id === "Item01")!;
    const file = { type: "filesv2.entry", id: "File01" };
    const note = { type: "notebooks.note", id: "Note01" };
    const url = "https://example.org/handbook";
    const removed: unknown[] = [];
    const detail = () => ({
      ...itemDetail(source),
      links: removed.length ? [] : [{ url, label: "Handbook", preview: null, createdAt }],
      references: [
        {
          ref: file,
          label: "Instructions.pdf",
          createdAt,
          resource: {
            ref: file,
            title: "Instructions.pdf",
            group: "Files",
            location: "Workshop",
            icon: "ti ti-file-type-pdf",
            links: [{ rel: "open", href: "/app/filesv2/ref/File01" }],
          },
        },
        {
          ref: note,
          label: "Maintenance",
          createdAt,
          resource: {
            ref: note,
            title: "Maintenance",
            group: "Notebooks",
            location: "Office",
            icon: "ti ti-notebook",
            links: [{ rel: "open", href: "/app/notebooks/Book01?note=Note01" }],
          },
        },
        { ref: { type: "notebooks.note", id: "Removed" }, label: "Past checklist", createdAt, resource: null },
      ],
      attachments: [{ id: "Photo1", filename: "Workshop.webp", mimeType: "image/webp", sizeBytes: 40560, kind: "image", createdAt }],
    });
    const { context, tab, errors } = await open(view, "/app/spaces/Space1?view=list&groupBy=none", "usual", {
      api: (uri, route) => {
        if (uri.pathname.endsWith("/items/Item01/detail")) return detail();
        if (uri.pathname.endsWith("/Photo1/content"))
          return new Response(
            '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#806128"/></svg>',
            { headers: { "content-type": "image/svg+xml" } },
          );
        if (uri.pathname.endsWith("/Item01/links") && route.request().method() === "DELETE") {
          removed.push(route.request().postDataJSON());
          return { ok: true };
        }
        return undefined;
      },
    });
    try {
      await tab.locator('a[href*="item=Item01"]').first().click();
      const pane = tab.locator('[data-k2-part="Pane"][data-detail]');
      const links = pane.getByRole("list", { name: "Links" });
      await links.waitFor();
      await links.scrollIntoViewIfNeeded();
      expect(
        await pane.getByRole("list", { name: "Attachments" }).getByRole("button", { name: "Workshop.webp", exact: true }).count(),
      ).toBe(1);
      expect(await links.getByRole("link", { name: "Instructions.pdf" }).getAttribute("href")).toBe("/app/filesv2/ref/File01");
      expect(await links.getByRole("link", { name: "Maintenance" }).getAttribute("href")).toBe("/app/notebooks/Book01?note=Note01");
      expect(await links.getByText("Notebooks · Office").count()).toBe(1);
      expect(await links.getByRole("link", { name: "Past checklist" }).count()).toBe(0);
      expect(await links.getByText("Past checklist", { exact: true }).count()).toBe(1);
      expect(await links.getByRole("link", { name: "Handbook" }).getAttribute("href")).toBe(url);
      expect(await links.getByRole("listitem").filter({ visible: true }).count()).toBe(4);
      expect(await links.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await settled(tab);
      if (process.env.SPACES_SCREENSHOTS)
        await tab.screenshot({
          path: resolve(import.meta.dir, "../../../../../../../../..", process.env.SPACES_SCREENSHOTS, `task-resources-${view.name}.png`),
        });
      await links.getByRole("button", { name: "Remove link “Handbook”" }).click();
      await links.getByRole("link", { name: "Handbook" }).waitFor({ state: "detached" });
      expect(removed).toEqual([{ url }]);
      expect(new URL(tab.url()).searchParams.get("item")).toBe("Item01");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

describe("videos of a task on v2", () => {
  for (const view of [wide, phone] as View[])
    test(`${view.name}: a video attachment shows its first frame and plays in the Lightbox, the whole reel in view`, async () => {
      const server = serving([reel]);
      const { context, tab, errors } = await open(view, "/app/spaces/Space1?view=list&groupBy=none", "usual", { api: server.api });
      try {
        await tab.locator('a[href*="item=Item01"]').first().click();
        const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
        const entry = detail.getByRole("button", { name: "Reel for approval.webm", exact: true });
        await entry.scrollIntoViewIfNeeded();
        // The row shares the same first frame and type as the Lightbox.
        await tab.waitForFunction(
          () => (document.querySelector('[data-k2-part="Pane"][data-detail] video') as HTMLVideoElement | null)?.readyState! >= 2,
        );
        const card = detail.getByRole("listitem").filter({ has: tab.getByRole("button", { name: "Reel for approval.webm", exact: true }) });
        await card.locator('.it-art[data-kind="video"] > video').waitFor();
        expect(await card.locator(".it-rmeta").textContent()).toMatch(/^Video · \d+(?:\.\d+)? (?:B|KB|MB)$/);
        await settled(tab);
        // the picture of a row is 40 by 36 px, as its sign is (approved design of the detail)
        const picture = (await card.locator(".it-art").boundingBox())!;
        expect([picture.width, picture.height]).toEqual([40, 36]);
        // a video in the server's markup would start a load the island cuts off: only the browser names it
        expect(await card.locator("video").getAttribute("src")).toBe("/api/spaces/Space1/items/Item01/attachments/Reel01/content#t=0.1");

        await entry.click();
        await tab.waitForSelector("dialog.k2-lightbox[open] video.k2-lightbox-video");
        await tab.waitForFunction(() => (document.querySelector(".k2-lightbox video") as HTMLVideoElement).readyState >= 1);
        expect(await tab.locator("dialog.k2-lightbox[open] .k2-lightbox-name").getAttribute("title")).toMatch(/· \d+(\.\d+)? (B|KB|MB)/);
        // The player has the focus, so Space and the arrows work in the video at once.
        await tab.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Reel for approval.webm");
        const stage = (await tab.locator(".k2-lightbox-stage").boundingBox())!;
        const frame = (await tab.locator(".k2-lightbox video.k2-lightbox-video").boundingBox())!;
        expect(frame.y).toBeGreaterThanOrEqual(stage.y);
        expect(frame.y + frame.height).toBeLessThanOrEqual(stage.y + stage.height + 1);
        if (view === phone) {
          const dialog = (await tab.locator("dialog.k2-lightbox").boundingBox())!;
          expect([dialog.x, dialog.y, dialog.width, dialog.height]).toEqual([0, 0, phone.width, phone.height]);
        }
        expect(await tab.locator(".k2-lightbox-actions a[download]").getAttribute("href")).toBe(
          "/api/spaces/Space1/items/Item01/attachments/Reel01/content?download=true",
        );
        expect(server.ranges.some((range) => range !== null)).toBe(true);
        // The reel plays: play() resolves once it does. Muted, it needs no gesture.
        await tab.$eval(".k2-lightbox video", (element) => {
          const video = element as HTMLVideoElement;
          video.muted = true;
          return video.play();
        });
        await tab.keyboard.press("Escape");
        await tab.waitForSelector("dialog.k2-lightbox", { state: "detached" });
        await settled(tab);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("a video the browser cannot play says so and keeps the focus in the Lightbox", async () => {
    const server = serving([broken]);
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&groupBy=none", "usual", { api: server.api });
    try {
      await tab.locator('a[href*="item=Item01"]').first().click();
      await tab.locator('[data-k2-part="Pane"][data-detail]').getByRole("button", { name: "Broken.mov", exact: true }).click();
      await tab.waitForSelector(".k2-lightbox .k2-lightbox-notice[role=alert]");
      expect(await tab.locator(".k2-lightbox .k2-lightbox-notice").innerText()).toContain("This file cannot be opened");
      // The focus started on the video, which the fallback replaced; it stays in the Lightbox.
      expect(await tab.evaluate(() => document.querySelector("dialog.k2-lightbox")!.contains(document.activeElement))).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
