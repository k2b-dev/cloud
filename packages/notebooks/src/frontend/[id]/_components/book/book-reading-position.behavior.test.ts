import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../ui/test/dom";
import { pauseBookAnchoring } from "./book-reading-position";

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
  const anchoring = () => port.style.getPropertyValue("overflow-anchor");
  let restoreFrames: () => void;
  beforeEach(() => {
    dom = createDomTestHarness();
    port = document.createElement("div");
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

  test("with the fonts there already it keeps the browser's anchoring", () => {
    fonts("loaded");
    pauseBookAnchoring(port);
    expect(anchoring()).toBe("");
  });

  test("fonts that arrive give it back once their layout is done", async () => {
    fonts("loading");
    pauseBookAnchoring(port);
    expect(anchoring()).toBe("none");
    arrive();
    await document.fonts.ready;
    frame();
    expect(anchoring()).toBe("none");
    frame();
    expect(anchoring()).toBe("");
  });

  test("a stalled font gives it back after three seconds, and a late arrival changes nothing more", async () => {
    fonts("loading");
    pauseBookAnchoring(port);
    jest.advanceTimersByTime(2999);
    expect(anchoring()).toBe("none");
    jest.advanceTimersByTime(1);
    expect(anchoring()).toBe("");
    port.style.setProperty("overflow-anchor", "auto");
    arrive();
    await document.fonts.ready;
    expect(frames).toHaveLength(0);
    expect(anchoring()).toBe("auto");
  });

  test("leaving the page gives it back at once and leaves nothing behind", async () => {
    fonts("loading");
    const stop = pauseBookAnchoring(port);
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

  test("leaving between the fonts' arrival and their layout cancels the frames", async () => {
    fonts("loading");
    const stop = pauseBookAnchoring(port);
    arrive();
    await document.fonts.ready;
    frame();
    stop();
    expect(frames).toHaveLength(0);
    expect(anchoring()).toBe("");
  });
});
