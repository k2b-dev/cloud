import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../packages/ui/test/dom";
import { createQuestionGate } from "../src/frontend/_components/question-gate";

// How long a new question waits, step by step on the test's own clock: a browser on a busy machine stretches every pause.
describe("The gate between two questions in the same place", () => {
  if (isServer) {
    test.skip("runs with browser conditions", () => {});
    return;
  }
  let dom: DomTestHarness;
  let dispose = () => {};
  beforeEach(() => {
    dom = createDomTestHarness();
    jest.useFakeTimers();
  });
  afterEach(() => {
    dispose();
    jest.useRealTimers();
    dom.cleanup();
  });
  const mount = () => {
    const [question, setQuestion] = createSignal("first");
    const [busy, setBusy] = createSignal(false);
    let refused = 0;
    let gate: ReturnType<typeof createQuestionGate> | undefined;
    dispose = render(() => {
      gate = createQuestionGate(question, { busy, refused: () => (refused += 1) });
      return null;
    }, dom.root);
    const fire = (type: string) => window.dispatchEvent(new window.Event(type));
    const button = dom.root.appendChild(document.createElement("button"));
    /** Whether the browser may do what the key does. */
    const key = (type: string, repeat = false, name = "Enter") =>
      button.dispatchEvent(new window.KeyboardEvent(type, { key: name, repeat, bubbles: true, cancelable: true }));
    const click = (detail = 1) => gate!.accepts(new window.MouseEvent("click", { detail }));
    const press = (detail = 1) => {
      fire("pointerdown");
      fire("pointerup");
      return click(detail);
    };
    jest.advanceTimersByTime(600);
    expect(press()).toBe(true);
    /** Whether a mouse event on the button may move the focus there, and how many clicks were refused so far. */
    const mouse = (type: string, detail = 1) => ({
      focus: button.dispatchEvent(new window.MouseEvent(type, { detail, bubbles: true, cancelable: true })),
      refused,
    });
    return { ready: () => gate!.ready(), next: (name = "second") => setQuestion(name), setBusy, fire, key, click, press, mouse };
  };

  test("a new question is not ready from its first moment on, and is after 600 ms", () => {
    const { ready, next, press } = mount();
    next();
    expect(ready()).toBe(false);
    jest.advanceTimersByTime(599);
    expect(ready()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(ready()).toBe(true);
    expect(press()).toBe(true);
  });

  test("presses that come too early answer nothing, and none of them makes the question wait any longer", () => {
    const { ready, next, key, click, press } = mount();
    next();
    for (const early of [press, () => click(0), press, () => click(0)]) {
      jest.advanceTimersByTime(120);
      key("keydown");
      key("keyup");
      expect(early()).toBe(false);
    }
    jest.advanceTimersByTime(119);
    expect(ready()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(press()).toBe(true);
    expect(click(0)).toBe(true);
  });

  test("the second click of a double click answers nothing, however late the machine delivers it", () => {
    const { next, press } = mount();
    next();
    jest.advanceTimersByTime(5000);
    expect(press(2)).toBe(false);
    expect(press()).toBe(true);
  });

  test("a held key presses a button once, and nothing has to come up before the next press counts", () => {
    const { next, key, click, press } = mount();
    expect(key("keydown")).toBe(true);
    // the browser clicks only for a key it was not told to ignore
    for (let held = 0; held < 2000; held += 40) expect(key("keydown", true)).toBe(false);
    // the window lost the focus, so no key ever came up
    next();
    jest.advanceTimersByTime(600);
    expect(press()).toBe(true);
    expect(key("keydown")).toBe(true);
    expect(click(0)).toBe(true);
    // a held key that moves the focus goes on doing so
    expect(key("keydown", true, "Tab")).toBe(true);
  });

  test("after the last question the wait ends once a held key repeats no more", () => {
    const { ready, next, key } = mount();
    next();
    for (let held = 0; held < 2000; held += 40) {
      key("keydown", true);
      jest.advanceTimersByTime(40);
    }
    expect(ready()).toBe(false);
    jest.advanceTimersByTime(560);
    expect(ready()).toBe(true);
  });

  test("a pointer that went down before the question was ready answers nothing when it comes up, however late", () => {
    const { ready, next, fire, click, press } = mount();
    for (const before of [true, false]) {
      // on the question before, which was ready, or on this one, which was not
      if (before) fire("pointerdown");
      next(before ? "second" : "third");
      if (!before) fire("pointerdown");
      jest.advanceTimersByTime(700);
      fire("pointerup");
      expect(click()).toBe(false);
    }
    expect(ready()).toBe(true);
    expect(press()).toBe(true);
    // a click of assistive technology comes without a pointer
    expect(click()).toBe(true);
  });

  test("a press that does not count takes no focus and its click is refused, in the pause, while busy and when it began before", () => {
    const { ready, next, setBusy, fire, press, mouse } = mount();
    fire("pointerdown");
    expect(mouse("mousedown")).toEqual({ focus: true, refused: 0 });
    expect(mouse("click")).toEqual({ focus: true, refused: 0 });
    next();
    fire("pointerdown");
    expect(mouse("mousedown")).toEqual({ focus: false, refused: 0 });
    expect(mouse("click").refused).toBe(1);
    // the finger is still down when the question is ready: the press began before
    jest.advanceTimersByTime(600);
    expect(mouse("mousedown").focus).toBe(false);
    expect(mouse("click").refused).toBe(2);
    setBusy(true);
    expect(ready()).toBe(false);
    fire("pointerdown");
    expect(mouse("mousedown").focus).toBe(false);
    // a key, too
    expect(mouse("click", 0).refused).toBe(3);
    setBusy(false);
    expect(ready()).toBe(true);
    expect(mouse("click").refused).toBe(4);
    expect(press()).toBe(true);
    expect(mouse("mousedown")).toEqual({ focus: true, refused: 4 });
  });
});
