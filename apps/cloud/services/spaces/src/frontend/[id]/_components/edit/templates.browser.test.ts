import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Locator } from "playwright";
import { launchHookMs, settled } from "../../../../../../../../../packages/ui/test/browser";
import { dialogPlaces } from "../../../../../../../../../packages/ui/test/dialog-places";
import { inSmallWindow } from "../../../../../../../../../packages/ui/test/dialog-small-window";
import { createScreenBrowser, phone, type View, wide } from "../../../../../test/v2-screen-browser";

// The templates in a Space's settings: what each rule for the dates sends, that nothing moves, and what a refusal leaves.
const screen = createScreenBrowser(resolve(import.meta.dir, "settings.browser-harness.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

type Answer = { status: number; json: unknown } | "offline";
/** The settings with the dialog open: a new event template, or with `stored` the Space's own one. */
const open = async (view: View, options: { locale?: string; answers?: Answer[]; others?: unknown[]; stored?: boolean } = {}) => {
  const sent: Record<string, unknown>[] = [];
  const answers = [...(options.answers ?? [])];
  const page = await screen.open(view, "/app/spaces/Space1/settings?tab=workflow", {
    pages: ["/app/spaces/Space1/settings"],
    now: "2026-10-14T08:00:00.000Z",
    state: options.stored ? "templates" : "",
    locale: options.locale,
    api: async (url, route) => {
      if (route.request().method() === "GET") return url.pathname.endsWith("/templates") ? (options.others ?? []) : undefined;
      sent.push(route.request().postDataJSON());
      const answer = answers.shift() ?? { status: 200, json: { id: "Tpl900" } };
      if (answer !== "offline") return Response.json(answer.json, { status: answer.status });
      // a connection that breaks: the route ends here, and no answer follows
      await route.abort();
      return new Promise(() => {});
    },
  });
  await (options.stored
    ? page.tab.locator('[data-k2-part="Row"]', { hasText: "Team meeting" }).locator("button.k2-row-open")
    : page.tab.getByRole("button", { name: "New event template" })
  ).click();
  const dialog = page.tab.getByRole("dialog");
  await dialog.waitFor();
  await settled(page.tab);
  return { ...page, sent, dialog };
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

for (const view of [wide, phone]) {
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
      const { context, dialog, sent, errors } = await open(view);
      try {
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
    const { context, dialog, sent } = await open(view, {
      others: [{ id: "Tpl002", kind: "event", name: "stand-up" }],
      answers: [
        { status: 409, json: { message: "A template with this name already exists" } },
        { status: 409, json: { message: "This Space already has the maximum number of templates of this kind" } },
        "offline",
      ],
    });
    try {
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
      await dialog.getByText("Saving the template failed. Your input stays. Try again.", { exact: true }).waitFor();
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

test("a stored template opens with its rule, and changing it keeps the rest", async () => {
  const { context, dialog, sent } = await open(wide, { locale: "de", stored: true });
  try {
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
