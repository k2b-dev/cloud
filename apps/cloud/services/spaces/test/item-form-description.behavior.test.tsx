import { describe, expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { isServer, render } from "solid-js/web";
import type { SpaceColumn } from "@/contracts";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import { buttonNamed, installV2Globals, writeMarkdownField } from "./v2-dom";

// The description of a task or event is written in the Markdown field of @k2b/editor: it reads as the item will show
// it, and its editor (with the formatting bar, lists and formatting keys, which packages/editor tests) comes with the
// first edit. What is written there is the description the form sends.

const SPACE_ID = "11111111-1111-4111-8111-111111111111";
const columns: SpaceColumn[] = [
  { id: "22222222-2222-4222-8222-222222222222", spaceId: SPACE_ID, name: "Open", color: null, rank: "1024", isDone: false },
];

describe("Spaces item description", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  test("the full form writes the description in the Markdown field and sends it with the item", async () => {
    const dom = createDomTestHarness();
    installV2Globals(dom);
    const { default: ItemForm } = await import("../src/frontend/[id]/_components/shared/ItemForm");
    const sent: { title: string; description?: string }[] = [];
    const dispose = render(
      () =>
        createComponent(ItemForm, {
          space: { id: SPACE_ID, name: "Website relaunch", color: "#2563eb" },
          columns,
          tags: [],
          defaults: { type: "task", columnId: columns[0]!.id, title: "Inventur" },
          onSubmit: (data) => void sent.push(data),
          onCancel: () => undefined,
        }),
      dom.root,
    );
    try {
      // before the first edit the field reads as text, with no editor on the page
      expect(dom.document.querySelector(".k2-mdfield")?.getAttribute("data-state")).toBe("read");
      expect(dom.document.querySelector(".cm-editor")).toBeNull();
      await writeMarkdownField(dom, "Description", "- count shelf **B**");
      buttonNamed(dom, "Create Task")?.click();
      // the form sends after its own checks; the test's timeout bounds the wait
      while (sent.length === 0) await Bun.sleep(10);
      expect(sent.map(({ title, description }) => ({ title, description }))).toEqual([
        { title: "Inventur", description: "- count shelf **B**" },
      ]);
    } finally {
      dispose();
      // A closing v2 dialog finishes its focus work a moment later, while the window still exists.
      await Bun.sleep(20);
      dom.cleanup();
    }
  });
});
