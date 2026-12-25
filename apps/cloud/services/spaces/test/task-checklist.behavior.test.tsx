import { describe, expect, mock, test } from "bun:test";
import { createComponent, createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import { ItemDrafts } from "../src/frontend/[id]/_components/detail/item-drafts";

let entries = [
  {
    id: "Step01",
    label: "Review copy",
    completed: false,
    createdAt: "2026-08-30T10:00:00.000Z",
    updatedAt: "2026-08-30T10:00:00.000Z",
  },
];

const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json" } });
if (!isServer) {
  mock.module("@/api/client", () => ({
    apiClient: {
      [":id"]: {
        items: {
          [":itemId"]: {
            checklist: {
              $post: async ({ json: body }: { json: { label: string } }) => {
                const entry = {
                  id: "Step02",
                  label: body.label,
                  completed: false,
                  createdAt: "2026-08-30T11:00:00.000Z",
                  updatedAt: "2026-08-30T11:00:00.000Z",
                };
                entries = [...entries, entry];
                return json(entry);
              },
              [":entryId"]: {
                $patch: async ({ param, json: body }: { param: { entryId: string }; json: { label?: string; completed?: boolean } }) => {
                  entries = entries.map((entry) => (entry.id === param.entryId ? { ...entry, ...body } : entry));
                  return json(entries.find((entry) => entry.id === param.entryId));
                },
                $delete: async ({ param }: { param: { entryId: string } }) => {
                  entries = entries.filter((entry) => entry.id !== param.entryId);
                  return json({ deleted: true });
                },
              },
            },
          },
        },
      },
    },
  }));
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 10));
};

describe("Spaces task checklist", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  test("adds, checks, renames, and removes label-only subtasks", async () => {
    entries = [
      {
        id: "Step01",
        label: "Review copy",
        completed: false,
        createdAt: "2026-08-30T10:00:00.000Z",
        updatedAt: "2026-08-30T10:00:00.000Z",
      },
    ];
    const dom = createDomTestHarness();
    dom.root.className = "k2b-ui";
    const { default: TaskChecklistSection } = await import("../src/frontend/[id]/_components/detail/TaskChecklistSection.port");
    const [adding, setAdding] = createSignal(false);
    const dispose = render(
      () =>
        createComponent(TaskChecklistSection, {
          spaceId: "Space1",
          itemId: "Item01",
          itemTitle: "Count stock",
          drafts: new ItemDrafts("user", "Space1"),
          entries,
          canWrite: true,
          get adding() {
            return adding();
          },
          onAdding: setAdding,
          onEmptied: () => undefined,
          onChanged: () => undefined,
        }),
      dom.root,
    );

    Object.assign(globalThis, {
      HTMLInputElement: dom.window.HTMLInputElement,
      HTMLSlotElement: dom.window.HTMLSlotElement,
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    });
    const box = (label: string) => dom.root.querySelector<HTMLInputElement>(`input[type="checkbox"][aria-label="${label}"]`);
    const words = () => [...dom.root.querySelectorAll<HTMLTextAreaElement>('textarea[aria-label="Subtask"]')];
    const button = (label: string) =>
      Array.from(dom.document.querySelectorAll<HTMLButtonElement>("button")).find(
        (entry) => entry.textContent?.trim() === label || entry.getAttribute("aria-label") === label,
      );
    const enter = (input: HTMLInputElement | HTMLTextAreaElement) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    const write = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };

    // The words are read and edited in one place; the box beside them ticks at once.
    expect(words().map((field) => field.value)).toEqual(["Review copy"]);
    box("Review copy")!.click();
    expect(dom.root.querySelector("h3 em")?.textContent).toBe("1 of 1");
    await flush();
    expect(entries[0]?.completed).toBe(true);

    write(words()[0]!, "Review final copy");
    // A field reports its change when it is left, which Enter does.
    words()[0]!.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(entries[0]?.label).toBe("Review final copy");
    expect(box("Review final copy")).not.toBeNull();
    // Empty words are no subtask: the saved ones come back.
    write(words()[0]!, "  ");
    words()[0]!.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(entries[0]?.label).toBe("Review final copy");
    expect(words()[0]!.value).toBe("Review final copy");

    expect(dom.root.querySelector('input[name="checklist-new"]')).toBeNull();
    button("Add subtask…")!.click();
    await flush();
    const add = dom.root.querySelector<HTMLInputElement>('input[name="checklist-new"]')!;
    // The words stand once: as the field's hint and name, never also as a label right above the same words.
    expect(add.placeholder).toBe("Add subtask…");
    expect(add.getAttribute("aria-label")).toBe("Add subtask…");
    expect(dom.root.textContent).not.toContain("Add subtask…");
    write(add, "Publish");
    enter(add);
    await flush();
    expect(entries.map((entry) => entry.label)).toEqual(["Review final copy", "Publish"]);
    expect(dom.root.querySelector("h3 em")?.textContent).toBe("1 of 2");
    // The row stays open for the next one, and Enter without words closes it.
    expect(dom.root.querySelector<HTMLInputElement>('input[name="checklist-new"]')).toBe(add);
    expect(add.value).toBe("");
    enter(add);
    await flush();
    expect(dom.root.querySelector('input[name="checklist-new"]')).toBeNull();

    button("Delete Review final copy")!.click();
    await flush();
    expect(entries.map((entry) => entry.label)).toEqual(["Publish"]);

    dispose();
    dom.cleanup();
  });

  test("shows nothing without subtasks until the first one is added", async () => {
    const dom = createDomTestHarness();
    dom.root.className = "k2b-ui";
    const { default: TaskChecklistSection } = await import("../src/frontend/[id]/_components/detail/TaskChecklistSection.port");
    const [adding, setAdding] = createSignal(false);
    const dispose = render(
      () =>
        createComponent(TaskChecklistSection, {
          spaceId: "Space1",
          itemId: "Item01",
          itemTitle: "Count stock",
          drafts: new ItemDrafts("user", "Space1"),
          entries: [],
          canWrite: true,
          get adding() {
            return adding();
          },
          onAdding: setAdding,
          onEmptied: () => undefined,
          onChanged: () => undefined,
        }),
      dom.root,
    );
    expect(dom.root.querySelector("section")).toBeNull();
    setAdding(true);
    expect(dom.root.querySelector('section input[name="checklist-new"]')).not.toBeNull();
    setAdding(false);
    expect(dom.root.querySelector("section")).toBeNull();
    dispose();
    dom.cleanup();
  });

  test("preserves an unfinished subtask draft while live entries refresh, and saves it when the item closes", async () => {
    const dom = createDomTestHarness();
    dom.root.className = "k2b-ui";
    const { default: TaskChecklistSection } = await import("../src/frontend/[id]/_components/detail/TaskChecklistSection.port");
    const [liveEntries, setLiveEntries] = createSignal(entries);
    const dispose = render(
      () =>
        createComponent(TaskChecklistSection, {
          spaceId: "Space1",
          itemId: "Item01",
          itemTitle: "Count stock",
          drafts: new ItemDrafts("user", "Space1"),
          get entries() {
            return liveEntries();
          },
          canWrite: true,
          adding: true,
          onAdding: () => undefined,
          onEmptied: () => undefined,
          onChanged: () => undefined,
        }),
      dom.root,
    );
    const add = dom.root.querySelector<HTMLInputElement>('input[placeholder="Add subtask…"]')!;
    add.value = "Unfinished draft";
    add.dispatchEvent(new Event("input", { bubbles: true }));
    const words = dom.root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Subtask"]')!;
    words.value = "Half a new name";
    words.dispatchEvent(new Event("input", { bubbles: true }));
    setLiveEntries(entries.map((entry) => ({ ...entry, completed: !entry.completed })));
    await flush();
    expect(add.value).toBe("Unfinished draft");
    expect(add.isConnected).toBe(true);
    expect(words.value).toBe("Half a new name");
    expect(words.isConnected).toBe(true);

    // The item closes with the new words still in the field: they are saved.
    dispose();
    await flush();
    expect(entries[0]?.label).toBe("Half a new name");
    dom.cleanup();
  });
});
