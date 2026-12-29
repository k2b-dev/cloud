import { describe, expect, test } from "bun:test";
import {
  AIM_MS,
  addPicks,
  choiceProblem,
  createPlacement,
  fitPlaces,
  groupRows,
  HELD_ROWS,
  type Item,
  itemOf,
  keepOrder,
  mixRecent,
  nameMatches,
  onlyPictures,
  type Pick,
  placeList,
  placesIn,
  placesOf,
  searchWords,
  togglePick,
  type WindowEntry,
} from "./file-window-model";

const file = (id: string, updatedAt?: string): WindowEntry => ({ kind: "file", id, name: `${id}.txt`, size: 1, updatedAt });
const at = (minute: number) => `2026-10-01T10:${String(minute).padStart(2, "0")}:00Z`;
const names = (items: readonly Item[]) => items.map((item) => `${item.appId}:${item.entry.id}`);
/** Every order in which the answers can arrive. */
const orders = <T>(values: readonly T[]): T[][] =>
  values.length < 2 ? [[...values]] : values.flatMap((value, index) => orders(values.toSpliced(index, 1)).map((rest) => [value, ...rest]));

describe("places of an application", () => {
  test("top-level folders are places, and files beside them lie behind one more", () => {
    const places = placesOf([
      { kind: "folder", id: "a", name: "A", icon: "ti ti-home" },
      file("loose"),
      { kind: "folder", id: "b", name: "B" },
    ]);
    expect(places).toEqual({
      folders: [
        { id: "a", name: "A", icon: "ti ti-home" },
        { id: "b", name: "B" },
      ],
      files: true,
    });
    expect(placeList("one", places).map((place) => place.steps.map((step) => step.name))).toEqual([["A"], ["B"], []]);
  });
  test("an application without folders has its top level as its only place, also when that is empty", () => {
    expect(placeList("one", placesOf([file("a")]))).toEqual([{ appId: "one", steps: [] }]);
    expect(placeList("one", placesOf([]))).toEqual([{ appId: "one", steps: [] }]);
    expect(placeList("one", placesOf([{ kind: "folder", id: "a", name: "A" }]))).toHaveLength(1);
  });
});

describe("recent files", () => {
  const one = [file("a", at(9)), file("b", at(5)), file("c", at(1))].map((entry) => itemOf("one", entry));
  const two = [file("a", at(7)), file("b", at(3))].map((entry) => itemOf("two", entry));

  test("every application's files stand in one list by time, whatever order the answers came in", () => {
    const mixed = ["one:a", "two:a", "one:b", "two:b", "one:c"];
    for (const lists of orders([one, two])) expect(names(mixRecent(lists, 10))).toEqual(mixed);
    expect(names(mixRecent([one, two], 3))).toEqual(mixed.slice(0, 3));
  });
  test("a file without a time stays beside its neighbours of the same application", () => {
    const timeless = [file("x", at(8)), file("y"), file("z", at(2))].map((entry) => itemOf("three", entry));
    expect(names(mixRecent([one, timeless], 10))).toEqual(["one:a", "three:x", "three:y", "one:b", "three:z", "one:c"]);
    expect(names(mixRecent([[itemOf("four", file("n")), itemOf("four", file("m"))]], 10))).toEqual(["four:n", "four:m"]);
  });
  test("no late answer moves a shown tile, in every order of the answers", () => {
    const three = [file("a", at(8)), file("b", at(0))].map((entry) => itemOf("three", entry));
    for (const order of orders([one, two, three])) {
      const arrived: Item[][] = [];
      let shown: Item[] = [];
      for (const answer of order) {
        arrived.push(answer);
        const next = mixRecent(arrived, 50);
        const kept = shown.length ? keepOrder(shown, next) : { items: next, waiting: 0 };
        expect(names(kept.items).slice(0, shown.length)).toEqual(names(shown));
        expect(kept.items.length + kept.waiting).toBe(next.length);
        shown = kept.items;
      }
    }
  });
  test("a late answer renews the facts of a shown tile, adds older files below and counts the newer ones", () => {
    const shown = mixRecent([one], 50);
    const renamed = { ...file("b", at(5)), name: "new name.txt" };
    const next = mixRecent(
      [
        [one[0]!, itemOf("one", renamed), one[2]!],
        [itemOf("two", file("new", at(20))), itemOf("two", file("old", at(0)))],
      ],
      50,
    );
    const { items, waiting } = keepOrder(shown, next);
    expect(names(items)).toEqual(["one:a", "one:b", "one:c", "two:old"]);
    expect(items[1]!.entry.name).toBe("new name.txt");
    expect(waiting).toBe(1);
  });
});

describe("sidebar", () => {
  const size = { row: 34, head: 34 };
  test("as many places show as fit, at least three, and a single hidden place shows itself", () => {
    expect([1, 3, 4, 5, 31].map((count) => groupRows(count, 3))).toEqual([1, 3, 4, 4, 4]);
    expect(groupRows(0, 3)).toBe(1);
    expect(fitPlaces([31, 31], { ...size, height: 100 })).toBe(3);
    const most = fitPlaces([31, 2], { ...size, height: 600 });
    const used = (value: number) => 2 * 34 + (groupRows(31, value) + groupRows(2, value)) * 34;
    expect(used(most)).toBeLessThanOrEqual(600);
    expect(used(most + 1)).toBeGreaterThan(600);
    expect(fitPlaces([2, 1], { ...size, height: 5_000 })).toBe(3);
  });
  test("an application that has not answered holds its rows, and its answer fits into them", () => {
    expect(fitPlaces([undefined, 31], { ...size, height: 34 * (2 + HELD_ROWS + 6) })).toBe(5);
    expect(placesIn(1, HELD_ROWS)).toBe(1);
    expect(placesIn(4, HELD_ROWS)).toBe(4);
    expect(placesIn(31, HELD_ROWS)).toBe(3);
  });
});

describe("aim", () => {
  test("only an entry that stood at its place long enough takes a press", () => {
    let time = 0;
    const placement = createPlacement(() => time);
    placement.set("5", ["a", "b", "c"]);
    expect(placement.steady("a")).toBe(false);
    time = AIM_MS;
    expect(placement.steady("a")).toBe(true);
    // One entry more at the end moves no other.
    placement.set("5", ["a", "b", "c", "d"]);
    expect(["a", "b", "c", "d"].map(placement.steady)).toEqual([true, true, true, false]);
    // A new entry in front moves all behind it.
    placement.set("5", ["a", "x", "b", "c", "d"]);
    expect(["a", "x", "b", "c", "d"].map(placement.steady)).toEqual([true, false, false, false, false]);
    time += AIM_MS;
    expect(placement.steady("b")).toBe(true);
    // Another number of columns moves everything.
    placement.set("4", ["a", "x", "b", "c", "d"]);
    expect(placement.steady("a")).toBe(false);
  });
});

describe("selection", () => {
  const pick = (id: string, size = 1): Pick => ({ key: id, name: id, size, file: new File([], id) });
  test("files keep the order in which they were chosen, and a second choice removes one", () => {
    let picks: Pick[] = [];
    for (const id of ["c", "a", "b", "a"]) picks = togglePick(picks, pick(id));
    expect(picks.map((entry) => entry.key)).toEqual(["c", "b"]);
    expect(addPicks(picks, [pick("b"), pick("a"), pick("a")]).map((entry) => entry.key)).toEqual(["c", "b", "a"]);
  });
  test("number and size count over all applications together", () => {
    expect(choiceProblem([pick("a"), pick("b")], { multiple: false })).toBe("count");
    expect(choiceProblem([pick("a"), pick("b")], { multiple: true })).toBeUndefined();
    expect(choiceProblem([pick("a"), pick("b"), pick("c")], { multiple: true, maxFiles: 2 })).toBe("count");
    expect(choiceProblem([pick("a", 6), pick("b", 5)], { multiple: true, maxTotalBytes: 10 })).toBe("total");
    expect(choiceProblem([pick("a", 6), pick("b", 4)], { multiple: true, maxTotalBytes: 10, maxFiles: 2 })).toBeUndefined();
  });
  test("only a choice of nothing but pictures hides other files", () => {
    expect(["image/*", "image/png,image/jpeg", ".png, .JPG"].map(onlyPictures)).toEqual([true, true, true]);
    expect([undefined, "", "image/*,.pdf", ".csv"].map(onlyPictures)).toEqual([false, false, false, false]);
  });
});

test("a search takes every word in any order", () => {
  expect(searchWords("  Plan  2026 plan ")).toEqual(["plan", "2026"]);
  expect(nameMatches("2026 Floor plan.pdf", searchWords("plan 2026"))).toBe(true);
  expect(nameMatches("2026 Floor.pdf", searchWords("plan 2026"))).toBe(false);
});
