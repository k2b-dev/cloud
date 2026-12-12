import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../ui/test/browser";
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
    await tab.screenshot({ path: resolve(import.meta.dir, "../../../../../../..", process.env.SPACES_SCREENSHOTS, name) });
};

describe("a Space on v2", () => {
  // k2b-ui gap: on the phone the shell's Back cuts a Space name near the 100-character limit, and the floating main
  // action, which the rules require, covers a field of a long item at rest; the phone test below checks the rest.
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
      if (view === phone && address.includes("item=")) {
        // The first picture of an open item on the phone has no loading and no page error, like every other picture.
        test(`${view.name} ${address.split("?")[1]} ${state}: shows no loading on the first picture and no page error`, async () => {
          // The page brings the open item: a load after the first picture would be a loading state, however short.
          const loads: string[] = [];
          const { context, tab, errors } = await open(view, address, state, {
            api: (url) => void (url.pathname.endsWith("/detail") && loads.push(url.pathname)),
          });
          try {
            expect(await tab.locator('[data-k2-part="Pane"][data-detail]').count()).toBe(1);
            expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
            expect(loads).toEqual([]);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }, 60_000);
        // An open item on the phone is its own page without the list's floating action (coordinator, 26.11.); since
        // #4373 the v2 outline knows that a detail on the phone is the page. The worst case still meets the phone gap
        // named above: the shell's Back cuts a Space name near 100 characters ("Jahresinventur Nordlager mit …").
        if (state === "worst")
          test.todo(`${view.name} ${address.split("?")[1]} ${state}: keeps the v2 layout rules (waits for the shell's Back for a 100-character Space name)`, () => {});
        else
          test(`${view.name} ${address.split("?")[1]} ${state}: keeps the v2 layout rules`, async () => {
            const { context, tab, errors } = await open(view, address, state);
            try {
              expect(await layoutProblems(tab)).toEqual([]);
              expect(errors).toEqual([]);
            } finally {
              await context.close();
            }
          }, 60_000);
      } else
        test(`${view.name} ${address.split("?")[1]} ${state}: keeps the v2 rules and shows no loading on the first picture`, async () => {
          const { context, tab, errors } = await open(view, address, state);
          try {
            expect(await layoutProblems(tab)).toEqual([]);
            expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
            expect(errors).toEqual([]);
          } finally {
            await context.close();
          }
        }, 60_000);

  test("1,000 items stay one page of 50 rows, ready at once", async () => {
    const started = performance.now();
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&groupBy=none", "huge");
    try {
      expect(performance.now() - started).toBeLessThan(5_000);
      // the list's rows (ported from the mockup, space-list.port.css)
      expect(await tab.locator(".sl-it").count()).toBe(50);
      expect(await tab.getByText("Page 1 of 20").count()).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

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
      // the first by the first name, as the frame writes people ("Robin, Sam"), and +2 for the others
      const due = tab.locator(".it-dfacts dd").first();
      expect(await due.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      const assigned = tab.locator("button", { hasText: "Robin +2" });
      expect(await assigned.count()).toBe(1);
      expect(await assigned.evaluate((button) => button.scrollWidth <= button.clientWidth)).toBe(true);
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

  // A Section draws its own end line; a Bar inside it draws another (two lines at one edge, Valentin v5: "doppelte
  // Border"). The open item's deeds inside a section are buttons on its text edge, never a bar.
  for (const state of ["usual", "worst"] as const)
    test(`${state}: the open item's sections hold no bar, so each edge has one line`, async () => {
      const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item01", state);
      try {
        const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
        await detail.getByRole("button", { name: /Task/ }).first().waitFor();
        expect(await detail.locator('[data-k2-part="Section"] [data-k2-part="Bar"]').count()).toBe(0);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // Approved mockup v6 (frame "list"): ONE head – views, filter, count, order, grouping, people, search, menu and New task
  // – as one block with one line; the filters stand in no status row of their own under it.
  // With a filter set, the block puts the toolbar in a row of its own under the head, on every width (v2.css).
  for (const address of ["view=list", "view=table", "view=kanban"])
    test(`1440 ${address}: the head is one block with the views and the list's toolbar`, async () => {
      const { context, tab, errors } = await open(wide, `/app/spaces/Space1?${address}`);
      try {
        const main = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first();
        expect(await main.locator(':scope > [data-slot="status"]').count()).toBe(0);
        const bar = main.locator(':scope > [data-slot="head"] > [data-k2-part="Bar"]');
        const box = await bar.boundingBox();
        const views = await bar.locator('[data-k2-part="Tabs"]').boundingBox();
        const toolbar = await bar.locator('[data-k2-part="FilterBar"]').boundingBox();
        // Without a filter (#4671) the quiet toolbar ("+ Filter", count, order) stands in the head's one row, beside the views
        // (mockup v6: ONE head row), and inside the bar: its line stays the block's one line. In the row it takes the band
        // at the row's bottom, just over the views' line, so its words stand on the views' words (@k2b/ui tab-line).
        expect(box && box.height <= 56).toBe(true);
        expect(views && toolbar && toolbar.y >= views.y && Math.abs(toolbar.y + toolbar.height - (views.y + views.height - 1)) <= 0.5).toBe(
          true,
        );
        expect(box && toolbar && toolbar.y >= box.y && toolbar.y + toolbar.height <= box.y + box.height).toBe(true);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // The grouping says itself in words in the head, as the mockup's "By day": the Space groups by day unless the address
  // names another grouping; its menu still offers every grouping.
  for (const [address, words] of [
    ["view=list", "By day"],
    ["view=list&groupBy=column", "By status"],
  ] as const)
    test(`1440 ${address}: the grouping shows its words, ${words}`, async () => {
      const { context, tab, errors } = await open(wide, `/app/spaces/Space1?${address}`);
      try {
        const head = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first().locator(':scope > [data-slot="head"]');
        // the head's group menu shows its words (its name may say what it chooses)
        const button = head.getByRole("button").filter({ hasText: new RegExp(`^\\s*${words}\\s*$`) });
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
      const head = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first().locator(':scope > [data-slot="head"]');
      const group = head.getByRole("button").filter({ hasText: /^\s*By day\s*$/ });
      await group.waitFor();
      expect(await group.getAttribute("data-variant")).toBe("text");
      await group.click();
      await tab.getByRole("menuitemradio", { name: "Status" }).click();
      await tab.waitForURL((url) => url.searchParams.get("groupBy") === "column");
      await head
        .getByRole("button")
        .filter({ hasText: /^\s*By status\s*$/ })
        .waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The Space's default status scope (open items) is the view's default, not a filter of the person (#4671 `quiet`): no
  // chip, the count says "open"; a changed status is a filter like any other, with its chip to remove. Same address rules.
  for (const view of ["list", "table"])
    test(`1440 ${view}: the default status shows no chip and the count says open; another status is a removable filter`, async () => {
      const { context, tab, errors } = await open(wide, `/app/spaces/Space1?view=${view}`);
      try {
        const head = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first().locator(':scope > [data-slot="head"]');
        expect(await head.getByText(/^Status$/).count()).toBe(0);
        expect(await head.getByText(/\d+ open$/).count()).toBe(1);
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
        // the Space follows Back and forward to an address with words (the head holds no search field since the head rule)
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

  // Ported from the approved mockup v6 (frame "task", item.port.css): the open item leads with its identity head on the
  // Space's tint – its kind's mark, its name, one quiet line (kind · Space · state), and Due, Assigned and Status side by
  // side; no status row of its own under the pane's head.
  test("an open task leads with its tinted identity head: mark, name, the quiet line and three facts", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item01");
    try {
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      const head = detail.locator(".it-dhead[data-port]");
      await head.waitFor();
      expect(await head.locator("h2").textContent()).toBe("Clear out shelf B");
      expect(await head.locator(".it-mark .ti-circle-check").count()).toBe(1);
      expect((await head.locator(".it-ometa").textContent())?.startsWith("Task · ")).toBe(true);
      expect(await head.locator(".it-dfacts dt").allTextContents()).toEqual(["Due", "Assigned", "Status"]);
      expect(await detail.locator(':scope > [data-slot="status"]').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The frame "task" (coordinator 29.11.): the open item's head carries its bar on the tint, the step through the view
  // first – ↑ "Previous task" and ↓ "Next task", as K and J, then where it stands ("4 of 12") – and its deeds after them;
  // no bar of the pane above it. The arrows update the address and the position, and the one that leads nowhere is off.
  test("1440: the item head's arrows step through the list, with the address and 'n of m', and stop at the ends", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list");
    try {
      const rows = tab.locator(".sl-it a.sl-t");
      await rows.first().waitFor();
      const ids = await rows.evaluateAll((links) =>
        links.map((link) => new URL((link as HTMLAnchorElement).href).searchParams.get("item")),
      );
      expect(ids.length).toBeGreaterThan(2);
      const at = (index: number) =>
        tab.waitForFunction(
          ([id, text]) =>
            new URL(window.location.href).searchParams.get("item") === id &&
            document.querySelector('[data-k2-part="Pane"][data-detail] .it-dhead .it-pos')?.textContent === text,
          [ids[index], `${index + 1} of ${ids.length}`] as const,
        );
      await rows.first().click();
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      const head = detail.locator(".it-dhead[data-port]");
      const previous = head.getByRole("button", { name: "Previous task" });
      const next = head.getByRole("button", { name: "Next task" });
      await at(0);
      expect(await detail.locator(':scope > [data-slot="head"]').count()).toBe(0);
      expect(await previous.isDisabled()).toBe(true);
      expect(await next.isDisabled()).toBe(false);
      await next.click();
      await at(1);
      expect(await previous.isDisabled()).toBe(false);
      await previous.click();
      await at(0);
      await tab.goto(new URL(`/app/spaces/Space1?view=list&item=${ids.at(-1)}`, tab.url()).href);
      await at(ids.length - 1);
      expect(await head.getByRole("button", { name: "Next task" }).isDisabled()).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The frame's key facts read short and stand in one row at 1440: "Today, 12:00 in 1 h 20 min", the first names, the
  // status (mockup v6, frame "task").
  test("1440: an open task's due date reads short and its three facts stand in one row", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const facts = tab.locator('[data-k2-part="Pane"][data-detail] .it-dfacts > div');
      await facts.first().waitFor();
      expect(await facts.locator("dd").first().textContent()).toBe("Today, 16:00 in 7 h");
      const tops = await facts.evaluateAll((all) => all.map((fact) => Math.round(fact.getBoundingClientRect().top)));
      expect(tops).toHaveLength(3);
      expect(new Set(tops).size).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The frame's facts (spaces.css `.dfacts`, coordinator review 29.11.): Due, Assigned and Status in ONE row at 1440, also
  // for three people, and they read as values: no chevron at rest; it shows under the pointer and with the focus, and
  // the value itself opens its editor.
  for (const id of ["Item01", "Item05"])
    test(`1440 ${id}: an open task's three facts stand in one row and read as values`, async () => {
      const { context, tab, errors } = await open(wide, `/app/spaces/Space1?view=list&item=${id}`);
      try {
        const facts = tab.locator('[data-k2-part="Pane"][data-detail] .it-dfacts > div');
        await facts.first().waitFor();
        await settled(tab);
        expect(await facts.locator("dt").allTextContents()).toEqual(["Due", "Assigned", "Status"]);
        const tops = await facts.evaluateAll((all) => all.map((fact) => Math.round(fact.getBoundingClientRect().top)));
        expect(new Set(tops).size).toBe(1);
        const chevrons = facts.locator('[data-name="chevron-down"]');
        expect(await chevrons.count()).toBe(3);
        const shown = () => chevrons.evaluateAll((all) => all.map((icon) => getComputedStyle(icon).display !== "none"));
        expect(await shown()).toEqual([false, false, false]);
        const status = facts.nth(2).locator("dd").getByRole("button");
        await status.hover();
        // the chevron of the hovered value shows
        await tab.waitForFunction(() => {
          const icons = document.querySelectorAll('[data-k2-part="Pane"][data-detail] .it-dfacts [data-name="chevron-down"]');
          return icons[2] !== undefined && getComputedStyle(icons[2]).display !== "none";
        });
        expect((await shown())[2]).toBe(true);
        await status.click();
        await tab.getByRole("menu").waitFor();
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // The frame's body under the identity head (item.port.css): Properties as a label column with its values and the
  // item's reactions under them, its deed ("Edit item") in its head.
  test("an open task's properties stand in the frame's section: a label column, Edit item in the head", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      const section = detail.locator(".it-sec").first();
      await section.waitFor();
      expect(
        await section
          .locator("h3")
          .first()
          .evaluate((head) => head.firstChild?.textContent),
      ).toBe("Properties");
      expect(await section.locator("h3").getByRole("button", { name: "Edit item" }).count()).toBe(1);
      expect(await section.locator("[data-k2-part=Facts] dt").allTextContents()).toEqual(
        expect.arrayContaining(["Tags", "Priority", "Estimate"]),
      );
      expect(await detail.locator('[data-k2-part="Section"][aria-label="Properties"]').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The frame's phone foot: an open item keeps "Comment" and "Mark complete" at the bottom in reach of the thumb, from
  // the first picture on; wide screens keep the deeds in the pane's head and show no foot.
  // The frame "task" at 390 (coordinator review 29.11.): the open item's head is its identity block alone, with "⋯" on the
  // name's row and no second row of deeds; the claim stands in the foot beside Comment and Mark complete.
  test("390: the open task's head holds only its menu on the name's row, and the claim moves to the foot", async () => {
    const { context, tab, errors } = await open(phone, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const head = tab.locator('[data-k2-part="Pane"][data-detail] .it-dhead');
      await head.waitFor();
      // the bar's deeds (the facts' values are editors of their own and stay)
      const shown = await head
        .locator(".it-barrow")
        .locator("button, a[href]")
        .evaluateAll((all) =>
          all
            .filter((control) => control.getClientRects().length > 0)
            .map((control) => control.getAttribute("aria-label") ?? control.textContent?.trim()),
        );
      expect(shown).toEqual(["More item actions"]);
      const centre = (box: { y: number; height: number } | null) => (box ? box.y + box.height / 2 : Number.NaN);
      const menu = await head.getByRole("button", { name: "More item actions" }).boundingBox();
      const name = await head.locator("h2").boundingBox();
      expect(Math.abs(centre(menu) - (name ? name.y + 11 : Number.NaN))).toBeLessThan(12);
      const foot = tab.locator('[data-k2-part="Pane"][data-detail] [data-foot-fixed]');
      expect(await foot.getByRole("button").allTextContents()).toEqual(["Comment", "Take over", "Mark complete"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone an open task has a foot with Comment and Mark complete; Comment goes to the comment field", async () => {
    const { context, tab, errors } = await open(phone, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const foot = tab.locator('[data-k2-part="Pane"][data-detail] [data-foot-fixed]');
      await foot.waitFor();
      // the claim stands between them on the phone, where the head has no row of deeds (coordinator review 29.11.)
      expect(await foot.getByRole("button").allTextContents()).toEqual(["Comment", "Take over", "Mark complete"]);
      // the foot's Mark complete is the one on the phone: the head's floats (`floats`, mockup v6 frame "task" at 390)
      const shown = tab
        .locator('[data-k2-part="Pane"][data-detail]')
        .getByRole("button", { name: "Mark complete" })
        .filter({ visible: true });
      expect(await shown.count()).toBe(1);
      const box = await foot.boundingBox();
      expect(box && Math.abs(box.y + box.height - 844) <= 2).toBe(true);
      await foot.getByRole("button", { name: "Comment" }).click();
      await tab.waitForFunction(() => document.activeElement?.closest('[aria-label="Add comment"]') !== null);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
    const wideOpen = await open(wide, "/app/spaces/Space1?view=list&item=Item05");
    try {
      await wideOpen.tab.locator(".it-dhead").waitFor();
      await wideOpen.tab.locator("[data-foot-fixed]").waitFor({ state: "hidden" });
      // at 1440 Mark complete stands once, in the head's bar on the tint
      const wideShown = wideOpen.tab
        .locator('[data-k2-part="Pane"][data-detail]')
        .getByRole("button", { name: "Mark complete" })
        .filter({ visible: true });
      expect(await wideShown.count()).toBe(1);
      expect(await wideShown.evaluate((button) => button.closest('.it-dhead [data-k2-part="Bar"]') !== null)).toBe(true);
    } finally {
      await wideOpen.context.close();
    }
  }, 60_000);

  // The frame's checklist (item.port.css): its head says done of all ("2/4") with a bar of its progress, the subtasks
  // stand as rows of the section, and a writer adds one in the field under them.
  test("an open task's checklist is the frame's section: progress in its head, rows, the field to add", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      const section = detail.locator('.it-sec[aria-label="Checklist"]');
      await section.waitFor();
      expect(await section.locator("h3").evaluate((head) => head.firstChild?.textContent)).toBe("Checklist");
      expect(await section.getByPlaceholder("Add subtask…").count()).toBe(1);
      expect(await detail.locator('[data-k2-part="Section"][aria-label="Checklist"]').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The frame's links and attachments (item.port.css): each a section of the open item with its count and its deeds in
  // its head ("Add link", "Link Cloud resource"; "Add image or video").
  test("an open task's links and attachments are the frame's sections with their deeds in their heads", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      const links = detail.locator('.it-sec[aria-label="Links"]');
      await links.waitFor();
      expect(await links.locator("h3 .it-sh-act").getByRole("button").allTextContents()).toEqual(["Add link", "Link Cloud resource"]);
      const attachments = detail.locator('.it-sec[aria-label="Attachments"]');
      expect(await attachments.locator("h3 .it-sh-act").getByRole("button", { name: "Add image or video" }).count()).toBe(1);
      expect(await detail.locator('[data-k2-part="Section"]:is([aria-label="Links"], [aria-label="Attachments"])').count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The frame's comments, history and the quiet sections at the end (item.port.css): the composer with its own foot
  // ("Post comment"), the history behind "Show history", More about and who has access as sections of the same form.
  test("an open task's comments, history and More about are the frame's sections", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item05");
    try {
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      const comments = detail.locator('.it-sec[aria-label="Comments"]');
      await comments.waitFor();
      expect(await comments.locator(".it-composer .it-cf").getByRole("button", { name: "Post comment" }).count()).toBe(1);
      const history = detail.locator('.it-sec[aria-label="History"]');
      expect(await history.locator("h3").getByRole("button", { name: "Show history" }).count()).toBe(1);
      await detail.getByRole("button", { name: "More about this task" }).waitFor();
      expect(await detail.locator('[data-k2-part="Section"]').count()).toBe(0);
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
          (button) => button.textContent?.trim() === "Post comment" && button.disabled,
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
      for (const label of ["Checklist", "Links", "Attachments", "Comments", "History"]) {
        const section = detail.locator(`.it-sec[aria-label="${label}"]`);
        expect(await section.count()).toBe(1);
        expect([label, await section.getAttribute("data-port")]).toEqual([label, ""]);
        expect([label, await section.evaluate((element) => element.closest("[data-k2-canvas]") !== null)]).toEqual([label, true]);
      }
      await tab.goto(new URL("/app/spaces/Space1?view=list&item=Item06&mail", tab.url()).href);
      const invitations = tab.locator('[data-k2-part="Pane"][data-detail] .it-sec[aria-label="Invitations"]');
      await invitations.waitFor();
      expect(await invitations.getAttribute("data-port")).toBe("");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The frame "event" (coordinator review 29.11.): When, Participants (faces and how many) and Status in one row, When as
  // the frame writes it ("Tue 1 Dec, 13:00–14:00": no year, no length); Properties start with the place; History and
  // "More about this event" leave the default view and stay one step away in "…" (who has access too: detail-access.behavior).
  test("1440: an open event reads as the frame: its facts, its properties, and its history behind the menu", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item06");
    try {
      const detail = tab.locator('[data-k2-part="Pane"][data-detail]');
      const facts = detail.locator(".it-dfacts > div");
      await facts.first().waitFor();
      expect(await facts.locator("dt").allTextContents()).toEqual(["When", "Participants", "Status"]);
      const tops = await facts.evaluateAll((all) => all.map((fact) => Math.round(fact.getBoundingClientRect().top)));
      expect(new Set(tops).size).toBe(1);
      const when = (await facts.nth(0).locator("dd").textContent())?.trim() ?? "";
      expect(when).toMatch(/\d{1,2}:\d{2}–\d{1,2}:\d{2}$/);
      expect(when).not.toContain("2026");
      expect(when).not.toContain("·");
      expect((await facts.nth(1).locator("dd").textContent())?.trim()).toMatch(/2$/);
      expect(await detail.locator('.it-sec[aria-label="Properties"] dt').first().textContent()).toBe("Location");
      expect(await detail.locator('.it-sec[aria-label="History"]').count()).toBe(0);
      expect(await detail.locator('.it-sec[aria-label="More about this event"]').count()).toBe(0);
      await detail.getByRole("button", { name: "More item actions" }).first().click();
      await tab.getByRole("menuitem", { name: "Show details, access and history" }).click();
      await detail.locator('.it-sec[aria-label="History"]').waitFor();
      await detail.locator('.it-sec[aria-label="More about this event"]').waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The frame "event": an open event's invitations are a section of the same form, the ways to prepare an invitation in
  // its head, where the invitation stands and the people invited as rows.
  test("an open event's invitations are the frame's section with Prepare invitation in its head", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list&item=Item06&mail");
    try {
      const section = tab.locator('[data-k2-part="Pane"][data-detail] .it-sec[aria-label="Invitations"]');
      await section.waitFor();
      expect(await section.locator("h3 .it-sh-act").getByRole("button", { name: "Prepare invitation" }).count()).toBe(1);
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

  // Head rule (maintainer, 29.11.): a head stands only for real value. A Space's head holds its views, the list's
  // filters and order, its people and its menu; no search field and no New task. New task stands at the top of the
  // Spaces sidebar and opens the form; the Space's menu keeps the ways to create from a template and the search in the Space.
  test("the Space's head holds no search and no New task; the sidebar's New task opens the form", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=list");
    try {
      const head = tab.locator('[data-k2-part="Pane"]:not([data-detail])').first().locator(':scope > [data-slot="head"]');
      await head.locator('[data-k2-part="Tabs"]').waitFor();
      expect(await head.locator('input[type="search"], [data-k2-part="Input"][data-search]').count()).toBe(0);
      expect(await head.locator('[aria-label="New task"]').count()).toBe(0);
      expect(await head.getByText("New task").count()).toBe(0);
      await head.getByRole("button", { name: "Space menu" }).click();
      const search = tab.getByRole("menuitem", { name: /Search in/ });
      await search.waitFor();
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
  // open item is its own page with back, its head and Mark complete in its foot, and the list's action leaves with the list.
  test("on the phone the list's New task floats over the list, leaves while an item is open, and comes back with the list", async () => {
    const { context, tab, errors } = await open(phone, "/app/spaces/Space1?view=list");
    try {
      const fab = tab.locator(".k2-fab");
      await fab.waitFor({ state: "visible" });
      await tab.getByRole("link", { name: "Count stock on shelf B" }).click();
      await tab.waitForURL(/item=Item05/);
      await tab.locator('[data-k2-part="Pane"][data-detail] [data-foot-fixed]').getByRole("button", { name: "Mark complete" }).waitFor();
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
            text: current.textContent?.trim(),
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
            text: element.textContent?.trim(),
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

for (const [id, label] of [
  ["Item05", "deadline"],
  ["Item03", "estimate"],
] as const)
  test(`saving an unchanged ${label} keeps it and invalid input cannot write`, async () => {
    const writes: unknown[] = [];
    const { tab, context } = await open(wide, "/app/spaces/Space1?view=list&item=" + id, "usual", {
      api: (_url, route) => {
        if (route.request().method() === "PATCH") {
          writes.push(route.request().postDataJSON());
          return {};
        }
      },
    });
    try {
      const button =
        label === "deadline"
          ? tab.locator(".it-dfacts dd button").first()
          : tab.locator('.it-sec[aria-label="Properties"] dt').filter({ hasText: "Estimate" }).locator("..").getByRole("button");
      await button.click();
      const panel = tab.locator('[data-k2-part="Popover"]');
      const save = panel.getByRole("button", { name: "Save", exact: true });
      await save.click();
      await settled(tab);
      expect(writes).toEqual([]);
      await button.click();
      const input = panel.locator(label === "deadline" ? '[data-k2-part="TimeInput"] input[type="text"]' : 'input[type="number"]');
      await input.fill(label === "deadline" ? "99:99" : "1.5");
      await input.blur();
      if (label === "deadline") await save.click();
      else expect(await save.isDisabled()).toBe(true);
      expect(await input.isVisible()).toBe(true);
      expect(writes).toEqual([]);
      if (label === "deadline") {
        await input.fill("");
        await save.click();
      } else await panel.getByRole("button", { name: "Clear" }).click();
      await settled(tab);
      expect(writes).toEqual([label === "deadline" ? { deadline: "2026-10-15" } : { estimatedDurationMinutes: null }]);
    } finally {
      await context.close();
    }
  }, 60000);
test("all-day detail stops on the last included day", async () => {
  const { tab, context } = await open(wide, "/app/spaces/Space1?view=list&item=Cal002");
  try {
    const when = await tab.locator(".it-dfacts dd").first().innerText();
    expect(when).toContain("22");
    expect(when).toContain("23");
    expect(when).not.toContain("24");
  } finally {
    await context.close();
  }
}, 60000);
test("the comment follows its task through the detail pager", async () => {
  const { tab, context } = await open(wide, "/app/spaces/Space1?view=list&item=Item01");
  try {
    const field = tab.locator(".it-composer .k2-mdfield");
    await field.getByRole("textbox").focus();
    await tab.keyboard.type("Keep my comment");
    await field.locator(".cm-content").waitFor();
    await tab.getByRole("button", { name: "Next task" }).click();
    await tab.waitForURL((url) => url.searchParams.get("item") !== "Item01" && url.searchParams.has("item"));
    expect(await field.innerText()).not.toContain("Keep my comment");
    await tab.getByRole("button", { name: "Previous task" }).click();
    await tab.waitForURL((url) => url.searchParams.get("item") === "Item01");
    expect(await field.innerText()).toContain("Keep my comment");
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
    await tab.getByRole("button", { name: "Edit item", exact: true }).click();
    const dialog = tab.getByRole("dialog");
    const input = dialog.locator('[data-k2-part="TimeInput"] input[type="text"]').first();
    await input.fill("99:99");
    await dialog.getByRole("button", { name: "Save Item", exact: true }).click();
    expect(await input.getAttribute("aria-invalid")).toBe("true");
    expect(await input.inputValue()).toBe("99:99");
    expect(writes).toEqual([]);
  } finally {
    await context.close();
  }
}, 60000);
