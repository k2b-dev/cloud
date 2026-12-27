import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Locator, Page } from "playwright";
import { launchHookMs, settled } from "../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../packages/ui/test/dialog-small-window";
import { createScreenBrowser, phone, type View, wide } from "../../test/v2-screen-browser";

// "New space" and the templates of a Space: what each choice sends, that nothing moves, and what a refusal leaves.
const screen = createScreenBrowser(resolve(import.meta.dir, "space-dialogs.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

type Answer = { status: number; json: unknown } | "offline";
const open = async (view: View, state: "" | "templates", options: { locale?: string; answers?: Answer[]; stored?: unknown[] } = {}) => {
  const sent: Record<string, unknown>[] = [];
  const answers = [...(options.answers ?? [])];
  const page = await screen.open(view, "/app/spaces", {
    pages: ["/app/spaces", "/app/spaces/SpaceN1"],
    now: "2026-10-14T08:00:00.000Z",
    state,
    locale: options.locale,
    api: async (url, route) => {
      if (route.request().method() === "GET") return url.pathname.endsWith("/templates") ? (options.stored ?? []) : undefined;
      sent.push(route.request().postDataJSON());
      const answer = answers.shift() ?? { status: 201, json: { id: "SpaceN1", name: "New" } };
      if (answer !== "offline") return Response.json(answer.json, { status: answer.status });
      // a connection that breaks: the route ends here, and the answer below reaches no one
      await route.abort();
      return new Promise(() => {});
    },
  });
  return { ...page, sent };
};
const dialogOf = async (tab: Page) => {
  const dialog = tab.getByRole("dialog");
  await dialog.waitFor();
  await settled(tab);
  return dialog;
};
const card = (dialog: Locator, name: string) => dialog.getByRole("radio", { name: new RegExp(`^${name}`) });
const status = (dialog: Locator) => dialog.locator(".k2-dialog-status").innerText();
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
      const { context, tab, sent, visited, errors } = await open(view, "");
      try {
        await tab.locator("#opener").click();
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
    const { context, tab, sent } = await open(view, "", {
      answers: [{ status: 403, json: { message: "You may not create spaces." } }, { status: 500, json: { message: "" } }, "offline"],
    });
    try {
      await tab.locator("#opener").click();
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

  test(`${view.name}: a template's dates are cards, each with what it needs in the same place`, async () => {
    for (const [name, needs, rule] of [
      ["No date", async () => {}, { type: "none" }],
      [
        "Weekdays",
        async (dialog: Locator) => {
          await dialog.getByRole("checkbox", { name: "Thursday" }).check();
          await dialog.getByRole("checkbox", { name: "Monday" }).check();
        },
        // in the order they were chosen, as before
        { type: "weekdays", weekdays: ["TH", "MO"] },
      ],
      [
        "In days",
        async (dialog: Locator) => dialog.getByRole("spinbutton", { name: "Days from today" }).fill("14"),
        { type: "offset", days: 14 },
      ],
    ] as const) {
      const { context, tab, sent, errors } = await open(view, "templates");
      try {
        await tab.getByRole("button", { name: "New event template" }).click();
        const dialog = await dialogOf(tab);
        expect(await card(dialog, "No date").isChecked()).toBe(true);
        const still = await stillFrom(dialog);
        for (const other of ["Weekdays", "In days", "No date", name]) {
          await card(dialog, other).check();
          await still(other);
        }
        await needs(dialog);
        await still(`${name} filled in`);
        await dialog.getByRole("textbox", { name: "Name" }).fill("Stand-up");
        await dialog.getByRole("button", { name: "Create template" }).click();
        await dialog.waitFor({ state: "detached" });
        expect(sent).toEqual([
          {
            kind: "event",
            name: "Stand-up",
            icon: "ti ti-calendar-event",
            title: "",
            description: null,
            priority: null,
            tagIds: [],
            assigneeIds: [],
            assignCreator: false,
            checklist: [],
            estimatedDurationMinutes: null,
            location: null,
            url: null,
            allDay: false,
            durationMinutes: null,
            timeOfDay: null,
            dateRule: rule,
          },
        ]);
        expect(errors).toEqual([]);
      } finally {
        await context.close();
      }
    }
  }, 60_000);

  test(`${view.name}: a template that cannot be saved says so at its field or in the foot and keeps the input`, async () => {
    const { context, tab, sent } = await open(view, "templates", {
      stored: [{ id: "Tpl002", kind: "event", name: "stand-up" }],
      answers: [
        { status: 409, json: { message: "A template with this name already exists" } },
        { status: 409, json: { message: "This Space already has the maximum number of templates of this kind" } },
        "offline",
      ],
    });
    try {
      await tab.getByRole("button", { name: "New event template" }).click();
      const dialog = await dialogOf(tab);
      const save = () => dialog.locator('[data-slot="foot"] .k2-btn[data-variant="primary"]').click();
      const name = dialog.getByRole("textbox", { name: "Name" });
      const still = await stillFrom(dialog);
      await save();
      await dialog.getByText("Name is required", { exact: true }).waitFor();
      expect(await focused(name)).toBe(true);
      await still("no name");
      await name.fill("Stand-up");
      await card(dialog, "Weekdays").check();
      await save();
      expect(await dialog.getByText("Choose at least one weekday.", { exact: true }).count()).toBe(1);
      expect(await focused(dialog.getByRole("checkbox", { name: "Monday" }))).toBe(true);
      await still("no weekday");
      await dialog.getByRole("checkbox", { name: "Tuesday" }).check();
      const url = dialog.getByRole("textbox", { name: "URL" });
      await url.fill("not an address");
      await save();
      expect(await focused(url)).toBe(true);
      expect(await url.getAttribute("aria-invalid")).toBe("true");
      await still("no address");
      await url.fill("https://example.com/room");
      expect(sent).toEqual([]);
      await save();
      await dialog.getByText("A template with this name already exists.", { exact: true }).waitFor();
      expect(await focused(name)).toBe(true);
      await still("name taken");
      await name.fill("Stand-up north");
      await save();
      await dialog.getByText("This Space already has the maximum number of templates of this kind").waitFor();
      expect(await status(dialog)).toContain("maximum number");
      await save();
      await dialog.getByText("The template could not be saved. Your input stays.", { exact: true }).waitFor();
      await still("offline");
      expect(await inSmallWindow(dialog)).toEqual({ buttons: true, end: true });
      await save();
      await dialog.waitFor({ state: "detached" });
      expect(sent).toHaveLength(4);
      expect(sent.at(-1)).toMatchObject({
        name: "Stand-up north",
        url: "https://example.com/room",
        dateRule: { type: "weekdays", weekdays: ["TU"] },
      });
    } finally {
      await context.close();
    }
  }, 60_000);
}

test("the name of a new Space has the first focus, and the keyboard does what it did", async () => {
  const { context, tab, sent } = await open(wide, "", { answers: [{ status: 500, json: {} }] });
  try {
    const opener = tab.locator("#opener");
    await opener.click();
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
      await opener.click();
      dialog = await dialogOf(tab);
    }
  } finally {
    await context.close();
  }
}, 60_000);

test("a stored template opens with its rule, and changing it keeps the rest", async () => {
  const { context, tab, sent } = await open(wide, "templates", { locale: "de" });
  try {
    await tab.locator('[data-k2-part="Row"] button.k2-row-open').click();
    const dialog = await dialogOf(tab);
    expect(await card(dialog, "In X Tagen").isChecked()).toBe(true);
    expect(await dialog.getByRole("spinbutton", { name: "Tage ab heute" }).inputValue()).toBe("3");
    await card(dialog, "Kein Datum").check();
    await dialog.getByRole("button", { name: "Speichern" }).click();
    await dialog.waitFor({ state: "detached" });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ name: "Team meeting", timeOfDay: "09:00", durationMinutes: 60, dateRule: { type: "none" } });
    expect(sent[0]).not.toHaveProperty("kind");
  } finally {
    await context.close();
  }
}, 60_000);
