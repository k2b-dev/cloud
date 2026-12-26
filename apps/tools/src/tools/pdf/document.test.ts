import { describe, expect, test } from "bun:test";
import {
  addSource,
  arrive,
  emptyHistory,
  emptyLayout,
  heldForms,
  type Layout,
  movePages,
  mustWait,
  planOf,
  rotatePages,
  type Source,
  step,
  stepPages,
  suggestedName,
  UNDO_STEPS,
  undo,
  validName,
} from "./document";

const file = (id: string, count: number): Source => ({
  id,
  name: `${id}.pdf`,
  size: 1,
  form: false,
  pages: Array.from({ length: count }, (_, index) => ({ number: index + 1, width: 595, height: 842, rotation: 0 as const })),
});
const two = addSource(addSource(emptyLayout, file("a", 3)), file("b", 2));
const order = (layout: Layout) => layout.pages.map((page) => page.key.replace(":", "")).join(" ");
const keys = (...names: string[]) => new Set(names.map((name) => `${name[0]}:${name.slice(1)}`));

describe("the pages of the new PDF", () => {
  test("a further file comes at the end, one that has to be first at the start, also among moved pages", () => {
    expect(order(two)).toBe("a1 a2 a3 b1 b2");
    const moved = movePages(two, keys("b2"), 0);
    const added = addSource(moved, file("f", 1), true);
    expect(order(added)).toBe("f1 b2 a1 a2 a3 b1");
    expect(added.sources).toEqual(["f", "a", "b"]);
  });

  test("chosen pages move together and keep their order", () => {
    expect(order(movePages(two, keys("a1", "b1"), 3))).toBe("a2 a3 a1 b1 b2");
    expect(order(movePages(two, keys("b2", "a2"), 0))).toBe("a2 b2 a1 a3 b1");
    expect(movePages(two, keys("a2"), 1)).toBe(two);
    expect(movePages(two, keys("a2"), 2)).toBe(two);
  });

  test("a step moves earlier, later, to the start and to the end", () => {
    expect(order(stepPages(two, keys("a3"), "earlier"))).toBe("a1 a3 a2 b1 b2");
    expect(order(stepPages(two, keys("a1"), "later"))).toBe("a2 a1 a3 b1 b2");
    expect(order(stepPages(two, keys("b1"), "start"))).toBe("b1 a1 a2 a3 b2");
    expect(order(stepPages(two, keys("a1"), "end"))).toBe("a2 a3 b1 b2 a1");
    expect(stepPages(two, keys("a1"), "earlier")).toBe(two);
    expect(stepPages(two, keys("b2"), "later")).toBe(two);
    expect(stepPages(two, new Set(), "start")).toBe(two);
  });

  test("turns add up and end upright again", () => {
    const once = rotatePages(two, keys("a1"), -90);
    expect(once.pages[0]!.turn).toBe(270);
    expect(rotatePages(once, keys("a1"), 90).pages[0]!.turn).toBe(0);
    expect(once.pages[1]!.turn).toBe(0);
  });

  test("a file that is read after later steps goes beneath them, so undo takes back the steps first", () => {
    const one = addSource(emptyLayout, file("a", 2));
    const first = step(emptyHistory, one);
    const moved = step(first, movePages(first.now, keys("a2"), 0));
    const late = arrive(moved, file("b", 1), 1);
    const order = (layout: typeof one) => layout.pages.map((page) => page.key.replace(":", "")).join(" ");
    expect(order(late.now)).toBe("a2 a1 b1");
    expect(order(undo(late).now)).toBe("a1 a2 b1");
    expect(order(undo(undo(late)).now)).toBe("a1 a2");
    // nothing happened meanwhile: the file is the last step
    expect(order(undo(arrive(moved, file("b", 1), 0)).now)).toBe("a2 a1");
  });

  test("undo takes back the last step, and a step that changed nothing is none", () => {
    let history = step(emptyHistory, two);
    history = step(history, rotatePages(history.now, keys("a1"), 90));
    history = step(history, movePages(history.now, keys("a2"), 1));
    expect(history.before).toHaveLength(2);
    expect(undo(history).now).toBe(two);
    expect(undo(undo(history)).now).toBe(emptyLayout);
    expect(undo(emptyHistory)).toBe(emptyHistory);
    for (let count = 0; count < UNDO_STEPS + 5; count++) history = step(history, rotatePages(history.now, keys("a1"), 90));
    expect(history.before).toHaveLength(UNDO_STEPS);
  });

  test("a save names the files in their order and each page with its turn", () => {
    const layout = rotatePages(movePages(two, keys("b1"), 0), keys("b1"), 90);
    expect(planOf(layout)).toEqual({
      files: ["a", "b"],
      pages: [
        { file: 1, page: 1, turn: 90 },
        { file: 0, page: 1, turn: 0 },
        { file: 0, page: 2, turn: 0 },
        { file: 0, page: 3, turn: 0 },
        { file: 1, page: 2, turn: 0 },
      ],
    });
  });

  test("the new file has a name that ends in .pdf and is no path", () => {
    expect(suggestedName("Report.PDF", "edited")).toBe("Report-edited.pdf");
    for (const name of ["a.pdf", " Ein Bericht.PDF "]) expect(validName(name)).toBe(true);
    for (const name of ["", ".pdf", "a", "a/b.pdf", "a\\b.pdf"]) expect(validName(name)).toBe(false);
  });
});

describe("files with form fields", () => {
  const source = (id: string): Source => ({ ...file(id, 1), form: id.startsWith("form") });
  type State = { history: typeof emptyHistory; held: readonly Source[]; added: number; forms: number };
  const empty: State = { history: emptyHistory, held: [], added: 0, forms: 0 };
  const arranged = (state: State) => state.history.now.sources.map(source);
  const add = (state: State, form: boolean): State => {
    const next = source(`${form ? "form" : "plain"}${state.added}`);
    const now = { ...state, added: state.added + 1, forms: state.forms + (form ? 1 : 0) };
    return mustWait(arranged(state), next)
      ? { ...now, held: [...state.held, next] }
      : { ...now, history: step(state.history, addSource(state.history.now, next)) };
  };
  const forms = (state: State) => heldForms(arranged(state), state.held);
  /** Everything a person can do in one state, with up to three form files. */
  const moves = (state: State): State[] => [
    ...(state.added < 5 ? [add(state, false)] : []),
    ...(state.added < 5 && state.forms < 3 ? [add(state, true)] : []),
    ...(state.history.before.length > 0 ? [{ ...state, history: undo(state.history) }] : []),
    ...forms(state).waiting.flatMap((waits) => [
      { ...state, held: state.held.filter((each) => each !== waits) },
      ...(forms(state).blocker ? [] : [{ ...state, history: step(state.history, addSource(state.history.now, waits, true)) }]),
    ]),
  ];

  test("in every order of adding, undoing, leaving out and putting first, only a first file has form fields", () => {
    let states = [empty];
    for (let depth = 0; depth < 7; depth++) {
      states = states.flatMap(moves);
      for (const state of states) {
        const sources = state.history.now.sources;
        const { waiting, blocker, only } = forms(state);
        // no form file behind another file, so also never two of them
        expect(sources.slice(1).filter((id) => id.startsWith("form"))).toEqual([]);
        // offered to be put first only while no file of the new PDF has fields
        expect(blocker?.id).toBe(sources.find((id) => id.startsWith("form")));
        expect(only).toBe(!blocker && waiting.length > 1);
        expect(waiting.some((each) => sources.includes(each.id))).toBe(false);
      }
    }
    expect(states.length).toBeGreaterThan(1000);
  });

  test("a file that waited is offered again when the form file in front is taken back", () => {
    const state = add(add(empty, true), true);
    expect(forms(state).blocker?.id).toBe("form0");
    const back = { ...state, history: undo(state.history) };
    expect(forms(back).blocker).toBeUndefined();
    expect(forms(back).waiting.map((each) => each.id)).toEqual(["form1"]);
  });
});
