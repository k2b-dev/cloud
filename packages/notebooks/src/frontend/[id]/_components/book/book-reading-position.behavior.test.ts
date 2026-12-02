import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../ui/test/dom";
import { restoreBookPosition } from "./book-reading-position";
import { BOOK_CONTENT_EVENT } from "./book-state";

describe("Book's port while the page's fonts load", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  let dom: ReturnType<typeof createDomTestHarness>;
  let port: HTMLElement;
  let frames: FrameRequestCallback[];
  let arrive: () => void;
  const frame = () => {
    for (const callback of frames.splice(0)) callback(0);
  };
  const fonts = (status: "loading" | "loaded") => {
    const ready = Promise.withResolvers<void>();
    arrive = ready.resolve;
    Object.defineProperty(document, "fonts", { configurable: true, value: { status, ready: ready.promise } });
  };
  const restore = () => restoreBookPosition(port, { left: 0, top: 1200 });
  /** The port scrolls, by the reader or the browser's anchoring; `height` is the article's from then on. */
  const scroll = (top: number, height = 5000) => {
    Object.defineProperty(port, "scrollHeight", { configurable: true, value: height });
    port.scrollTop = top;
    port.dispatchEvent(new Event("scroll"));
  };
  const arrived = async () => {
    arrive();
    await document.fonts.ready;
    frame();
    frame();
  };
  const anchoring = () => port.style.getPropertyValue("overflow-anchor");
  let restoreFrames: () => void;
  beforeEach(() => {
    dom = createDomTestHarness();
    port = document.createElement("div");
    port.scrollTo = ((_left: number, top: number) => {
      port.scrollTop = top;
    }) as typeof port.scrollTo;
    Object.defineProperty(port, "scrollHeight", { configurable: true, value: 5000 });
    frames = [];
    const request = globalThis.requestAnimationFrame;
    const cancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (callback) => frames.push(callback);
    globalThis.cancelAnimationFrame = () => {
      frames.length = 0;
    };
    restoreFrames = () => {
      globalThis.requestAnimationFrame = request;
      globalThis.cancelAnimationFrame = cancel;
    };
    jest.useFakeTimers();
  });
  afterEach(async () => {
    jest.useRealTimers();
    restoreFrames();
    await dom.cleanup();
  });

  test("with the fonts there already it puts the position back and keeps the browser's anchoring", () => {
    fonts("loaded");
    restore();
    expect(port.scrollTop).toBe(1200);
    expect(anchoring()).toBe("");
  });

  test("fonts that arrive give it back once their layout is done", async () => {
    fonts("loading");
    restore();
    expect(anchoring()).toBe("none");
    arrive();
    await document.fonts.ready;
    frame();
    expect(anchoring()).toBe("none");
    frame();
    expect(anchoring()).toBe("");
  });

  test("a stalled font gives it back after three seconds; a late swap puts the position back once", async () => {
    fonts("loading");
    restore();
    jest.advanceTimersByTime(2999);
    expect(anchoring()).toBe("none");
    jest.advanceTimersByTime(1);
    expect(anchoring()).toBe("");
    // the browser's anchoring follows the rewrapped text: the article is lower, and the port with it
    scroll(1195, 4995);
    await arrived();
    expect(port.scrollTop).toBe(1200);
    // once: what changes the height later is the browser's
    scroll(1190, 4990);
    await arrived();
    expect(port.scrollTop).toBe(1190);
  });

  for (const [what, act, stays] of [
    ["the reader scrolled after the limit", () => scroll(900), 900],
    ["the article changed after the limit", () => void window.dispatchEvent(new Event(BOOK_CONTENT_EVENT)), 1200],
  ] as const)
    test(`a late swap leaves the port when ${what}`, async () => {
      fonts("loading");
      restore();
      jest.advanceTimersByTime(3000);
      act();
      if (stays === 1200) scroll(1195, 4995);
      await arrived();
      expect(port.scrollTop).toBe(stays === 1200 ? 1195 : stays);
    });

  for (const [what, act] of [
    ["the reader scrolled", () => scroll(900)],
    ["the article changed", () => void window.dispatchEvent(new Event(BOOK_CONTENT_EVENT))],
  ] as const)
    test(`a late swap leaves the port when ${what} before the limit`, async () => {
      fonts("loading");
      restore();
      act();
      jest.advanceTimersByTime(3000);
      expect(anchoring()).toBe("");
      scroll(700, 4995);
      await arrived();
      expect(port.scrollTop).toBe(700);
    });

  // something below the screen loads and makes the article taller without a scroll; then the reader moves
  for (const type of ["wheel", "touchmove", "pointerdown", "keydown", "hashchange"] as const)
    test(`a late swap leaves the port where the reader went (${type}) after something below loaded`, async () => {
      fonts("loading");
      restore();
      jest.advanceTimersByTime(3000);
      Object.defineProperty(port, "scrollHeight", { configurable: true, value: 5400 });
      window.dispatchEvent(new Event(type));
      scroll(1500, 5400);
      await arrived();
      expect(port.scrollTop).toBe(1500);
    });

  test("an act before the limit counts, also when the port comes back to the place", async () => {
    fonts("loading");
    restore();
    window.dispatchEvent(new Event("wheel"));
    jest.advanceTimersByTime(3000);
    scroll(1195, 4995);
    await arrived();
    expect(port.scrollTop).toBe(1195);
  });

  test("a scroll without an act, further than the text changed, leaves the port too", async () => {
    fonts("loading");
    restore();
    jest.advanceTimersByTime(3000);
    scroll(2400, 5400);
    await arrived();
    expect(port.scrollTop).toBe(2400);
  });

  test("leaving the page gives it back at once and leaves nothing behind", async () => {
    fonts("loading");
    const stop = restore();
    stop();
    expect(anchoring()).toBe("");
    port.style.setProperty("overflow-anchor", "auto");
    arrive();
    await document.fonts.ready;
    frame();
    frame();
    jest.advanceTimersByTime(10_000);
    expect(anchoring()).toBe("auto");
  });

  test("leaving after the limit forgets the position", async () => {
    fonts("loading");
    const stop = restore();
    jest.advanceTimersByTime(3000);
    scroll(1195, 4995);
    stop();
    await arrived();
    expect(port.scrollTop).toBe(1195);
  });

  test("leaving between the fonts' arrival and their layout cancels the frames", async () => {
    fonts("loading");
    const stop = restore();
    arrive();
    await document.fonts.ready;
    frame();
    stop();
    expect(frames).toHaveLength(0);
    expect(anchoring()).toBe("");
  });
});
