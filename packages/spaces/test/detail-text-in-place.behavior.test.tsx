import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createComponent, createSignal, Show } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import type { SpaceComment } from "@/contracts";
import { createDomTestHarness, type DomTestHarness } from "../../ui/test/dom";
import { buttonNamed, installV2Globals, menuEntry, writeInEditor } from "./v2-dom";

// The description and a comment are edited where they are read: no dialog opens, a refusal stays under the text with the
// text still there, and an unsaved description waits with its item.

const userId = "33333333-3333-4333-8333-333333333333";
const patched: string[] = [];
let answer: () => Response | Promise<Response> = () => Response.json({ id: "Com001" });
if (!isServer) {
  mock.module("@/api/client", () => ({
    apiClient: {
      ":id": {
        items: {
          ":itemId": {
            comments: {
              ":commentId": {
                $patch: async ({ json }: { json: { content: string } }) => {
                  patched.push(json.content);
                  return answer();
                },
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
  await Bun.sleep(20);
};

describe("Spaces text edited in place", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  let dom: DomTestHarness;
  let dispose: () => void = () => undefined;
  beforeEach(() => {
    dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    dom.root.className = "k2b-ui";
    installV2Globals(dom);
    delegateEvents(["click", "input", "keydown"], dom.document);
    patched.length = 0;
    answer = () => Response.json({ id: "Com001" });
  });
  afterEach(async () => {
    dispose();
    await dom.settlePopupTimers();
    dom.cleanup();
  });

  /** The open editor of the text that is being edited. */
  const editor = () => dom.root.querySelector<HTMLElement>(".it-edit .k2-mdfield");

  const mountDescription = async (first: string | null, save: (next: string | null) => Promise<unknown>) => {
    const { LocaleProvider } = await import("@k2b/ui");
    const { default: ItemDescription } = await import("../src/frontend/[id]/_components/detail/ItemDescription.port");
    const [itemId, setItemId] = createSignal("Item01");
    dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "en",
          get children() {
            return createComponent(ItemDescription, {
              get itemId() {
                return itemId();
              },
              itemTitle: "Count stock",
              get value() {
                return itemId() === "Item01" ? first : "Another text";
              },
              canEdit: true,
              drafts: new Map(),
              save,
            });
          },
        }),
      dom.root,
    );
    return { setItemId };
  };

  test("a task without a description gets one from its button, saved and read in the same place", async () => {
    const saved: (string | null)[] = [];
    await mountDescription(null, async (next) => saved.push(next));
    buttonNamed(dom, "Add description")!.click();
    await writeInEditor(editor()!, "Bring the **blue** boxes");
    buttonNamed(dom, "Save")!.click();
    await settle();
    expect(saved).toEqual(["Bring the **blue** boxes"]);
    expect(editor()).toBeNull();
    expect(dom.root.querySelector(".it-desc-read strong")?.textContent).toBe("blue");
    expect(dom.document.querySelector('[role="dialog"]')).toBeNull();
  });

  test("a refused description keeps its text and says why under it", async () => {
    await mountDescription("Old text", async () => {
      throw new Error("The task is locked.");
    });
    buttonNamed(dom, "Edit description")!.click();
    await writeInEditor(editor()!, "New text");
    buttonNamed(dom, "Save")!.click();
    await settle();
    expect(editor()?.textContent).toContain("New text");
    expect(dom.root.querySelector(".it-edit")?.textContent).toContain("The task is locked.");
    buttonNamed(dom, "Cancel")!.click();
    await settle();
    expect(dom.root.querySelector(".it-desc-read")?.textContent).toContain("Old text");
    expect(dom.document.activeElement).toBe(buttonNamed(dom, "Edit description")!);
  });

  test("an unsaved description waits with its item while another one is open", async () => {
    const { setItemId } = await mountDescription("Old text", async () => undefined);
    buttonNamed(dom, "Edit description")!.click();
    await writeInEditor(editor()!, "Half a thought");
    setItemId("Item02");
    await settle();
    expect(editor()).toBeNull();
    expect(dom.root.textContent).toContain("Another text");
    setItemId("Item01");
    await settle();
    expect(editor()?.textContent).toContain("Half a thought");
    // The person came for the item, not for the text: the keyboard stays where it was.
    expect(editor()?.contains(dom.document.activeElement)).toBe(false);
  });

  const comment: SpaceComment = {
    id: "Com001",
    itemId: "Item01",
    recurrenceId: null,
    userId,
    userName: "Robin Example",
    userAvatarHash: null,
    content: "Boxes are here.",
    createdAt: "2026-10-15T07:00:00.000Z",
    updatedAt: "2026-10-15T07:00:00.000Z",
    canEdit: true,
    canDelete: true,
  };
  const mountComments = async () => {
    const { LocaleProvider } = await import("@k2b/ui");
    // The page's Workspace holds its toasts, also those of a part that has left.
    const { Workspace } = await import("@k2b/ui/v2");
    const { default: CommentsSection } = await import("../src/frontend/[id]/_components/detail/CommentsSection.port");
    let updates = 0;
    const drafts = new Map<string, string>();
    const [comments, setComments] = createSignal([comment]);
    const [open, setOpen] = createSignal(true);
    dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "en",
          get children() {
            return createComponent(Workspace, {
              get children() {
                return createComponent(Show, {
                  keyed: true,
                  get when() {
                    return open();
                  },
                  get children() {
                    return createComponent(CommentsSection, {
                      drafts,
                      spaceId: "Space1",
                      itemId: "Item01",
                      itemTitle: "Count stock",
                      recurrenceId: null,
                      get comments() {
                        return comments();
                      },
                      total: 1,
                      loading: false,
                      hasMore: false,
                      loadingMore: false,
                      refreshing: false,
                      loadingRows: 1,
                      loaded: true,
                      onLoadMore: () => undefined,
                      onRetry: () => undefined,
                      currentUserId: userId,
                      onUpdate: () => void updates++,
                      canWrite: true,
                    });
                  },
                });
              },
            });
          },
        }),
      dom.root,
    );
    (await menuEntry(dom, "More actions for Robin Example", "Edit comment"))!.click();
    await settle();
    return { updates: () => updates, setComments, setOpen };
  };

  test("a comment is edited in its own row, and saving closes the editor", async () => {
    const { updates } = await mountComments();
    expect(dom.document.querySelector('[role="dialog"]')).toBeNull();
    expect(editor()?.closest(".it-cmt")).not.toBeNull();
    await writeInEditor(editor()!, "Boxes are in hall B.");
    buttonNamed(dom, "Save comment")!.click();
    await settle();
    expect(patched).toEqual(["Boxes are in hall B."]);
    expect(updates()).toBe(1);
    expect(editor()).toBeNull();
    expect(dom.document.activeElement).toBe(buttonNamed(dom, "More actions for Robin Example")!);
  });

  test("a refused comment edit keeps the text and says why under it", async () => {
    answer = () => Response.json({ message: "The comment is gone." }, { status: 404 });
    const { updates } = await mountComments();
    await writeInEditor(editor()!, "Boxes are in hall B.");
    buttonNamed(dom, "Save comment")!.click();
    await settle();
    expect(updates()).toBe(0);
    expect(editor()?.textContent).toContain("Boxes are in hall B.");
    expect(dom.root.querySelector(".it-cmt .it-edit")?.textContent).toContain("The comment is gone.");
  });

  test("a live update and a second edit leave the text of an open comment alone", async () => {
    const { setComments } = await mountComments();
    const first = editor()!;
    await writeInEditor(first, "Boxes are in hall B.");
    setComments([{ ...comment }, { ...comment, id: "Com002", userName: "Sam Example", createdAt: "2026-10-15T08:00:00.000Z" }]);
    await settle();
    expect(editor()).toBe(first);
    (await menuEntry(dom, "More actions for Sam Example", "Edit comment"))!.click();
    await settle();
    expect(dom.root.querySelectorAll(".it-edit").length).toBe(2);
    expect(editor()).toBe(first);
    expect(first.textContent).toContain("Boxes are in hall B.");
  });

  test("an unsaved comment edit waits with its item, and a save refused by then names the item", async () => {
    let refuse = (_: Response) => {};
    answer = () => new Promise<Response>((resolve) => (refuse = resolve));
    const { setOpen } = await mountComments();
    await writeInEditor(editor()!, "Boxes are in hall B.");
    buttonNamed(dom, "Save comment")!.click();
    await settle();
    setOpen(false);
    refuse(Response.json({ message: "The comment is gone." }, { status: 404 }));
    await settle();
    expect(dom.document.body.textContent).toContain("Your text in “Count stock” was not saved: The comment is gone.");
    setOpen(true);
    await settle();
    expect(editor()?.textContent).toContain("Boxes are in hall B.");
    expect(editor()?.contains(dom.document.activeElement)).toBe(false);
  });
});
