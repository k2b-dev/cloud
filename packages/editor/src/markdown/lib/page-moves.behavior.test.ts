import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";
import { pageMoves } from "./page-moves";

describe("who moves the page", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  const clock = performance.now;
  let dom: ReturnType<typeof createDomTestHarness>;
  let now = 1000;
  beforeEach(() => {
    dom = createDomTestHarness();
    now = 1000;
    performance.now = () => now;
  });
  afterEach(async () => {
    performance.now = clock;
    await dom.cleanup();
  });
  const page = () => {
    const scroller = document.createElement("div");
    dom.root.append(scroller);
    return { scroller, moves: pageMoves(scroller) };
  };
  const scroll = (scroller: HTMLElement, top: number) => {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event("scroll"));
  };

  test("a scroll that the person began counts until it ends; a jump and the page's own scroll do not", () => {
    const { scroller, moves } = page();
    scroll(scroller, 200);
    expect(moves.moving()).toBe(false);
    scroller.dispatchEvent(new Event("wheel"));
    for (const top of [260, 300, 320]) {
      now += 100;
      scroll(scroller, top);
      expect(moves.moving()).toBe(true);
    }
    now += 200;
    expect(moves.moving()).toBe(false);
    scroller.scrollTop = 350;
    moves.placed();
    scroller.dispatchEvent(new Event("scroll"));
    expect([moves.moving(), moves.still()]).toEqual([false, true]);
    scroll(scroller, 400);
    expect(moves.still()).toBe(false);
    expect(pageMoves(scroller)).toBe(moves);
    // a tap that asked for a jump is over once the page is there
    scroller.dispatchEvent(new Event("wheel"));
    moves.placed();
    expect(moves.moving()).toBe(false);
  });

  test("a scroll key moves the page, and in a text that is written it does not", () => {
    const { scroller, moves } = page();
    const press = (key: string) => scroller.dispatchEvent(new KeyboardEvent("keydown", { key }));
    press("a");
    expect(moves.moving()).toBe(false);
    press("PageDown");
    expect(moves.moving()).toBe(true);
    now += 200;
    Object.defineProperty(scroller, "isContentEditable", { configurable: true, value: true });
    press("PageDown");
    expect(moves.moving()).toBe(false);
  });

  test("a finger or a mouse button that is down holds the page until it is up, wherever that is", () => {
    const { scroller, moves } = page();
    scroller.dispatchEvent(new Event("pointerdown"));
    now += 5000;
    expect(moves.moving()).toBe(true);
    window.dispatchEvent(new Event("pointerup"));
    expect(moves.moving()).toBe(false);
    // the end of a scrollbar's drag is not told, only the next move without a button
    scroller.dispatchEvent(new Event("pointerdown"));
    const move = (buttons: number) => window.dispatchEvent(Object.assign(new Event("pointermove"), { buttons }));
    move(1);
    expect(moves.moving()).toBe(true);
    move(0);
    expect(moves.moving()).toBe(false);
    // a finger that scrolls ends its pointer, and stays on the glass
    const touch = (type: string, touches: unknown[]) => scroller.dispatchEvent(Object.assign(new Event(type), { touches }));
    touch("touchstart", [{}]);
    scroller.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new Event("pointercancel"));
    now += 5000;
    expect(moves.moving()).toBe(true);
    touch("touchend", []);
    expect(moves.moving()).toBe(true);
    now += 200;
    expect(moves.moving()).toBe(false);
  });
});
