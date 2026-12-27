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
    let gate: ReturnType<typeof createQuestionGate> | undefined;
    dispose = render(() => {
      gate = createQuestionGate(question);
      return null;
    }, dom.root);
    const fire = (type: string) => window.dispatchEvent(new window.Event(type));
    const key = (type: string, repeat = false) => window.dispatchEvent(new window.KeyboardEvent(type, { key: "Enter", repeat }));
    const click = (detail = 1) => gate!.accepts(new window.MouseEvent("click", { detail }));
    const press = (detail = 1) => {
      fire("pointerdown");
      fire("pointerup");
      return click(detail);
    };
    jest.advanceTimersByTime(600);
    expect(press()).toBe(true);
    return { ready: () => gate!.ready(), next: () => setQuestion("second"), fire, key, click, press };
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

  test("a press on a question that is not ready answers nothing and starts the wait again", () => {
    const { ready, next, press } = mount();
    next();
    for (const gap of [120, 200, 300, 450]) {
      jest.advanceTimersByTime(gap);
      expect(press()).toBe(false);
    }
    jest.advanceTimersByTime(599);
    expect(ready()).toBe(false);
    jest.advanceTimersByTime(1);
    expect(press()).toBe(true);
  });

  test("the second click of a double click answers nothing, however late the machine delivers it", () => {
    const { next, press } = mount();
    next();
    jest.advanceTimersByTime(5000);
    expect(press(2)).toBe(false);
    expect(press()).toBe(true);
  });

  test("a key held since the last question answers nothing until it was let go and pressed again", () => {
    const { ready, next, key, click } = mount();
    key("keydown");
    next();
    for (let held = 0; held < 2000; held += 40) {
      key("keydown", true);
      expect(click(0)).toBe(false);
      jest.advanceTimersByTime(40);
    }
    expect(ready()).toBe(false);
    key("keyup");
    jest.advanceTimersByTime(600);
    key("keydown");
    expect(click(0)).toBe(true);
    // held on a question that stays, such as after an error, it does not answer again
    key("keydown", true);
    expect(click(0)).toBe(false);
  });

  test("a pointer that went down on a button still waiting answers nothing when it comes up", () => {
    const { ready, next, fire, click, press } = mount();
    next();
    // a disabled button reports no pointerdown
    jest.advanceTimersByTime(700);
    expect(ready()).toBe(true);
    fire("pointerup");
    expect(click()).toBe(false);
    expect(press()).toBe(true);
  });
});
