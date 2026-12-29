import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { keepBookRow, restoreBookPosition } from "./book-reading-position";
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
  const grow = (height: number) => Object.defineProperty(port, "scrollHeight", { configurable: true, value: height });
  /** The port moves and reports it, whoever moved it. */
  const scroll = (top: number) => {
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
    grow(5000);
    Object.defineProperty(port, "clientHeight", { configurable: true, value: 800 });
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

  test("while it waits the port takes no anchoring; fonts inside the bound put the position back and end it", async () => {
    fonts("loading");
    restore();
    jest.advanceTimersByTime(2999);
    // its own scroll is reported later
    port.dispatchEvent(new Event("scroll"));
    expect(anchoring()).toBe("none");
    grow(4995);
    arrive();
    await document.fonts.ready;
    frame();
    expect(anchoring()).toBe("none");
    frame();
    expect(port.scrollTop).toBe(1200);
    expect(anchoring()).toBe("");
    // done: what moves the port from here on is not its business
    scroll(1190);
    await arrived();
    expect(port.scrollTop).toBe(1190);
  });

  test("a fallback font's page that is too short for the position gets it with the fonts", async () => {
    fonts("loading");
    grow(1900);
    port.scrollTo = ((_left: number, top: number) => {
      port.scrollTop = Math.min(top, port.scrollHeight - port.clientHeight);
    }) as typeof port.scrollTo;
    restore();
    expect(port.scrollTop).toBe(1100);
    grow(5000);
    await arrived();
    expect(port.scrollTop).toBe(1200);
  });

  test("fonts that stall end the wait after three seconds: anchoring is back, and nothing is put back later", async () => {
    fonts("loading");
    restore();
    jest.advanceTimersByTime(2999);
    expect(anchoring()).toBe("none");
    jest.advanceTimersByTime(1);
    expect(anchoring()).toBe("");
    port.style.setProperty("overflow-anchor", "auto");
    // the browser's anchoring follows what grew above the reader
    scroll(1500);
    await arrived();
    expect(frames).toHaveLength(0);
    expect(port.scrollTop).toBe(1500);
    expect(anchoring()).toBe("auto");
  });

  test("scrolls of half a pixel count from the position put back, not from each other", async () => {
    fonts("loading");
    restore();
    scroll(1200.5);
    scroll(1201);
    expect(anchoring()).toBe("none");
    scroll(1201.5);
    expect(anchoring()).toBe("");
    for (const top of [1202, 1202.5, 1203]) scroll(top);
    await arrived();
    expect(port.scrollTop).toBe(1203);
  });

  // what grew meanwhile says nothing about who moved the port: a focus's scroll of 415 px after 800 px loaded below
  for (const [what, top, height] of [
    ["a focus below what loaded", 1615, 5800],
    ["a scroll of a few pixels", 1203, 5000],
    ["a scroll up", 700, 5000],
    ["the end of the article", 4200, 5000],
  ] as const)
    test(`a scroll ends the wait and stays: ${what}`, async () => {
      fonts("loading");
      restore();
      grow(height);
      scroll(top);
      expect(anchoring()).toBe("");
      await arrived();
      expect(port.scrollTop).toBe(top);
    });

  test("a scroll whose event is still to come when the fonts are there stays too", async () => {
    fonts("loading");
    restore();
    grow(5800);
    port.scrollTop = 1615;
    await arrived();
    expect(port.scrollTop).toBe(1615);
    expect(anchoring()).toBe("");
  });

  test("another article ends the wait", async () => {
    fonts("loading");
    restore();
    window.dispatchEvent(new Event(BOOK_CONTENT_EVENT));
    expect(anchoring()).toBe("");
    port.scrollTop = 0;
    await arrived();
    expect(port.scrollTop).toBe(0);
  });

  test("leaving the page gives the anchoring back at once and leaves nothing behind", async () => {
    fonts("loading");
    const stop = restore();
    stop();
    expect(anchoring()).toBe("");
    port.style.setProperty("overflow-anchor", "auto");
    scroll(700);
    await arrived();
    expect(anchoring()).toBe("auto");
    expect(port.scrollTop).toBe(700);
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

describe("the block that is read when Book is drawn anew", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  let dom: ReturnType<typeof createDomTestHarness>;
  let port: HTMLElement;
  let article: HTMLElement;
  let restoreBoxes: () => void;
  /** Every block without blocks in it is as high as `data-h` says, 100 pixels by itself; the others hold theirs. */
  const height = (element: Element): number =>
    element.children.length
      ? [...element.children].reduce((sum, child) => sum + height(child), 0)
      : Number((element as HTMLElement).dataset.h ?? 100);
  const top = (element: Element): number => {
    if (element === port) return 0;
    if (element === article) return -port.scrollTop;
    let above = top(element.parentElement!);
    for (let before = element.previousElementSibling; before; before = before.previousElementSibling) above += height(before);
    return above;
  };
  beforeEach(() => {
    dom = createDomTestHarness();
    port = document.createElement("div");
    article = document.createElement("article");
    port.append(article);
    dom.root.append(port);
    const real = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const from = top(this);
      const size = this === port ? 800 : height(this);
      return { x: 0, y: from, left: 0, right: 800, width: 800, top: from, height: size, bottom: from + size, toJSON: () => "" };
    };
    restoreBoxes = () => {
      Element.prototype.getBoundingClientRect = real;
    };
  });
  afterEach(async () => {
    restoreBoxes();
    await dom.cleanup();
  });
  const block = (tag: string, words: string, size = 100) => `<${tag} data-h="${size}" style="display:block">${words}</${tag}>`;
  const paragraphs = (...words: string[]) => words.map((word) => block("p", word)).join("");
  const list = (...items: string[]) => `<ul style="display:block">${items.map((item) => block("li", item, 40)).join("")}</ul>`;
  const edge = () => {
    const blocks = [...article.querySelectorAll("p, li, h2")];
    const at = blocks.find((element) => element.getBoundingClientRect().bottom > 0)!;
    return [at.textContent, at.getBoundingClientRect().top];
  };
  /** Reads `before` scrolled to `from` while it is drawn anew as `after`: what stands at the top edge then, and its distance. */
  const read = (before: string, from: number, after: string) => {
    article.innerHTML = before;
    port.scrollTop = from;
    const putBack = keepBookRow(article, port);
    article.innerHTML = after;
    putBack?.()();
    return edge();
  };

  test.each([
    ["written above it", paragraphs("A", "B", "C", "D"), 230, paragraphs("New", "A", "B", "C", "D"), ["C", -30]],
    ["written right above it", paragraphs("A", "B", "C", "D"), 230, paragraphs("A", "B", "New", "C", "D"), ["C", -30]],
    ["written below it", paragraphs("A", "B", "C", "D"), 230, paragraphs("A", "B", "C", "New", "D"), ["C", -30]],
    ["removed above it", paragraphs("A", "B", "C", "D"), 230, paragraphs("B", "C", "D"), ["C", -30]],
    ["changed on both sides", paragraphs("A", "B", "C", "D", "E"), 230, paragraphs("A1", "New", "B", "C", "D1", "E"), ["C", -30]],
    [
      "changed itself, with a new block above",
      paragraphs("A", "B", "C", "D"),
      230,
      paragraphs("New", "A", "B", "C, too", "D"),
      ["C, too", -30],
    ],
    ["removed itself", paragraphs("A", "B", "C", "D"), 230, paragraphs("A", "B", "D"), ["D", -30]],
    ["the same words more than once", paragraphs("A", "", "", "", "E"), 230, paragraphs("New", "A", "", "", "", "E"), ["", -30]],
    [
      "a new item above in the same list",
      paragraphs("A") + list("x", "y", "z"),
      150,
      paragraphs("A") + list("new", "x", "y", "z"),
      ["y", -10],
    ],
    ["a list that became a paragraph", paragraphs("A") + list("x", "y", "z"), 150, paragraphs("A", "x y z", "B"), ["x y z", -50]],
  ] as const)("stays where it is: %s", (_name, before, from, after, expected) => {
    expect(read(before, from, after)).toEqual([...expected]);
  });

  test("nothing is moved while the head of the note stands at the top edge", () => {
    article.innerHTML = `${block("h1", "Plan")}<div class="nb-head" style="display:block">${paragraphs("Contents")}</div>${paragraphs("A")}`;
    port.scrollTop = 130;
    expect(keepBookRow(article, port)).toBeNull();
  });
});
