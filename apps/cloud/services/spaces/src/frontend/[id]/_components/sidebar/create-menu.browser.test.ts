import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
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
      await tab.keyboard.press("Enter");
      expect(await tab.getByRole("menu").count()).toBe(0);
      const dialog = tab.getByRole("dialog");
      await dialog.waitFor();
      await settled(tab);
      expect(await dialog.getByRole("textbox", { name: /Title/ }).inputValue()).toBe("");
      await tab.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await settled(tab);
      expect(await trigger.evaluate((button) => button === document.activeElement)).toBe(true);
      expect(await trigger.boundingBox()).toEqual(before);
      await trigger.click();
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "More options", exact: true }).click();
      expect(await dialog.getByRole("combobox", { name: /Status/ }).textContent()).toContain("To do");
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "hidden" });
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
      await tab.keyboard.press("Enter");
      const dialog = tab.getByRole("dialog");
      await dialog.waitFor();
      await settled(tab);
      await dialog.getByRole("textbox", { name: /Title/ }).fill("Inventur");
      const field = dialog.locator(".k2-mdfield");
      expect(await field.getAttribute("data-state")).toBe("read");
      await field.getByRole("textbox", { name: "Description" }).click();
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

  test("the column plus opens a blank task and lets the author apply a template without leaving the dialog", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=kanban&templates");
    try {
      await tab.getByRole("button", { name: "New task in “To do”", exact: true }).click();
      const dialog = tab.getByRole("dialog");
      const templates = dialog.getByRole("radiogroup", { name: "Template" });
      await templates.waitFor();
      await dialog.locator("textarea[name=title]:focus").waitFor();
      const blank = templates.getByRole("radio", { name: "Blank" });
      expect(await blank.isChecked()).toBe(true);
      await blank.focus();
      await tab.keyboard.press("ArrowRight");
      await templates.getByRole("radio", { name: /Weekly report/, checked: true }).waitFor();
      expect(await dialog.getByRole("textbox", { name: /Title/ }).inputValue()).toBe("Weekly report");
      expect(await dialog.innerText()).toContain("3 checklist items");
      expect(errors).toEqual([]);
    } finally {
      await context.close();
    }
  }, 60_000);

  test("the title of a new task takes the focus, but not from someone who already went to another field", async () => {
    const { context, tab, errors } = await open(wide, "/app/spaces/Space1?view=kanban&templates");
    try {
      // The dialog and the title place the focus in frames of their own; the test draws them one by one.
      await tab.evaluate(() => {
        const page = window as Window & { nextFrame?: () => void };
        let waiting: FrameRequestCallback[] = [];
        window.requestAnimationFrame = (callback) => waiting.push(callback);
        page.nextFrame = () => {
          const due = waiting;
          waiting = [];
          for (const callback of due) callback(performance.now());
        };
      });
      const nextFrame = () => tab.evaluate(() => (window as Window & { nextFrame?: () => void }).nextFrame?.());
      const dialog = tab.getByRole("dialog");
      const focused = () => dialog.locator(":focus").evaluate((element) => element.getAttribute("name") ?? element.textContent);
      const create = tab.getByRole("button", { name: "New task in “To do”", exact: true });
      const blank = dialog.getByRole("radio", { name: "Blank" });

      await create.evaluate((button) => (button as HTMLElement).click());
      await blank.waitFor({ state: "attached" });
      await nextFrame();
      expect(await focused()).toBe("Task");
      for (let frame = 0; frame < 3; frame++) await nextFrame();
      expect(await focused()).toBe("title");

      await dialog.getByRole("button", { name: "Cancel", exact: true }).evaluate((button) => (button as HTMLElement).click());
      for (let frame = 0; frame < 3; frame++) await nextFrame();
      await dialog.waitFor({ state: "detached" });

      await create.evaluate((button) => (button as HTMLElement).click());
      await blank.waitFor({ state: "attached" });
      await nextFrame();
      await blank.evaluate((radio) => (radio as HTMLElement).focus());
      for (let frame = 0; frame < 3; frame++) await nextFrame();
      expect(await focused()).toBe("template");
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
