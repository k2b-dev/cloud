import { afterAll, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { fromJSON, toJSON } from "seroval";
import { SPACE_NOW, spaceFixtureStates, spaceScreenProps } from "./space-screen.fixture";
import { packWorkspaceState, restoreWorkspaceState } from "./workspace-transport";

/** The state as the island reads it: packed, through the page's Seroval props and back, then restored. */
const transport = (state: ReturnType<typeof spaceScreenProps>["state"]) => {
  const text = JSON.stringify(toJSON(packWorkspaceState(state)));
  return { text, restored: restoreWorkspaceState(fromJSON(JSON.parse(text))) };
};
const VIEWS = ["list", "table", "kanban", "calendar&cv=month", "calendar&cv=week", "calendar&cv=day"];

describe("the Space page's island state in the first HTML (#4690, #4487)", () => {
  // The fixture's calendar opens on today when the address names no day.
  beforeAll(() => setSystemTime(new Date(SPACE_NOW)));
  afterAll(() => setSystemTime());

  for (const fixture of spaceFixtureStates)
    for (const view of VIEWS)
      test(`${fixture} ${view}: the island restores exactly the state the server read`, () => {
        const { state } = spaceScreenProps(`/app/spaces/Space1?view=${view}`, fixture);
        const { overdue, undated } = { overdue: state.itemsResult.items.slice(0, 2), undated: state.itemsResult.items.slice(2, 4) };
        const withTray = { ...state, calendarTray: { overdue: { items: overdue, total: 9 }, undated: { items: undated, total: 2 } } };
        expect(transport(state).restored).toStrictEqual(state);
        const restored = transport(withTray).restored;
        expect(restored).toStrictEqual(withTray);
        // No two entries share a list: a store's reconcile fills an empty list in place, for every entry holding it.
        const entries = [
          ...restored.itemsResult.items,
          ...restored.kanbanBuckets.flatMap((bucket) => bucket.items),
          ...(restored.calendarTray ? [...restored.calendarTray.overdue.items, ...restored.calendarTray.undated.items] : []),
          ...restored.calendarItems,
        ];
        const lists = entries.flatMap((entry) => Object.values(entry).filter((value) => Array.isArray(value)));
        expect(new Set(lists).size).toBe(lists.length);
      });

  test("an optional field keeps telling absent from a value, and a foreign Space's entry keeps its name", () => {
    const { state } = spaceScreenProps("/app/spaces/Space1?view=calendar&cv=week", "usual");
    const [first, second] = state.calendarItems;
    if (!first || !second) throw new Error("The fixture lost its calendar");
    const { tags: _, ...untagged } = first;
    const sample = {
      ...state,
      calendarItems: [
        untagged,
        { ...second, spaceId: "Other1", spaceName: "Other", spaceColor: "#000000", completedAt: null, isRecurringInstance: true },
      ],
      kanbanBuckets: state.kanbanBuckets.map((bucket) => ({
        ...bucket,
        items: bucket.items.map(({ tags: _tags, assignees: _people, reactions: _reactions, ...item }) => ({ ...item, claim: null })),
      })),
    };
    expect(transport(sample).restored).toStrictEqual(sample);
  });

  test("a test that changes the fixture's state changes it for itself only", () => {
    // Test files share one process in CI: a reaction one file set on an item reached this file's later runs.
    const first = spaceScreenProps("/app/spaces/Space1?view=list&item=Item05").state;
    first.selectedItemDetail!.item.reactions = [{ emoji: "👍", count: 3, own: true, people: [] }];
    first.itemsResult.items[0]!.title = "Changed";
    const next = spaceScreenProps("/app/spaces/Space1?view=list&item=Item05").state;
    expect(next.selectedItemDetail?.item.reactions).toBeUndefined();
    expect(next.itemsResult.items[0]?.title).not.toBe("Changed");
  });

  test("entries whose lists are empty each get their own list", () => {
    const { state } = spaceScreenProps("/app/spaces/Space1?view=list", "usual");
    const sample = {
      ...state,
      itemsResult: { ...state.itemsResult, items: state.itemsResult.items.map((item) => ({ ...item, reactions: [] })) },
    };
    const { restored } = transport(sample);
    expect(restored).toStrictEqual(sample);
    const [first, second] = restored.itemsResult.items;
    expect(first?.reactions).toEqual([]);
    expect(first?.reactions).not.toBe(second?.reactions);
  });

  test("each tag and person travels once, however many entries carry them", () => {
    for (const view of ["kanban", "calendar&cv=week"]) {
      const { state } = spaceScreenProps(`/app/spaces/Space1?view=${view}`, "worst");
      const { text } = transport(state);
      const entries = [...state.kanbanBuckets.flatMap((bucket) => bucket.items), ...state.calendarItems];
      const tags = new Set(entries.flatMap((entry) => (entry.tags ?? []).map((tag) => tag.name)));
      const people = new Set(entries.flatMap((entry) => (entry.assignees ?? []).map((person) => person.displayName)));
      expect(tags.size).toBeGreaterThan(0);
      expect(people.size).toBeGreaterThan(0);
      // The Space's own tags may travel once more with the Space itself.
      for (const name of tags) expect({ name, twice: text.split(JSON.stringify(name)).length - 1 <= 2 }).toEqual({ name, twice: true });
      for (const name of people) expect({ name, count: text.split(JSON.stringify(name)).length - 1 }).toEqual({ name, count: 1 });
      // A Space's own calendar names the Space once, not per entry.
      if (view !== "kanban") expect(text.split(JSON.stringify(state.space.name)).length - 1).toBe(2);
    }
  });
});
