/**
 * When the editor reads on by itself, and when it stops (#6791). The frames come only when a test asks for them, and every
 * look at the clock finds 25 ms gone, so each piece of reading ends after one step.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { defineLanguageFacet, Language, type LanguageSupport, syntaxTree } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { NodeType, Parser, type PartialParse, Tree } from "@lezer/common";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";

describe("reading what is on the screen", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  let dom: ReturnType<typeof createDomTestHarness>;
  let clock: ReturnType<typeof spyOn<DateConstructor, "now">>;
  let views: EditorView[];
  let waiting: Map<number, FrameRequestCallback>;
  let asked: number;
  let looks: number;
  const frames = {
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };

  beforeEach(() => {
    dom = createDomTestHarness();
    views = [];
    waiting = new Map();
    asked = 0;
    looks = 0;
    globalThis.requestAnimationFrame = (callback) => {
      waiting.set(++asked, callback);
      return asked;
    };
    globalThis.cancelAnimationFrame = (id) => void waiting.delete(id);
    clock = spyOn(Date, "now").mockImplementation(() => 25 * looks++);
  });
  afterEach(() => {
    clock.mockRestore();
    for (const view of views) view.destroy();
    Object.assign(globalThis, frames);
    dom.cleanup();
  });

  const open = (doc: string, extensions: Extension) => {
    const view = new EditorView({ parent: dom.root, state: EditorState.create({ doc, extensions }) });
    views.push(view);
    return view;
  };
  /** Lets frames come until nobody asks for one any more, and returns how many came. */
  const frame = (most = Number.POSITIVE_INFINITY) => {
    let came = 0;
    while (waiting.size > 0 && came < most) {
      const now = [...waiting.values()];
      waiting.clear();
      came++;
      for (const callback of now) callback(0);
    }
    return came;
  };
  const markdown = async () => (await import("../markdown")).markdownExtension();
  const note = Array.from({ length: 30 }, (_, index) => `Line ${index + 1}`).join("\n\n");

  /** Where the screen ends. The test page has no layout, so it is a few lines high. */
  const end = (view: EditorView) => view.viewport.to;

  test("it reads one piece in each frame to the end of the screen, and asks for no frame while that is read", async () => {
    const view = open(note, await markdown());
    expect(syntaxTree(view.state).length).toBeLessThan(end(view));
    expect(frame()).toBeWithin(5, 60);
    expect(syntaxTree(view.state).length).toBeWithin(end(view), note.length);
    expect(view.state.doc.toString()).toBe(note);

    clock.mockImplementation(() => 0);
    const before = asked;
    for (let key = 0; key < 20; key++) view.dispatch({ changes: { from: 4, insert: "x" }, selection: { anchor: 5 } });
    view.dispatch({ selection: { anchor: 40 } });
    expect(asked).toBe(before);
  });

  test("it reads nothing while the tab is hidden and no frame comes, and goes on when the tab is back", async () => {
    const view = open(note, await markdown());
    const { length } = syntaxTree(view.state);
    const before = looks;
    await Bun.sleep(50);
    expect([looks, syntaxTree(view.state).length]).toEqual([before, length]);
    frame();
    expect(syntaxTree(view.state).length).toBeGreaterThanOrEqual(end(view));
  });

  test("it stops with the editor, also when a language comes later", async () => {
    const { codeLanguage, readShown } = await import("./read-shown");
    const language = codeLanguage({ name: "Later", load: async () => (await import("@codemirror/lang-json")).json() });
    const view = open(note, [await markdown(), readShown]);
    frame(2);
    view.destroy();
    expect(waiting.size).toBe(0);
    await language.load();
    expect(waiting.size).toBe(0);
  });

  test("it gives up a text that cannot be read further, until the text changes", async () => {
    const { readShown } = await import("./read-shown");
    let steps = 0;
    class Stuck extends Parser {
      createParse(): PartialParse {
        let stopped = false;
        return {
          parsedPos: 0,
          stoppedAt: null,
          advance() {
            steps++;
            return stopped ? new Tree(NodeType.none, [], [], 0) : null;
          },
          stopAt() {
            stopped = true;
          },
        };
      }
    }
    const stuck = new Language(defineLanguageFacet(), new Stuck(), [], "stuck");
    const view = open(note, [stuck, readShown]);
    expect(frame(5000)).toBeWithin(1000, 1200);
    const read = steps;
    view.dispatch({ selection: { anchor: 3 } });
    expect(frame(5000)).toBeLessThan(5);
    expect(steps).toBe(read);
    view.dispatch({ changes: { from: 0, insert: "x" } });
    expect(frame(5000)).toBeWithin(1000, 1200);
  });

  /** A note whose first lines are code in a language that loads with `load`, and what the editor has read there. */
  const openCode = async (load: () => Promise<LanguageSupport>) => {
    const { markdown: markdownExt, markdownLanguage } = await import("@codemirror/lang-markdown");
    const { codeLanguage, readShown } = await import("./read-shown");
    const view = open("```data\n[1]\n```\n\nEnd", [
      markdownExt({ base: markdownLanguage, codeLanguages: [codeLanguage({ name: "Data", load })] }),
      readShown,
    ]);
    return () => syntaxTree(view.state).resolveInner(view.state.doc.toString().indexOf("1"), 1).name;
  };

  test("code is read again once its language is there", async () => {
    const { json } = await import("@codemirror/lang-json");
    const language = Promise.withResolvers<LanguageSupport>();
    const read = await openCode(() => language.promise);
    frame();
    expect(read()).not.toBe("Number");
    language.resolve(json());
    await Bun.sleep(0);
    expect(frame(5000)).toBeWithin(1, 100);
    expect(read()).toBe("Number");
  });

  test("a language that cannot be loaded is not asked for again and again", async () => {
    let asks = 0;
    const logged = spyOn(console, "error").mockImplementation(() => {});
    try {
      await openCode(async () => {
        asks++;
        throw new Error("offline");
      });
      frame();
      const before = asks;
      await Bun.sleep(0);
      expect(frame(5000)).toBe(0);
      expect(before).toBeGreaterThan(0);
      expect(asks).toBe(before);
    } finally {
      logged.mockRestore();
    }
  });
});
