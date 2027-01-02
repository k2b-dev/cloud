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

  test("a quote with a word is a notice, and the cursor in it shows its source", async () => {
    const source = "Intro\n\n> [!recipe] Pancakes\n> Mix **flour**\nand milk.\n\n> [!tip]\n> Rest.\n\n> Quote\n\nOutro";
    using editor = await mount(0, source);
    const cards = () => Array.from(editor.root.querySelectorAll(".k2b-notice-card"));
    expect(cards().map((card) => [card.getAttribute("data-tone"), card.querySelector(".k2b-notice-card__title")?.textContent])).toEqual([
      ["neutral", "Pancakes"],
      ["success", "Tipp"],
    ]);
    expect(cards()[0]!.querySelector(".k2b-notice-card__body")?.innerHTML).toBe("Mix <strong>flour</strong><br>and milk.");
    expect(editor.view.contentDOM.textContent).toContain("> Quote");
    editor.view.dispatch({ selection: { anchor: source.indexOf("flour") } });
    expect(cards()).toHaveLength(1);
    expect(editor.view.contentDOM.textContent).toContain("> [!recipe] Pancakes");
    expect(editor.view.state.doc.toString()).toBe(source);
  });

  test("a body decorator receives offsets into the note for the text of a quote", async () => {
    const source = "Intro\n\n> [!recipe] Title\n>\n>   **first** #tag  \n > second #food\nlazy #end\n\nEnd";
    let given: [string, number] | undefined;
    using editor = await mount(0, source, {
      html: (body, raw, from) => {
        given = [raw, from];
        return body;
      },
      connect: () => {},
    });
    const [raw, from] = given!;
    for (const word of ["**first**", "#tag", "#food", "#end"]) expect(from + raw.indexOf(word), word).toBe(source.indexOf(word));
    expect(raw).not.toContain(">");
    expect(editor.root.querySelector(".k2b-notice-card__body")?.textContent).toBe("first #tag  second #foodlazy #end");
  });

  test("a line without a sign starts in the card where the person wrote it", async () => {
    for (const [first, below] of [
      ["> Text", ["| Room | Count |", "| --- | --- |", "| Hall | 3 |"]],
      ["> - Item", ["===", "more"]],
      ["> - Item", ["--- | ---", ":::"]],
    ] as const) {
      const source = ["Intro\n", "> [!note] Box", first, ...below].join("\n");
      using editor = await mount(0, source);
      const body = editor.root.querySelector(".k2b-notice-card__body")!;
      expect(body.innerHTML.split("<br>").map((line) => line.replace(/<[^>]*>/g, ""))).toEqual([first.slice(2), ...below]);
    }
  });

  test("a word or a title with HTML adds no element", async () => {
    const name = `"><img src=x onerror=alert(1)><svg class="k2b-callout__icon"><path d="M0 0"/></svg>`;
    using editor = await mount(0, `Intro\n\n> [!recipe] ${name}\n> ${name}\n\n> [!${name}] Title\n> Text\n\nOutro`);
    expect(editor.root.querySelectorAll("img")).toHaveLength(0);
    expect(editor.root.querySelectorAll("svg")).toHaveLength(1);
    expect(editor.root.querySelector(".k2b-notice-card__title")?.textContent).toBe(name);
  });
});
