import { describe, expect, test } from "bun:test";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { TAB_KEY_PREFERENCE_EVENT } from "../detail/events";
import type { Notebook } from "../sidebar/types";

const notebook: Notebook = {
  id: "notes1",
  name: "Research",
  description: "Shared research notes",
  icon: "ti ti-flask",
  homepageNoteId: null,
  defaultPresentationMode: "write",
  noteDeletePermission: "write",
  defaultNoteTitleTemplate: "{{ date }}",
  createdBy: "user-id",
  createdAt: "2026-08-10T10:00:00.000Z",
  updatedAt: "2026-08-10T10:00:00.000Z",
};

const preferenceByLabel = (root: HTMLElement, label: string) =>
  Array.from(root.querySelectorAll("label"))
    .find((element) => element.textContent?.trim().startsWith(label))
    ?.querySelector<HTMLInputElement>('input[type="checkbox"]');

describe("personal view preferences", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  test("saves in this browser and tells an open editor to apply it", async () => {
    const dom = createDomTestHarness();
    const { FeaturesSection } = await import("./FeaturesSection");
    const { createSettings } = await import("@k2b/ui/v2");
    const settings = createSettings();
    const { readTabMovesFocus } = await import("./NotebookSettingsStore");
    let notified = 0;
    const onPreference = () => notified++;
    window.addEventListener(TAB_KEY_PREFERENCE_EVENT, onPreference);
    const dispose = render(
      () => <FeaturesSection settings={settings} notebook={notebook} isAdmin={false} onNotebookChange={() => undefined} />,
      dom.root,
    );

    try {
      const toggle = preferenceByLabel(dom.root, "Tab moves focus instead of indenting");
      expect(toggle?.checked).toBe(false);
      expect(readTabMovesFocus()).toBe(false);

      toggle?.click();
      expect(toggle?.checked).toBe(true);
      expect(readTabMovesFocus()).toBe(false);
      expect(await settings.save()).toBe(true);
      expect(readTabMovesFocus()).toBe(true);
      expect(notified).toBe(1);

      toggle?.click();
      expect(await settings.save()).toBe(true);
      expect(readTabMovesFocus()).toBe(false);
      expect(notified).toBe(2);
    } finally {
      window.removeEventListener(TAB_KEY_PREFERENCE_EVENT, onPreference);
      dispose();
      dom.cleanup();
    }
  });
});

describe("the templates of a notebook", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  test("a list that does not load and a list without own templates are the shared state", async () => {
    const dom = createDomTestHarness();
    const { TemplatesSection } = await import("./TemplatesSection");
    const { createSettings } = await import("@k2b/ui/v2");
    // the modules listen on the document of the first test; each test has one of its own
    delegateEvents(["click"], dom.document);
    const original = globalThis.fetch;
    let online = false;
    globalThis.fetch = Object.assign(
      async () => (online ? Response.json([]) : Response.json({ message: "The database is asleep" }, { status: 503 })),
      { preconnect: original.preconnect },
    );
    const until = async (selector: string) => {
      for (let turn = 0; turn < 50; turn++) {
        const found = dom.root.querySelector<HTMLElement>(selector);
        if (found) return found;
        await Bun.sleep(1);
      }
      throw new Error(`${selector} did not appear`);
    };
    const words = (element: HTMLElement) => element.textContent?.replace(/\s+/g, " ").trim();
    const dispose = render(() => <TemplatesSection settings={createSettings()} notebook={notebook} canWrite />, dom.root);
    try {
      const failed = await until('[data-k2-part="Failed"]');
      expect(failed.querySelector('.k2-ill[data-name="error"]')).not.toBeNull();
      expect(failed.getAttribute("role")).toBe("alert");
      // one sentence of ours with one underlined way on, no words of the server
      expect(words(failed.querySelector<HTMLElement>(".k2-state-text")!)).toBe("The templates could not be loaded. Retry");
      expect(failed.querySelectorAll("button.k2-state-inline")).toHaveLength(1);

      online = true;
      failed.querySelector<HTMLButtonElement>("button")!.click();
      // a small list in the settings says it in one quiet line
      const empty = await until('[data-k2-part="Empty"][data-quiet]');
      expect(words(empty)).toBe("No own templates yet: open a note’s menu and choose “Save as template…”.");
    } finally {
      dispose();
      globalThis.fetch = original;
      dom.cleanup();
    }
  });
});
