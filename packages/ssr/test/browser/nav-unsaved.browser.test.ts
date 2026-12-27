import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as swap from "../../src/nav-swap";
import { protectUnsavedInput } from "../../src/nav-unsaved";
import { allowsLeave, carriedPass, onBeforeLeave } from "../../src/nav-veto";

const target = "https://example.test/app/B";
const disposers: Array<() => void> = [];
const leave = (delta?: number) => {
  const restore = allowsLeave(document.querySelector("main")!, new URL(target), delta);
  // A vetoed click or swapPage() is restored at once, as nav does.
  restore?.();
  return restore === undefined;
};
const asksBeforeUnload = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
let swapped: ReturnType<typeof spyOn<typeof swap, "swapPage">>;
beforeEach(() => {
  document.body.innerHTML = "<main data-nav-root><h1>A</h1></main>";
  swapped = spyOn(swap, "swapPage").mockImplementation(async () => {
    leave();
  });
});
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
  swapped.mockRestore();
});

test("a confirmed swap passes once and a fallback document load does not ask again", async () => {
  disposers.push(protectUnsavedInput({ dirty: () => true, confirm: () => true }));
  expect(leave()).toBe(false);
  await settle();
  expect(swapped.mock.calls).toEqual([[target]]);
  expect(asksBeforeUnload()).toBe(false);
});

test.each([
  ["another address", "https://example.test/app/C", undefined],
  ["Back to the same address", target, -1],
] as const)("consent to one navigation does not let another one pass (%s)", async (_name, href, delta) => {
  let asked = 0;
  disposers.push(protectUnsavedInput({ dirty: () => true, confirm: () => ++asked === 1 }));
  // The confirmed swap is on its way and has not asked the checks yet when the person goes somewhere else.
  swapped.mockImplementation(async () => {});
  expect(leave()).toBe(false);
  await settle();
  expect(swapped).toHaveBeenCalledTimes(1);
  const restore = allowsLeave(document.querySelector("main")!, new URL(href), delta);
  expect(restore).toBeDefined();
  restore?.();
  await settle();
  expect(asked).toBe(2);
  expect(swapped).toHaveBeenCalledTimes(1);
});

test("an older confirmed swap that ends does not take back the consent to the newer one", async () => {
  disposers.push(protectUnsavedInput({ dirty: () => true, confirm: () => true }));
  swapped.mockImplementation(async () => {});
  expect(leave()).toBe(false);
  await settle();
  const endOlder = carriedPass();
  allowsLeave(document.querySelector("main")!, new URL("https://example.test/app/C"))?.();
  await settle();
  expect(swapped).toHaveBeenCalledTimes(2);
  endOlder();
  expect(asksBeforeUnload()).toBe(false);
});

test("the document load of a confirmed swap still asks for an input that did not agree", async () => {
  let late = false;
  disposers.push(protectUnsavedInput({ dirty: () => true, confirm: () => true }));
  disposers.push(protectUnsavedInput({ dirty: () => late, confirm: () => false }));
  swapped.mockImplementation(async () => {});
  expect(leave()).toBe(false);
  await settle();
  expect(asksBeforeUnload()).toBe(false);
  late = true;
  expect(asksBeforeUnload()).toBe(true);
});

test("a confirmed swap that another guard vetoes protects the input again", async () => {
  disposers.push(protectUnsavedInput({ dirty: () => true, confirm: () => true }));
  let vetoes = 0;
  disposers.push(
    onBeforeLeave((event) => {
      vetoes++;
      event.preventDefault();
    }),
  );
  expect(leave()).toBe(false);
  await settle();
  expect(swapped).toHaveBeenCalledTimes(1);
  expect(vetoes).toBe(1);
  await settle();
  expect(asksBeforeUnload()).toBe(true);
});

test("two unsaved inputs are each asked once for one swap, and its document load asks no more", async () => {
  const asked: string[] = [];
  for (const name of ["A", "B"])
    disposers.push(
      protectUnsavedInput({
        dirty: () => true,
        confirm: async () => {
          asked.push(name);
          await settle();
          // Without an end the two would ask in turns.
          return asked.length < 5;
        },
      }),
    );
  expect(leave()).toBe(false);
  for (let turn = 0; turn < 12; turn++) await settle();
  expect(asked).toEqual(["A", "B"]);
  expect(swapped.mock.calls).toEqual([[target]]);
  expect(asksBeforeUnload()).toBe(false);
});

test("input that the first answer saved or discarded is not asked again", async () => {
  let dirty = true;
  const asked: string[] = [];
  for (const name of ["form", "bar"])
    disposers.push(
      protectUnsavedInput({
        dirty: () => dirty,
        confirm: () => {
          asked.push(name);
          dirty = false;
          return true;
        },
      }),
    );
  expect(leave()).toBe(false);
  await settle();
  expect(asked).toEqual(["form"]);
  expect(swapped).toHaveBeenCalledTimes(1);
});

test("declining at the second input keeps both protected, also after the first one is gone", async () => {
  const asked: string[] = [];
  let open = true;
  disposers.push(
    protectUnsavedInput({
      dirty: () => open,
      confirm: () => {
        asked.push("A");
        return true;
      },
    }),
    protectUnsavedInput({
      dirty: () => true,
      confirm: () => {
        asked.push("B");
        return false;
      },
    }),
  );
  expect(leave()).toBe(false);
  await settle();
  expect(asked).toEqual(["A", "B"]);
  expect(swapped).not.toHaveBeenCalled();
  expect(leave()).toBe(false);
  await settle();
  expect(asked).toEqual(["A", "B", "A", "B"]);
  open = false;
  expect(asksBeforeUnload()).toBe(true);
  expect(leave()).toBe(false);
  await settle();
  expect(asked).toEqual(["A", "B", "A", "B", "B"]);
  expect(swapped).not.toHaveBeenCalled();
});

test("a guard that vetoes the confirmed swap protects every input again, whatever the order they registered in", async () => {
  let veto = false;
  let asked = 0;
  disposers.push(
    onBeforeLeave((event) => {
      if (veto) event.preventDefault();
    }),
  );
  for (let input = 0; input < 2; input++)
    disposers.push(
      protectUnsavedInput({
        dirty: () => true,
        confirm: () => {
          asked++;
          veto = true;
          return true;
        },
      }),
    );
  expect(leave()).toBe(false);
  await settle();
  expect(asked).toBe(2);
  expect(swapped).toHaveBeenCalledTimes(1);
  expect(asksBeforeUnload()).toBe(true);
  veto = false;
  expect(leave()).toBe(false);
  await settle();
  expect(asked).toBe(4);
});

test("input that turned unsaved after the answers is asked before the confirmed swap leaves", async () => {
  let late = false;
  const asked: string[] = [];
  disposers.push(
    protectUnsavedInput({
      dirty: () => late,
      confirm: () => {
        asked.push("late");
        return true;
      },
    }),
    protectUnsavedInput({
      dirty: () => true,
      confirm: () => {
        asked.push("first");
        late = true;
        return true;
      },
    }),
  );
  expect(leave()).toBe(false);
  await settle();
  await settle();
  // The first input agreed to this very navigation, so only the late one is asked on its way out.
  expect(asked).toEqual(["first", "late"]);
  expect(swapped).toHaveBeenCalledTimes(2);
  expect(asksBeforeUnload()).toBe(false);
});

test("when the input whose question is open goes away, the other one stays protected and asks next time", async () => {
  const answer = Promise.withResolvers<boolean>();
  let asked = 0;
  const dispose = protectUnsavedInput({ dirty: () => true, confirm: () => answer.promise });
  disposers.push(
    protectUnsavedInput({
      dirty: () => true,
      confirm: () => {
        asked++;
        return true;
      },
    }),
  );
  expect(leave()).toBe(false);
  await settle();
  dispose();
  answer.resolve(true);
  await settle();
  expect(asked).toBe(0);
  expect(swapped).not.toHaveBeenCalled();
  expect(asksBeforeUnload()).toBe(true);
  expect(leave()).toBe(false);
  await settle();
  expect(asked).toBe(1);
  expect(swapped).toHaveBeenCalledTimes(1);
});

test("a declined question keeps protecting and navigates nowhere", async () => {
  disposers.push(protectUnsavedInput({ dirty: () => true, confirm: () => false }));
  expect(leave()).toBe(false);
  await settle();
  expect(swapped).not.toHaveBeenCalled();
  expect(asksBeforeUnload()).toBe(true);
});

test("a question that fails keeps the input and the next way out asks again", async () => {
  const reported = spyOn(globalThis, "reportError").mockImplementation(() => {});
  try {
    const failure = new Error("dialog unavailable");
    let asked = 0;
    disposers.push(
      protectUnsavedInput({
        dirty: () => true,
        confirm: async () => {
          if (++asked === 1) throw failure;
          return true;
        },
      }),
    );
    expect(leave()).toBe(false);
    await settle();
    expect(reported.mock.calls).toEqual([[failure]]);
    expect(swapped).not.toHaveBeenCalled();
    expect(asksBeforeUnload()).toBe(true);
    expect(leave()).toBe(false);
    await settle();
    expect(asked).toBe(2);
    expect(swapped.mock.calls).toEqual([[target]]);
  } finally {
    reported.mockRestore();
  }
});

test("an answer after disposal navigates nowhere", async () => {
  const answer = Promise.withResolvers<boolean>();
  const go = spyOn(history, "go").mockImplementation(() => {});
  try {
    const dispose = protectUnsavedInput({ dirty: () => true, confirm: () => answer.promise });
    expect(leave(-1)).toBe(false);
    await settle();
    dispose();
    answer.resolve(true);
    await settle();
    expect(go).not.toHaveBeenCalled();
    expect(swapped).not.toHaveBeenCalled();
  } finally {
    go.mockRestore();
  }
});

test("one question at a time; its answer applies to the newest navigation", async () => {
  const answer = Promise.withResolvers<boolean>();
  const asked: string[] = [];
  const go = spyOn(history, "go").mockImplementation(() => {});
  try {
    disposers.push(
      protectUnsavedInput({
        dirty: () => true,
        confirm: (url) => {
          asked.push(url.pathname);
          return answer.promise;
        },
      }),
    );
    expect(leave()).toBe(false);
    await settle();
    expect(leave(-1)).toBe(false);
    answer.resolve(true);
    await settle();
    expect(asked).toEqual(["/app/B"]);
    expect(go.mock.calls).toEqual([[-1]]);
    expect(swapped).not.toHaveBeenCalled();
  } finally {
    go.mockRestore();
  }
});

test("a traversal within the page asks only where it would leave the input, and each time again", async () => {
  const asked: string[] = [];
  const go = spyOn(history, "go").mockImplementation(() => {});
  const move = (href: string, delta: number) => {
    const restore = allowsLeave(document.querySelector("main")!, new URL(href, target), delta, true);
    restore?.();
    return restore === undefined;
  };
  try {
    disposers.push(onBeforeLeave((event) => event.preventDefault()));
    disposers.push(protectUnsavedInput({ dirty: () => true, confirm: () => true }));
    expect(move("?note=2", -1)).toBe(true);
    disposers.push(
      protectUnsavedInput({
        dirty: () => true,
        leaves: (url) => url.searchParams.has("note"),
        confirm: (url) => {
          asked.push(url.search);
          return true;
        },
      }),
    );
    expect(move("?tab=list", -1)).toBe(true);
    expect(move("?note=2", -1)).toBe(false);
    await settle();
    expect(go.mock.calls).toEqual([[-1]]);
    expect(move("?note=2", -1)).toBe(true);
    expect(asksBeforeUnload()).toBe(true);
    expect(move("?note=2", -1)).toBe(false);
    await settle();
    expect(asked).toEqual(["?note=2", "?note=2"]);
  } finally {
    go.mockRestore();
  }
});

test("clean input is never asked and a document load passes", async () => {
  let asked = 0;
  disposers.push(
    protectUnsavedInput({
      dirty: () => false,
      confirm: () => {
        asked++;
        return true;
      },
    }),
  );
  expect(leave()).toBe(true);
  expect(asksBeforeUnload()).toBe(false);
  expect(asked).toBe(0);
});
