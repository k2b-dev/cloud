import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import type { SpaceActivityEvent } from "./activity";
import { changeFacts } from "./activity-metadata";
import { itemActivityRow, spaceActivityRow } from "./activity-timeline";

const event: SpaceActivityEvent = {
  id: "1",
  space: { id: "space", shortId: "Spc001", name: "Project", color: "blue" },
  item: { id: "item", shortId: "Itm001", title: "Never repeat this title", kind: "task" },
  actor: { kind: "user", id: "mara", displayName: "Mara", avatarHash: null },
  action: "task.updated",
  metadata: {},
  occurrenceCount: 3,
  createdAt: "2026-10-23T12:00:00Z",
  lastOccurredAt: "2026-10-23T12:30:00Z",
};
const options = { viewer: { kind: "user" as const, id: "me" }, assigneeId: "me", locale: "en", timeZone: "Europe/Berlin" };
beforeEach(() => setSystemTime(new Date("2026-10-24T12:00:00Z")));
afterEach(() => setSystemTime());
test("the detail heading and the actor follow the very same change as the public sentence", () => {
  const moved = { ...event, action: "item.moved", metadata: { columnName: "Mara hat „A“ gesetzt" } };
  const german = { ...options, locale: "de" };
  expect(itemActivityRow(moved, german)).toMatchObject({
    by: "Mara",
    summary: "Status auf „Mara hat „A“ gesetzt“ gesetzt",
    sentence: "Mara hat den Status auf „Mara hat „A“ gesetzt“ gesetzt",
  });
  const own = { ...event, actor: { ...event.actor, id: "me" }, action: "task.completed" };
  expect(itemActivityRow(own, german)).toMatchObject({ by: "Du", summary: "Aufgabe erledigt" });
  expect(itemActivityRow(own, options)).toMatchObject({ by: "You", summary: "Completed task" });
  const mixed = { ...event, metadata: { changed: ["description", "title"] } };
  expect(itemActivityRow(mixed, german)).toMatchObject({
    summary: "Titel und Beschreibung geändert",
    sentence: "Mara hat Titel und Beschreibung geändert",
  });
  expect(spaceActivityRow(own, german)).not.toHaveProperty("summary");
});
test("formats actor-first status, self forms and bucket identity without item titles", () => {
  const moved = { ...event, action: "item.moved", metadata: { columnName: "In review" } };
  expect(spaceActivityRow(moved, options)).toMatchObject({
    id: "1",
    at: event.lastOccurredAt,
    count: 3,
    sentence: "Mara set the status to “In review”",
    ref: { type: "spaces.item", id: "Itm001" },
  });
  expect(spaceActivityRow({ ...moved, actor: { ...event.actor, id: "me" } }, options).sentence).toBe("You set the status to “In review”");
  expect(spaceActivityRow(moved, { ...options, locale: "de" }).sentence).toBe("Mara hat den Status auf „In review“ gesetzt");
  expect(spaceActivityRow({ ...moved, actor: { ...event.actor, id: "me" } }, { ...options, locale: "de" }).sentence).toBe(
    "Du hast den Status auf „In review“ gesetzt",
  );
});
test("formats assignment to the viewer, attachments, checklist and neutral old actions", () => {
  const assigned = { ...event, action: "item.assignees.updated", metadata: { added: ["me"], removed: [] } };
  expect(spaceActivityRow(assigned, options).sentence).toBe("Mara assigned the task to you");
  expect(spaceActivityRow(assigned, { ...options, locale: "de" }).sentence).toBe("Mara hat dir die Aufgabe zugewiesen");
  expect(spaceActivityRow({ ...event, action: "attachment.added", metadata: { filename: "Raumplan-v3.pdf" } }, options).sentence).toBe(
    "Mara attached “Raumplan-v3.pdf”",
  );
  expect(spaceActivityRow({ ...event, action: "checklist.completed" }, options).sentence).toBe("Mara checked a checklist entry");
  expect(spaceActivityRow({ ...event, action: "task.completed" }, options).sentence).toBe("Mara completed the task");
  expect(spaceActivityRow({ ...event, action: "unknown.old" }, { ...options, locale: "de" }).sentence).toBe(
    "Mara hat die Aufgabe geändert",
  );
  expect(spaceActivityRow(event, options).sentence).toBe("Mara changed the task");
});
test("formats date-only deadlines independently of timezone and schedule instants in the viewer's zone", () => {
  const due = { ...event, metadata: { changed: ["deadline"], deadline: "2026-10-23" } };
  expect(spaceActivityRow(due, { ...options, timeZone: "America/Los_Angeles" }).sentence).toBe("Mara set the due date to Fri, Oct 23");
  expect(spaceActivityRow(due, { ...options, locale: "de" }).sentence).toBe("Mara hat die Fälligkeit auf Fr., 23. Okt. gesetzt");
  const scheduled = { ...event, metadata: { changed: ["startsAt"], startsAt: "2026-10-22T16:00:00Z" } };
  expect(spaceActivityRow(scheduled, options).sentence).toContain("18:00");
  expect(spaceActivityRow(scheduled, { ...options, timeZone: "UTC" }).sentence).toContain("16:00");
  expect(spaceActivityRow({ ...event, metadata: { changed: ["deadline"], deadline: null } }, options).sentence).toBe(
    "Mara removed the due date",
  );
});

test("formats all-day schedules in the caller's local calendar", () => {
  const scheduled = { ...event, metadata: { changed: ["startsAt"], startsAt: "2026-10-22T22:00:00Z", allDay: true } };
  expect(spaceActivityRow(scheduled, options).sentence).toBe("Mara moved the event to Fri, Oct 23");
  // A whole day is stored up to the next midnight; it reads as that day alone.
  const until = (endsAt: string) =>
    spaceActivityRow({ ...scheduled, metadata: { ...scheduled.metadata, changed: ["startsAt", "endsAt"], endsAt } }, options).sentence;
  expect(until("2026-10-23T22:00:00Z")).toBe("Mara moved the event to Fri, Oct 23");
  expect(until("2026-10-24T22:00:00Z")).toBe("Mara moved the event to Fri, Oct 23 – Sat, Oct 24");
});
test("a line words the new value and the one before, which moves to the detail where the line has no room", () => {
  const german = {
    ...options,
    locale: "de",
    names: new Map([
      ["nora", "Nora"],
      ["tom", "Tom"],
      ["ada", "Ada"],
    ]),
  };
  const row = (changes: SpaceActivityEvent["changes"], metadata: Record<string, unknown> = {}) => {
    const { summary, details } = itemActivityRow({ ...event, metadata: { ...metadata, ...changeFacts(changes!) }, changes }, german);
    return [summary, ...details];
  };
  expect(row({ status: { from: { id: "a", name: "Offen" }, to: { id: "b", name: "In Arbeit" } } })).toEqual([
    "Status von „Offen“ auf „In Arbeit“ geändert",
  ]);
  const long = "Wartet auf die Freigabe der Buchhaltung";
  expect(row({ status: { from: { id: "a", name: long }, to: { id: "b", name: "In Arbeit" } } })).toEqual([
    "Status von „" + long + "“ auf „In Arbeit“ geändert",
  ]);
  const longer = `${long} und des Lagers`;
  expect(row({ status: { from: { id: "a", name: longer }, to: { id: "b", name: "In Arbeit" } } })).toEqual([
    "Status auf „In Arbeit“ gesetzt",
    `Bisher ${longer}`,
  ]);
  expect(row({ deadline: { from: "2026-10-23", to: "2026-10-26" } })).toEqual([
    "Fälligkeit von Fr., 23. Okt. auf Mo., 26. Okt. verschoben",
  ]);
  expect(row({ deadline: { from: "2026-10-23", to: null } })).toEqual(["Fälligkeit entfernt", "Bisher Fr., 23. Okt."]);
  // Without a value before, nothing is left to open.
  expect(row({ deadline: { from: null, to: "2026-10-26" } })).toEqual(["Fälligkeit auf Mo., 26. Okt. gesetzt"]);
  expect(row({ priority: { from: "low", to: "urgent" } })).toEqual(["Priorität von Niedrig auf Dringend geändert"]);
  expect(row({ priority: { from: "high", to: null } })).toEqual(["Priorität entfernt", "Bisher Hoch"]);
  expect(row({ estimate: { from: 30, to: 90 } })).toEqual(["Schätzung auf 1 Std. 30 Min. gesetzt", "Bisher 30 Min."]);
  expect(row({ location: { from: "Hauptlager", to: "Werkstatt" } })).toEqual(["Ort auf „Werkstatt“ gesetzt", "Bisher Hauptlager"]);
  expect(row({ title: { from: "Regal prüfen", to: "Regal 4 prüfen" } })).toEqual(["Titel geändert", "Regal prüfen → Regal 4 prüfen"]);
  const day = (startsAt: string, endsAt: string) => ({ startsAt, endsAt, allDay: false });
  expect(
    row({
      schedule: {
        from: day("2026-10-22T16:00:00Z", "2026-10-22T17:00:00Z"),
        to: day("2026-10-23T07:00:00Z", "2026-10-24T08:00:00Z"),
      },
    }),
  ).toEqual(["Termin auf Fr., 23. Okt., 09:00 – Sa., 24. Okt., 10:00 verschoben", "Bisher Do., 22. Okt., 18:00–19:00"]);
});
test("tags and people are named in the line, and below it once they no longer fit", () => {
  const named = {
    ...options,
    locale: "de",
    names: new Map([
      ["nora", "Nora"],
      ["tom", "Tom"],
      ["ada", "Ada"],
    ]),
  };
  const row = (changes: SpaceActivityEvent["changes"], over: Partial<SpaceActivityEvent> = {}, view = named) => {
    const { summary, details } = itemActivityRow({ ...event, metadata: changeFacts(changes!), changes, ...over }, view);
    return [summary, ...details];
  };
  const tag = (name: string) => ({ id: name, name });
  expect(row({ tags: { from: [], to: [tag("Einkauf")] } })).toEqual(["Tag „Einkauf“ hinzugefügt"]);
  expect(row({ tags: { from: [tag("Einkauf"), tag("Lager")], to: [] } })).toEqual(["Tags „Einkauf“ und „Lager“ entfernt"]);
  expect(row({ tags: { from: [], to: [tag("A"), tag("B"), tag("C")] } })).toEqual(["3 Tags hinzugefügt", "A, B, C hinzugefügt"]);
  expect(row({ tags: { from: [tag("A"), tag("B")], to: [tag("B"), tag("C")] } })).toEqual(["Tags geändert", "C hinzugefügt", "A entfernt"]);
  expect(row({ assignees: { from: [], to: ["nora"] } })).toEqual(["Nora zugewiesen"]);
  expect(row({ assignees: { from: ["nora"], to: [] } })).toEqual(["Zuweisung von Nora entfernt"]);
  expect(row({ assignees: { from: ["nora"], to: ["tom"] } })).toEqual(["Zuständigkeiten geändert", "Tom hinzugefügt", "Nora entfernt"]);
  expect(row({ assignees: { from: [], to: ["ada", "nora", "tom"] } })).toEqual(["3 Personen zugewiesen", "Ada, Nora, Tom hinzugefügt"]);
  // The viewer is told so; whoever came along is named below. Who no longer exists has no name left.
  expect(row({ assignees: { from: [], to: ["me"] } })).toEqual(["Dir zugewiesen"]);
  expect(row({ assignees: { from: [], to: ["gone", "nora"] } })).toEqual([
    "Zuständigkeiten geändert",
    "Ehemaliger Benutzer, Nora hinzugefügt",
  ]);
  const themselves = { ...named, names: new Map([["mara", "Mara"]]) };
  expect(row({ assignees: { from: [], to: ["mara"] } }, {}, themselves)).toEqual(["Sich selbst zugewiesen"]);
  const own = { ...event, metadata: {}, changes: { assignees: { from: [], to: ["mara"] } } };
  expect(spaceActivityRow({ ...own, metadata: changeFacts(own.changes) }, themselves).sentence).toBe(
    "Mara hat sich die Aufgabe selbst zugewiesen",
  );
  // A tag that was only renamed in between is still the same tag.
  expect(row({ tags: { from: [{ id: "a", name: "Alt" }], to: [{ id: "a", name: "Neu" }] } })).toEqual(["Tags geändert"]);
  const tagged = { ...event, metadata: {}, changes: { tags: { from: [], to: [tag("Einkauf")] } }, action: "item.tags.updated" };
  expect(spaceActivityRow(tagged, options).sentence).toBe("Mara added the tag “Einkauf”");
  expect(spaceActivityRow(tagged, named).sentence).toBe("Mara hat den Tag „Einkauf“ hinzugefügt");
});
test("an entry of several changes names its fields, and its detail every field with both values", () => {
  const changes: SpaceActivityEvent["changes"] = {
    status: { from: { id: "a", name: "Open" }, to: { id: "b", name: "Doing" } },
    priority: { from: null, to: "high" },
    tags: { from: [{ id: "x", name: "Old" }], to: [{ id: "y", name: "New" }] },
  };
  const facts = changeFacts(changes);
  const several = { ...event, metadata: { ...facts, changed: [...facts.changed, "description"] }, changes };
  expect(itemActivityRow(several, options)).toMatchObject({
    sentence: "Mara changed the status, priority, description, and tags",
    details: ["Status: Open → Doing", "Priority: empty → High", "Description: changed", "Tags: New added", "Tags: Old removed"],
  });
  // An entry from before the values were kept names every field it knows, not only some of them.
  const old = { ...event, metadata: { changed: ["title", "description", "columnId", "startsAt", "endsAt"] } };
  expect(itemActivityRow(old, options)).toMatchObject({
    sentence: "Mara changed the title, status, time, and description",
    details: ["Title: changed", "Status: changed", "Time: changed", "Description: changed"],
  });
  // More than four fields would fill the line: the first three stand for them.
  const many = { ...event, metadata: { changed: ["title", "columnId", "priority", "deadline", "location", "url"] } };
  expect(itemActivityRow(many, { ...options, locale: "de" }).sentence).toBe(
    "Mara hat Titel, Status, Priorität und 3 weitere Angaben geändert",
  );
});
test("the checklist, comments and work say what happened to what", () => {
  const german = { ...options, locale: "de" };
  const row = (action: string, metadata: Record<string, unknown>, changes?: SpaceActivityEvent["changes"]) => {
    const { summary, details } = itemActivityRow({ ...event, action, metadata, changes }, german);
    return [summary, ...details];
  };
  expect(row("checklist.created", { entry: "Ware zählen" })).toEqual(["„Ware zählen“ zur Checkliste hinzugefügt"]);
  expect(row("checklist.completed", { entry: "Ware zählen" })).toEqual(["„Ware zählen“ abgehakt"]);
  expect(row("checklist.deleted", { entry: "Ware zählen" })).toEqual(["„Ware zählen“ aus der Checkliste entfernt"]);
  expect(row("checklist.updated", { entry: "Ware wiegen" }, { entry: { from: "Ware zählen", to: "Ware wiegen" } })).toEqual([
    "Checklistenpunkt in „Ware wiegen“ geändert",
    "Bisher Ware zählen",
  ]);
  // Recorded before the words of an entry were kept.
  expect(row("checklist.completed", {})).toEqual(["Checklistenpunkt abgehakt"]);
  expect(row("comment.created", {})).toEqual(["Kommentar geschrieben"]);
  expect(row("task.claimed", {})).toEqual(["Aufgabe übernommen"]);
  expect(row("task.taken_over", { fromName: "Nora" })).toEqual(["Aufgabe von Nora übernommen"]);
  expect(row("task.progress", { content: "Halb fertig" })).toEqual(["Fortschritt notiert", "Halb fertig"]);
  const status = { from: { id: "a", name: "Offen" }, to: { id: "b", name: "Fertig" } };
  expect(row("task.completed", { result: "Geliefert" }, { status })).toEqual(["Aufgabe erledigt", "Status: Offen → Fertig", "Geliefert"]);
});
test("an hour's bucket of different changes names them all; an empty assignment is no change", () => {
  // Assigned someone, then changed the description within the hour: the assignment must not speak for the row.
  const mixed = { ...event, metadata: { changed: ["description"], assignees: { added: ["nora"], removed: [] } } };
  expect(spaceActivityRow(mixed, options).sentence).toBe("Mara changed the description and assignees");
  const moveAndDeadline = { ...event, metadata: { changed: ["columnId", "deadline"], columnName: "Done", deadline: "2026-10-30" } };
  expect(spaceActivityRow(moveAndDeadline, options).sentence).toBe("Mara changed the status and due date");
  // One kind of change, spread over several fields, still names it.
  const schedule = { ...event, metadata: { changed: ["startsAt", "endsAt"], startsAt: "2026-10-30T16:00:00Z" } };
  expect(spaceActivityRow(schedule, options).sentence).toStartWith("Mara moved");
  const empty = { ...event, metadata: { changed: ["description"], assignees: { added: [], removed: [] } } };
  expect(spaceActivityRow(empty, options).sentence).toBe("Mara changed the description");
});

test("a taken task says why it is free again, and since when its account is gone", () => {
  const taken = { ...event, action: "task.claimed" };
  const lines = (reason: "disabled" | "waiting" | "deleted", since: Date | null = null) =>
    ["en", "de"].flatMap((locale) => itemActivityRow(taken, { ...options, locale, idle: { reason, since } }).details);
  expect(lines("disabled")).toEqual(["Free again: the service account is disabled", "Wieder frei: Das Dienstkonto ist deaktiviert"]);
  expect(lines("waiting")).toEqual([
    "Free again: the service account waits for its app",
    "Wieder frei: Das Dienstkonto wartet auf seine App",
  ]);
  expect(lines("deleted")).toEqual(["Free again: the account no longer exists", "Wieder frei: Das Konto gibt es nicht mehr"]);
  const [en, de] = lines("deleted", new Date("2026-10-20T08:00:00Z"));
  expect(en).toMatch(/^Free since .*20.*: the service account was deleted$/);
  expect(de).toMatch(/^Frei seit .*20.*: Das Dienstkonto wurde gelöscht$/);
  expect(itemActivityRow(taken, options).details).toEqual([]);
});
