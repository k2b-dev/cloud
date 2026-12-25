import { expect, test } from "bun:test";
import { belowModal, openLayers, outlastLayers, standAbove } from "../../internal/open-layers";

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
    outlastLayers(frame)();
    expect(belowModal(frame)).toBe(false);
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

test("Escape goes to the layer below while the surface does not take it, and to nobody twice", () => {
  const stack = openLayers()!;
  const heard: string[] = [];
  const layer = (name: string) => ({ ...modalLayer().layer, onEscape: () => void heard.push(name) });
  const escape = () => stack.findLast((other) => other.active())!.onEscape?.(new Event("keydown") as KeyboardEvent);
  stack.push(layer("dialog"));
  let focused = true;
  const leaveWindow = standAbove(
    frame,
    () => true,
    () => focused,
  );
  escape();
  expect(heard).toEqual([]);
  focused = false;
  escape();
  expect(heard).toEqual(["dialog"]);
  // A surface that always takes Escape has no `onEscape`: the layers leave the key alone, and it closes itself.
  const leaveMenu = standAbove(frame, () => true);
  escape();
  expect(heard).toEqual(["dialog"]);
  leaveMenu();
  leaveWindow();
  stack.pop();
  expect(stack).toEqual([]);
});

test("a surface is below a modal one only while that is open above it", () => {
  const stack = openLayers()!;
  const element = (modal: boolean) => ({ contains: () => false, matches: () => modal }) as unknown as HTMLElement;
  const panel = element(false);
  let open = true;
  const layer = (el: HTMLElement, modal: boolean) => ({ ...modalLayer().layer, el, modal, active: () => open });
  // A modal surface below the panel, and one above it that blocks nothing, take no focus from it for good.
  stack.push(layer(element(false), true), layer(panel, false), layer(element(false), false));
  expect(belowModal(panel)).toBe(false);
  // A dialog of v2 says itself that it is modal. One of `dialogCore` joins as a plain layer around a native modal dialog.
  for (const join of [() => void stack.push(layer(element(false), true)), () => void standAbove(element(true), () => open)]) {
    join();
    expect(belowModal(panel)).toBe(true);
    open = false;
    expect(belowModal(panel)).toBe(false);
    open = true;
    stack.pop();
    expect(belowModal(panel)).toBe(false);
  }
  stack.length = 0;
});

test("what outlasts the layers is in the set @ui-sdk/core keeps, and the open ones keep it live", async () => {
  const { bindPersistentLayer } = await import("@ui-sdk/core");
  const page: { stack: unknown[]; persistent?: Set<unknown> } = Reflect.get(globalThis, Symbol.for("ui-sdk.layers@2"));
  const ownerDocument = { addEventListener: () => {}, removeEventListener: () => {} };
  const ofCore = { ownerDocument } as unknown as HTMLElement;
  const unbind = bindPersistentLayer(ofCore);
  const below = modalLayer();
  page.stack.push(below.layer);
  const end = outlastLayers(frame);
  expect([...page.persistent!]).toEqual([ofCore, frame]);
  expect(below.calls).toEqual({ kept: 1, released: 0 });
  end();
  expect([...page.persistent!]).toEqual([ofCore]);
  expect(below.calls).toEqual({ kept: 1, released: 1 });
  page.stack.pop();
  unbind();
});
