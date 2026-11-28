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

  // Each view lists its own rows, and its count says how many: Today is not For me without the agenda.
  for (const view of ["mine", "today", "upcoming"] as const)
    test(`the address ?view=${view} shows the rows of that view and a count that matches them`, async () => {
      const { context, tab, errors } = await open(wide, view === "mine" ? "/app/spaces" : `/app/spaces?view=${view}`);
      try {
        const label = { mine: "For me", today: "Today", upcoming: "Upcoming" }[view];
        const rows = tab.locator(
          `[data-k2-part="Pane"]:not([data-side]) [data-k2-part="List"][aria-label="${label}"] [data-k2-part="Row"]`,
        );
        const titles = await rows.evaluateAll((elements) => elements.map((element) => element.textContent ?? ""));
        const expected = overviewWorkFor(view).items.map((item) => item.title);
        expect(titles.length).toBe(expected.length);
        expected.forEach((title, index) => expect(titles[index]).toContain(title));
        // Every row of the work pane is the view's own or one of today's entries; nothing else lists work.
        const allRows = tab.locator('[data-k2-part="Pane"]:not([data-side]) [data-k2-part="List"] [data-k2-part="Row"]');
        const agenda = tab.locator('[data-k2-part="List"][aria-label="Today in your Spaces"] [data-k2-part="Row"]');
        expect(await allRows.count()).toBe(expected.length + (await agenda.count()));
        const current = tab.locator('[data-k2-part="Tabs"] [aria-current="page"] .k2-tab-count');
        expect(await current.first().textContent()).toBe(String(expected.length));
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }, 60_000);

  // Today's entries are rows of the same form and width as the work under them, each once and in the server's order.
  for (const view of [wide, phone])
    test(`${view.name}: For me shows today's entries as full-width rows above the work, each once`, async () => {
      const { context, tab, errors } = await open(view);
      try {
        const work = overviewWorkFor("mine");
        const listed = new Set(work.items.map((item) => item.shortId));
        const expected = (work.day?.agenda ?? []).filter((item) => !listed.has(item.shortId)).map((item) => item.title);
        expect(expected.length).toBeGreaterThan(0);
        const pane = tab.locator('[data-k2-part="Pane"]:not([data-side])');
        expect(await pane.locator('[data-k2-part="Tiles"]').count()).toBe(0);
        const agenda = pane.locator('[data-k2-part="List"][aria-label="Today in your Spaces"] [data-k2-part="Row"]');
        const titles = await agenda.evaluateAll((rows) => rows.map((row) => row.querySelector(".k2-row-title")?.textContent ?? ""));
        expect(titles).toEqual(expected);
        // each entry once on the screen
        for (const title of [...expected, ...work.items.map((item) => item.title)])
          expect(await pane.getByText(title, { exact: true }).count()).toBe(1);
        // one width: the entries reach from edge to edge of the pane like the work's rows
        const widths = await pane
          .locator('[data-k2-part="List"] [data-k2-part="Row"]')
          .evaluateAll((rows) => rows.map((row) => Math.round(row.getBoundingClientRect().width)));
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
      const workPane = tab.locator('[data-k2-part="Pane"]:not([data-side])');
      // the rows of entries, each a link to its item; the list's last row offers the next page
      const rows = workPane.locator('[data-k2-part="List"] [data-k2-part="Row"]:has(a[href*="item="])');
      expect(await workPane.locator('[data-k2-part="List"] [data-k2-part="Row"]').last().textContent()).toContain("5 of 2,468 shown");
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

  // The Cloud shell's phone bar has the one search: it marks the page (`data-k2-host-search`) and opens the head's
  // search field from there. The head's own search then gives way, so the phone shows one search, never two.
  test("on the phone under the shell the head offers no second search, and the shell reaches the head's field", async () => {
    const { context, tab, errors } = await open(phone, "/app/spaces", "worst");
    try {
      await tab.evaluate(() => document.body.setAttribute("data-k2-host-search", ""));
      const searches = await tab.evaluate(() => {
        const head = document.querySelector('[data-k2-workspace] > .k2-ws-main > [data-slot="head"]')!;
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
      expect(searches).toEqual({ shown: 0, field: 1 });
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("Enter in the head's search opens the search of Spaces with its words", async () => {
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
      const field = tab.getByRole("searchbox", { name: "Search Spaces" });
      await field.click();
      await field.fill("inventory");
      await field.press("Enter");
      await tab.waitForFunction(() => document.querySelector<HTMLInputElement>("[data-search] > input")?.value === "");
      expect(opened).toEqual([{ scope: { appId: "spaces", label: "Spaces", icon: "ti ti-layout-kanban" }, query: "inventory" }]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("on the phone the activity stands below the work", async () => {
    const { context, tab, errors } = await open(phone);
    try {
      const workBox = await tab.locator('[data-k2-part="Pane"]:not([data-side])').boundingBox();
      const activityBox = await tab.locator('[data-k2-part="Pane"][data-side]').boundingBox();
      expect(workBox && activityBox && activityBox.y >= workBox.y + workBox.height - 1).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
