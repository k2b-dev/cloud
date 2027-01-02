/**
 * CodeMirror reads a note in pieces and measures them with the clock, which also runs while the machine stands still. Once
 * its time is used up it plans no further reading, and what was on the screen kept its source until the next letter
 * (#6791). Here the clock jumps instead of the machine standing still, so the events come in the same order every time.
 */
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Browser, Page } from "playwright";
import { launchBrowser, pageErrors } from "../../../../../../../../../packages/ui/test/browser";
import { DRAWN_BLOCKS, KIND_SAMPLES } from "./every-kind.fixture";
import { startNotebookEditorFixture } from "./shared-text-editor.browser-fixture";

/** The source of each kind of block, and what stands in its place once the editor has read it. */
const BLOCKS = {
  diagram: [DRAWN_BLOCKS.diagram, ".cm-mermaid-widget"],
  formula: [DRAWN_BLOCKS.formula, ".cm-katex-block"],
  table: [KIND_SAMPLES.table, ".k2b-ste-table"],
  picture: ["![A plan](attach://Pict01 =120x80)", ".cm-image-widget"],
  chart: [DRAWN_BLOCKS.chart, ".cm-query-block-widget"],
  "info box": [":::warning Budget\nApprove the budget.\n:::", ".cm-notice-card-widget"],
} as const;
type Kind = keyof typeof BLOCKS;
const KINDS = Object.keys(BLOCKS) as Kind[];

const noteWith = (kind: Kind, above = 12) =>
  `# Title\n\n${Array.from({ length: above }, (_, index) => `Line ${index + 1} of the note.`).join("\n\n")}\n\n${BLOCKS[kind][0]}\n\nBelow the block.`;

/** The moments at which the machine stands still, as the clock of the page shows them. */
type Stalls = {
  /** The next reading is put aside after one step, or once it has looked at the clock `after` times, and the first one in
   *  the background loses 3.5 s. No frame comes before. */
  freeze(after?: number): void;
  /** Lets the frames come again when no reading was put aside. */
  release(): void;
  /** How many looks at the clock after that find another 3.5 s gone. */
  more: number;
  /** How many readings in the background lost 3.5 s. */
  frozen: number;
  /** Puts the reading aside that `act` starts, as 25 ms without the machine do. */
  aside(act: () => void): void;
};
declare global {
  interface Window {
    stalls: Stalls;
  }
}

/** Runs in the page before its own scripts. With `opening`, the machine stands still while the note opens. */
const stallingClock = (opening: number | null) => {
  const { now } = Date;
  const { requestAnimationFrame: frame, setTimeout: later } = window;
  const idle = window.requestIdleCallback;
  const held: FrameRequestCallback[] = [];
  let ahead = 0;
  let waiting = false;
  let before = 0;
  let putAside = false;
  /** How often the reading in the background has looked at the clock; null outside of one. */
  let looks: number | null = null;
  const stalls: Stalls = {
    more: opening ?? 0,
    frozen: 0,
    freeze(after = 0) {
      waiting = true;
      before = after;
    },
    release() {
      waiting = false;
      for (const callback of held.splice(0)) frame(callback);
    },
    aside(act) {
      putAside = true;
      act();
      putAside = false;
    },
  };
  Date.now = () => {
    if (looks !== null) {
      // CodeMirror looks twice before it reads, and then after each step.
      if (++looks === 3 && waiting) {
        stalls.frozen++;
        ahead += 3500;
        stalls.release();
      }
    } else if (putAside || (waiting && before-- <= 0)) ahead += 25;
    else if (stalls.more > 0) {
      stalls.more--;
      ahead += 3500;
    }
    return now() + ahead;
  };
  const inBackground = (run: () => void) => {
    looks = 0;
    try {
      run();
    } finally {
      looks = null;
    }
  };
  // CodeMirror reads on when the browser is idle, or after half a second where the browser does not tell that.
  if (idle) window.requestIdleCallback = (run, options) => idle((deadline) => inBackground(() => run(deadline)), options);
  else
    window.setTimeout = Object.assign(
      (run: TimerHandler, delay?: number, ...args: unknown[]) =>
        later(typeof run === "function" && delay === 500 ? () => inBackground(() => run(...args)) : run, delay, ...args),
      later,
    );
  window.requestAnimationFrame = (callback) => (waiting ? held.push(callback) : frame(callback));
  window.stalls = stalls;
  if (opening !== null) stalls.freeze();
};

let browser: Browser;
let server: Awaited<ReturnType<typeof startNotebookEditorFixture>>;
beforeAll(async () => {
  server = await startNotebookEditorFixture();
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  server?.stop();
});

const withNote = async (note: string, use: (page: Page) => Promise<void>, opening: number | null = null) => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1400 } });
  const errors = pageErrors(page);
  try {
    await page.addInitScript((text) => {
      window.noteText = text;
    }, note);
    await page.addInitScript(stallingClock, opening);
    await page.goto(server.url.href);
    await page.waitForFunction(() => window.noteHarness?.ready());
    await use(page);
    expect(errors).toEqual([]);
  } finally {
    await page.close();
  }
};

/** Waits until the block stands there. Nobody types, clicks or scrolls meanwhile. */
const comes = (page: Page, kind: Kind) =>
  page
    .locator(BLOCKS[kind][1])
    .first()
    .waitFor({ timeout: 4000 })
    .then(
      () => "drawn",
      () => "its source",
    );
const each = async (kinds: readonly Kind[], look: (kind: Kind) => Promise<unknown>) => {
  const seen: Partial<Record<Kind, unknown>> = {};
  for (const kind of kinds) seen[kind] = await look(kind);
  return seen;
};
const all = (kinds: readonly Kind[], value: unknown) => Object.fromEntries(kinds.map((kind) => [kind, value]));

for (const [freezes, more] of [
  ["one freeze", 0],
  ["two freezes", 2],
] as const)
  test(`a note that another person replaces is read to the end of the screen after ${freezes}`, async () => {
    const seen = await each(KINDS, async (kind) => {
      let result: unknown;
      await withNote("# Title\n\nFirst", async (page) => {
        const note = noteWith(kind);
        await page.evaluate(
          ([note, more]) => {
            window.stalls.more = more;
            window.stalls.freeze();
            window.noteHarness.reset(note);
          },
          [note, more] as const,
        );
        await page.waitForFunction(() => window.stalls.frozen === 1);
        result = await comes(page, kind);
        expect(await page.evaluate(() => window.noteHarness.editorText())).toBe(note);
      });
      return result;
    });
    expect(seen).toEqual(all(KINDS, "drawn"));
  }, 60_000);

test("a note that opens is read to the end of the screen after a freeze", async () => {
  const seen = await each(KINDS, async (kind) => {
    let result: unknown;
    await withNote(
      noteWith(kind),
      async (page) => {
        await page.waitForFunction(() => window.stalls.frozen === 1);
        result = await comes(page, kind);
      },
      60,
    );
    return result;
  });
  expect(seen).toEqual(all(KINDS, "drawn"));
}, 60_000);

test("a place further down is read when a person scrolls there after a freeze", async () => {
  const seen = await each(KINDS, async (kind) => {
    let result: unknown;
    await withNote("# Title\n\nFirst", async (page) => {
      await page.evaluate(
        (note) => {
          window.stalls.freeze();
          window.noteHarness.reset(note);
        },
        noteWith(kind, 400),
      );
      await page.waitForFunction(() => window.stalls.frozen === 1);
      await page.evaluate(() => window.noteHarness.showText("Line 400 of"));
      result = await comes(page, kind);
    });
    return result;
  });
  expect(seen).toEqual(all(KINDS, "drawn"));
}, 60_000);

test("code gets its colors after a freeze, also when its language comes later", async () => {
  await withNote("# Title\n\nFirst", async (page) => {
    const loads: (() => void)[] = [];
    await page.route("**/chunk-*.js", async (route) => {
      await new Promise<void>((load) => loads.push(load));
      await route.continue();
    });
    await page.evaluate((note) => {
      window.stalls.freeze();
      window.noteHarness.reset(note);
    }, `# Title\n\n${KIND_SAMPLES.code}\n\nBelow the block.`);
    await page.waitForFunction(() => window.stalls.frozen === 1);
    /** Whether the code stands there in the colors of its language. */
    const colored = () => {
      const line = [...document.querySelectorAll(".cm-line")].find((line) => line.textContent?.startsWith("const team"));
      return new Set([...(line?.querySelectorAll("span") ?? [])].map((part) => getComputedStyle(part).color)).size > 2;
    };
    // Longer than CodeMirror waits before it reads on.
    await page.waitForTimeout(700);
    expect(await page.evaluate(colored)).toBe(false);
    for (const load of loads) load();
    const comes = page.waitForFunction(colored, undefined, { timeout: 4000 });
    expect(
      await comes.then(
        () => "colored",
        () => "plain",
      ),
    ).toBe("colored");
    expect(loads.length).toBeGreaterThan(0);
  });
}, 20_000);

test("the code in a fence gets its colors wherever the machine stood still in it", async () => {
  await withNote(`# Title\n\n${KIND_SAMPLES.code}\n\nBelow the block.`, async (page) => {
    await page.waitForFunction(
      () => new Set([...document.querySelectorAll(".cm-line span")].map((part) => getComputedStyle(part).color)).size > 2,
    );
    const note = `# Title\n\n\`\`\`js\n${Array.from({ length: 8 }, (_, index) => `const value${index} = await notes.list("${index}");`).join("\n")}\n\`\`\`\n\nEnd`;
    const seen = await page.evaluate(async (note) => {
      const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
      const plain = () =>
        [...document.querySelectorAll(".cm-line")].filter(
          (line) =>
            line.textContent?.startsWith("const value") &&
            new Set([...line.querySelectorAll("span")].map((part) => getComputedStyle(part).color)).size < 3,
        ).length;
      const plainAt: number[] = [];
      let putAside = 0;
      for (const after of [16, 2, 4, 6, 8, 10, 12, 14, 18, 20, 22, 24, 26, 28]) {
        window.noteHarness.reset("# Title");
        // The frames that this asked for come before the machine stands still.
        await pause(50);
        window.stalls.freeze(after);
        window.noteHarness.reset(note);
        if (plain() > 0) putAside++;
        // The first freeze takes all the time that CodeMirror has for half a minute. It begins after half a second at the latest.
        for (let waited = 0; waited < 700 && window.stalls.frozen === 0; waited += 20) await pause(20);
        window.stalls.release();
        for (let waited = 0; waited < 400 && plain() > 0; waited += 20) await pause(20);
        if (plain() > 0) plainAt.push(after);
      }
      return { frozen: window.stalls.frozen, putAside, plainAt };
    }, note);
    expect(seen.plainAt).toEqual([]);
    expect(seen.frozen).toBe(1);
    expect(seen.putAside).toBeGreaterThan(4);
  });
}, 60_000);

/** What a person sees after each frame while another person writes and the machine stands still for a moment. */
const watchFrames = (page: Page, block: string, where: "above" | "end") =>
  page.evaluate(
    async ([block, where]) => {
      const { noteHarness, stalls } = window;
      const painted = () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => {
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = () => resolve();
            port2.postMessage(null);
          }),
        );
      const places = () =>
        [where === "above" ? "Line 12 " : "Line 40 ", "Below the block"].map((text) => {
          const line = [...document.querySelectorAll(".cm-line")].find((line) => line.textContent?.startsWith(text));
          if (!line) throw new Error(`"${text}" is not on the page`);
          return line.getBoundingClientRect().top;
        });
      const start = places();
      const { anchor, head } = noteHarness.blocks();
      let withoutDrawing = 0;
      let moved = 0;
      stalls.aside(() =>
        where === "above" ? noteHarness.peerReplace("Line 11 ", "LINE 11 ") : noteHarness.peerType("Below the block", " again"),
      );
      // CodeMirror reads on after half a second at the latest.
      for (const end = performance.now() + 900; performance.now() < end; ) {
        await painted();
        if (!document.querySelector(block)) withoutDrawing++;
        moved = Math.max(moved, ...places().map((top, index) => Math.round(Math.abs(top - start[index]!))));
      }
      const caret = noteHarness.blocks();
      return { withoutDrawing, moved, caretMoved: caret.anchor !== anchor || caret.head !== head };
    },
    [block, where] as const,
  );

for (const where of ["above", "end"] as const)
  test(`a drawing stays and nothing moves after a short stall while another person writes ${where === "above" ? "above it" : "at the end of the note"}`, async () => {
    const seen = await each(KINDS, async (kind) => {
      let result: unknown;
      // At the end of the page, a text that is shorter for a moment would move it.
      await withNote(noteWith(kind, where === "above" ? 12 : 40), async (page) => {
        await page.evaluate(
          ([kindAt, where]) => {
            window.noteHarness.caret(kindAt - 4);
            if (where === "end") window.noteHarness.showText("Below the block");
          },
          [noteWith(kind, where === "above" ? 12 : 40).indexOf(BLOCKS[kind][0]), where] as const,
        );
        expect(await comes(page, kind)).toBe("drawn");
        // The drawing of a diagram comes half a second after its frame, and a picture has to load.
        await page.waitForTimeout(1200);
        result = await watchFrames(page, BLOCKS[kind][1], where);
      });
      return result;
    });
    expect(seen).toEqual(all(KINDS, { withoutDrawing: 0, moved: 0, caretMoved: false }));
  }, 60_000);
