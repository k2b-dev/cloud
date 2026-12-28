import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { createScreenBrowser, layoutProblems, narrow, phone, wide } from "../../../../../test/v2-screen-browser";
import { spaceOpener } from "./space-screen.browser-open";
import { fixtureWormholes, spaceScreenProps } from "./space-screen.fixture";

// A Space on v2: its list, table and board, the filters in the address, the open item beside the list, ticking a task
// off and starting a new one. The test stands in for the server: the page renders invented data, the API answers from it.
const screen = createScreenBrowser(resolve(import.meta.dir, "space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const open = spaceOpener(screen);
/** Keeps a picture under SPACES_SCREENSHOTS (a path from the repository root) when it is set. */
const shoot = async (tab: Page, name: string) => {
  if (process.env.SPACES_SCREENSHOTS)
    await tab.screenshot({ path: resolve(import.meta.dir, "../../../../../../../../..", process.env.SPACES_SCREENSHOTS, name) });
};

describe("a Space on v2", () => {
  for (const view of ["list", "table"]) {
    test(`${view}: empty search centres one inline reset in the available pane`, async () => {
      const { tab, context, errors } = await open(wide, `/app/spaces/Space1?view=${view}&q=missing`, "empty");
      try {
        const action = tab.getByRole("button", { name: "Clear filters" });
        await action.waitFor();
        const result = await action.evaluate((button) => {
          const state = button.closest('[data-k2-part="Empty"]')!;
          const scroll = state.closest(".k2-scroll")!.getBoundingClientRect();
          const icon = state.querySelector(".k2-ill")!.getBoundingClientRect();
          const text = state.querySelector(".k2-state-text")!.getBoundingClientRect();
          return {
            x: (icon.left + icon.right - scroll.left - scroll.right) / 2,
            y: (icon.top + text.bottom - scroll.top - scroll.bottom) / 2,
            line: getComputedStyle(button).textDecorationLine,
            motif: state.querySelector<SVGElement>(".k2-ill")!.dataset.name,
            words: state.textContent,
          };
        });
        // the search hides everything: the motif and the sentence say so, with the one way back
        expect([result.motif, result.words]).toEqual(["search", "No matching items. Clear filters"]);
        expect(Math.abs(result.x)).toBeLessThan(2);
        expect(Math.abs(result.y)).toBeLessThan(2);
        expect(result.line).toBe("underline");
        await action.press("Enter");
        await tab.waitForURL((url) => !url.searchParams.has("q"));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 30_000);
    // Another order, other groups or every status hide nothing: the Space is empty, not the search's result.
    for (const [query, words] of [
      ["", "No open items."],
      ["&sort=priority.desc&groupBy=none", "No open items."],
      ["&status=all", "No items yet."],
    ] as const)
      test(`${view}${query}: a Space without items says that nothing is there, without a filter to clear`, async () => {
        const { tab, context, errors } = await open(wide, `/app/spaces/Space1?view=${view}${query}`, "empty");
        try {
          const state = tab.locator('[data-k2-part="Pane"] [data-k2-part="Empty"]');
          await state.waitFor();
          expect(await state.locator('[data-k2-part="Illustration"]').getAttribute("data-name")).toBe("welcome");
          expect(await state.textContent()).toBe(words);
          expect(await state.locator("button, a").count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 30_000);
  }
  for (const view of [wide, narrow, phone])
    for (const [address, state] of [
      ["/app/spaces/Space1?view=list", "usual"],
      ["/app/spaces/Space1?view=list", "worst"],
      ["/app/spaces/Space1?view=table", "usual"],
      ["/app/spaces/Space1?view=kanban", "usual"],
      ["/app/spaces/Space1?view=list&item=Item05", "usual"],
      // The board and the table beside an open item keep the same rules as the list.
      ["/app/spaces/Space1?view=kanban&item=Item05", "usual"],
      ["/app/spaces/Space1?view=table&item=Item05", "usual"],
      ["/app/spaces/Space1?view=list", "empty"],
      ["/app/spaces/Space1?view=list", "one"],
      // The worst case in every view: long and foreign names, 40 members, counts past a thousand.
      ["/app/spaces/Space1?view=table", "worst"],
      ["/app/spaces/Space1?view=kanban", "worst"],
      ["/app/spaces/Space1?view=list&item=Item01", "worst"],
    ] as const)
      test(`${view.name} ${address.split("?")[1]} ${state}: keeps the v2 rules and shows no loading on the first picture`, async () => {
        const loads: string[] = [];
        const { context, tab, errors } = await open(view, address, state, {
          api: (url) => void (url.pathname.endsWith("/detail") && loads.push(url.pathname)),
        });
        try {
          if (view === phone && address.includes("item=")) {
            expect(await tab.locator('[data-k2-part="Pane"][data-detail]').count()).toBe(1);
            expect(loads).toEqual([]);
          }
          expect(await layoutProblems(tab)).toEqual([]);
          expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  test("1,000 items stay one page of 50 rows", async () => {
    const started = performance.now();
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&groupBy=none", "huge");
    try {
      const ready = Math.round(performance.now() - started);
      const elements = await tab.evaluate(() => document.querySelectorAll("*").length);
      // The time depends on the runner, so it is only logged; the size of the page does not (#6660).
      console.info(`[scale] 1,000 items: ready ${ready} ms, ${elements} elements`);
      expect(elements).toBeLessThan(2500);
      // the list's rows (ported from the mockup, space-list.port.css)
      expect(await tab.locator(".sl-it").count()).toBe(50);
      expect(await tab.getByText("Page 1 of 20").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone])
    test(`${view.width}: the ring reaches the row edge without invisible actions intercepting a tap`, async () => {
      const { tab, context } = await open(view, "/app/spaces/Space1?view=list", "usual");
      try {
        const tick = tab.locator(".sl-tick").first();
        await tick.scrollIntoViewIfNeeded();
        const result = await tick.evaluate((ring) => {
          const row = ring.closest(".sl-it")!;
          const actions = getComputedStyle(row.querySelector(".sl-acts")!);
          const box = ring.getBoundingClientRect();
          return {
            intercepts: actions.opacity === "0" && actions.pointerEvents !== "none" && actions.display !== "none",
            hits: document.elementFromPoint(box.x + box.width / 2, row.getBoundingClientRect().top + 4)?.closest(".sl-tick") === ring,
          };
        });
        expect(result).toEqual({ intercepts: false, hits: true });
      } finally {
        await context.close();
      }
    });

  // Approved mockup v7 (spaces.css `.it`): on a wide screen a list row is ONE line of 44 px, the title with its note,
  // then the people and the urgency; on the phone it takes two lines of at least 56 px, the note under the title (#1516).
  for (const [view, address] of [
    [wide, "/app/spaces/Space1?view=list"],
    [wide, "/app/spaces/Space1?view=list&item=Item01"],
    [phone, "/app/spaces/Space1?view=list"],
  ] as const)
    test(`${view.name} ${address.split("?")[1]} worst: each list row is ${view === phone ? "two lines of at least 56 px" : "one line of 44 px"}`, async () => {
      const { context, tab, errors } = await open(view, address, "worst");
      try {
        await settled(tab);
        const rows = await tab.locator(".sl-it").evaluateAll((items) =>
          items.map((item) => {
            const box = (selector: string) => item.querySelector(selector)?.getBoundingClientRect();
            const title = box(".sl-t");
            const note = box(".sl-meta");
            return {
              height: item.getBoundingClientRect().height,
              titleHeight: title?.height ?? 0,
              // the note's top against the title's bottom: beside it on one line, under it on two
              noteBelowTitle: !!title && !!note && note.width > 0 && note.top >= title.bottom - 1,
            };
          }),
        );
        expect(rows.length).toBeGreaterThan(3);
        for (const row of rows)
          if (view === phone) expect(row.height).toBeGreaterThanOrEqual(56);
          // the title keeps to one line of the list's type, its note beside it
          else expect({ ...row, titleHeight: row.titleHeight < 24 }).toEqual({ height: 44, titleHeight: true, noteBelowTitle: false });
        if (view === phone) expect(rows.some((row) => row.noteBelowTitle)).toBe(true);
        await shoot(tab, `space-list-rows-${view.width}${address.includes("item=") ? "-detail" : ""}.png`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  test("40 members show as four faces and +36, and a Space's count past a thousand reads with its separator", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list", "worst");
    try {
      // The head's stack of the Space's people (rows have stacks of their own).
      const stack = tab.locator('[data-slot="head"] [data-k2-part="Avatar.Stack"]').first();
      expect(await stack.locator('[data-k2-part="Avatar"]').count()).toBe(4);
      expect(await stack.locator(".k2-avs-rest").filter({ visible: true }).textContent()).toBe("+36");
      expect(await tab.getByRole("link", { name: /Kundenservice Nord/ }).textContent()).toContain("12,840");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the people in the head show their pictures, as main's head did, and initials where there is none", async () => {
    // A one-pixel PNG answers for Robin's picture, as Core's avatar route would.
    const png = Uint8Array.from(
      atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="),
      (char) => char.charCodeAt(0),
    );
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list", "usual", {
      api: (url) => (url.pathname.endsWith("/avatar") ? new Response(png, { headers: { "content-type": "image/png" } }) : undefined),
    });
    try {
      const stack = tab.locator('[data-k2-workspace] [data-k2-part="Avatar.Stack"]').first();
      await stack.locator("img").first().waitFor();
      const pictures = await stack.locator("img").evaluateAll((images) => images.map((image) => image.getAttribute("src")));
      expect(pictures).toEqual(["/api/accounts/users/11111111-1111-4111-8111-111111111111/avatar?rev=r0b1n"]);
      expect(await stack.locator('[data-k2-part="Avatar"]').count()).toBe(2);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone an open item with three people names the first and +2 on one line", async () => {
    const { context, tab, errors } = await open(phone, "/app/spaces/Space1?view=list&item=Item01", "worst");
    try {
      const assigned = fact(tab, "Assigned").getByRole("button");
      await assigned.waitFor();
      expect(await assigned.locator(".it-ft").textContent()).toBe("Robin Example +2");
      expect((await assigned.boundingBox())!.height).toBeLessThanOrEqual(34);
      const [due, room] = [await fact(tab, "Due").getByRole("button").boundingBox(), await tab.locator(".it-dfacts").boundingBox()];
      expect(due!.x + due!.width).toBeLessThanOrEqual(room!.x + room!.width + 0.5);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a row opens its item beside the list, the address names it, and Back closes it", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list");
    try {
      await tab.getByRole("link", { name: "Count stock on shelf B" }).click();
      await tab.waitForURL(/item=Item05/);
      // the item's head names it (ItemHead.port.tsx)
      await tab.locator('[data-k2-part="Pane"][data-detail] .it-dhead h2').filter({ hasText: "Count stock on shelf B" }).waitFor();
      await tab.goBack();
      await tab.waitForFunction(() => !location.search.includes("item="));
      await settled(tab);
      expect(await tab.locator('[data-k2-part="Pane"][data-detail]').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // An extra bar at a section edge would draw a second divider.
  for (const state of ["usual", "worst"] as const)
    test(`${state}: the open item's sections hold no bar, so each edge has one line`, async () => {
      const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item01", state);
      try {
        const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
        await detail.locator('.it-sec[aria-label="Comments"]').waitFor();
        const sections = detail.locator('.it-sec, [data-k2-part="Section"]');
        expect(await sections.count()).toBeGreaterThan(0);
        expect(await sections.locator('[data-k2-part="Bar"]').count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const [size, view] of [
    [wide, "list"],
    [wide, "table"],
    [phone, "kanban"],
  ] as const)
    test(`${view}: search, Back and Escape retain the active filters`, async () => {
      const { context, tab, errors, seen } = await open(size, `/app/spaces/Space1?view=${view}&priority=high`);
      try {
        const input = tab.locator('.k2-fbar input[type="search"]');
        await input.fill("shelf");
        await input.press("Enter");
        await tab.waitForURL((url) => url.searchParams.get("q") === "shelf");
        expect(new URL(tab.url()).searchParams.get("priority")).toBe("high");
        expect(seen.views.filter((href) => href.includes("q=shelf"))).toHaveLength(1);
        await tab.goBack();
        await tab.waitForFunction(() => document.querySelector<HTMLInputElement>('.k2-fbar input[type="search"]')?.value === "");
        await tab.goForward();
        await tab.waitForFunction(() => document.querySelector<HTMLInputElement>('.k2-fbar input[type="search"]')?.value === "shelf");
        await input.press("Escape");
        await tab.waitForURL((url) => !url.searchParams.has("q"));
        expect(new URL(tab.url()).searchParams.get("priority")).toBe("high");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const address of ["view=list", "view=table", "view=kanban"])
    test(`1440 ${address}: the search row stays below the tabs`, async () => {
      const { context, tab, errors } = await open(wide, `/app/spaces/Space1?${address}`);
      try {
        const main = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first();
        const bar = main.locator(':scope > [data-slot="head"] > [data-k2-part="Bar"]');
        const status = main.locator(':scope > [data-slot="status"]');
        await settled(tab);
        const box = await main.boundingBox();
        const views = await bar.locator('[data-k2-part="Tabs"]').boundingBox();
        const toolbar = await status.locator('[data-k2-part="FilterBar"][data-statements="below"]').boundingBox();
        const field = await status.locator('.k2-fbar input[type="search"]').boundingBox();
        const add = await status.locator(".k2-fbar-add button").boundingBox();
        expect(toolbar!.y).toBeGreaterThanOrEqual(views!.y + views!.height - 1);
        expect(add!.x).toBeGreaterThan(field!.x + field!.width);
        expect(Math.abs(add!.y + add!.height / 2 - field!.y - field!.height / 2)).toBeLessThanOrEqual(2);
        expect(toolbar!.x).toBeGreaterThanOrEqual(box!.x);
        expect(toolbar!.x + toolbar!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
        expect(toolbar!.y + toolbar!.height).toBeLessThan(box!.y + box!.height);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // The grouping says itself in words beside the filters, as the mockup's "By day": the Space groups by day unless the address
  // names another grouping; its menu still offers every grouping.
  for (const [address, words] of [
    ["view=list", "By day"],
    ["view=list&groupBy=column", "By status"],
  ] as const)
    test(`1440 ${address}: the grouping shows its words, ${words}`, async () => {
      const { context, tab, errors } = await open(wide, `/app/spaces/Space1?${address}`);
      try {
        const filters = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first().locator(':scope > [data-slot="status"]');
        // the group menu shows its words (its name may say what it chooses)
        const button = filters.getByRole("button").filter({ hasText: new RegExp(`^\\s*${words}\\s*$`) });
        await button.waitFor();
        expect((await button.textContent())?.trim()).toBe(words);
        await button.click();
        expect(await tab.getByRole("menuitemradio").count()).toBe(5);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // The grouping is the list's ListOrder (#4671): a quiet text button like the order beside it, and choosing a grouping
  // writes it to the address as before (`groupBy=column`), so a reload, Back and saved links keep it.
  test("1440 view=list: the grouping is a quiet word beside the order, and choosing Status writes groupBy=column", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list");
    try {
      const filters = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first().locator(':scope > [data-slot="status"]');
      const group = filters.getByRole("button").filter({ hasText: /^\s*By day\s*$/ });
      await group.waitFor();
      expect(await group.getAttribute("data-variant")).toBe("text");
      await group.click();
      await tab.getByRole("menuitemradio", { name: "Status" }).click();
      await tab.waitForURL((url) => url.searchParams.get("groupBy") === "column");
      await filters
        .getByRole("button")
        .filter({ hasText: /^\s*By status\s*$/ })
        .waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The default scope is implicit. Only a changed status creates a removable condition.
  for (const view of ["list", "table"])
    test(`1440 ${view}: the tab counts the rows and only a changed status has a removable filter`, async () => {
      const { context, tab, errors } = await open(wide, `/app/spaces/Space1?view=${view}`);
      try {
        const pane = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first();
        const filters = pane.locator('[data-k2-part="FilterBar"]');
        expect(await filters.getByText(/^Status$/).count()).toBe(0);
        expect(await filters.locator(".k2-fbar-results").count()).toBe(0);
        expect(await pane.locator('[data-k2-part="Tabs"]').first().textContent()).toMatch(/\d+/);
      } finally {
        await context.close();
      }
      const changed = await open(wide, `/app/spaces/Space1?view=${view}&status=completed`);
      try {
        const pane = changed.tab.locator('[data-k2-part="Pane"]:not([data-detail])').first();
        expect(await pane.getByRole("button", { name: /Remove.*Status|Status.*remove/i }).count()).toBeGreaterThan(0);
        expect(await pane.getByText(/\d+ open$/).count()).toBe(0);
        expect(errors).toEqual([]);
        expect(changed.errors).toEqual([]);
      } finally {
        await changed.context.close();
      }
    }, 60_000);

  // The views start with their work: no stat strip and no "About this Space" above them (Valentin, v5: "diese beiden
  // Container nehmen viel Platz weg"); the description lives in the settings.
  for (const view of [wide, phone])
    for (const address of ["view=list", "view=table", "view=kanban", "view=calendar&cv=month"])
      test(`${view.name} ${address}: the view starts with its work, without a stat strip or the Space's description`, async () => {
        const { context, tab, errors } = await open(view, `/app/spaces/Space1?${address}`);
        try {
          const main = tab.locator('[data-k2-part="Pane"]:not([data-side]):not([data-detail])').first();
          expect(await main.locator('[data-k2-part="Cells"]').count()).toBe(0);
          expect(await main.locator('[data-k2-part="Disclosure"]').count()).toBe(0);
          expect(await tab.getByText(/Done in 14 days|Open without anyone|About this Space/).count()).toBe(0);
          expect(await main.getByText("Team work", { exact: true }).count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  // A ticked task the list no longer shows leaves its row; the page's v2 toast confirms it with Undo, not the old toast,
  // and belongs to the list, so it stays while the row goes.
  for (const view of [wide, phone])
    test(`${view.name}: a task is ticked off by the tick at the start of its row, and the page's toast offers Undo`, async () => {
      let ticked = false;
      const { context, tab, errors, seen } = await open(view, "/app/spaces/Space1?view=list", "usual", {
        api: (url) => {
          if (url.pathname.endsWith("/items/Item01/completed")) ticked = true;
          if (!ticked || url.pathname !== "/api/spaces/workspace/view") return undefined;
          // the list shows open tasks only, so its refresh no longer has the ticked one
          const { itemsResult } = spaceScreenProps(url.searchParams.get("href") ?? "").state;
          const items = itemsResult.items.filter((entry) => entry.id !== "Item01");
          return { kind: "list", currentView: "list", itemsResult: { ...itemsResult, items, total: items.length } };
        },
      });
      try {
        await tab.getByRole("checkbox", { name: "Clear out shelf B" }).click();
        const toast = tab.locator('.k2-toast[data-type="success"]');
        await toast.waitFor();
        await settled(tab);
        expect(await toast.textContent()).toContain("Item completed");
        expect(await toast.getByRole("button", { name: "Undo" }).count()).toBe(1);
        expect(await tab.locator(".k2b-toast").count()).toBe(0);
        expect(seen.completed).toEqual([{ completed: true }]);
        await shoot(tab, `space-completed-toast-${view.width}.png`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // A tick the server refuses names the reason in the page's v2 toast with its own "Try again", not the old toast;
  // trying again sends the tick once more.
  for (const view of [wide, phone])
    test(`${view.name}: a refused tick offers "Try again" in the page's toast, and trying again ticks the task off`, async () => {
      let refusals = 1;
      const { context, tab, errors, seen } = await open(view, "/app/spaces/Space1?view=list", "usual", {
        api: (url) => {
          if (!url.pathname.endsWith("/items/Item01/completed") || refusals === 0) return undefined;
          refusals--;
          return Response.json({ message: "Spaces is unavailable" }, { status: 503 });
        },
      });
      try {
        await tab.getByRole("checkbox", { name: "Clear out shelf B" }).click();
        const toast = tab.locator('.k2-toast[data-type="error"]');
        await toast.waitFor();
        await settled(tab);
        expect(await toast.textContent()).toContain("Spaces is unavailable");
        const again = toast.getByRole("button", { name: "Try again" });
        expect(await again.count()).toBe(1);
        expect(await tab.locator(".k2b-toast").count()).toBe(0);
        await shoot(tab, `space-retry-toast-${view.width}.png`);
        await again.click();
        await toast.waitFor({ state: "detached" });
        await tab.waitForFunction(() => document.body.innerText.includes("Item completed"));
        expect(seen.completed).toEqual([{ completed: true }]);
        expect(errors.filter((error) => !error.includes("503"))).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // A move through a wormhole says where the item went, in the page's v2 toast with a link to it there.
  for (const view of [wide, phone])
    test(`${view.name}: a move through a wormhole confirms in the page's toast with a link to the item in its new Space`, async () => {
      const moved: string[] = [];
      const { context, tab, errors } = await open(view, "/app/spaces/Space1?view=list&item=Item03&wormholes", "usual", {
        api: (url, route) => {
          if (url.pathname === "/api/spaces/Space1/wormholes") return fixtureWormholes;
          if (url.pathname === "/api/spaces/Space1/items/Item03/wormholes/Worm01" && route.request().method() === "POST") {
            moved.push(url.pathname);
            const item = spaceScreenProps("/app/spaces/Space1").state.itemsResult.items.find((entry) => entry.id === "Item03");
            return {
              item: { ...item, spaceId: "Space2", columnId: "Col101" },
              destination: fixtureWormholes[0]!.target,
              removedTagCount: 1,
              removedAssigneeCount: 0,
              removedDependencyCount: 0,
            };
          }
          return undefined;
        },
      });
      try {
        await tab.getByRole("button", { name: "More item actions" }).click();
        await tab.getByRole("menuitem", { name: "Move to Ideas / Inbox" }).click();
        const toast = tab.locator('.k2-toast[data-type="success"]');
        await toast.waitFor();
        await settled(tab);
        expect(moved).toEqual(["/api/spaces/Space1/items/Item03/wormholes/Worm01"]);
        expect(await toast.textContent()).toContain("Moved to Ideas / Inbox.");
        const link = toast.getByRole("link", { name: "Open destination" });
        expect(await link.getAttribute("href")).toBe("/app/spaces/Space2?view=kanban&item=Item03");
        expect(await tab.locator(".k2b-toast").count()).toBe(0);
        await shoot(tab, `space-wormhole-toast-${view.width}.png`);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // A failed load for a new address: the rows of the old one must not pass for its result, and the problem stands once.
  for (const address of ["/app/spaces/Space1?view=list", "/app/spaces/Space1?view=table", "/app/spaces/Space1?view=kanban"])
    test(`${address.split("?")[1]}: a load that fails hides the rows of the old address and names the failure at the top`, async () => {
      const { context, tab, errors } = await open(wide, address, "usual", { failSearch: true });
      try {
        const pane = tab.locator('[data-k2-workspace] [data-k2-part="Pane"]:not([data-detail])').first();
        const rows = pane.locator('a[href*="item="]');
        expect(await rows.count()).toBeGreaterThan(0);
        // the Space follows Back and forward to an address with words (the local field follows the address)
        await tab.evaluate(() => {
          const next = new URL(location.href);
          next.searchParams.set("q", "shelf");
          history.pushState(history.state, "", next);
          dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
        });
        const problem = pane.locator('[data-k2-part="Notice"][data-tone="bad"]');
        await problem.waitFor();
        await settled(tab);
        expect(await problem.textContent()).toContain("Service unavailable");
        expect(await problem.getByRole("button", { name: "Retry" }).count()).toBe(1);
        expect(await rows.count()).toBe(0);
        // One statement of the problem, directly under the pane's filter row, not a second block above the rows.
        expect(await pane.locator('[data-k2-part="Failed"]').count()).toBe(0);
        const bar = await pane.locator('[data-k2-part="FilterBar"]').first().boundingBox();
        const box = await problem.boundingBox();
        expect(bar && box && box.y >= bar.y + bar.height - 1 && box.y - (bar.y + bar.height) < 32).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // The page names itself once for assistive technology (axe page-has-heading-one): the head holds only the views and the
  // sidebar names the Space, so a visually hidden h1 says its name; an open item's name is the heading under it.
  for (const address of ["view=list", "view=table", "view=kanban", "view=calendar", "view=list&item=Item01"])
    test(`${address}: the page has exactly one h1, the Space's name, and it takes no place`, async () => {
      const { context, tab, errors } = await open(wide, `/app/spaces/Space1?${address}`);
      try {
        const heading = tab.locator("h1");
        await heading.first().waitFor({ state: "attached" });
        expect(await heading.count()).toBe(1);
        expect(await heading.textContent()).toBe("Planning");
        expect(await heading.evaluate((element) => element.getBoundingClientRect().width <= 1)).toBe(true);
        // and its drawing surface leaves the head's flow, so the views stand where they stood
        expect(await heading.evaluate((element) => getComputedStyle(element.parentElement!).position)).toBe("absolute");
        if (address.includes("item=")) expect(await tab.locator(".it-dhead h2").textContent()).toBe("Clear out shelf B");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  for (const view of [wide, narrow, phone, { ...phone, width: 320, name: "320" }]) {
    test(`task details at ${view.width}: a single check beside the title, clear facts and no membership list`, async () => {
      const { context, tab, errors } = await open(view, "/app/spaces/Space1?view=list&item=Item05");
      try {
        const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
        const head = detail.locator(".it-dhead");
        await head.waitFor();
        const title = head.getByRole("heading", { name: "Count stock on shelf B" });
        await title.waitFor();
        const check = head.getByRole("checkbox", { name: "Mark complete" });
        expect(await check.count()).toBe(1);
        expect(await detail.getByRole("button", { name: "Mark complete" }).count()).toBe(0);
        expect(await head.getByRole("button", { name: /Previous task|Next task/ }).count()).toBe(0);
        expect(await detail.locator(".it-step, .it-pos, .it-foot").count()).toBe(0);
        expect(await detail.getByText("Who has access").count()).toBe(0);
        expect(await detail.getByText("Properties", { exact: true }).count()).toBe(0);
        const facts = head.locator(".it-dfacts > div");
        expect(await facts.locator("dt").allTextContents()).toEqual([
          "Status",
          "Assigned",
          "Due",
          "Priority",
          "Estimate",
          "Tags",
          "Reactions",
          "Claimed",
          "Depends on",
        ]);
        // The box stands in the middle of the title's capitals, 22 px large.
        const [box, middle] = await head.evaluate((element) => {
          const line = element.querySelector<HTMLElement>(".it-h1")!;
          const range = document.createRange();
          range.setStart(line.firstChild!, 0);
          range.setEnd(line.firstChild!, 1);
          const style = getComputedStyle(line);
          const pen = document.createElement("canvas").getContext("2d")!;
          pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          const letter = pen.measureText("H");
          const glyphs = range.getBoundingClientRect();
          const baseline = glyphs.top + letter.fontBoundingBoxAscent;
          const tick = element.querySelector<HTMLElement>(".it-tick input")!.getBoundingClientRect();
          return [
            { width: tick.width, height: tick.height, middle: tick.top + tick.height / 2 },
            baseline - letter.actualBoundingBoxAscent / 2,
          ] as const;
        });
        expect([box.width, box.height]).toEqual([22, 22]);
        expect(Math.abs(box.middle - middle)).toBeLessThanOrEqual(0.75);
        expect(await facts.nth(2).locator("dd").textContent()).toBe("Today, 16:00 in\u00a07\u00a0h");
        const bar = head.locator(".it-barrow");
        await bar.waitFor({ state: view.width >= 1024 ? "visible" : "hidden" });
        const top = await head.evaluate((el) => el.getBoundingClientRect().top - el.parentElement!.getBoundingClientRect().top);
        expect(top).toBeGreaterThanOrEqual(10);
        const layout = await facts.evaluateAll((rows) =>
          rows.map((row) => {
            const rect = row.getBoundingClientRect();
            return { x: Math.round(rect.x), y: Math.round(rect.y), width: rect.width };
          }),
        );
        if ((await head.boundingBox())!.width < 380) {
          expect(layout[0]!.x).toBe(layout[1]!.x);
          expect(layout[0]!.y).toBeLessThan(layout[1]!.y);
        } else {
          expect(layout[0]!.y).toBe(layout[1]!.y);
          expect(layout[0]!.x).toBeLessThan(layout[1]!.x);
        }
        expect(layout[0]!.x).toBe(layout[2]!.x);
        expect(layout[0]!.y).toBeLessThan(layout[2]!.y);
        if (view.width > 1024) expect(layout[1]!.x).toBe(layout[3]!.x);
        // In the first column every fact's words start on one edge.
        const words = await facts.evaluateAll((rows) =>
          rows
            .filter((row) => row.getBoundingClientRect().x === rows[0]!.getBoundingClientRect().x)
            .map((row) => `${row.querySelector("dt")!.textContent} ${Math.round(row.querySelector(".it-ft")!.getBoundingClientRect().x)}`),
        );
        const edge = words[0]!.split(" ").at(-1);
        expect(words.filter((word) => word.split(" ").at(-1) !== edge)).toEqual([]);
        await shoot(tab, `space-task-${view.width}.png`);
        expect(await detail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        expect(await head.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        await detail.getByRole("button", { name: "More item actions" }).click();
        await tab.getByRole("menuitem", { name: /Edit item/ }).waitFor();
        await tab.getByRole("menuitem", { name: "Comment", exact: true }).click();
        await tab.waitForFunction(() => document.activeElement?.closest(".it-composer") != null);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60000);
  }

  test("task details keep J and K, focus the next title and restore list focus on close", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list");
    try {
      const rows = tab.locator(".sl-it a.sl-t");
      await rows.first().waitFor();
      const ids = await rows.evaluateAll((links) =>
        links.map((link) => new URL((link as HTMLAnchorElement).href).searchParams.get("item")),
      );
      expect(ids.length).toBeGreaterThan(2);
      await rows.first().click();
      const head = tab.locator('[data-k2-part="Pane"][data-detail] .it-dhead');
      await head.waitFor();
      await head.locator("h2").focus();
      for (const [direction, index] of [
        ["j", 1],
        ["k", 0],
      ] as const) {
        await tab.keyboard.press(direction);
        await tab.waitForFunction(
          (id) => new URL(window.location.href).searchParams.get("item") === id && document.activeElement?.matches(".it-h1"),
          ids[index],
        );
      }
      await head.locator("[data-closes]").click();
      await tab.waitForFunction(() => !location.search.includes("item=") && document.activeElement?.matches(".sl-it a.sl-t"));
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60000);

  test("task details keep a valid estimate and let a writer explicitly clear the value", async () => {
    const address = "/app/spaces/Space1?view=list&item=Item05";
    const snapshot = spaceScreenProps(address).state.selectedItemDetail!;
    const { context, tab, errors } = await open(wide, address, "usual", {
      api: (url, route) => {
        if (url.pathname === "/api/spaces/Space1/items/Item05/detail") return snapshot;
        if (url.pathname === "/api/spaces/Space1/items/Item05" && route.request().method() === "PATCH") {
          snapshot.item = { ...snapshot.item, ...route.request().postDataJSON() };
          return snapshot.item;
        }
      },
    });
    try {
      const details = tab.locator(".it-dfacts > div").filter({ has: tab.locator("dt").filter({ hasText: "Estimate" }) });
      await details.getByRole("button").click();
      const input = tab.getByRole("spinbutton", { name: "Minutes" });
      const save = tab.getByRole("button", { name: "Save", exact: true });
      await input.waitFor();
      await settled(tab);
      // The field keeps the panel's edge, as its title and its button do.
      const sides = await input.evaluate((field) => {
        const [box, panel] = [field.parentElement!, field.closest('[role="dialog"]')!].map((node) => node.getBoundingClientRect());
        return [box!.left - panel!.left, panel!.right - box!.right];
      });
      for (const side of sides) expect(side).toBeGreaterThanOrEqual(12);
      await input.fill("-1");
      expect(await save.isDisabled()).toBe(true);
      await input.fill("25");
      const patch = () => tab.waitForRequest((r) => r.method() === "PATCH" && new URL(r.url()).pathname.endsWith("/items/Item05"));
      const change = patch();
      await save.click();
      expect((await change).postDataJSON()).toEqual({ estimatedDurationMinutes: 25 });
      await details.getByRole("button", { name: /25/ }).click();
      expect(await input.inputValue()).toBe("25");
      await save.click();
      await input.waitFor({ state: "hidden" });
      await details.getByRole("button", { name: /25/ }).click();
      expect(await input.inputValue()).toBe("25");
      await input.fill("");
      expect(await input.inputValue()).toBe("");
      const clear = patch();
      await save.click();
      expect((await clear).postDataJSON()).toEqual({ estimatedDurationMinutes: null });
      await details.getByRole("button", { name: "Add estimate" }).waitFor();
      await details.getByRole("button").click();
      expect(await input.inputValue()).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60000);

  test("without subtasks a checklist is one of the add buttons; it opens in place, and Escape returns the focus to it", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      const section = detail.locator('.it-sec[aria-label="Checklist"]');
      const add = detail.locator(".it-adds.it-pad").getByRole("button", { name: "Checklist" });
      await add.waitFor();
      expect(await section.count()).toBe(0);
      const input = section.getByRole("textbox", { name: "Add subtask…" });
      await add.click();
      await input.waitFor();
      expect(await input.evaluate((field) => field === document.activeElement)).toBe(true);
      await input.fill("Keep the item open");
      await input.press("Escape");
      await section.waitFor({ state: "detached" });
      await settled(tab);
      expect(await add.evaluate((button) => button === document.activeElement)).toBe(true);
      expect(await detail.locator(".it-dhead").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const view of [wide, phone]) {
    test(`${view.name}: an empty task offers everything it can take in one row of equal buttons, and nothing else`, async () => {
      const { context, tab, errors } = await open(view, "/app/spaces/Space1?view=list&item=Item05");
      try {
        const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
        const controls = detail.locator(".it-adds.it-pad");
        await controls.waitFor();
        expect(await controls.getByRole("button").allTextContents()).toEqual(["Checklist", "File", "Link", "Cloud resource"]);
        for (const name of ["Add file", "Add link", "Link Cloud resource"]) {
          expect(await controls.getByRole("button", { name, exact: true }).count()).toBe(1);
        }
        const looks = await controls.getByRole("button").evaluateAll((all) =>
          all.map((button) => {
            const style = getComputedStyle(button);
            return `${button.getBoundingClientRect().height} ${style.font} ${style.color} ${style.borderColor} ${style.backgroundColor}`;
          }),
        );
        expect(new Set(looks).size).toBe(1);
        expect(await detail.getByRole("textbox", { name: "Description" }).getAttribute("aria-placeholder")).toBe("Add description");
        expect(await detail.locator(".it-dfacts").getByRole("button", { name: "Reaction" }).count()).toBe(1);
        expect(await detail.locator(':is([aria-label="Links"], [aria-label="Attachments"], [aria-label="Checklist"])').count()).toBe(0);
        expect(await controls.evaluate((root) => root.scrollWidth <= root.clientWidth)).toBe(true);
        await controls.getByRole("button", { name: "Add link" }).click();
        await tab.getByRole("dialog", { name: "Add link" }).waitFor();
        await tab.keyboard.press("Escape");
        await tab.getByRole("dialog", { name: "Add link" }).waitFor({ state: "detached" });
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  for (const view of [wide, phone]) {
    test(`${view.name}: everything in a task starts on one edge, and what shares a line shares its middle`, async () => {
      const address = "/app/spaces/Space1?view=list&item=Item05";
      const detail = spaceScreenProps(address).state.selectedItemDetail!;
      const at = detail.item.createdAt;
      const person = spaceScreenProps("/app/spaces/Space1?view=list&item=Item01").state.selectedItemDetail!.item.assignees?.[0];
      if (!person) throw new Error("The first task of the fixture has nobody assigned");
      const full = {
        ...detail,
        item: { ...detail.item, assignees: [person], priority: "high" },
        history: {
          rows: [
            {
              id: "Act001",
              at,
              icon: "ti ti-plus",
              sentence: "Robin Example created the task",
              by: "Robin Example",
              summary: "created the task",
              count: 1,
              details: [],
            },
          ],
          nextCursor: "older",
        },
        checklist: [
          { id: "Chk001", label: "Shelf B, top row", completed: true, createdAt: at, updatedAt: at },
          { id: "Chk002", label: "Shelf B, bottom row", completed: false, createdAt: at, updatedAt: at },
        ],
        attachments: [
          { id: "Att001", filename: "Shelf plan.pdf", mimeType: "application/pdf", sizeBytes: 2_048, kind: "file", createdAt: at },
        ],
      };
      const { context, tab, errors } = await open(view, "/app/spaces/Space1?view=list", "usual", {
        api: (url) => (url.pathname === "/api/spaces/Space1/items/Item05/detail" ? full : undefined),
      });
      try {
        await tab.getByRole("link", { name: "Count stock on shelf B" }).click();
        const pane = tab.locator('[data-k2-part="Pane"][data-detail]');
        await pane.locator(".it-crow").nth(1).waitFor();
        await settled(tab);
        const seen = await pane.evaluate((root) => {
          const x = (selector: string) => [...root.querySelectorAll(selector)].map((node) => node.getBoundingClientRect().x);
          const middle = (node: Element) => {
            const box = node.getBoundingClientRect();
            return box.y + box.height / 2;
          };
          const facts = [...root.querySelectorAll(".it-dfacts > div")];
          const edge = x(".it-tick-title")[0]!;
          // The two columns of facts: where each starts, seen from the first one's box.
          const columns = [...new Set(facts.map((fact) => Math.round(fact.getBoundingClientRect().x)))];
          return {
            boxes: [...x(".it-crow > .it-tick"), ...x(".it-art"), ...x(".it-sh")].map((left) => Math.round((left - edge) * 2) / 2),
            // 2 px of air on the left belong to a sign, none to a face.
            signs: facts
              .filter((fact) => Math.round(fact.getBoundingClientRect().x) === columns[0])
              .map((fact) => Math.round((fact.querySelector(".it-fi > [data-name]")!.getBoundingClientRect().x + 2 - edge) * 2) / 2),
            adds: Math.round((x(".it-adds.it-pad > button > :first-child")[0]! + 2 - edge) * 2) / 2,
            words: columns.map((column) => [
              ...new Set(
                facts
                  .filter((fact) => Math.round(fact.getBoundingClientRect().x) === column)
                  .map((fact) => Math.round(fact.querySelector(".it-ft")!.getBoundingClientRect().x - fact.getBoundingClientRect().x)),
              ),
            ]),
            // Where the words of the way to older entries start, seen from the words of an entry.
            older: (() => {
              const starts = [".it-older", '.it-sec[aria-label="History"] [data-k2-part="Digest"]'].map((part) => {
                const texts = document.createTreeWalker(root.querySelector(part)!, NodeFilter.SHOW_TEXT);
                let words = texts.nextNode();
                while (words && !words.textContent?.trim()) words = texts.nextNode();
                const range = document.createRange();
                range.selectNode(words!);
                return range.getBoundingClientRect().x;
              });
              return Math.abs(starts[0]! - starts[1]!);
            })(),
            face: Math.round(
              root.querySelector('.it-fi [data-k2-part="Avatar"]')!.getBoundingClientRect().x -
                (root.querySelector('.it-fi [data-name="flag"]')!.getBoundingClientRect().x + 2),
            ),
            rows: [...root.querySelectorAll(".it-crow")].map((row) => {
              const [box, words, button] = [".it-tick", "textarea", ".it-rowx > button"].map((part) => middle(row.querySelector(part)!));
              return [Math.abs(box! - words!) <= 0.5, Math.abs(box! - button!) <= 0.5];
            }),
          };
        });
        expect(new Set(seen.boxes)).toEqual(new Set([0]));
        expect(new Set(seen.signs)).toEqual(new Set([0]));
        expect(seen.adds).toBe(0);
        expect(seen.older).toBeLessThanOrEqual(1);
        // The words after a sign and after a face, in both columns.
        expect(new Set(seen.words.flat()).size).toBe(1);
        if (view.width >= 1024) expect(seen.face).toBe(0);
        expect(seen.rows).toEqual([
          [true, true],
          [true, true],
        ]);
        const apart = await pane.locator('.it-sec[aria-label="More about this task"]').evaluate((section) => {
          const words = document.createRange();
          words.selectNodeContents([...section.querySelectorAll("dd")].at(-1)!.querySelector("[class]")!);
          const [value, copy] = [words, section.querySelector("dd button")!].map((part) => part.getBoundingClientRect());
          return value!.y + value!.height / 2 - (copy!.y + copy!.height / 2);
        });
        expect(Math.abs(apart)).toBeLessThanOrEqual(1);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("a reader's reactions stand next to the tags", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05&reader&reactions");
    try {
      const pane = tab.locator('[data-k2-part="Pane"][data-detail]');
      await pane.locator(".it-reacts > *").first().waitFor();
      await settled(tab);
      expect(await pane.locator(".it-composer").count()).toBe(0);
      const tags = await pane.locator(".it-tags").boundingBox();
      const reactions = await pane.locator(".it-reacts").boundingBox();
      expect(reactions!.x).toBeGreaterThan(tags!.x);
      expect(Math.abs(tags!.y + tags!.height / 2 - reactions!.y - reactions!.height / 2)).toBeLessThanOrEqual(1);
      expect(await pane.locator(".it-reacts button").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  for (const device of [wide, phone, { ...phone, width: 360, name: "360" }]) {
    test(`${device.name}: quiet description keeps its words in place, saves on leaving and preserves failed drafts`, async () => {
      const writes: unknown[] = [];
      const address = "/app/spaces/Space1?view=list&item=Item05&description";
      const detail = spaceScreenProps(address).state.selectedItemDetail!;
      const original = detail.item.description;
      const { context, tab, errors } = await open(device, address, "usual", {
        api: (url, route) => {
          if (url.pathname.endsWith("/detail")) return detail;
          if (route.request().method() !== "PATCH") return;
          const body = route.request().postDataJSON();
          writes.push(body);
          if (writes.length === 1) return Response.json({ message: "Offline" }, { status: 503 });
          detail.item.description = body.description;
          return detail.item;
        },
      });
      try {
        const field = tab.locator(".it-desc .k2-mdfield");
        await field.waitFor();
        const words = () =>
          field.evaluate((root) => {
            const line = root.querySelector(".k2-prose p, .cm-line")!;
            const range = document.createRange();
            range.selectNodeContents(line);
            return [...range.getClientRects()].filter((r) => r.width).map((r) => [r.x, r.y, r.width, r.height].map(Math.round));
          });
        expect(await field.locator(".k2-mdfield-bar, button").count()).toBe(0);
        const read = await words();
        expect(read.length).toBeGreaterThan(1);
        await field.getByRole("textbox").focus();
        await field.locator(".cm-content").waitFor();
        await settled(tab);
        expect(await words()).toEqual(read);
        expect(await field.evaluate((node) => [getComputedStyle(node).outlineWidth, getComputedStyle(node).boxShadow])).toEqual([
          "1px",
          "none",
        ]);
        await tab.keyboard.press("ControlOrMeta+A");
        await tab.keyboard.type("New description");
        await tab.keyboard.press("Tab");
        await tab.locator(".it-desc").getByText("Offline").waitFor();
        expect(await field.textContent()).toContain("New description");
        await tab.locator(".it-desc").getByRole("button", { name: "Retry" }).click();
        await tab.locator(".it-desc").getByText("Offline").waitFor({ state: "detached" });
        expect(writes).toEqual(Array(2).fill({ description: "New description", expectedDescription: original }));
        for (const key of ["Escape", "ControlOrMeta+Enter"]) {
          await field.locator(".cm-content").focus();
          await tab.keyboard.press("ControlOrMeta+A");
          await tab.keyboard.type(key);
          await Promise.all([tab.waitForRequest((req) => req.method() === "PATCH"), tab.keyboard.press(key)]);
          await tab.waitForFunction(() => document.querySelector(".it-desc .cm-content")?.getAttribute("contenteditable") === "true");
          expect(await field.evaluate((root) => root.contains(document.activeElement))).toBe(false);
        }
        expect(writes.slice(2)).toEqual([
          { description: "Escape", expectedDescription: "New description" },
          { description: "ControlOrMeta+Enter", expectedDescription: "Escape" },
        ]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);
  }

  test("the comment field has only its send button, and history and details stand open below it", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      const comments = detail.locator('.it-sec[aria-label="Comments"]');
      await comments.waitFor();
      expect(await comments.locator("h3").count()).toBe(0);
      expect(await comments.getByRole("button", { name: "Post comment" }).isDisabled()).toBe(true);
      expect(await comments.locator(".it-composer").getByRole("button").count()).toBe(1);
      const history = detail.locator('.it-sec[aria-label="History"]');
      const more = detail.locator('.it-sec[aria-label="More about this task"]');
      for (const section of [history, more]) {
        await section.waitFor();
        expect(await section.locator(":scope > h3").getByRole("button").count()).toBe(0);
      }
      expect(await more.locator("dt").allTextContents()).toEqual(["Created", "Updated", "ID"]);
      // Every head starts on the edge of the box beside the title.
      const edges = await detail.locator(".it-sh").evaluateAll((heads) => heads.map((head) => Math.round(head.getBoundingClientRect().x)));
      const box = await detail.locator(".it-tick input").first().boundingBox();
      expect(new Set([...edges, Math.round(box!.x)]).size).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The comment is written in the Markdown field of @k2b/editor: it reads as text until the first edit, its editor comes
  // in the same place, Enter starts a new line, Ctrl or Cmd with Enter posts what is written, and a posted comment
  // empties the field ("Post comment" cannot be pressed then).
  test("an open task's comment is written in the Markdown field, and Ctrl or Cmd with Enter posts it", async () => {
    const posted: unknown[] = [];
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05", "usual", {
      api: (url, route) => {
        if (!url.pathname.endsWith("/comments") || route.request().method() !== "POST") return undefined;
        posted.push(route.request().postDataJSON());
        return { id: "Com900" };
      },
    });
    try {
      const composer = tab.locator('[data-k2-part="Pane"][data-detail] .it-sec[aria-label="Comments"] .it-composer');
      await composer.waitFor();
      const field = composer.locator(".k2-mdfield");
      expect(await field.getAttribute("data-state")).toBe("read");
      // its focus starts the editor, as Tab to it does; the keys typed at once are in the field
      await field.getByRole("textbox", { name: "Add comment" }).focus();
      await tab.keyboard.type("Looks good.");
      await tab.keyboard.press("Enter");
      await tab.keyboard.type("Ship it.");
      await field.locator(".cm-content").waitFor();
      expect(posted).toEqual([]);
      const post = tab.waitForRequest((request) => request.method() === "POST" && new URL(request.url()).pathname.endsWith("/comments"));
      await tab.keyboard.press("ControlOrMeta+Enter");
      expect((await post).postDataJSON()).toEqual({ content: "Looks good.\nShip it." });
      expect(posted).toHaveLength(1);
      await tab.waitForFunction(() =>
        [...document.querySelectorAll<HTMLButtonElement>(".it-composer button")].some(
          (button) => button.getAttribute("aria-label") === "Post comment" && button.disabled,
        ),
      );
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // Option A of v2-app-layout-css (W3 driver, 29.11.): each port component's root says it is port markup (data-port), and
  // the open item renders them inside its Canvas.
  test("an open item's port sections carry data-port inside the item's Canvas", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      await detail.locator('.it-sec[aria-label="Comments"]').waitFor();
      expect(await detail.locator("[data-k2-canvas] .it-resources[data-port]").count()).toBe(1);
      for (const label of ["Description", "Comments", "History"]) {
        const section = detail.locator(`.it-sec[aria-label="${label}"]`);
        expect(await section.count()).toBe(1);
        expect([label, await section.getAttribute("data-port")]).toEqual([label, ""]);
        expect([label, await section.evaluate((element) => element.closest("[data-k2-canvas]") !== null)]).toEqual([label, true]);
      }
      await tab.goto(new URL("/app/spaces/Space1?view=list&item=Item06&mail", tab.url()).href);
      const invitations = tab.locator(".it-rows .it-rrow").filter({ hasText: "Invitation to" });
      await invitations.waitFor();
      expect(await invitations.getAttribute("data-port")).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("1440: an open event reads as a task does: its facts, then its history and its details, without a menu", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item06");
    try {
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      const facts = detail.locator(".it-dfacts > div");
      await facts.first().waitFor();
      expect((await facts.locator("dt").allTextContents()).slice(0, 4)).toEqual(["Status", "Participants", "When", "Location"]);
      const when = (await facts.nth(2).locator("dd").textContent())?.trim() ?? "";
      expect(when).toMatch(/\d{1,2}:\d{2}–\d{1,2}:\d{2}$/);
      expect(when).not.toContain("2026");
      expect(when).not.toContain("·");
      expect(await facts.nth(1).locator(".it-ft").textContent()).toBe("Kim Example +1");
      expect(await facts.locator("dt").allTextContents()).not.toContain("Estimate");
      await detail.locator('.it-sec[aria-label="History"]').waitFor();
      await detail.locator('.it-sec[aria-label="More about this event"]').waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("an invitation joins the resources and opens the complete recipient list", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item06&mail");
    try {
      const row = tab.locator(".it-rows .it-rrow");
      await row.getByText("Draft in Mail").waitFor();
      await row.getByRole("button", { name: "Invitation to Kim Example and 3 more" }).click();
      const dialog = tab.getByRole("dialog");
      await dialog.getByText("dispatch@forwarder.example.com").waitFor();
      expect(await dialog.textContent()).toContain("Sam Example");
      await tab.keyboard.press("Escape");
      await row.getByRole("button", { name: "Invitation actions" }).click();
      await tab.getByRole("menuitem", { name: "Invite again" }).waitFor();
      expect(await tab.getByRole("menuitem", { name: "Prepare cancellation" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The frame's list in the Space's colour: an event's mark and today's now line take the colour of the Space.
  test("the list's event marks and now line take the Space's colour", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list");
    try {
      const port = tab.locator(".sl-port");
      await port.waitFor();
      expect(await port.evaluate((root) => getComputedStyle(root).getPropertyValue("--sl-c").trim())).toBe("#6366f1");
      const mark = tab.locator(".sl-evm").first();
      expect(await mark.evaluate((element) => getComputedStyle(element).backgroundColor)).not.toBe(
        await tab.evaluate(() => getComputedStyle(document.body).getPropertyValue("--k2-blue")),
      );
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The calendar address belongs to the person who reads the page: the menu says so where it is copied, and leads to the
  // settings where it is made while there is none.
  test("the Space menu copies the personal calendar address or leads to where it is made", async () => {
    for (const state of ["usual", "empty"] as const) {
      const { context, tab } = await open(wide, "/app/spaces/Space1?view=list", state);
      try {
        await tab.getByRole("button", { name: "Space menu" }).first().click();
        const copy = tab.getByRole("menuitem", { name: /Copy iCal URL/ });
        const make = tab.getByRole("menuitem", { name: /Create iCal URL/ });
        await (state === "usual" ? copy : make).waitFor();
        expect([await copy.count(), await make.count()]).toEqual(state === "usual" ? [1, 0] : [0, 1]);
        if (state === "usual") expect(await copy.textContent()).toContain("Yours alone, do not pass it on");
        else expect(await make.getAttribute("href")).toBe("/app/spaces/Space1/settings?tab=integrations#calendar");
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  // Head rule (maintainer, 29.11.): a head stands only for real value. A Space's head holds its views, the list's
  // filters and order, its people and its menu; the search in the filter bar and no New task. New task stands at the top of the
  // Spaces sidebar and opens the form; the Space's menu keeps the ways to create from a template and the search in the Space.
  test("the Space has one list search and no New task in its head; the sidebar's New task opens the form", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list");
    try {
      const head = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first().locator(':scope > [data-slot="head"]');
      await head.locator('[data-k2-part="Tabs"]').waitFor();
      expect(await head.locator('.k2-fbar input[type="search"]').count()).toBe(0);
      expect(await tab.locator('[data-slot="status"] .k2-fbar input[type="search"]').count()).toBe(1);
      expect(await head.locator('[aria-label="New task"]').count()).toBe(0);
      expect(await head.getByText("New task").count()).toBe(0);
      await head.getByRole("button", { name: "Space menu" }).click();
      const search = tab.getByRole("menuitem", { name: /Search in/ });
      await search.waitFor();
      await shoot(tab, "space-menu-light-1440.png");
      // its shortcut as keycaps of the keyboard in use: Ctrl elsewhere, ⌘ on a Mac (`keyboardPlatformScript` names it)
      const caps = () =>
        search.locator(".k2-kbd-key").evaluateAll((keys) => keys.filter((key) => key.checkVisibility()).map((key) => key.textContent));
      const other = await caps();
      expect([other.at(-1), other.includes("⌘")]).toEqual(["K", false]);
      await tab.evaluate(() => document.documentElement.setAttribute("data-k2-keyboard", "apple"));
      expect(await caps()).toEqual(["⇧", "⌘", "K"]);
      expect(await tab.getByRole("menuitem", { name: /Blank task|New task/ }).count()).toBeGreaterThan(0);
      // the blank task's n as a keycap too, the same on every keyboard
      expect(
        await tab
          .getByRole("menuitem", { name: /Blank task/ })
          .first()
          .locator(".k2-kbd-key")
          .allTextContents(),
      ).toEqual(["N"]);
      await tab.keyboard.press("Escape");
      // a command link, so it also works before the page is live; a plain click opens the form in place
      await tab.locator('[data-k2-part="Nav"] [aria-label="New task"]').click();
      await tab.getByRole("dialog").first().waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone an open item is the page, with one way back to the list", async () => {
    const { context, tab, errors } = await open(phone, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const back = tab.locator('[data-k2-part="Back"] a');
      await back.waitFor();
      expect(await back.getAttribute("href")).toBe("/app/spaces/Space1?view=list");
      // The head's close × is the second way back; on the phone it leaves the head (`closes`).
      await tab.getByRole("link", { name: "Close item details" }).waitFor({ state: "hidden" });
      await back.click();
      await tab.waitForFunction(() => !location.search.includes("item="));
      await tab.getByText("Clear out shelf B", { exact: true }).waitFor();
      expect(await tab.locator('[data-k2-part="Back"]').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The phone's main action is the main action of the page in view: the list's "New task" floats over the list, an
  // open item is its own page with back and a task check beside the name, and the list's action leaves with the list.
  test("on the phone the list's New task floats over the list, leaves while an item is open, and comes back with the list", async () => {
    const { context, tab, errors } = await open(phone, "/app/spaces/Space1?view=list");
    try {
      const fab = tab.locator(".k2-fab");
      await fab.waitFor({ state: "visible" });
      await tab.getByRole("link", { name: "Count stock on shelf B" }).click();
      await tab.waitForURL(/item=Item05/);
      await tab
        .locator('[data-k2-part="Pane"][data-detail] .it-mark')
        .getByRole("checkbox", { name: "Mark complete" })
        .waitFor({ state: "attached" });
      expect(await fab.count()).toBe(0);
      await tab.locator('[data-k2-part="Back"] a').waitFor({ state: "visible" });
      await tab.locator('[data-k2-part="Back"] a').click();
      await tab.waitForFunction(() => !location.search.includes("item="));
      await fab.waitFor({ state: "visible" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The head names the view in view: at 390 px with 40 members and a long name, the open view's tab still stands whole
  // on the line of the tabs, whichever of the four it is.
  for (const view of ["list", "table", "kanban", "calendar"] as const)
    test(`390 worst ?view=${view}: the open view's tab stands whole in the head`, async () => {
      const { context, tab } = await open(phone, `/app/spaces/Space1?view=${view}`, "worst");
      try {
        // The head that holds the views: the work pane's in list, table and board, the workspace's in the calendar.
        const head = tab.locator('[data-slot="head"]:has([data-k2-part="Tabs"][aria-label="Views"])').first();
        const open = await head.locator('[data-k2-part="Tabs"]').evaluate((tabs) => {
          const current = tabs.querySelector<HTMLElement>('.k2-tab[aria-current="page"]:not([data-k2-more])');
          if (!current) return null;
          const box = current.getBoundingClientRect();
          // The head's slot draws no box of its own; its bar is the line the tabs stand on.
          const room = tabs.closest('[data-k2-part="Bar"]')!.getBoundingClientRect();
          const style = getComputedStyle(current);
          return {
            text: [...current.childNodes]
              .filter((node) => node.nodeType === Node.TEXT_NODE)
              .map((node) => node.textContent)
              .join("")
              .trim(),
            shown: style.visibility !== "hidden" && style.display !== "none" && box.width > 0,
            onTheLine: box.top >= room.top - 0.5 && box.bottom <= room.bottom + 0.5,
            inside: box.left >= room.left - 0.5 && box.right <= room.right + 0.5,
            whole: current.scrollWidth <= current.clientWidth + 1,
          };
        });
        const label = { list: "List", table: "Table", kanban: "Kanban", calendar: "Calendar" }[view];
        expect(open).toEqual({ text: label, shown: true, onTheLine: true, inside: true, whole: true });
      } finally {
        await context.close();
      }
    }, 60_000);

  // The views of the head at 390 as the eye sees them: each tab that shows, whole, on the bar's line, and whether it lies
  // over the filters under the head by more than the 1 px the tabs reach over the bar's line (v2.css: the open tab's
  // mark stands on it).
  const phoneViews = async (view: string, state: "usual" | "worst") => {
    const { context, tab, errors } = await open(phone, `/app/spaces/Space1?view=${view}`, state);
    const head = tab.locator('[data-slot="head"]:has([data-k2-part="Tabs"][aria-label="Views"])').first();
    await head.waitFor();
    const people = await head
      .locator('[data-k2-part="Avatar.Stack"]')
      .evaluateAll((all) => all.filter((element) => element.getClientRects().length > 0).length);
    const seen = await head.locator('[data-k2-part="Tabs"]').evaluate((tabs) => {
      const room = tabs.closest('[data-k2-part="Bar"]')!.getBoundingClientRect();
      const filters = [...document.querySelectorAll<HTMLElement>(".k2-fbar button, .k2-fbar-results")].map((element) =>
        element.getBoundingClientRect(),
      );
      return [...tabs.querySelectorAll<HTMLElement>(".k2-tab")]
        .filter((element) => getComputedStyle(element).visibility !== "hidden" && getComputedStyle(element).display !== "none")
        .map((element) => {
          const box = element.getBoundingClientRect();
          const over = filters.some(
            (other) =>
              Math.min(box.right, other.right) - Math.max(box.left, other.left) > 1 &&
              Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1,
          );
          return {
            text: [...element.childNodes]
              .filter((node) => node.nodeType === Node.TEXT_NODE)
              .map((node) => node.textContent)
              .join("")
              .trim(),
            onTheLine:
              box.top >= room.top - 0.5 && box.bottom <= room.bottom + 0.5 && box.left >= room.left - 0.5 && box.right <= room.right + 0.5,
            whole: element.scrollWidth <= element.clientWidth + 1,
            over,
          };
        });
    });
    return { context, errors, people, seen };
  };

  // The approved mockup v6 (frame "list" at 390, coordinator 29.11.): the phone's head holds the views and the Space
  // menu, no people (the frame has none there; the Space menu names all of them), and no tab it shows lies over the
  // filters under it.
  for (const state of ["usual", "worst"] as const)
    for (const view of ["list", "table", "kanban", "calendar"] as const)
      test(`390 ${state} ?view=${view}: the head holds no people, and no view it shows lies over the filters`, async () => {
        const { context, errors, people, seen } = await phoneViews(view, state);
        try {
          expect(people).toBe(0);
          expect(seen.length).toBeGreaterThan(0);
          expect(seen.filter((entry) => !entry.onTheLine || !entry.whole || entry.over)).toEqual([]);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  // The shell hosts the Space menu on the phone; the head keeps all four views whole in its row.
  for (const state of ["usual", "worst"] as const)
    for (const view of ["list", "table", "kanban", "calendar"] as const)
      test(`390 ${state} ?view=${view}: the head shows all four views on its line (the phone bar hosts the page menu)`, async () => {
        const { context, seen } = await phoneViews(view, state);
        try {
          expect(seen).toEqual(
            ["List", "Table", "Kanban", "Calendar"].map((text) => ({ text, onTheLine: true, whole: true, over: false })),
          );
        } finally {
          await context.close();
        }
      }, 60_000);
});

// The month's grid is hidden on the phone and stands months away, so its own "shown day" says nothing about the day the
// person tapped. The week has the same hidden grid.
for (const calendarView of ["month", "week"])
  test(`390 ${calendarView}: New event starts on the day chosen in the phone's calendar, also after another one`, async () => {
    const { tab, context, errors } = await open(phone, `/app/spaces/Space1?view=calendar&cv=${calendarView}&cd=2026-10-15`);
    try {
      for (const [day, start] of [
        ["2026-10-13", "10/13/2026"],
        ["2026-10-16", "10/16/2026"],
      ] as const) {
        await tab.locator(`.sp-cal-phone .sp-cal-pd[href*="cd=${day}"]`).tap();
        await tab.waitForURL(new RegExp(`cd=${day}`));
        await tab.getByRole("link", { name: "New event" }).tap();
        const dialog = tab.getByRole("dialog");
        await dialog.waitFor();
        await shoot(tab, `new-event-390-${calendarView}-${day}.png`);
        expect(await dialog.getByRole("group", { name: "Start" }).getByRole("textbox").first().inputValue()).toBe(start);
        await dialog.getByRole("button", { name: "Cancel" }).tap();
        await dialog.waitFor({ state: "detached" });
        // the command for a task with a due date asks the same day
        await tab.keyboard.press("Shift+N");
        await dialog.waitFor();
        expect(await dialog.getByRole("group", { name: "Due" }).getByRole("textbox").first().inputValue()).toBe(start);
        await dialog.getByRole("button", { name: "Cancel" }).tap();
        await dialog.waitFor({ state: "detached" });
      }
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

const fact = (tab: Page, label: string) => tab.locator(".it-dfacts > div").filter({ has: tab.locator("dt", { hasText: label }) });

for (const { title, before } of [
  { title: "Clear out shelf B", before: "a due day" },
  { title: "Renew the forklift lease", before: "no due day" },
])
  test(`the row's Due panel with ${before} saves no day that is none, and an emptied field as no due day`, async () => {
    const writes: unknown[] = [];
    const { tab, context, errors } = await open(wide, "/app/spaces/Space1?view=list", "usual", {
      api: (_url, route) => {
        if (route.request().method() !== "PATCH") return undefined;
        writes.push(route.request().postDataJSON());
        return {};
      },
    });
    try {
      const row = tab.locator(".sl-it").filter({ hasText: title });
      const due = async () => {
        await row.hover();
        await row.getByRole("button", { name: "Due" }).click();
      };
      await due();
      const panel = tab.locator('[data-k2-part="Popover"]');
      const input = panel.getByRole("textbox", { name: "Date" });
      const save = panel.getByRole("button", { name: "Save", exact: true });
      await input.fill("11/31/2026");
      await save.press("Enter");
      await settled(tab);
      expect(writes).toEqual([]);
      // the example is written as the field writes a date
      await panel.getByText("Not a date. Type it as on the calendar, such as 11/24/2026.").waitFor();
      expect(await input.evaluate((element) => element === document.activeElement)).toBe(true);
      await shoot(tab, `row-due-refused-${before.replaceAll(" ", "-")}.png`);
      await input.fill("11/30/2026");
      await save.press("Enter");
      // the list reads again and draws the row anew
      await panel.waitFor({ state: "detached" });
      await due();
      await input.fill("");
      await save.press("Enter");
      await panel.waitFor({ state: "detached" });
      expect(writes).toEqual([{ deadline: "2026-11-30" }, { deadline: null }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

test("saving an unchanged deadline keeps it and an invalid time cannot write", async () => {
  const writes: unknown[] = [];
  const { tab, context } = await open(wide, "/app/spaces/Space1?view=list&item=Item05", "usual", {
    api: (_url, route) => {
      if (route.request().method() === "PATCH") {
        writes.push(route.request().postDataJSON());
        return {};
      }
    },
  });
  try {
    const button = fact(tab, "Due").getByRole("button");
    await button.click();
    const panel = tab.locator('[data-k2-part="Popover"]');
    const save = panel.getByRole("button", { name: "Save", exact: true });
    await save.click();
    await settled(tab);
    expect(writes).toEqual([]);
    await button.click();
    const input = panel.locator('[data-k2-part="TimeInput"] input[type="text"]');
    await input.fill("99:99");
    await input.blur();
    await save.click();
    await input.waitFor({ state: "visible" });
    expect(writes).toEqual([]);
    await input.fill("");
    await save.click();
    await settled(tab);
    expect(writes).toEqual([{ deadline: "2026-10-15" }]);
  } finally {
    await context.close();
  }
}, 60000);

test("Enter in the Due panel saves the day and time in the fields, and nothing while one refuses its text", async () => {
  const writes: unknown[] = [];
  const { tab, context, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05", "usual", {
    api: (_url, route) => {
      if (route.request().method() !== "PATCH") return undefined;
      writes.push(route.request().postDataJSON());
      return {};
    },
  });
  try {
    await fact(tab, "Due").getByRole("button").click();
    const panel = tab.locator('[data-k2-part="Popover"]');
    const day = panel.locator('[data-k2-part="DateInput"] input[type="text"]');
    const time = panel.locator('[data-k2-part="TimeInput"] input[type="text"]');
    const refused = async (input: typeof day, text: string) => {
      await input.fill(text);
      await input.press("Enter");
      await settled(tab);
      expect({ text, writes }).toEqual({ text, writes: [] });
      expect(await input.evaluate((element) => element === document.activeElement)).toBe(true);
      expect(await input.getAttribute("aria-invalid")).toBe("true");
    };
    // the panel holds a day by now, which Enter must not save in place of the text
    await day.fill("11/30/2026");
    await day.press("Tab");
    await refused(day, "11/31/2026");
    await day.fill("12/05/2026");
    await refused(time, "99:99");
    await time.fill("11:15");
    await time.press("Enter");
    await panel.waitFor({ state: "detached" });
    expect(writes).toEqual([{ deadline: "2026-12-05T10:15:00.000Z" }]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);

test("all-day detail stops on the last included day", async () => {
  const { tab, context } = await open(wide, "/app/spaces/Space1?view=list&item=Cal002");
  try {
    const when = await fact(tab, "When").locator("dd").innerText();
    expect(when).toContain("22");
    expect(when).toContain("23");
    expect(when).not.toContain("24");
  } finally {
    await context.close();
  }
}, 60000);

test("an unsent comment stays with its task while other tasks open", async () => {
  const { tab, context } = await open(wide, "/app/spaces/Space1?view=list&item=Item01");
  try {
    const field = tab.locator(".it-composer .k2-mdfield");
    await field.getByRole("textbox").focus();
    await tab.keyboard.type("Keep my comment");
    await field.locator(".cm-content").waitFor();
    const list = tab.locator(".sl-it a.sl-t");
    await list.filter({ hasText: "Count stock on shelf B" }).click();
    await tab.waitForURL(/item=Item05/);
    await tab.locator('[data-k2-part="Pane"][data-detail] h2', { hasText: "Count stock on shelf B" }).waitFor();
    expect(await field.innerText()).not.toContain("Keep my comment");
    await tab.locator('.sl-it a.sl-t[href*="item=Item01"]').click();
    await tab.waitForURL(/item=Item01/);
    await field.filter({ hasText: "Keep my comment" }).waitFor();
  } finally {
    await context.close();
  }
}, 60000);

test("an invalid visible start time cannot submit the previously valid event", async () => {
  const writes: unknown[] = [];
  const { tab, context } = await open(wide, "/app/spaces/Space1?view=list&item=Cal001", "usual", {
    api: (_url, route) => {
      if (route.request().method() === "PATCH") {
        writes.push(route.request().postDataJSON());
        return {};
      }
    },
  });
  try {
    await tab.getByRole("button", { name: "More item actions" }).click();
    await tab.getByRole("menuitem", { name: /^Edit item/ }).click();
    const dialog = tab.getByRole("dialog");
    const input = dialog.locator('[data-k2-part="TimeInput"] input[type="text"]').first();
    await input.fill("99:99");
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    expect(await input.getAttribute("aria-invalid")).toBe("true");
    expect(await input.inputValue()).toBe("99:99");
    expect(writes).toEqual([]);
  } finally {
    await context.close();
  }
}, 60000);
