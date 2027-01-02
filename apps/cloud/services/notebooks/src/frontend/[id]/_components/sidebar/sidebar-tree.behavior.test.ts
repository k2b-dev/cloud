import { expect, spyOn, test } from "bun:test";
import { isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { sidebarNote } from "./sidebar-tree.test-fixture";

if (isServer) test.skip("runs with browser export conditions", () => {});
else
  test("showing a note whose notes above form a circle asks the server and ends", async () => {
    const dom = createDomTestHarness();
    const { createSidebarTree } = await import("./sidebar-tree");
    const answer = { levels: [{ parentId: null, total: 0, offset: 0, items: [] }], expandedIds: [] };
    const fetched = spyOn(globalThis, "fetch").mockImplementation((async () => Response.json(answer)) as unknown as typeof fetch);
    try {
      const inLevel = (id: string, parentId: string) => ({
        parentId,
        total: 1,
        offset: 0,
        items: [sidebarNote({ id, title: id, parentId, hasChildren: true })],
      });
      const tree = createSidebarTree({
        notebookId: () => "book01",
        sort: () => "title",
        initial: { total: 2, levels: [inLevel("one", "two"), inLevel("two", "one")], expandedIds: ["one", "two"] },
      });
      await tree.reveal("one");
      expect(fetched).toHaveBeenCalledTimes(1);
    } finally {
      fetched.mockRestore();
      await dom.cleanup();
    }
  });
