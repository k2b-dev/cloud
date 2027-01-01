import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, phone, wide } from "../../../../../test/v2-screen-browser";
import { spaceOpener } from "./space-screen.browser-open";

const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const open = spaceOpener(screen);

for (const size of [wide, phone]) {
  test(`${size.name}: changing views and going back keeps the document and the Space`, async () => {
    const { tab, context, errors } = await open(size, "/app/spaces/Space1?view=list&priority=high&cd=2026-10-15");
    try {
      const documents: string[] = [];
      tab.on("request", (request) => {
        if (request.isNavigationRequest() && request.frame() === tab.mainFrame()) documents.push(request.url());
      });
      const views = tab.locator('[data-k2-part="Tabs"][aria-label="Views"]');
      const current = (label: string) =>
        views.locator('[aria-current="page"]').filter({ hasText: label }).first().waitFor({ timeout: 4000 });
      const checkNextSpace = async (label: string) => {
        await current(label);
        const href = await tab
          .locator('[data-k2-part="Nav"] a[href^="/app/spaces/Space2"]')
          .first()
          .getAttribute("href", { timeout: 3000 });
        expect(href).toBe("/app/spaces/Space2?view=" + label.toLowerCase());
      };
      await checkNextSpace("List");
      for (const label of ["Table", "Kanban", "Calendar"]) {
        await views.locator("a").filter({ hasText: label }).first().click({ timeout: 4000 });
        await checkNextSpace(label);
        expect(documents).toEqual([]);
        expect(new URL(tab.url()).searchParams.get("priority")).toBe("high");
      }
      for (const label of ["Kanban", "Table", "List"]) {
        await tab.goBack();
        await checkNextSpace(label);
      }
      expect(documents).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 30000);
}

test("a long table scrolls under the pointer with the task pane open", async () => {
  const { tab, context, errors } = await open(wide, "/app/spaces/Space1?view=table", "huge");
  try {
    const pane = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first();
    const row = pane.getByText("Pick order 5 for route 5", { exact: true }).first();
    await row.click({ timeout: 4000 });
    const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
    await detail.waitFor({ timeout: 4000 });
    await row.hover();
    const list = pane.locator(":scope > .k2-scroll");
    expect(await list.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await tab.mouse.wheel(250, 0);
    await tab.waitForFunction(() => (document.querySelector(".k2-pane:not([data-detail]) > .k2-scroll")?.scrollLeft ?? 0) > 40, undefined, {
      timeout: 3000,
    });
    await tab.mouse.wheel(0, 360);
    await tab.waitForFunction(() => (document.querySelector(".k2-pane:not([data-detail]) > .k2-scroll")?.scrollTop ?? 0) > 60, undefined, {
      timeout: 3000,
    });
    expect(await detail.locator(":scope > .k2-scroll").evaluate((el) => el.scrollTop)).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30000);

test("the table orders from its columns without leaving the Space or losing its filter", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { tab, context, errors, seen } = await open(wide, "/app/spaces/Space1?view=table&priority=high", "usual", {
    api: async (url) => {
      if (url.searchParams.get("href")?.includes("sort=title.asc")) {
        started.resolve();
        await release.promise;
      }
    },
  });
  try {
    const documents: string[] = [];
    tab.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === tab.mainFrame()) documents.push(request.url());
    });
    const pane = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first();
    expect(await pane.locator('[data-k2-part="ListOrder"]').count()).toBe(0);
    const title = pane.getByRole("columnheader").filter({ hasText: "Title" }).first();
    const link = title.getByRole("link");
    const initial = await tab.evaluate(() => history.length);
    for (const direction of ["asc", "desc"]) {
      const href = new URL((await link.getAttribute("href"))!, tab.url());
      expect(href.searchParams.get("sort")).toBe("title." + direction);
      expect(href.searchParams.get("priority")).toBe("high");
      expect(href.searchParams.get("view")).toBe("table");
      const before = await pane.locator("tbody tr").allTextContents();
      await link.press("Enter");
      if (direction === "asc") {
        await started.promise;
        await title.locator('a[aria-busy="true"][data-sorting]').waitFor();
        expect(await title.getAttribute("aria-sort")).toBeNull();
        expect(before.length).toBeGreaterThan(0);
        expect(await pane.locator("tbody tr").allTextContents()).toEqual(before);
        expect(await link.evaluate((node) => document.activeElement === node)).toBe(true);
        expect(new URL(tab.url()).searchParams.get("sort")).toBeNull();
        release.resolve();
      }
      await tab.waitForURL((url) => url.searchParams.get("sort") === "title." + direction, { timeout: 5000 });
      expect(await title.getAttribute("aria-sort")).toBe(direction === "asc" ? "ascending" : "descending");
      expect(await link.getAttribute("aria-busy")).toBeNull();
      expect(await link.evaluate((node) => document.activeElement === node)).toBe(true);
      expect(new URL(tab.url()).searchParams.get("priority")).toBe("high");
    }
    expect(seen.views).toHaveLength(2);
    expect(await tab.evaluate(() => history.length)).toBe(initial);
    expect(documents).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    await context.close();
  }
}, 30000);

test("the phone still offers table order in the view sheet", async () => {
  const { tab, context, errors } = await open(phone, "/app/spaces/Space1?view=table");
  try {
    await tab.locator('[data-k2-part="FilterBar"]').getByRole("button", { name: "Filter", exact: true }).tap();
    const sheet = tab.getByRole("dialog", { name: "View", exact: true });
    await sheet.getByRole("button", { name: /Sort/ }).first().waitFor({ timeout: 3500 });
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30000);

test("a failed view change keeps the working pane and Retry commits exactly one history entry", async () => {
  let unavailable = true;
  const { tab, context, errors } = await open(wide, "/app/spaces/Space1", "usual", {
    api: async (url) => {
      if (url.pathname === "/api/spaces/workspace/view" && unavailable) {
        unavailable = false;
        return Response.json({ message: "Unavailable" }, { status: 503 });
      }
    },
  });
  try {
    const views = tab.locator('[data-k2-part="Tabs"][aria-label="Views"]');
    await views.locator("a").filter({ hasText: "Table" }).first().click();
    const retry = tab.getByRole("button", { name: /retry|try again/i }).first();
    await retry.waitFor({ timeout: 3000 });
    expect(new URL(tab.url()).search).toBe("");
    expect(await views.locator('[aria-current="page"]').first().innerText()).toContain("List");
    await retry.click();
    await tab.waitForURL(/view=table/);
    await tab.goBack();
    await views.locator('[aria-current="page"]').filter({ hasText: "List" }).first().waitFor();
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30000);

test("the last tab wins even when the previous pane is slow", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { tab, context, errors } = await open(wide, "/app/spaces/Space1?view=list", "usual", {
    api: async (url) => {
      if (url.searchParams.get("href")?.includes("view=table")) {
        started.resolve();
        await release.promise;
      }
    },
  });
  try {
    const views = tab.locator('[data-k2-part="Tabs"][aria-label="Views"]');
    await views.locator("a").filter({ hasText: "Table" }).first().click();
    await started.promise;
    expect(new URL(tab.url()).search).toBe("?view=list");
    await views.locator("a").filter({ hasText: "Kanban" }).first().click();
    await tab.waitForURL(/view=kanban/);
    release.resolve();
    await tab.goBack();
    await views.locator('[aria-current="page"]').filter({ hasText: "List" }).first().waitFor();
    expect(new URL(tab.url()).search).toBe("?view=list");
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    await context.close();
  }
}, 30000);

test("only identical ungrouped rows pass directly from list to table and back", async () => {
  const { tab, context, errors, seen } = await open(wide, "/app/spaces/Space1?view=list&groupBy=none&priority=high");
  try {
    const views = tab.locator('[data-k2-part="Tabs"][aria-label="Views"]');
    for (const id of ["table", "list"]) {
      await views
        .locator('a[href*="view=' + id + '"]')
        .first()
        .click();
      await views
        .locator('a[aria-current="page"][href*="view=' + id + '"]')
        .first()
        .waitFor({ timeout: 4000 });
      expect(new URL(tab.url()).searchParams.get("priority")).toBe("high");
      expect(seen.views).toEqual([]);
    }
    await tab.goBack();
    await views.locator('a[aria-current="page"][href*="view=table"]').first().waitFor({ timeout: 4000 });
    expect(seen.views).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30000);

test("Back reopens the item in its original view and Forward closes it without reloading", async () => {
  const { tab, context, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item01");
  try {
    const detail = tab.locator('[data-k2-part="Pane"][data-detail] .it-dhead .it-h1').first();
    await detail.waitFor();
    const title = await detail.innerText();
    const requests: string[] = [];
    tab.on("request", (r) => {
      if (r.isNavigationRequest() && r.frame() === tab.mainFrame()) requests.push(r.url());
    });
    await tab.locator('[data-k2-part="Tabs"][aria-label="Views"] a[href*="view=table"]').first().click();
    await tab.waitForURL(/view=table/);
    await detail.waitFor({ state: "detached" });
    await tab.goBack();
    await detail.waitFor();
    expect(await detail.innerText()).toBe(title);
    expect(new URL(tab.url()).searchParams.get("item")).toBe("Item01");
    await tab.goForward();
    await detail.waitFor({ state: "detached" });
    expect(new URL(tab.url()).searchParams.has("item")).toBe(false);
    expect(requests).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 30000);

test("a slow item cannot reopen over the tab chosen after it", async () => {
  const started = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>();
  const { tab, context, errors } = await open(wide, "/app/spaces/Space1?view=list", "usual", {
    api: async (url) => {
      if (url.pathname.endsWith("/items/Item01/detail")) {
        started.resolve();
        await release.promise;
      }
    },
  });
  try {
    await tab.locator('a[href*="item=Item01"]').first().click();
    await started.promise;
    await tab.locator('[data-k2-part="Tabs"][aria-label="Views"] a[href*="view=table"]').first().click();
    await tab.waitForURL(/view=table/);
    release.resolve();
    await tab.waitForLoadState("networkidle");
    expect(new URL(tab.url()).searchParams.has("item")).toBe(false);
    expect(await tab.locator('[data-k2-part="Pane"][data-detail] .it-dhead').count()).toBe(0);
    expect(errors).toEqual([]);
  } finally {
    release.resolve();
    await context.close();
  }
}, 30000);
