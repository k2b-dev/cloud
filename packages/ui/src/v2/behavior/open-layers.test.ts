import { expect, test } from "bun:test";
import { openLayers, standAbove } from "../../internal/open-layers";

const frame = { contains: () => true } as unknown as HTMLElement;

// `standAbove` joins a stack that `@ui-sdk/core` shares between its copies but does not export. An update that moves it
// would leave every dialog of `dialogCore` unprotected above a v2 dialog, without any error (#6691).
test("the open layers are the stack @ui-sdk/core keeps on the page", async () => {
  await import("@ui-sdk/core");
  expect(openLayers()).toEqual([]);
});

test("a page without @ui-sdk/core has no open layers", () => {
  // Other test files of this process load the package too, so its place is emptied instead of expected to be empty.
  const place = Symbol.for("ui-sdk.layers@2");
  const page = Reflect.get(globalThis, place);
  Reflect.deleteProperty(globalThis, place);
  try {
    expect(openLayers()).toBeUndefined();
    standAbove(frame, () => true)();
  } finally {
    Reflect.set(globalThis, place, page);
  }
});

/** A modal layer that counts how often it was asked to keep an element live, and how often to let go of it. */
const modalLayer = () => {
  const calls = { kept: 0, released: 0 };
  const keep = () => {
    calls.kept++;
    return () => void calls.released++;
  };
  return { calls, layer: { active: () => true, contains: () => false, modal: true, keep } };
};

test("without a layer below nothing joins", () => {
  const stack = openLayers()!;
  standAbove(frame, () => true)();
  expect(stack).toEqual([]);
});

test("each layer below keeps the element live once, until the last level above it has gone, in any order", () => {
  const stack = openLayers()!;
  const outer = modalLayer();
  stack.push(outer.layer);
  const leaveFirst = standAbove(frame, () => true);
  const inner = modalLayer();
  stack.push(inner.layer);
  const leaveSecond = standAbove(frame, () => true);
  expect([outer.calls.kept, inner.calls.kept]).toEqual([1, 1]);
  leaveSecond();
  leaveSecond();
  expect([outer.calls.released, inner.calls.released]).toEqual([0, 1]);
  stack.splice(stack.indexOf(inner.layer), 1);
  const leaveThird = standAbove(frame, () => true);
  // The lower level goes first, as when its caller cancels it: the one above holds on to what it kept.
  leaveFirst();
  expect(outer.calls).toEqual({ kept: 1, released: 0 });
  leaveThird();
  expect(outer.calls).toEqual({ kept: 1, released: 1 });
  expect(stack).toEqual([outer.layer]);
  stack.pop();
});
