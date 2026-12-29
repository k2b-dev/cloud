import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../../packages/ui/test/browser";
import type { SpaceItem, UpdateItem } from "../src/contracts";
import { sameRecurrence } from "../src/presentation/recurrence";
import { repetitionStaysError, spacesApiErrorMessage } from "../src/service/messages";
import { FORM_NOW, findPeople, people, scenes, TIME_ZONE, tags } from "./item-form-data";
import { createScreenBrowser, phone, wide } from "./v2-screen-browser";

/**
 * Two people change one item: this one in the form, the other one behind it. Saving the form changes on the server what
 * the person changed in it, and nothing else. Times are Berlin times.
 */
const screen = createScreenBrowser(resolve(import.meta.dir, "item-form-browser-fixture.tsx"));
beforeAll(screen.start, launchHookMs);
afterAll(screen.stop);

const conflict = (code: string) => Response.json({ code, message: "Changed" }, { status: 409 });
/** Someone else saved the item, and the page behind the open form shows it by now. */
const elsewhere = async (tab: Page, server: { item: SpaceItem }, item: SpaceItem) => {
  server.item = item;
  await tab.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent("item-changed", { detail }));
  }, item);
};
/** Opens the form over a stand-in server that keeps the item and applies a save as the real one does, or answers with `answer`. */
const withItem = async (
  state: string,
  run: (tab: Page, server: { item: SpaceItem; writes: UpdateItem[] }) => Promise<void>,
  {
    view = wide,
    locale = "de",
    answer,
  }: { view?: typeof wide; locale?: string; answer?: (body: UpdateItem, item: SpaceItem) => unknown } = {},
) => {
  const server = { item: scenes[state]!.item!, writes: [] as UpdateItem[] };
  const { context, tab, errors } = await screen.open(view, "/app/spaces/Space1", {
    pages: ["/app/spaces/Space1"],
    locale,
    state,
    now: FORM_NOW,
    api: (url, route) => {
      if (url.pathname.endsWith("/assignable-users")) return findPeople(url.searchParams.get("search") ?? "");
      if (route.request().method() !== "PATCH") return server.item;
      const body: UpdateItem = route.request().postDataJSON();
      server.writes.push(body);
      const answered = answer?.(body, server.item);
      if (answered) return answered;
      const {
        expectedTitle,
        expectedDescription,
        expectedRecurrence,
        addAssigneeIds = [],
        removeAssigneeIds = [],
        tagIds,
        assigneeIds,
        recurrence,
        ...fields
      } = body;
      if (expectedTitle !== undefined && expectedTitle !== server.item.title) return conflict("TITLE_CONFLICT");
      if (expectedDescription !== undefined && expectedDescription !== server.item.description) return conflict("DESCRIPTION_CONFLICT");
      if (expectedRecurrence !== undefined && !sameRecurrence(expectedRecurrence, server.item.recurrence, { timeZone: TIME_ZONE }))
        return conflict("RECURRENCE_CONFLICT");
      const ids = assigneeIds ?? (server.item.assignees ?? []).map(({ id }) => id);
      const kept = new Set([...ids, ...addAssigneeIds].filter((id) => !removeAssigneeIds.includes(id)));
      server.item = {
        ...server.item,
        ...fields,
        // The days taken out of a series stay: the form does not send them.
        ...(recurrence === undefined
          ? {}
          : { recurrence: recurrence && { ...recurrence, exdate: recurrence.exdate ?? server.item.recurrence?.exdate ?? [] } }),
        assignees: people.filter(({ id }) => kept.has(id)),
        ...(tagIds ? { tags: tags.filter(({ id }) => tagIds.includes(id)) } : {}),
      };
      return server.item;
    },
  });
  try {
    await tab.getByRole("dialog").waitFor();
    await run(tab, server);
    expect(errors).toEqual([]);
  } finally {
    await context.close();
  }
};
const field = (tab: Page, name: string) => tab.locator('[data-k2-part="Field"]').filter({ has: tab.getByText(name, { exact: true }) });
/** Writes a day or a time into a field for a moment. */
const write = async (tab: Page, name: string, part: "day" | "time", value: string) => {
  const input = field(tab, name)
    .locator('input:not([type="hidden"])')
    .nth(part === "day" ? 0 : 1);
  await input.fill(value);
  await input.press("Tab");
};
const save = async (tab: Page) => {
  await tab.getByRole("button", { name: "Speichern", exact: true }).click();
  await tab.getByRole("dialog").waitFor({ state: "detached" });
};

const pick = async (tab: Page, name: string, value: string) => {
  await field(tab, name).getByRole("combobox").click();
  await tab.getByRole("option", { name: value, exact: true }).click();
};
/** Picks entries of a list of chips; one that is there already goes. */
const toggle = async (tab: Page, name: string, ...values: string[]) => {
  const search = field(tab, name).getByRole("combobox");
  for (const value of values) {
    await search.fill(value);
    await tab.getByRole("option", { name: value, exact: true }).click();
  }
  await tab.keyboard.press("Escape");
};
const title = (tab: Page) => tab.locator('textarea[name="title"]');
const describeItem = async (tab: Page, words: string) => {
  const text = field(tab, "Beschreibung");
  await text.getByRole("textbox").focus();
  await text.locator(".cm-content").waitFor();
  await tab.keyboard.press("ControlOrMeta+A");
  await tab.keyboard.press("Delete");
  if (words) await tab.keyboard.insertText(words);
};
const wholeDays = (tab: Page) => tab.getByRole("switch", { name: "Ganztägig" }).press("Space");

type Change = { name: string; act: (tab: Page) => Promise<void>; body: UpdateItem };
const task = scenes["edit-task"]!.item!;
const event = scenes["edit-event"]!.item!;
const MARA = people[0]!;
const JONAS = people[10]!;
/** What both kinds have; `item` is the one the form opens. */
const shared = (item: SpaceItem): Change[] => [
  {
    name: "title",
    act: (tab) => title(tab).fill("Neuer Titel"),
    body: { title: "Neuer Titel", expectedTitle: item.title },
  },
  {
    name: "description",
    act: (tab) => describeItem(tab, "Neuer Text"),
    body: { description: "Neuer Text", expectedDescription: item.description },
  },
  { name: "status", act: (tab) => pick(tab, "Status", "Erledigt"), body: { columnId: "Col004" } },
  { name: "priority", act: (tab) => pick(tab, "Priorität", "Dringend"), body: { priority: "urgent" } },
  {
    name: "tags",
    act: (tab) => toggle(tab, "Tags", "Barrierefreiheit"),
    body: { tagIds: [...item.tags!.map(({ id }) => id), "Tag006"] },
  },
];
const taskChanges: Change[] = [
  ...shared(task),
  {
    name: "due date",
    act: (tab) => write(tab, "Fällig", "day", "12.01.2027"),
    body: { deadline: "2027-01-12T11:00:00.000Z" },
  },
  { name: "estimate", act: (tab) => tab.getByRole("button", { name: "2 Std." }).click(), body: { estimatedDurationMinutes: 120 } },
  {
    name: "people",
    act: (tab) => toggle(tab, "Zuständig", JONAS.displayName, MARA.displayName),
    body: { addAssigneeIds: [JONAS.id], removeAssigneeIds: [MARA.id] },
  },
];
const { startsAt, endsAt, allDay, recurrence } = event;
const placeChanges: Change[] = [
  { name: "location", act: (tab) => field(tab, "Ort").locator("input").fill("Halle 1"), body: { location: "Halle 1" } },
  {
    name: "link",
    act: (tab) => field(tab, "Link").locator("input").fill("https://meet.example.com/neu"),
    body: { url: "https://meet.example.com/neu" },
  },
];
/**
 * Start, end and whole days are one entry, and a new repetition brings them along; removing it goes alone. The repetition is only sent when the
 * person changed it; the one the form opened with always says which series the change means.
 */
const timeChanges = (known: UpdateItem["expectedRecurrence"]): Change[] => [
  {
    name: "end",
    act: (tab) => write(tab, "Ende", "time", "12:00"),
    body: { startsAt, endsAt: "2027-01-14T11:00:00.000Z", allDay, expectedRecurrence: known },
  },
  {
    name: "whole days",
    act: wholeDays,
    body: {
      startsAt: "2027-01-13T23:00:00.000Z",
      endsAt: "2027-01-14T23:00:00.000Z",
      allDay: true,
      expectedRecurrence: known,
    },
  },
  {
    name: "repetition",
    act: (tab) => pick(tab, "Wiederholen", "Jeden Tag"),
    body: {
      startsAt,
      endsAt,
      allDay,
      recurrence: {
        rrule: known ? "FREQ=DAILY;UNTIL=20270325T225959Z" : "FREQ=DAILY",
        dtstart: startsAt,
      },
      expectedRecurrence: known,
    },
  },
];
/** The repetition as the form read it. */
const seriesRule = { rrule: recurrence!.rrule, dtstart: recurrence!.dtstart };

/** The other person changes everything, also what the form of this kind does not show. */
const others: Partial<SpaceItem> = {
  columnId: "Col003",
  title: "Titel von jemand anderem",
  description: "Text von jemand anderem",
  location: "Halle 3",
  url: "https://meet.example.com/halle-3",
  deadline: "2027-02-01",
  priority: "low",
  tags: tags.slice(2, 4),
};
const othersTask: Partial<SpaceItem> = { ...others, estimatedDurationMinutes: 15 };
const othersEvent: Partial<SpaceItem> = {
  ...others,
  startsAt: "2027-01-20T09:00:00.000Z",
  endsAt: "2027-01-20T10:00:00.000Z",
  recurrence: { rrule: "FREQ=MONTHLY", dtstart: "2027-01-20T09:00:00.000Z", exdate: ["2027-02-20T09:00:00.000Z"] },
};
const without = (item: Partial<SpaceItem>, keys: string[]): Partial<SpaceItem> =>
  Object.fromEntries(Object.entries(item).filter(([key]) => !keys.includes(key)));

describe("the form saves what the person changed in it", () => {
  test("another due date leaves the description and the priority someone else changed meanwhile", async () => {
    await withItem("edit-task", async (tab, server) => {
      const theirs = { ...server.item, description: "Bitte mit der Übersetzung abstimmen.", priority: "low" as const };
      await elsewhere(tab, server, theirs);
      await write(tab, "Fällig", "day", "12.01.2027");
      await save(tab);
      expect(server.item).toEqual({ ...theirs, deadline: "2027-01-12T11:00:00.000Z" });
    });
  }, 30_000);

  for (const [kind, state, changes, meanwhile] of [
    ["a task", "edit-task", taskChanges, othersTask],
    ["an event", "edit-event-once", timeChanges(null), othersEvent],
    ["a series", "edit-event", [...shared(event), ...placeChanges, ...timeChanges(seriesRule)], othersEvent],
  ] as const)
    test(`${kind}: whatever one field changes, everything else stays as someone else left it`, async () => {
      for (const { name, act, body } of changes)
        await withItem(state, async (tab, server) => {
          const { expectedTitle, expectedDescription, expectedRecurrence, addAssigneeIds, removeAssigneeIds, tagIds, ...fields } = body;
          // A new time or repetition is only saved while the event repeats as this person saw it.
          const mine = [...Object.keys(fields), ...(tagIds ? ["tags"] : []), ...(expectedRecurrence === undefined ? [] : ["recurrence"])];
          const theirs: SpaceItem = {
            ...server.item,
            ...without(meanwhile, mine),
            // Another person came along, who stays whatever this one does to the list.
            assignees: [...server.item.assignees!, people[90]!],
          };
          await elsewhere(tab, server, theirs);
          await act(tab);
          await save(tab);
          expect({ name, writes: server.writes }).toEqual({ name, writes: [body] });
          const assignees = addAssigneeIds
            ? people.filter(({ id }) => [JONAS.id, people[20]!.id, people[90]!.id].includes(id))
            : theirs.assignees;
          expect({ name, item: server.item }).toEqual({
            name,
            item: {
              ...theirs,
              ...fields,
              ...(fields.recurrence ? { recurrence: { ...fields.recurrence, exdate: theirs.recurrence?.exdate ?? [] } } : {}),
              assignees,
              ...(tagIds ? { tags: tags.filter(({ id }) => tagIds.includes(id)) } : {}),
            } as SpaceItem,
          });
        });
    }, 90_000);

  test("changed people leave someone who joined and works on the task meanwhile, without a question", async () => {
    const { name, act, body } = taskChanges.find((change) => change.name === "people")!;
    const joined = people[90]!;
    await withItem("edit-task", async (tab, server) => {
      await elsewhere(tab, server, {
        ...server.item,
        assignees: [...server.item.assignees!, joined],
        claim: {
          id: "11111111-1111-4111-8111-111111111111",
          actor: { kind: "user", id: joined.id },
          displayName: joined.displayName,
          avatarHash: null,
          claimedAt: FORM_NOW,
        },
      });
      await act(tab);
      await save(tab);
      expect({ name, writes: server.writes }).toEqual({ name, writes: [body] });
    });
  }, 30_000);

  test("an emptied field is cleared, and no other one is sent", async () => {
    const [first, second] = task.tags!.map((tag) => tag.name) as [string, string];
    for (const { state, name, act, body } of [
      {
        state: "edit-task",
        name: "description",
        act: (tab: Page) => describeItem(tab, ""),
        body: { description: null, expectedDescription: task.description },
      },
      {
        state: "edit-task",
        name: "due date",
        act: async (tab: Page) => {
          await write(tab, "Fällig", "day", "");
          await write(tab, "Fällig", "time", "");
        },
        body: { deadline: null },
      },
      {
        state: "edit-task",
        name: "estimate",
        act: (tab: Page) => tab.locator('input[name="estimate"]').fill(""),
        body: { estimatedDurationMinutes: null },
      },
      { state: "edit-task", name: "priority", act: (tab: Page) => pick(tab, "Priorität", "Keine Priorität"), body: { priority: null } },
      { state: "edit-task", name: "tags", act: (tab: Page) => toggle(tab, "Tags", first, second), body: { tagIds: [] } },
      {
        state: "edit-task",
        name: "people",
        act: (tab: Page) => toggle(tab, "Zuständig", ...task.assignees!.map((person) => person.displayName)),
        body: { addAssigneeIds: [], removeAssigneeIds: task.assignees!.map((person) => person.id) },
      },
      { state: "edit-event", name: "location", act: (tab: Page) => field(tab, "Ort").locator("input").fill(""), body: { location: null } },
      { state: "edit-event", name: "link", act: (tab: Page) => field(tab, "Link").locator("input").fill(""), body: { url: null } },
      {
        state: "edit-event",
        name: "repetition",
        act: (tab: Page) => pick(tab, "Wiederholen", "Nie"),
        body: { recurrence: null, expectedRecurrence: seriesRule },
      },
      {
        state: "edit-event",
        name: "repetition and time",
        act: async (tab: Page) => {
          await pick(tab, "Wiederholen", "Nie");
          await write(tab, "Ende", "time", "12:00");
        },
        body: { startsAt, endsAt: "2027-01-14T11:00:00.000Z", allDay, recurrence: null, expectedRecurrence: seriesRule },
      },
    ])
      await withItem(state, async (tab, server) => {
        await act(tab);
        await save(tab);
        expect({ name, writes: server.writes }).toEqual({ name, writes: [body] });
      });
  }, 90_000);

  test("a field changed and changed back is not changed, and saving nothing closes the form without a request", async () => {
    const both = async (tab: Page, item: SpaceItem) => {
      await title(tab).fill("Etwas anderes");
      await title(tab).fill(item.title);
      await describeItem(tab, "Etwas anderes");
      await describeItem(tab, item.description!);
      await pick(tab, "Priorität", "Dringend");
      await pick(tab, "Priorität", item.priority ? "Hoch" : "Keine Priorität");
      for (let times = 0; times < 2; times++) {
        await toggle(tab, "Tags", "Barrierefreiheit");
        await toggle(tab, "Zuständig", MARA.displayName);
      }
    };
    for (const state of ["edit-task", "edit-event"])
      await withItem(state, async (tab, server) => {
        await save(tab);
        expect(server.writes).toEqual([]);
      });
    await withItem("edit-task", async (tab, server) => {
      await both(tab, server.item);
      await write(tab, "Fällig", "day", "12.01.2027");
      await write(tab, "Fällig", "day", "08.01.2027");
      await tab.getByRole("button", { name: "2 Std." }).click();
      await tab.getByRole("button", { name: "1 Std." }).click();
      await save(tab);
      expect(server.writes).toEqual([]);
    });
    await withItem("edit-event", async (tab, server) => {
      await both(tab, server.item);
      await write(tab, "Beginn", "time", "14:00");
      await write(tab, "Beginn", "time", "10:00");
      await wholeDays(tab);
      await wholeDays(tab);
      await pick(tab, "Wiederholen", "Jeden Tag");
      await pick(tab, "Wiederholen", "Alle zwei Wochen");
      for (let times = 0; times < 2; times++) await tab.getByRole("checkbox", { name: "Montag" }).press("Space");
      await save(tab);
      expect(server.writes).toEqual([]);
    });
  }, 90_000);

  test("a title and a description someone else changed are named one after the other, and only then replaced", async () => {
    await withItem("edit-event", async (tab, server) => {
      const status = tab.getByRole("dialog").locator(".k2-dialog-status");
      const retry = tab.getByRole("button", { name: "Erneut versuchen" });
      await elsewhere(tab, server, { ...server.item, title: "Titel von jemand anderem", description: "Text von jemand anderem" });
      await title(tab).fill("Neuer Titel");
      await describeItem(tab, "Neuer Text");
      await tab.getByRole("button", { name: "Speichern", exact: true }).click();
      await status.getByText("Jemand hat den Titel in „Titel von jemand anderem“ geändert.").waitFor();
      await retry.click();
      await status.getByText("Jemand hat die Beschreibung in „Text von jemand anderem“ geändert.").waitFor();
      expect(await title(tab).inputValue()).toBe("Neuer Titel");
      expect(await field(tab, "Beschreibung").locator(".cm-content").textContent()).toBe("Neuer Text");
      expect(server.item).toMatchObject({ title: "Titel von jemand anderem", description: "Text von jemand anderem" });
      // Back at the text the form opened with, the description is not changed: theirs stays, and nothing says otherwise.
      await describeItem(tab, event.description!);
      await status.getByText("Text von jemand anderem").waitFor({ state: "detached" });
      await retry.click();
      await tab.getByRole("dialog").waitFor({ state: "detached" });
      expect(server.item).toMatchObject({ title: "Neuer Titel", description: "Text von jemand anderem" });
    });
  }, 30_000);

  const WORDS = {
    de: {
      repeat: "Wiederholen",
      daily: "Jeden Tag",
      never: "Nie",
      place: "Ort",
      save: "Speichern",
      retry: "Erneut versuchen",
      removed:
        "Jemand hat die Wiederholung entfernt. Einzeln geänderte Termine sind jetzt eigene Termine. Erneut versuchen wiederholt den Termin so, wie du es eingestellt hast, auch an Tagen mit geänderten oder gelöschten Terminen.",
      theirs: /Jemand hat die Wiederholung in „[^“]*Monat[^“]*“ geändert\. Erneut versuchen ersetzt sie durch deine\./,
      kept: "Jemand hat die Wiederholung entfernt. Erneut versuchen lässt das so und speichert deine anderen Änderungen.",
      wholeDays: "Ganztägig",
    },
    en: {
      repeat: "Repeat",
      daily: "Every day",
      never: "Never",
      place: "Location",
      save: "Save",
      retry: "Retry",
      removed:
        "Someone removed the repetition. Events changed on their own are single events now. Retry makes the event repeat as you set it, also on days with changed or deleted events.",
      theirs: /Someone changed how this event repeats to “[^”]*month[^”]*”\. Retry replaces it with yours\./,
      kept: "Someone removed the repetition. Retry keeps that and saves your other changes.",
      wholeDays: "All day",
    },
  };
  for (const [view, locale] of [
    [wide, "de"],
    [phone, "en"],
  ] as const)
    test(`a repetition someone else changed is named at ${view.name}, and only then replaced`, async () => {
      const t = WORDS[locale];
      const monthly = { rrule: "FREQ=MONTHLY", dtstart: startsAt!, exdate: [] };
      const words = (tab: Page) => tab.getByRole("dialog").locator(".k2-dialog-status");
      const press = (tab: Page, name: string) => tab.getByRole("button", { name, exact: true }).click();
      await withItem(
        "edit-event",
        async (tab, server) => {
          await elsewhere(tab, server, { ...server.item, recurrence: null });
          await title(tab).fill("My title");
          await field(tab, t.place).locator("input").fill("Hall 1");
          await pick(tab, t.repeat, t.daily);
          await press(tab, t.save);
          await words(tab).getByText(t.removed).waitFor();
          // What the next save does stands at the end of the sentence, so nothing of it may be cut off.
          const cut = await words(tab)
            .locator(".sp-if-changed")
            .evaluate((box) => box.scrollHeight - box.clientHeight);
          expect(cut).toBeLessThanOrEqual(0);
          // Read out like a changed title, with everything typed still there and nothing saved.
          expect(await words(tab).evaluate((status) => status.closest('[role="status"], [aria-live]') !== null)).toBe(true);
          const typed = async () => {
            expect(await title(tab).inputValue()).toBe("My title");
            expect(await field(tab, t.place).locator("input").inputValue()).toBe("Hall 1");
            expect(await field(tab, t.repeat).getByRole("combobox").textContent()).toContain(t.daily);
          };
          await typed();
          expect(server.item).toMatchObject({ title: event.title, recurrence: null });

          // Another change before the retry is a new one to read.
          await elsewhere(tab, server, { ...server.item, recurrence: monthly });
          await press(tab, t.retry);
          await words(tab).getByText(t.theirs).waitFor();
          await typed();
          expect(server.item.recurrence).toEqual(monthly);

          await press(tab, t.retry);
          await tab.getByRole("dialog").waitFor({ state: "detached" });
          expect(server.item).toMatchObject({
            title: "My title",
            location: "Hall 1",
            recurrence: { rrule: expect.stringMatching(/^FREQ=DAILY/) },
          });
        },
        { view, locale },
      );
      // Someone who only changed the time keeps the removal.
      await withItem(
        "edit-event",
        async (tab, server) => {
          await elsewhere(tab, server, { ...server.item, recurrence: null });
          await tab.getByRole("switch", { name: t.wholeDays }).press("Space");
          await press(tab, t.save);
          await words(tab).getByText(t.kept).waitFor();
          await press(tab, t.retry);
          await tab.getByRole("dialog").waitFor({ state: "detached" });
          expect(server.item).toMatchObject({ allDay: true, recurrence: null });
        },
        { view, locale },
      );
    }, 60_000);

  for (const [view, locale] of [
    [wide, "de"],
    [phone, "en"],
  ] as const)
    test(`${view.name} px: a repetition someone else changed is named before the invitation, and Retry does not lead around it`, async () => {
      const t = WORDS[locale];
      const monthly = { rrule: "FREQ=MONTHLY", dtstart: startsAt!, exdate: [] };
      const invited = spacesApiErrorMessage(409, locale, repetitionStaysError(["2027-02-11"], false));
      await withItem(
        "edit-event",
        async (tab, server) => {
          const words = tab.getByRole("dialog").locator(".k2-dialog-status");
          const press = (name: string) => tab.getByRole("button", { name, exact: true }).click();
          await elsewhere(tab, server, { ...server.item, recurrence: monthly });
          await title(tab).fill("My title");
          await pick(tab, t.repeat, t.never);
          await press(t.save);
          await words.getByText(t.theirs).waitFor();
          expect(await words.textContent()).not.toContain(invited);
          for (let again = 0; again < 2; again++) {
            await press(t.retry);
            await words.getByText(invited).waitFor();
            expect(await words.getByText(t.theirs).count()).toBe(0);
            expect(await title(tab).inputValue()).toBe("My title");
            expect(await field(tab, t.repeat).getByRole("combobox").textContent()).toContain(t.never);
            expect(server.item).toMatchObject({ title: event.title, recurrence: monthly });
          }
          expect(server.writes.at(-1)).toMatchObject({ recurrence: null, expectedRecurrence: { rrule: monthly.rrule } });

          // A repetition that is gone by now is named again: the ways the invitation left are none any more.
          await elsewhere(tab, server, { ...server.item, recurrence: null });
          await press(t.retry);
          await words.getByText(t.kept).waitFor();
          expect(await words.getByText(invited).count()).toBe(0);
          await press(t.retry);
          await tab.getByRole("dialog").waitFor({ state: "detached" });
          expect(server.item).toMatchObject({ title: "My title", recurrence: null });
        },
        {
          view,
          locale,
          // As the server does: the repetition is compared first, and only then the invitation counts.
          answer: (body, item) =>
            body.recurrence === null &&
            item.recurrence &&
            sameRecurrence(body.expectedRecurrence!, item.recurrence, { timeZone: TIME_ZONE })
              ? Response.json({ message: invited }, { status: 409 })
              : undefined,
        },
      );
    }, 60_000);

  test("removing the repetition says how many changed events stay", async () => {
    for (const [keptEvents, said] of [
      [1, "Ein geänderter Termin bleibt als einzelner Termin stehen."],
      [2, "2 geänderte Termine bleiben als einzelne Termine stehen."],
      [undefined, undefined],
    ] as const)
      await withItem(
        "edit-event",
        async (tab) => {
          await pick(tab, "Wiederholen", "Nie");
          await save(tab);
          expect(await tab.evaluate(() => document.documentElement.dataset.said)).toBe(said);
        },
        { answer: () => ({ ...event, recurrence: null, keptEvents }) },
      );
  }, 60_000);

  for (const view of [wide, phone])
    test(`${view.name} px: when the repetition has to stay, the form keeps what was typed and says what is possible`, async () => {
      const message = spacesApiErrorMessage(409, "de", repetitionStaysError(["2027-02-11", "2027-02-25"], false));
      await withItem(
        "edit-event",
        async (tab, server) => {
          await title(tab).fill("Neuer Titel");
          await pick(tab, "Wiederholen", "Nie");
          await tab.getByRole("button", { name: "Speichern", exact: true }).click();
          const said = tab.getByText(`Nicht gespeichert. ${message}`);
          await said.waitFor();
          const { left, right, bottom, cut } = await said.evaluate((element) => {
            const box = element.getBoundingClientRect();
            return { left: box.left, right: box.right, bottom: box.bottom, cut: element.scrollWidth > element.clientWidth + 1 };
          });
          expect({ inside: left >= 0 && right <= view.width && bottom <= view.height, cut }).toEqual({ inside: true, cut: false });
          expect(await title(tab).inputValue()).toBe("Neuer Titel");
          expect(await field(tab, "Wiederholen").getByRole("combobox").textContent()).toContain("Nie");

          // The first of the two ways: the series repeats again and gets an end. The new title is still to be saved.
          await pick(tab, "Wiederholen", "Jede Woche");
          await tab.getByRole("button", { name: "Erneut versuchen" }).click();
          await tab.getByRole("dialog").waitFor({ state: "detached" });
          expect(server.writes[1]).toMatchObject({ title: "Neuer Titel", recurrence: { rrule: expect.stringContaining("FREQ=WEEKLY") } });
        },
        { view, answer: (body) => (body.recurrence === null ? Response.json({ message }, { status: 409 }) : undefined) },
      );
    }, 30_000);
});
