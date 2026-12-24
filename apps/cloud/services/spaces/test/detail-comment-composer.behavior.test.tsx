import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../packages/ui/test/dom";
import { buttonNamed, installV2Globals, writeMarkdownField } from "./v2-dom";

// The comment composer of the open item is the Markdown field of @k2b/editor: Ctrl or Cmd with Enter sends and empties
// it, Enter and Shift with Enter start a new line and send nothing. Its lists and formatting keys are the editor's own
// (packages/editor tests them).

const posted: string[] = [];
if (!isServer) {
  mock.module("@/api/client", () => ({
    apiClient: {
      ":id": {
        items: {
          ":itemId": {
            comments: {
              $post: async ({ json }: { json: { content: string } }) => {
                posted.push(json.content);
                return Response.json({ id: "Com009" });
              },
            },
          },
        },
      },
    },
  }));
}

const settle = async () => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
  await Bun.sleep(10);
};

describe("Spaces comment composer", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  let dom: DomTestHarness;
  let dispose: () => void = () => undefined;
  let updates = 0;
  beforeEach(() => {
    dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    dom.root.className = "k2b-ui";
    installV2Globals(dom);
    delegateEvents(["click", "input", "keydown"], dom.document);
    posted.length = 0;
    updates = 0;
  });
  afterEach(() => {
    dispose();
    dom.cleanup();
  });

  const mount = async () => {
    const { LocaleProvider } = await import("@k2b/ui");
    const { default: CommentsSection } = await import("../src/frontend/[id]/_components/detail/CommentsSection.port");
    dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "en",
          get children() {
            return createComponent(CommentsSection, {
              spaceId: "Space1",
              itemId: "Item01",
              itemTitle: "Count stock",
              recurrenceId: null,
              comments: [],
              total: 0,
              loading: false,
              hasMore: false,
              loadingMore: false,
              refreshing: false,
              loadingRows: 1,
              loaded: true,
              onLoadMore: () => undefined,
              onRetry: () => undefined,
              currentUserId: "33333333-3333-4333-8333-333333333333",
              onUpdate: () => void updates++,
              canWrite: true,
            });
          },
        }),
      dom.root,
    );
  };
  /** Presses a key in the editor; true when something handled it instead of the browser. */
  const press = (content: HTMLElement, key: string, modifiers: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true, ...modifiers });
    content.dispatchEvent(event);
    return event.defaultPrevented;
  };
  /** The draft is kept while "Post comment" can be pressed. */
  const drafted = () => !buttonNamed(dom, "Post comment")?.disabled;

  test("Ctrl+Enter sends the comment and empties the field", async () => {
    await mount();
    const content = await writeMarkdownField(dom, "Add comment", "Looks **good**");
    expect(drafted()).toBe(true);
    expect(press(content, "Enter", { ctrlKey: true })).toBe(true);
    await settle();
    expect(posted).toEqual(["Looks **good**"]);
    expect(updates).toBe(1);
    expect(drafted()).toBe(false);
  });

  test("Enter and Shift+Enter send nothing and keep the draft", async () => {
    await mount();
    const content = await writeMarkdownField(dom, "Add comment", "First line");
    press(content, "Enter");
    press(content, "Enter", { shiftKey: true });
    await settle();
    expect(posted).toEqual([]);
    expect(drafted()).toBe(true);
  });
});
