import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs, settled } from "../../../ui/test/browser";
import { createScreenBrowser, layoutProblems, narrow, phone, type View, wide } from "../../test/v2-screen-browser";
import { OVERVIEW_NOW, overviewWorkFor } from "./overview.fixture";

// The Spaces home on v2: the work of a view, what changed lately, the Spaces in the sidebar and a new Space. The test
// stands in for the server: the page renders invented data, and the overview API answers from the same sample.
const screen = createScreenBrowser(resolve(import.meta.dir, "overview.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

const work = (view: "mine" | "today" | "upcoming") => {
  const answer = overviewWorkFor(view);
  return { ...answer, items: answer.items.map((item) => ({ ...item, title: `${item.title} (${view})` })) };
};
const created: unknown[] = [];
const completions: string[] = [];
const open = (view: View, address = "/app/spaces", state = "") =>
  screen.open(view, address, {
    pages: ["/app/spaces", "/app/spaces/SpaceN1"],
    now: OVERVIEW_NOW,
    state,
    api: (url, route) => {
      if (url.pathname === "/api/spaces/overview/work") {
        const view = url.searchParams.get("view");
        return work(view === "today" || view === "upcoming" ? view : "mine");
      }
      if (url.pathname === "/api/spaces/overview/activity") return { data: [], nextCursor: null };
      if (url.pathname.endsWith("/completed") && route.request().method() === "POST") {
        completions.push(`${url.pathname} ${JSON.stringify(route.request().postDataJSON())}`);
        return {};
      }
      if (url.pathname === "/api/spaces" && route.request().method() === "POST") {
        created.push(route.request().postDataJSON());
        return Response.json(
          {
            id: "SpaceN1",
            name: "Night shift",
            description: null,
            color: "#3b82f6",
            icalToken: null,
            createdAt: "2026-10-15T07:00:00.000Z",
            updatedAt: "2026-10-15T07:00:00.000Z",
          },
          { status: 201 },
        );
      }
      return undefined;
    },
  });

describe("the Spaces home on v2", () => {
  for (const view of [wide, narrow, phone])
    for (const state of ["", "worst"])
      test(`${view.name}${state ? " worst case" : ""}: keeps the v2 rules`, async () => {
        const { context, tab, errors } = await open(view, "/app/spaces", state);
        try {
          expect(await layoutProblems(tab)).toEqual([]);
          expect(await tab.locator('[data-k2-part="Loading"]').count()).toBe(0);
          expect(errors).toEqual([]);
        } finally {
          await context.close();
        }
      }, 60_000);

  test("a view opens in place, keeps its address, and Back returns", async () => {
    const { context, tab, errors, visited } = await open(wide);
    try {
      await tab.getByRole("link", { name: /^Today/ }).click();
      await tab.waitForURL(/view=today/);
      await tab.getByText("Stand-up at ramp 1 (today)").waitFor();
      await tab.goBack();
      await tab.waitForFunction(() => !location.search.includes("view="));
      // Back shows "For me" again, freshly loaded (the API marks the rows with their view).
      await tab.getByText("Clear out shelf B (mine)", { exact: true }).waitFor();
      expect(await tab.getByText("Stand-up at ramp 1 (today)").count()).toBe(0);
      // the page itself never loaded again
      expect(visited).toEqual(["/app/spaces"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // Each view lists its own rows, and its count says how many; the rows stand in groups by when, each row once.
  for (const view of ["mine", "today", "upcoming"] as const)
    test(`the address ?view=${view} shows the rows of that view and a count that matches them`, async () => {
      const { context, tab, errors } = await open(wide, view === "mine" ? "/app/spaces" : `/app/spaces?view=${view}`);
      try {
        // every row of the view once (For me on the web lists the reader's tasks and events), by the title its link carries
        const titles = await tab.locator(".xp-lpane .xp-it .xp-t").allTextContents();
        const expected = overviewWorkFor(view).items.map((item) => item.title);
        expect([...titles].sort()).toEqual([...expected].sort());
        const current = tab.locator('[data-k2-part="Tabs"] [aria-current="page"] .k2-tab-count');
        expect(await current.first().textContent()).toBe(String(expected.length));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // Approved mockup v6 (frame "home"): no figure above the work, its groups in the order of time, every row full width.
  for (const view of [wide, phone])
    test(`${view.name}: For me stands in groups by when, without a figure, each row full width and once`, async () => {
      const { context, tab, errors } = await open(view);
      try {
        const pane = tab.locator(".xp-lpane");
        expect(await pane.locator('[data-k2-part="Cells"], [data-k2-part="Tiles"], [data-k2-part="Spark"]').count()).toBe(0);
        // a group is named by its head's first words (the count and the day follow)
        const groups = await pane
          .locator(".xp-grp > .xp-gh")
          .evaluateAll((all) => all.map((each) => each.firstChild?.textContent?.trim() ?? ""));
        const order = ["Overdue", "Today", "This week", "Later"];
        expect(groups.length).toBeGreaterThan(1);
        expect(groups).toEqual(order.filter((name) => groups.includes(name)));
        for (const item of overviewWorkFor("mine").items) expect(await pane.getByText(item.title, { exact: true }).count()).toBe(1);
        const widths = await pane.locator(".xp-it").evaluateAll((all) => all.map((row) => Math.round(row.getBoundingClientRect().width)));
        expect(new Set(widths).size).toBe(1);
        expect(widths[0]).toBe(Math.round((await pane.boundingBox())?.width ?? 0));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // A count above one page is not a dead end: "Load more" adds the next page below the rows, and the bar leaves once the
  // server says no page follows. Every row stays once.
  test("worst case: Load more adds the view's next page until the list holds every row", async () => {
    const offsets: string[] = [];
    const { context, tab, errors } = await screen.open(wide, "/app/spaces?view=today", {
      pages: ["/app/spaces"],
      now: OVERVIEW_NOW,
      state: "worst",
      api: (url) => {
        if (url.pathname === "/api/spaces/overview/activity") return { data: [], nextCursor: null };
        if (url.pathname !== "/api/spaces/overview/work") return undefined;
        offsets.push(url.searchParams.get("offset") ?? "");
        const first = overviewWorkFor("today", true);
        return {
          ...first,
          day: undefined,
          items: first.items.map((item) => ({ ...item, shortId: `${item.shortId}b`, title: `Later ${item.title}` })),
          nextOffset: null,
        };
      },
    });
    try {
      const workPane = tab.locator(".xp-lpane");
      // the rows of entries, each a link to its item; the work's last line offers the next page
      const rows = workPane.locator(".xp-it:has(a[href*='item='])");
      expect(await workPane.locator(".xp-more-w").textContent()).toContain("5 of 2,468 shown");
      const firstCount = overviewWorkFor("today", true).items.length;
      expect(await rows.count()).toBe(firstCount);
      await workPane.getByRole("button", { name: "Load more" }).click();
      await tab.getByText("Later Ü", { exact: true }).waitFor();
      expect(await rows.count()).toBe(firstCount * 2);
      expect(offsets).toEqual([String(firstCount)]);
      expect(await workPane.getByRole("button", { name: "Load more" }).count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a Space's menu pins it to the top, and Undo takes it back", async () => {
    const { context, tab, errors } = await open(wide);
    try {
      const nav = tab.locator('[data-k2-part="Nav"]');
      const spaceNames = () => nav.locator('a[href^="/app/spaces/Space"]').allTextContents();
      expect((await spaceNames())[0]).toContain("Planning");
      await nav.locator('a[href="/app/spaces/Space3"]').hover();
      await tab.getByRole("button", { name: /Trade fair 2026/ }).click();
      await tab.getByRole("menuitem", { name: "Pin Trade fair 2026" }).click();
      await tab.getByText("Pinned Trade fair 2026").waitFor();
      expect((await spaceNames())[0]).toContain("Trade fair 2026");
      await tab.getByRole("button", { name: "Undo" }).click();
      await settled(tab);
      expect((await spaceNames())[0]).toContain("Planning");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("New space asks for the name, creates the Space and opens it", async () => {
    const { context, tab, errors, visited } = await open(wide);
    try {
      await tab.getByRole("button", { name: "New space" }).click();
      const dialog = tab.getByRole("dialog", { name: "New space" });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Create" }).click();
      await dialog.getByText("Required.").waitFor();
      expect(created).toEqual([]);
      await dialog.getByRole("textbox", { name: "Name" }).fill("Night shift");
      await dialog.getByRole("button", { name: "Create" }).click();
      await tab.waitForURL(/\/app\/spaces\/SpaceN1$/);
      expect(created).toEqual([{ name: "Night shift", color: "#3b82f6", starter: "blank" }]);
      expect(visited.at(-1)).toBe("/app/spaces/SpaceN1");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // Head rule (maintainer, 29.11.): no search field in a head. The Cloud shell's phone bar has the one search; the head
  // offers none, neither a field nor a button.
  test("on the phone under the shell the head offers no search of its own", async () => {
    const { context, tab, errors } = await open(phone, "/app/spaces", "worst");
    try {
      await tab.evaluate(() => document.body.setAttribute("data-k2-host-search", ""));
      const searches = await tab.evaluate(() => {
        const head = document.querySelector('[data-k2-workspace] > div[data-k2-column] > [data-slot="head"]')!;
        const shown = (element: Element) => {
          const box = element.getBoundingClientRect();
          return box.width > 2 && box.height > 2;
        };
        return {
          shown: [...head.querySelectorAll('button:has(.ti-search), [data-k2-part="Input"][data-search]')].filter(shown).length,
          // what the shell's bar focuses (`@k2b/cloud/browser/page-search`)
          field: head.querySelectorAll('[data-k2-part="Input"][data-search] > input').length,
        };
      });
      expect(searches).toEqual({ shown: 0, field: 0 });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // Head rule: the sidebar's "Find a Space" filters the Spaces as the words come; Enter hands them to the Cloud search,
  // scoped to Spaces (it finds Spaces, tasks and events).
  test("Enter in the sidebar's Find a Space opens the search of Spaces with its words", async () => {
    const { context, tab, errors } = await open(wide);
    try {
      const opened: unknown[] = [];
      await tab.exposeFunction("recordSearch", (detail: unknown) => void opened.push(detail));
      await tab.evaluate(() =>
        window.addEventListener("cloud.search.open", (event) => {
          const request = (event as CustomEvent<{ options: unknown; accepted: boolean }>).detail;
          request.accepted = true;
          void (window as unknown as { recordSearch: (detail: unknown) => void }).recordSearch(request.options);
        }),
      );
      const field = tab.getByRole("searchbox", { name: "Find a Space" });
      await field.click();
      await field.fill("inventory");
      await field.press("Enter");
      // the words went on to the search; the sidebar shows all its Spaces again
      await tab.waitForFunction(
        () => document.querySelector<HTMLInputElement>('input[aria-label="Find a Space"], input[placeholder="Find a Space"]')?.value === "",
      );
      expect(opened).toEqual([{ scope: { appId: "spaces", label: "Spaces", icon: "ti ti-layout-kanban" }, query: "inventory" }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the work stands alone and the activity leaves, as the approved mockup shows", async () => {
    const { context, tab, errors } = await open(phone);
    try {
      await tab.locator(".xp-lpane .xp-it").first().waitFor({ state: "visible" });
      await tab.locator(".xp-aside").waitFor({ state: "hidden" });
      expect(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the keyboard reaches a row's tick, title and menu; Space ticks the task off, Enter opens the menu", async () => {
    const { context, tab, errors } = await open(wide);
    try {
      const row = tab.locator(".xp-it", { hasText: "Agree on the route plan for week 43" });
      const tick = row.getByRole("button", { name: "Complete “Agree on the route plan for week 43”" });
      await tick.focus();
      await tab.keyboard.press("Space");
      await row.locator('.xp-tick[aria-pressed="true"]').waitFor();
      expect(completions).toEqual(['/api/spaces/Space1/items/Item03/completed {"completed":true}']);
      // the row's actions show while the row holds the focus
      await tab.keyboard.press("Tab");
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("href"))).toBe("/app/spaces/Space1?item=Item03");
      await tab.waitForFunction(
        (element) => element !== null && getComputedStyle(element).opacity === "1",
        await row.locator(".xp-acts").elementHandle(),
      );
      await tab.keyboard.press("Tab");
      expect(await tab.evaluate(() => document.activeElement?.getAttribute("aria-label"))).toBe(
        "More actions for “Agree on the route plan for week 43”",
      );
      await tab.keyboard.press("Enter");
      await tab.getByRole("menuitem", { name: "Reopen" }).waitFor();
      await tab.keyboard.press("Escape");
      await tab.getByRole("menu").waitFor({ state: "detached" });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
