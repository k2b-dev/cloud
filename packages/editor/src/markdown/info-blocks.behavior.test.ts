import { describe, expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";
import { markdownEditorFocused } from "./_lib/cursor-zone-field";
import type { DecorateBody } from "./info-blocks";

const doc = "Intro\n\n:::warning\nBack up **first**.\n:::\n\nOutro";

const mount = async (anchor: number, source = doc, decorate?: DecorateBody) => {
  const dom = createDomTestHarness();
  // @k2b/ui's browser build needs the DOM globals before it loads.
  const { infoBlocksExtension } = await import("./info-blocks");
  const view = new EditorView({
    parent: dom.root,
    // The person put the caret at `anchor`.
    state: EditorState.create({
      doc: source,
      selection: { anchor },
      extensions: [markdownEditorFocused.init(() => true), infoBlocksExtension("de", decorate)],
    }),
  });
  return {
    view,
    root: dom.root,
    [Symbol.dispose]: () => {
      view.destroy();
      dom.cleanup();
    },
  };
};

describe("editor notice blocks", () => {
  if (isServer) {
    test.skip("editor notice blocks run with browser export conditions", () => {});
    return;
  }

  test("a notice outside the cursor shows its decorative type icon and tone colour", async () => {
    using editor = await mount(0);
    const card = editor.root.querySelector(".k2b-notice-card");
    expect(card?.getAttribute("data-tone")).toBe("warning");
    expect(card?.getAttribute("role")).toBe("note");
    expect(card?.querySelectorAll('svg.k2b-callout__icon[aria-hidden="true"]')).toHaveLength(1);
    expect(card?.querySelector(".k2b-sr-only")?.textContent).toBe("Warnung: ");
    expect(card?.querySelector(".k2b-notice-card__body")?.innerHTML).toBe("Back up <strong>first</strong>.");
    expect(card?.querySelector(".k2b-notice-card__icon, .k2b-notice-card__title, i")).toBeNull();
  });

  test("a body decorator receives current source offsets after trimming and edits before the block", async () => {
    const source = "Intro\n\n:::note Title\n  \n   **first** #tag  \n:::\n\nEnd";
    using editor = await mount(0, source, {
      html: (body, raw, from) => `<b data-offset="${from}" data-source="${raw}">${body}</b>`,
      connect: () => {},
    });
    const check = () => {
      const body = editor.root.querySelector<HTMLElement>(".k2b-notice-card__body > b")!;
      expect(body.querySelector("strong")?.textContent).toBe("first");
      expect(body.dataset.source).toBe("**first** #tag");
      expect(Number(body.dataset.offset)).toBe(editor.view.state.doc.toString().indexOf("**first**"));
    };
    check();
    editor.view.dispatch({ changes: { from: 0, insert: "New " } });
    check();
  });

  test("a titled notice shows its title like in the book view", async () => {
    using editor = await mount(0, "Intro\n\n:::warning Before deleting\nBack up **first**.\n:::\n\nOutro");
    const card = editor.root.querySelector(".k2b-notice-card");
    expect(card?.querySelector(".k2b-notice-card__title")?.textContent).toBe("Before deleting");
    expect(card?.querySelector(".k2b-sr-only")).toBeNull();
    expect(editor.view.contentDOM.textContent).not.toContain(":::warning");
  });

  // An earlier block, empty or not, must end at its own `:::` instead of the notice's.
  for (const [kind, before] of [
    ["table of contents", ":::toc\n:::"],
    ["query", ":::query\nsource: notes\n:::"],
    ["data block", ":::data\nkey: value\n:::"],
    ["notice", ":::note\nFirst.\n:::"],
    ["empty notice", ":::note\n:::"],
  ] as const) {
    test(`a notice after a ${kind} renders like in the book view`, async () => {
      const source = `${before}\n\n:::info\nRead **this**.\n:::\n\nOutro`;
      using editor = await mount(source.length, source);
      const card = Array.from(editor.root.querySelectorAll(".k2b-notice-card")).at(-1);
      expect(card?.getAttribute("data-tone")).toBe("info");
      expect(card?.querySelector(".k2b-notice-card__body")?.innerHTML).toBe("Read <strong>this</strong>.");
      expect(editor.view.contentDOM.textContent).not.toContain(":::info");
    });
  }

  test("a notice inside a code fence stays source like in the book view", async () => {
    const source = "```md\n:::info\nExample\n:::\n```\n\nOutro";
    using editor = await mount(source.length, source);
    expect(editor.root.querySelector(".k2b-notice-card")).toBeNull();
    expect(editor.view.contentDOM.textContent).toContain(":::info");
  });

  test("the cursor inside a notice shows its source for editing", async () => {
    using editor = await mount(doc.indexOf("Back up"));
    expect(editor.root.querySelector(".k2b-notice-card")).toBeNull();
    expect(editor.view.contentDOM.textContent).toContain(":::warning");
  });
});
