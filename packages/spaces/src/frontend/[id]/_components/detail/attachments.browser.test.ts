import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs } from "../../../../../../ui/test/browser";
import { createScreenBrowser, wide } from "../../../../../test/v2-screen-browser";

const screen = createScreenBrowser(resolve(import.meta.dir, "attachments.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

test("a partly failed upload keeps accepted media and retries only the failed file", async () => {
  const sent: string[] = [];
  let firstSent!: () => void;
  const started = new Promise<void>((resolve) => {
    firstSent = resolve;
  });
  let finishFirst!: () => void;
  const firstAnswer = new Promise<void>((resolve) => {
    finishFirst = resolve;
  });
  const { context, tab, errors } = await screen.open(wide, "/attachments", {
    pages: ["/attachments"],
    api: (url, route) => {
      if (!url.pathname.endsWith("/attachments") || route.request().method() !== "POST") return undefined;
      const filename = route
        .request()
        .postData()
        ?.match(/filename="([^"]+)"/)?.[1];
      if (!filename) throw new Error("Missing uploaded filename");
      sent.push(filename);
      if (filename === "second.mp4" && sent.length === 2) return Response.json({ message: "Upload refused" }, { status: 500 });
      const response = Response.json({
        id: filename === "first.mp4" ? "Media1" : "Media2",
        filename,
        mimeType: "video/mp4",
        sizeBytes: 4,
        kind: "file",
        createdAt: "2026-10-15T07:00:00.000Z",
      });
      if (filename === "first.mp4") {
        firstSent();
        return firstAnswer.then(() => response);
      }
      return response;
    },
  });
  try {
    const add = tab.getByRole("button", { name: /^(Add image or video|Adding\.\.\.)$/ });
    await add.focus();
    await tab.evaluate(() => {
      const dataTransfer = new DataTransfer();
      for (const name of ["first.mp4", "second.mp4"]) dataTransfer.items.add(new File(["test"], name, { type: "video/mp4" }));
      const target = document.querySelector("[data-k2-canvas]")!;
      for (const type of ["dragenter", "dragover", "drop"])
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer }));
    });
    await started;
    await tab.getByRole("button", { name: "Adding...", exact: true }).waitFor();
    expect(await add.evaluate((element) => document.activeElement === element)).toBe(true);
    finishFirst();
    await tab.getByText("Could not add second.mp4: Upload refused", { exact: true }).waitFor();
    expect(await tab.getByText("first.mp4", { exact: true }).count()).toBe(1);
    expect(sent).toEqual(["first.mp4", "second.mp4"]);
    await tab.getByRole("button", { name: "Try again", exact: true }).click();
    await tab.getByText("second.mp4", { exact: true }).waitFor();
    expect(sent).toEqual(["first.mp4", "second.mp4", "second.mp4"]);
    expect(await tab.getByText("first.mp4", { exact: true }).count()).toBe(1);
    expect(errors).toEqual([]);
  } finally {
    finishFirst();
    await context.close();
  }
}, 60_000);

test("an attachment is deleted from the Lightbox's deeds: the row leaves and the Lightbox closes with the last one", async () => {
  const deleted: string[] = [];
  const { context, tab, errors } = await screen.open(wide, "/attachments", {
    pages: ["/attachments"],
    api: (url, route) => {
      const method = route.request().method();
      if (method === "DELETE" && url.pathname.endsWith("/attachments/Clip01")) {
        deleted.push(url.pathname);
        return new Response(null, { status: 204 });
      }
      if (method !== "POST" || !url.pathname.endsWith("/attachments")) return undefined;
      return Response.json({
        id: "Clip01",
        filename: "clip.mp4",
        mimeType: "video/mp4",
        sizeBytes: 4,
        kind: "file",
        createdAt: "2026-10-15T07:00:00.000Z",
      });
    },
  });
  try {
    await tab.evaluate(() => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(["test"], "clip.mp4", { type: "video/mp4" }));
      const target = document.querySelector("[data-k2-canvas]")!;
      for (const type of ["dragenter", "dragover", "drop"])
        target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, dataTransfer }));
    });
    const row = tab.locator("[data-k2-part=List][aria-label=Attachments]").getByRole("button", { name: "clip.mp4", exact: true });
    await row.click();
    await tab.waitForSelector("dialog.k2-lightbox[open]");
    await tab.locator(".k2-lightbox-actions").getByRole("button", { name: "More actions" }).click();
    await tab.getByRole("menuitem", { name: "Delete attachment", exact: true }).click();
    await tab.getByRole("button", { name: "Delete", exact: true }).click();
    await tab.waitForSelector("dialog.k2-lightbox", { state: "detached" });
    expect(deleted).toEqual(["/api/spaces/Space1/items/Item01/attachments/Clip01"]);
    expect(await tab.locator("[data-k2-part=List][aria-label=Attachments]").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
