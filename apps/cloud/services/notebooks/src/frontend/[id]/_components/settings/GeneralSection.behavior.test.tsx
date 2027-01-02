import { describe, expect, test } from "bun:test";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import type { Notebook } from "../sidebar/types";

const notebook: Notebook = {
  id: "notes1",
  name: "Research",
  description: null,
  icon: null,
  // The home page is in the trash: here it counts as none.
  homepageNoteId: null,
  defaultPresentationMode: "write",
  noteDeletePermission: "write",
  defaultNoteTitleTemplate: "Note",
  createdBy: null,
  createdAt: "2026-08-10T10:00:00.000Z",
  updatedAt: "2026-08-10T10:00:00.000Z",
};

describe("the general settings of a notebook", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  test("a new name leaves the home page alone, which may be in the trash", async () => {
    const dom = createDomTestHarness();
    const { GeneralSection } = await import("./GeneralSection");
    const { createSettings } = await import("@k2b/ui/v2");
    const settings = createSettings();
    delegateEvents(["input"], dom.document);
    const original = globalThis.fetch;
    const sent: unknown[] = [];
    globalThis.fetch = Object.assign(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as Partial<Notebook>;
        sent.push(body);
        return Response.json({ ...notebook, ...body });
      },
      { preconnect: original.preconnect },
    );
    const dispose = render(
      () => (
        <GeneralSection
          settings={settings}
          notebook={notebook}
          canWrite
          dateConfig={{ locale: "en", timeZone: "UTC" }}
          onNotebookChange={() => undefined}
        />
      ),
      dom.root,
    );
    try {
      const name = dom.root.querySelector<HTMLInputElement>('input[name="name"]')!;
      name.value = "Field notes";
      name.dispatchEvent(new Event("input", { bubbles: true }));
      expect(await settings.save()).toBe(true);
      expect(sent).toEqual([{ name: "Field notes", description: null, icon: null, defaultNoteTitleTemplate: "Note" }]);
    } finally {
      dispose();
      globalThis.fetch = original;
      dom.cleanup();
    }
  });
});
