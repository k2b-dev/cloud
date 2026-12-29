import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import type { Page } from "playwright";
import { launchHookMs } from "../../../../../packages/ui/test/browser";
import type { SpaceItem, UpdateItem } from "../src/contracts";
import { recurrenceConflicts, sameRecurrence } from "../src/presentation/recurrence";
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
    read,
  }: {
    view?: typeof wide;
    locale?: string;
    answer?: (body: UpdateItem, item: SpaceItem) => unknown;
    /** What reading the item gives instead of it. */
    read?: () => unknown;
  } = {},
) => {
  const server = { item: scenes[state]!.item!, writes: [] as UpdateItem[] };
  const { context, tab, errors } = await screen.open(view, "/app/spaces/Space1", {
    pages: ["/app/spaces/Space1"],
    locale,
    state,
    now: FORM_NOW,
    api: (url, route) => {
      if (url.pathname.endsWith("/assignable-users")) return findPeople(url.searchParams.get("search") ?? "");
      if (route.request().method() !== "PATCH") return read?.() ?? server.item;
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
      if (recurrenceConflicts(body, server.item.recurrence, { timeZone: TIME_ZONE })) return conflict("RECURRENCE_CONFLICT");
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
      start: "Beginn",
      daily: "Jeden Tag",
      never: "Nie",
      monthly: "Jeden Monat",
      place: "Ort",
      description: "Beschreibung",
      days: ["Montag", "Dienstag", "Mittwoch", "Freitag"],
      save: "Speichern",
      retry: "Erneut versuchen",
      removed: "Nicht gespeichert. Jemand hat die Wiederholung entfernt. Das Formular zeigt den Termin, wie er jetzt ist. ",
      changed: "Nicht gespeichert. Jemand hat die Wiederholung geändert. Das Formular zeigt den Termin, wie er jetzt ist. ",
      moved:
        "Nicht gespeichert. Jemand hat den Beginn des Termins geändert. Er beginnt jetzt am 15. Jan. 2027, 14:00. Das Formular zeigt den Termin, wie er jetzt ist. ",
      mine: (words: string) => `Du hattest „${words}“ eingestellt.`,
      long: "Alle zwei Wochen am Montag, Dienstag, Mittwoch, Donnerstag und Freitag, zuletzt am 25. März 2027“ und „14. Jan. 2027, 14:00 – 15:30",
      none: "Keine Wiederholung",
      daysOn: "Jeden Tag, zuletzt am 25. März 2027",
    },
    en: {
      repeat: "Repeat",
      start: "Start",
      daily: "Every day",
      never: "Never",
      monthly: "Every month",
      place: "Location",
      description: "Description",
      days: ["Monday", "Tuesday", "Wednesday", "Friday"],
      save: "Save",
      retry: "Retry",
      removed: "Not saved. Someone removed the repetition. The form shows the event as it is now. ",
      changed: "Not saved. Someone changed how this event repeats. The form shows the event as it is now. ",
      moved:
        "Not saved. Someone changed when this event starts. It now starts on Jan 15, 2027, 14:00. The form shows the event as it is now. ",
      mine: (words: string) => `You had set “${words}”.`,
      long: "Every two weeks on Monday, Tuesday, Wednesday, Thursday, and Friday, last on March 25, 2027” and “Jan 14, 2027, 14:00 – 15:30",
      none: "No repetition",
      daysOn: "Every day, last on March 25, 2027",
    },
  };
  const status = (tab: Page) => tab.getByRole("dialog").locator(".k2-dialog-status");
  /** The button at the end of the form, whatever it is called: what a person presses to go on. */
  const goOn = (tab: Page) => tab.getByRole("dialog").getByRole("button", { name: /^(Speichern|Erneut versuchen|Save|Retry)$/ });
  const monthly = { rrule: "FREQ=MONTHLY", dtstart: startsAt!, exdate: [] };
  /** The series after somebody removed its repetition: its first date was changed on its own before, and that is what stays. */
  const kickOff: Partial<SpaceItem> = {
    title: "Kick-off",
    description: "Agenda",
    startsAt: "2027-01-14T13:00:00.000Z",
    endsAt: "2027-01-14T14:00:00.000Z",
    recurrence: null,
  };

  for (const [view, locale] of [
    [wide, "de"],
    [wide, "en"],
    [phone, "de"],
    [phone, "en"],
  ] as const)
    test(`${view.name} px, ${locale}: after someone else changed the repetition the form shows the current event, and no button brings the old one back`, async () => {
      const t = WORDS[locale];
      /** The whole sentence is there, in view and read out, and the only way on is a save of what the form shows. */
      const says = async (tab: Page, sentence: string) => {
        const said = status(tab).getByText(sentence, { exact: true });
        await said.waitFor();
        const { inside, cut, live } = await said.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const area = element.closest(".k2-dialog-status")!;
          return {
            inside: box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
            cut: element.scrollWidth > element.clientWidth + 1 || area.scrollHeight > area.clientHeight + 1,
            live: area.closest('[role="status"], [aria-live]') !== null,
          };
        });
        expect({ inside, cut, live }).toEqual({ inside: true, cut: false, live: true });
        expect(await goOn(tab).textContent()).toBe(t.save);
      };
      const repeats = (tab: Page) => field(tab, t.repeat).getByRole("combobox").textContent();
      await withItem(
        "edit-event",
        async (tab, server) => {
          await elsewhere(tab, server, { ...server.item, ...kickOff, priority: "low" });
          const theirs = server.item;
          await field(tab, t.place).locator("input").fill("Hall 1");
          for (const name of t.days) await tab.getByRole("checkbox", { name }).press("Space");
          await write(tab, t.start, "time", "14:00");
          await goOn(tab).click();
          await says(tab, t.removed + t.mine(t.long));
          expect(server.item).toEqual(theirs);
          expect(await title(tab).inputValue()).toBe("Kick-off");
          expect(await field(tab, t.description).textContent()).toContain("Agenda");
          expect(await field(tab, t.place).locator("input").inputValue()).toBe("Hall 1");
          expect(await repeats(tab)).toContain(t.never);

          // Once more: another change is a new one to read, and the repetition set meanwhile goes the same way.
          await elsewhere(tab, server, { ...server.item, recurrence: monthly });
          await pick(tab, t.repeat, t.daily);
          await goOn(tab).click();
          await says(tab, t.changed + t.mine(t.daily));
          expect(await repeats(tab)).toContain(t.monthly);
          // The same repetition from another start, as after a removal and the same one set again.
          const start = "2027-01-15T13:00:00.000Z";
          const moved = { startsAt: start, endsAt: "2027-01-15T14:00:00.000Z", recurrence: { ...monthly, dtstart: start } };
          await elsewhere(tab, server, { ...server.item, ...moved });
          await pick(tab, t.repeat, t.daily);
          await goOn(tab).click();
          await says(tab, t.moved + t.mine(t.daily));
          expect(await repeats(tab)).toContain(t.monthly);
          expect(server.item).toMatchObject(moved);
          await elsewhere(tab, server, theirs);
          await pick(tab, t.repeat, t.never);
          await goOn(tab).click();
          await says(tab, t.removed + t.mine(t.none));
          expect(server.item).toEqual({ ...theirs, recurrence: null });

          // What is left to save is the place, which nobody else changed.
          await goOn(tab).click();
          await tab.getByRole("dialog").waitFor({ state: "detached" });
          expect(server.writes.at(-1)).toEqual({ location: "Hall 1" });
          expect(server.item).toEqual({ ...theirs, location: "Hall 1" });
        },
        { view, locale },
      );
    }, 60_000);

  // The three findings of the first review: the person goes on with the button that the form offers.
  test("removed and set to a repetition meanwhile, another one or the same from another start: going on keeps the one that is there", async () => {
    const start = "2027-01-15T13:00:00.000Z";
    const same = { startsAt: start, endsAt: "2027-01-15T14:00:00.000Z", recurrence: { ...recurrence!, dtstart: start } };
    const edits = [
      (tab: Page) => pick(tab, "Wiederholen", "Jeden Tag"),
      (tab: Page) => write(tab, "Beginn", "time", "09:15"),
      (tab: Page) => write(tab, "Beginn", "day", "18.01.2027"),
    ];
    for (const [change, said] of [
      [{ recurrence: monthly }, "Jemand hat die Wiederholung geändert."],
      [same, "Jemand hat den Beginn des Termins geändert."],
    ] as const)
      for (const edit of edits)
        await withItem("edit-event", async (tab, server) => {
          await elsewhere(tab, server, { ...server.item, ...change });
          const theirs = server.item;
          await edit(tab);
          await goOn(tab).click();
          await status(tab).getByText(said).waitFor();
          await goOn(tab).click();
          await tab.getByRole("dialog").waitFor({ state: "detached" });
          expect(server.item).toEqual(theirs);
          expect(server.writes).toHaveLength(1);
        });
  }, 60_000);

  test("a changed first event keeps its time, its title and its notes, also when the person makes it repeat again", async () => {
    for (const again of [false, true])
      await withItem("edit-event", async (tab, server) => {
        await elsewhere(tab, server, { ...server.item, ...kickOff });
        const theirs = server.item;
        await pick(tab, "Wiederholen", "Jeden Tag");
        await goOn(tab).click();
        await status(tab).getByText("Jemand hat die Wiederholung entfernt.").waitFor();
        if (again) await pick(tab, "Wiederholen", "Jede Woche");
        await goOn(tab).click();
        await tab.getByRole("dialog").waitFor({ state: "detached" });
        expect(server.item).toEqual(
          again ? { ...theirs, recurrence: { rrule: "FREQ=WEEKLY", dtstart: kickOff.startsAt!, exdate: [] } } : theirs,
        );
      });
  }, 60_000);

  test("after an organizer's update the form says nothing about events that were changed on their own", async () => {
    for (const locale of ["de", "en"] as const)
      await withItem(
        "edit-event",
        async (tab, server) => {
          await elsewhere(tab, server, { ...server.item, title: "Einladung", recurrence: null });
          await pick(tab, WORDS[locale].repeat, WORDS[locale].daily);
          await goOn(tab).click();
          await status(tab).getByText(WORDS[locale].removed.trim()).waitFor();
          expect(await status(tab).textContent()).toBe(WORDS[locale].removed + WORDS[locale].mine(WORDS[locale].daysOn));
        },
        { locale },
      );
  }, 30_000);

  test("until the current event is loaded nothing is saved, however often and however the person tries", async () => {
    let answer: "wait" | "fail" | "item" = "wait";
    const [asked, waiting] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let reads = 0;
    await withItem(
      "edit-event",
      async (tab, server) => {
        await elsewhere(tab, server, { ...server.item, ...kickOff });
        const theirs = server.item;
        await field(tab, "Ort").locator("input").fill("Halle 1");
        await pick(tab, "Wiederholen", "Jeden Tag");
        // Pressed twice at once, and Enter while the event is still on its way.
        await goOn(tab).evaluate((button: HTMLButtonElement) => {
          button.click();
          button.click();
        });
        await asked.promise;
        await title(tab).evaluate((input) =>
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
        );
        await goOn(tab).evaluate((button: HTMLButtonElement) => button.click());
        expect({ writes: server.writes.length, reads }).toEqual({ writes: 1, reads: 1 });
        answer = "fail";
        waiting.resolve();
        const said = status(tab).getByText("der jetzige Termin konnte nicht geladen werden. Erneut versuchen lädt ihn nur.");
        await said.waitFor();
        expect(await field(tab, "Ort").locator("input").inputValue()).toBe("Halle 1");
        expect(await goOn(tab).textContent()).toBe("Erneut versuchen");
        // Not even a field that keeps a new item from being saved is in the way of loading.
        await title(tab).fill("");
        await Promise.all([tab.waitForResponse((response) => response.status() === 503), goOn(tab).click()]);
        await said.waitFor();
        expect(reads).toBe(2);
        await title(tab).fill("Neuer Titel");
        // Back at the repetition the form opened with, there is none of this person's to name.
        await pick(tab, "Wiederholen", "Alle zwei Wochen");
        answer = "item";
        await title(tab).press("Enter");
        await status(tab).getByText("Jemand hat die Wiederholung entfernt.").waitFor();
        expect(await status(tab).textContent()).toBe(WORDS.de.removed.trim());
        expect(server.writes).toHaveLength(1);
        expect(server.item).toEqual(theirs);
        expect(await title(tab).inputValue()).toBe("Neuer Titel");
        expect(await field(tab, "Wiederholen").getByRole("combobox").textContent()).toContain("Nie");
        // The title is the person's, and somebody else changed it too: that is named as always before it is replaced.
        await goOn(tab).click();
        await status(tab).getByText("Jemand hat den Titel in „Kick-off“ geändert.").waitFor();
        expect(server.item).toEqual(theirs);
        await goOn(tab).click();
        await tab.getByRole("dialog").waitFor({ state: "detached" });
        expect(server.item).toEqual({ ...theirs, title: "Neuer Titel", location: "Halle 1" });
      },
      {
        read: () => {
          reads += 1;
          asked.resolve();
          if (answer === "wait") return waiting.promise.then(() => Response.json({ message: "Later" }, { status: 503 }));
          return answer === "fail" ? Response.json({ message: "Later" }, { status: 503 }) : undefined;
        },
      },
    );
  }, 60_000);

  test("an event that is gone or a task by now says so, and the text can still be copied", async () => {
    for (const [said, read] of [
      ["Diesen Termin gibt es nicht mehr.", () => Response.json({ message: "Item not found" }, { status: 404 })],
      ["Dieser Termin ist jetzt eine Aufgabe.", () => ({ ...event, startsAt: null, endsAt: null, recurrence: null })],
    ] as const)
      await withItem(
        "edit-event",
        async (tab, server) => {
          await elsewhere(tab, server, { ...server.item, recurrence: null });
          await title(tab).fill("Neuer Titel");
          await pick(tab, "Wiederholen", "Jeden Tag");
          server.item = { ...server.item, title: event.title };
          await goOn(tab).click();
          for (let again = 0; again < 2; again++) {
            await status(tab).getByText(said).waitFor();
            expect(await title(tab).inputValue()).toBe("Neuer Titel");
            expect(await title(tab).evaluate((input) => (input as HTMLTextAreaElement).matches(":disabled, [inert] *"))).toBe(false);
            await goOn(tab).click();
          }
          expect(server.writes).toHaveLength(1);
        },
        { read },
      );
  }, 30_000);

  test("a person, a tag and a status that both changed stay as this person set them, and every other field is the current one", async () => {
    const joined = people[90]!;
    await withItem("edit-event", async (tab, server) => {
      await elsewhere(tab, server, {
        ...server.item,
        recurrence: null,
        columnId: "Col003",
        tags: tags.slice(2, 4),
        assignees: [...server.item.assignees!, joined],
        location: "Halle 3",
        url: "https://meet.example.com/halle-3",
        priority: "low",
        description: "Text von jemand anderem",
      });
      const theirs = server.item;
      await toggle(tab, "Zuständig", people[20]!.displayName);
      await toggle(tab, "Tags", "Barrierefreiheit");
      await pick(tab, "Status", "Erledigt");
      await pick(tab, "Wiederholen", "Jeden Tag");
      await goOn(tab).click();
      await status(tab).getByText("Jemand hat die Wiederholung entfernt.").waitFor();
      expect(await field(tab, "Ort").locator("input").inputValue()).toBe("Halle 3");
      expect(await field(tab, "Link").locator("input").inputValue()).toBe("https://meet.example.com/halle-3");
      expect(await field(tab, "Priorität").getByRole("combobox").textContent()).toContain("Niedrig");
      expect(await field(tab, "Beschreibung").textContent()).toContain("Text von jemand anderem");
      expect(await field(tab, "Status").getByRole("combobox").textContent()).toContain("Erledigt");
      await goOn(tab).click();
      await tab.getByRole("dialog").waitFor({ state: "detached" });
      expect(server.writes.at(-1)).toEqual({
        columnId: "Col004",
        addAssigneeIds: [people[20]!.id],
        removeAssigneeIds: [],
        tagIds: [...event.tags!.map(({ id }) => id), "Tag006"],
      });
      expect(server.item).toMatchObject({ location: theirs.location, priority: "low", description: theirs.description, recurrence: null });
      expect(server.item.assignees!.map(({ id }) => id)).toContain(joined.id);
    });
    // Fields that this person left alone show what is there by now, and nothing of them is sent.
    await withItem("edit-event", async (tab, server) => {
      await elsewhere(tab, server, { ...server.item, ...without(othersEvent, ["deadline"]), assignees: [joined] });
      const theirs = server.item;
      await pick(tab, "Wiederholen", "Jeden Tag");
      await goOn(tab).click();
      await status(tab).getByText("Jemand hat die Wiederholung geändert.").waitFor();
      expect(await field(tab, "Status").getByRole("combobox").textContent()).toContain("Prüfung");
      expect(await field(tab, "Zuständig").textContent()).toContain(joined.displayName);
      expect(await field(tab, "Zuständig").textContent()).not.toContain(MARA.displayName);
      expect(await field(tab, "Tags").textContent()).toContain(tags[2]!.name);
      await save(tab);
      expect(server.writes).toHaveLength(1);
      expect(server.item).toEqual(theirs);
    });
  }, 60_000);

  for (const [view, locale] of [
    [wide, "de"],
    [phone, "en"],
  ] as const)
    test(`${view.name} px: a repetition someone else changed is named before the invitation, and no save leads around it`, async () => {
      const t = WORDS[locale];
      const invited = spacesApiErrorMessage(409, locale, repetitionStaysError(["2027-02-11"], false));
      await withItem(
        "edit-event",
        async (tab, server) => {
          await elsewhere(tab, server, { ...server.item, recurrence: monthly });
          await title(tab).fill("My title");
          await pick(tab, t.repeat, t.never);
          await goOn(tab).click();
          await status(tab)
            .getByText(t.changed + t.mine(t.none))
            .waitFor();
          expect(await field(tab, t.repeat).getByRole("combobox").textContent()).toContain(t.monthly);
          // Whoever still wants it gone removes it once more, and then the invitation counts, as often as they try.
          await pick(tab, t.repeat, t.never);
          for (let again = 0; again < 2; again++) {
            await goOn(tab).click();
            await status(tab).getByText(invited).waitFor();
            expect(await title(tab).inputValue()).toBe("My title");
            expect(await field(tab, t.repeat).getByRole("combobox").textContent()).toContain(t.never);
            expect(server.item).toMatchObject({ title: event.title, recurrence: monthly });
          }
          expect(server.writes.at(-1)).toMatchObject({ recurrence: null, expectedRecurrence: { rrule: monthly.rrule } });
          expect(server.writes).toHaveLength(3);

          // A repetition that is gone by now is named again: the ways the invitation left are none any more.
          await elsewhere(tab, server, { ...server.item, recurrence: null });
          await goOn(tab).click();
          await status(tab)
            .getByText(t.removed + t.mine(t.none))
            .waitFor();
          expect(await status(tab).getByText(invited).count()).toBe(0);
          await goOn(tab).click();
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
