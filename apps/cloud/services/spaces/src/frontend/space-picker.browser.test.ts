import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { visibleCount } from "@k2b/ui/v2/testing";
import { launchHookMs } from "../../../../../../packages/ui/test/browser";
import { createScreenBrowser, phone, type View, wide } from "../../test/v2-screen-browser";
import { OVERVIEW_NOW, overviewWorkFor } from "./overview.fixture";

// Outside a Space, New task asks where it goes: a v2 dialog with a search of the Spaces the person may write in. The
// test stands in for the server on the Spaces home and answers space.browse and the picked Space's settings.
const screen = createScreenBrowser(resolve(import.meta.dir, "overview.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

const writable = ["Planning", "Night shift", "Warehouse", "Customer service"].map((name, index) => ({
  id: `SpcW0${index + 1}`,
  ref: { type: "spaces.space", id: `SpcW0${index + 1}` },
  name,
  description: null,
  permission: "write",
}));

const open = (view: View, browsed: string[], contexts: string[]) =>
  screen.open(view, "/app/spaces", {
    pages: ["/app/spaces"],
    now: OVERVIEW_NOW,
    api: (url, route) => {
      if (url.pathname === "/api/spaces/overview/work") return overviewWorkFor("mine");
      if (url.pathname === "/api/spaces/overview/activity") return { data: [], nextCursor: null };
      if (url.pathname === "/api/capabilities/v1/queries/spaces/space.browse") {
        const { input } = route.request().postDataJSON() as { input: { query: string; minimumPermission: string } };
        browsed.push(`${input.minimumPermission}:${input.query}`);
        return { data: writable.filter((space) => space.name.toLowerCase().includes(input.query.trim().toLowerCase())) };
      }
      const space = writable.find((entry) => url.pathname === `/api/spaces/${entry.id}/settings-context`);
      if (!space) return undefined;
      contexts.push(space.id);
      return {
        permission: "write",
        space: {
          id: space.id,
          name: space.name,
          description: null,
          color: "#3b82f6",
          columns: [{ id: "ColW1", spaceId: space.id, name: "To do", color: null, rank: "1024", isDone: false }],
          virtualColumns: [],
          tags: [],
          templates: [],
        },
      };
    },
  });

for (const view of [wide, phone]) {
  test(`${view.name}: New task asks for its Space in a search that narrows, says when nothing matches, and opens the form for the pick`, async () => {
    const browsed: string[] = [];
    const contexts: string[] = [];
    const { context, tab, errors } = await open(view, browsed, contexts);
    try {
      // the hidden copies (the drawer's on wide screens) have no role to Playwright, so this is the one in sight
      await tab.getByRole("button", { name: "New task", exact: true }).first().click();
      const dialog = tab.getByRole("dialog", { name: "Where should it go?" });
      await dialog.getByRole("option", { name: "Customer service" }).waitFor();
      expect(await visibleCount(dialog.getByRole("option"))).toBe(4);
      const field = dialog.getByRole("searchbox");
      expect(await field.getAttribute("placeholder")).toBe("Find a writable Space…");
      await field.fill("shift");
      await dialog.getByRole("option").filter({ hasNotText: "Night shift" }).first().waitFor({ state: "detached" });
      expect(await dialog.getByRole("option").allTextContents()).toEqual(["Night shift"]);
      await field.fill("zzz");
      await dialog.getByText("No matches.").waitFor();
      expect(await visibleCount(dialog.getByRole("option"))).toBe(0);
      await field.fill("ware");
      await dialog.getByRole("option", { name: "Warehouse" }).click();
      await tab.getByRole("dialog", { name: "New task" }).waitFor();
      expect(await tab.getByRole("dialog", { name: "Where should it go?" }).count()).toBe(0);
      // every search asks for Spaces the person may write in; the pick reads that Space's columns, nothing else
      expect(browsed).toEqual(["write:", "write:shift", "write:zzz", "write:ware"]);
      expect(contexts).toEqual(["SpcW03"]);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
}

test("Escape closes the search without a Space, and nothing else is read", async () => {
  const browsed: string[] = [];
  const contexts: string[] = [];
  const { context, tab, errors } = await open(wide, browsed, contexts);
  try {
    await tab.getByRole("button", { name: "New task", exact: true }).first().click();
    const dialog = tab.getByRole("dialog", { name: "Where should it go?" });
    await dialog.getByRole("option", { name: "Planning" }).waitFor();
    await tab.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    expect(await tab.getByRole("dialog").count()).toBe(0);
    expect(contexts).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
}, 60_000);
