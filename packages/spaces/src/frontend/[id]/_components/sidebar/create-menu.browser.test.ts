import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs, settled } from "../../../../../../ui/test/browser";
import { createScreenBrowser, wide } from "../../../../../test/v2-screen-browser";
import { spaceOpener } from "../workspace/space-screen.browser-open";

const screen = createScreenBrowser(resolve(import.meta.dir, "../workspace/space-screen.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);
const open = spaceOpener(screen);

describe("Spaces create controls", () => {
  test("the column plus uses v2, opens by keyboard, restores focus on Escape and creates in that column", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=kanban");
    try {
      const trigger = tab.getByRole("button", { name: "New task in “To do”", exact: true });
      expect(await trigger.getAttribute("data-k2-part")).toBe("Button");
      const name = await trigger.getAttribute("aria-label");
      expect(name).toContain("To do");
      const before = await trigger.boundingBox();
      await trigger.focus();
      await tab.keyboard.press("ArrowDown");
      const menu = tab.getByRole("menu");
      await menu.waitFor();
      expect(await menu.getAttribute("data-k2-part")).toBe("Menu");
      expect(await trigger.boundingBox()).toEqual(before);
      await tab.keyboard.press("End");
      expect(await tab.getByRole("menuitem", { name: "Create template…" }).evaluate((entry) => entry === document.activeElement)).toBe(
        true,
      );
      await tab.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
      expect(await trigger.evaluate((button) => button === document.activeElement)).toBe(true);
      await tab.keyboard.press("Enter");
      await menu.waitFor();
      await tab.keyboard.press("Home");
      await tab.keyboard.press("Enter");
      const dialog = tab.getByRole("dialog");
      await dialog.waitFor();
      await settled(tab);
      expect(await dialog.getByRole("textbox", { name: /Title/ }).inputValue()).toBe("");
      await dialog.getByRole("button", { name: "More options", exact: true }).click();
      expect(await dialog.getByRole("combobox", { name: /Status/ }).textContent()).toContain("To do");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
      await trigger.click();
      await tab.getByRole("menuitem", { name: "Create template…" }).click();
      await tab.getByRole("dialog", { name: "New task template" }).waitFor();
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  // The description of a new task is written in the Markdown field of @k2b/editor: it reads as text until the first
  // edit, its editor comes in the same place, and what is written there is the description the task is created with.
  test("a new task's description is written in the Markdown field and created with the task", async () => {
    const created: unknown[] = [];
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=kanban", "usual", {
      api: (url, route) => {
        if (url.pathname !== "/api/spaces/Space1/items" || route.request().method() !== "POST") return undefined;
        created.push(route.request().postDataJSON());
        return Response.json({ message: "Not now" }, { status: 503 });
      },
    });
    try {
      const trigger = tab.getByRole("button", { name: "New task in “To do”", exact: true });
      await trigger.focus();
      await tab.keyboard.press("ArrowDown");
      await tab.getByRole("menu").waitFor();
      await tab.keyboard.press("Home");
      await tab.keyboard.press("Enter");
      const dialog = tab.getByRole("dialog");
      await dialog.waitFor();
      await settled(tab);
      await dialog.getByRole("textbox", { name: /Title/ }).fill("Inventur");
      const field = dialog.locator(".k2-mdfield");
      expect(await field.getAttribute("data-state")).toBe("read");
      await field.getByRole("button", { name: "Edit Description" }).click();
      await tab.keyboard.type("Count shelf B first.");
      await field.locator(".cm-content").waitFor();
      const create = tab.waitForRequest(
        (request) => request.method() === "POST" && new URL(request.url()).pathname === "/api/spaces/Space1/items",
      );
      await dialog.getByRole("button", { name: "Create Task", exact: true }).click();
      expect((await create).postDataJSON()).toEqual(expect.objectContaining({ title: "Inventur", description: "Count shelf B first." }));
      expect(created).toHaveLength(1);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("with templates the plus lays New and the templates side by side, each part under its heading with its sign", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=kanban&templates");
    try {
      await tab.getByRole("button", { name: "New task in “To do”", exact: true }).click();
      const menu = tab.locator('.k2-menu[data-columns="2"]');
      await menu.waitFor();
      await settled(tab);
      for (const name of ["New", "Templates"]) expect(await menu.getByRole("group", { name }).count()).toBe(1);
      expect(await menu.locator(".k2-mh-tile").count()).toBe(2);
      const tops = await menu
        .locator(":scope > .k2-mgroup")
        .evaluateAll((groups) => groups.map((group) => Math.round(group.getBoundingClientRect().top)));
      expect(new Set(tops).size).toBe(1);
      // the template's hint stands under its name, and Create template… is still there
      const weekly = menu.getByRole("menuitem", { name: /Weekly report/ });
      expect(await weekly.textContent()).toContain("checklist 3");
      await menu.getByRole("menuitem", { name: "Create template…" }).waitFor();
      // Right moves from New to the templates
      await menu.getByRole("menuitem", { name: "Blank task" }).focus();
      await tab.keyboard.press("ArrowRight");
      expect(await weekly.evaluate((entry) => entry === document.activeElement)).toBe(true);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("a reader sees no column create control", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=kanban&reader");
    try {
      expect(await tab.locator("[data-spaces-kanban-column-create]").count()).toBe(0);
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);
});
