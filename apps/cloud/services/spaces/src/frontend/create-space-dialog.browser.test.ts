import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Locator, Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../packages/ui/test/dialog-small-window";
import { createScreenBrowser, phone, type View, wide } from "../../test/v2-screen-browser";
import { OVERVIEW_NOW } from "./overview.fixture";

// "New space" on the Spaces home: what each starter sends, that nothing moves, and what a refusal leaves.
const screen = createScreenBrowser(resolve(import.meta.dir, "overview.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

type Answer = { status: number; json: unknown } | "offline";
const open = async (view: View, answers: Answer[] = []) => {
  const sent: Record<string, unknown>[] = [];
  const page = await screen.open(view, "/app/spaces", {
    pages: ["/app/spaces", "/app/spaces/SpaceN1"],
    now: OVERVIEW_NOW,
    api: async (url, route) => {
      if (url.pathname !== "/api/spaces" || route.request().method() !== "POST") return undefined;
      sent.push(route.request().postDataJSON());
      const answer = answers.shift() ?? { status: 201, json: { id: "SpaceN1", name: "New" } };
      if (answer !== "offline") return Response.json(answer.json, { status: answer.status });
      // a connection that breaks: the route ends here, and no answer follows
      await route.abort();
      return new Promise(() => {});
    },
  });
  // a narrow window hides the sidebar with its plus, so nobody can press it there; the dialog must show all the same,
  // because a window can become narrow while it is open
  const opener = page.tab.getByRole("button", { name: "New space", includeHidden: true });
  const start = () => (view.touch ? opener.dispatchEvent("click") : opener.click());
  return { ...page, sent, opener, start };
};
const dialogOf = async (tab: Page) => {
  const dialog = tab.getByRole("dialog");
  await dialog.waitFor();
  await settled(tab);
  return dialog;
};
const card = (dialog: Locator, name: string) => dialog.getByRole("radio", { name: new RegExp(`^${name}`) });
const focused = (field: Locator) => field.evaluate((element) => element === document.activeElement);
/** Compares the places with the first ones; a field that took the focus may have scrolled the content, so it goes back. */
const stillFrom = async (dialog: Locator) => {
  const before = await dialogPlaces(dialog);
  return async (at: string) => {
    await dialog.locator(".k2-dialog-body").evaluate((body) => body.scrollTo(0, 0));
    expect({ at, ...(await dialogPlaces(dialog)) }).toEqual({ at, ...before });
  };
};

const starters = [
  ["Blank", { name: "Night shift", color: "#3b82f6", starter: "blank" }],
  [
    "Tasks",
    {
      name: "Task board",
      description: "Plan work with lists, kanban, deadlines, and assignees.",
      color: "#3b82f6",
      starter: "tasks",
    },
  ],
  [
    "Calendar",
    {
      name: "Event calendar",
      description: "Coordinate dated events, all-day work, and schedules.",
      color: "#8b5cf6",
      starter: "calendar",
    },
  ],
  [
    "Project",
    {
      name: "Project tracker",
      description: "Track delivery across statuses, owners, and priorities.",
      color: "#10b981",
      starter: "project",
    },
  ],
] as const;

for (const view of [wide, phone]) {
  test(`${view.name}: each starter of a new Space sends what it sent before, and choosing moves nothing`, async () => {
    for (const [name, body] of starters) {
      const { context, tab, sent, visited, errors, start } = await open(view);
      try {
        await start();
        const dialog = await dialogOf(tab);
        expect(await card(dialog, "Blank").isChecked()).toBe(true);
        const still = await stillFrom(dialog);
        for (const [other] of starters) {
          await card(dialog, other).check();
          await still(other);
        }
        await card(dialog, name).check();
        if (name === "Blank") await dialog.getByRole("textbox", { name: "Name" }).fill("Night shift");
        await dialog.getByRole("button", { name: "Create" }).click();
        await tab.waitForURL(/\/app\/spaces\/SpaceN1$/);
        expect(sent).toEqual([body]);
        expect(visited.at(-1)).toBe("/app/spaces/SpaceN1");
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test(`${view.name}: a new Space without a name, or one the server refuses, keeps the input and moves nothing`, async () => {
    const { context, tab, sent, start } = await open(view, [
      { status: 403, json: { message: "You may not create spaces." } },
      { status: 500, json: { message: "" } },
      "offline",
    ]);
    try {
      await start();
      const dialog = await dialogOf(tab);
      const name = dialog.getByRole("textbox", { name: "Name" });
      const still = await stillFrom(dialog);
      await dialog.getByRole("button", { name: "Create" }).click();
      await dialog.getByText("Enter a name for the space.", { exact: true }).waitFor();
      expect(await focused(name)).toBe(true);
      expect(await name.getAttribute("aria-invalid")).toBe("true");
      await still("no name");
      expect(sent).toEqual([]);
      await card(dialog, "Project").check();
      await name.fill("Night shift");
      await dialog.getByRole("textbox", { name: "Description" }).fill("One\ntwo\nthree\nfour");
      expect(await dialog.getByText("Enter a name for the space.").count()).toBe(0);
      await still("typed");
      for (const says of [
        "Creating the space failed. You may not create spaces.",
        "Creating the space failed. Try again.",
        "Creating the space failed. Try again.",
      ]) {
        const count = sent.length;
        await dialog.getByRole("button", { name: "Create" }).click();
        while (sent.length === count) await settled(tab);
        await dialog.getByText(says, { exact: true }).waitFor();
        await still(says);
        expect(await name.inputValue()).toBe("Night shift");
        expect(await card(dialog, "Project").isChecked()).toBe(true);
      }
      expect(await inSmallWindow(dialog)).toEqual({ buttons: true, end: true });
      await dialog.getByRole("button", { name: "Create" }).click();
      await tab.waitForURL(/\/app\/spaces\/SpaceN1$/);
      expect(sent).toHaveLength(4);
      expect(sent.at(-1)).toEqual({
        name: "Night shift",
        description: "One\ntwo\nthree\nfour",
        color: "#10b981",
        starter: "project",
      });
    } finally {
      await context.close();
    }
  }, 60_000);
}

test("the name of a new Space has the first focus, and the keyboard does what it did", async () => {
  const { context, tab, sent, opener, start } = await open(wide, [{ status: 500, json: {} }]);
  try {
    await start();
    let dialog = await dialogOf(tab);
    const name = () => dialog.getByRole("textbox", { name: "Name" });
    expect(await focused(name())).toBe(true);
    // the arrow keys choose a card, Enter there goes on to the name
    await card(dialog, "Blank").focus();
    await tab.keyboard.press("ArrowRight");
    expect(await card(dialog, "Tasks").isChecked()).toBe(true);
    await tab.keyboard.press("Enter");
    expect(await focused(name())).toBe(true);
    expect(sent).toEqual([]);
    // Enter in the name creates
    await tab.keyboard.press("Enter");
    await dialog.getByText("Creating the space failed. Try again.").waitFor();
    expect(sent).toHaveLength(1);
    // Escape and the page beside close it, also with something entered, and the opener has the focus again
    for (const leave of [
      () => tab.keyboard.press("Escape"),
      () => tab.mouse.click(5, 5),
      () => dialog.getByRole("button", { name: "Cancel" }).click(),
    ]) {
      await name().fill("Typed");
      await leave();
      await dialog.waitFor({ state: "detached" });
      await settled(tab);
      expect(await focused(opener)).toBe(true);
      await start();
      dialog = await dialogOf(tab);
    }
  } finally {
    await context.close();
  }
}, 60_000);
