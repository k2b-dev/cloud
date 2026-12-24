import { expect, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import type { SpaceColumn, SpaceItem } from "@/contracts";
import { createDomTestHarness } from "../../../../../../../../../packages/ui/test/dom";
import { installV2Globals, sendDialog } from "../../../../../test/v2-dom";
import type { ItemFormData, ItemFormProps } from "./item-form/types";

const columns: SpaceColumn[] = [{ id: "Col001", spaceId: "Space1", name: "Ideas", color: "#2563eb", rank: "1024", isDone: false }];
const task: SpaceItem = {
  id: "Item01",
  spaceId: "Space1",
  columnId: "Col001",
  title: "Prepare the workshop room",
  description: "Chairs, projector, coffee.",
  location: null,
  url: null,
  startsAt: null,
  endsAt: null,
  allDay: false,
  deadline: null,
  deadlineAllDay: false,
  estimatedDurationMinutes: null,
  activeBlockerCount: 0,
  priority: null,
  recurrence: null,
  recurringEventId: null,
  recurrenceId: null,
  rank: "1024",
  completedAt: null,
  createdBy: "11111111-1111-4111-8111-111111111111",
  createdAt: "2026-10-01T08:00:00Z",
  updatedAt: "2026-10-01T08:00:00Z",
};
const until = async (condition: () => boolean, what: string, root: Document) => {
  const deadline = performance.now() + 2_000;
  while (!condition()) {
    if (performance.now() >= deadline) throw new Error(`${what} did not happen: ${root.body.innerHTML}`);
    await Bun.sleep(5);
  }
};

const mount = async (options: {
  /** `null` opens the form to create a task. */
  item?: Partial<SpaceItem> | null;
  single?: boolean;
  dateConfig?: ItemFormProps["dateConfig"];
}) => {
  const dom = createDomTestHarness();
  installV2Globals(dom);
  const submitted: ItemFormData[] = [];
  const { LocaleProvider } = await import("@k2b/ui");
  const { default: ItemForm } = await import("./ItemForm");
  const dispose = render(
    () =>
      createComponent(LocaleProvider, {
        locale: "de",
        get children() {
          return createComponent(ItemForm, {
            space: { id: "Space1", name: "Website relaunch", color: "#2563eb" },
            item: options.item === null ? undefined : { ...task, ...options.item },
            columns,
            tags: [],
            single: options.single,
            dateConfig: options.dateConfig,
            onSubmit: (data) => void submitted.push(data),
            onCancel: () => undefined,
          });
        },
      }),
    dom.root,
  );
  delegateEvents(["click", "input", "keydown", "focusout"]);
  const submit = async () => {
    const before = submitted.length;
    sendDialog(dom);
    await until(() => submitted.length > before, "Saving", dom.document);
    return submitted.at(-1)!;
  };
  const cleanup = async () => {
    dispose();
    // A closing v2 dialog finishes its focus work a moment later, while the window still exists.
    await Bun.sleep(20);
    dom.cleanup();
  };
  return { dom, submit, cleanup, document: dom.document };
};

if (isServer) test.skip("the estimate field uses browser conditions", () => {});
else {
  for (const value of [null, 10, 30]) {
    test(`a task opens with its own estimate (${value}) and accepts a manual change`, async () => {
      const { document, submit, cleanup } = await mount({ item: { estimatedDurationMinutes: value } });
      try {
        const input = document.querySelector<HTMLInputElement>('input[name="estimate"]')!;
        expect(input.value).toBe(String(value ?? ""));
        expect(input.placeholder).toBe("0");
        expect(input.min).toBe("1");
        expect(document.querySelector('[data-k2-part="Notice"][data-tone="ai"]')).toBeNull();
        expect((await submit()).estimatedDurationMinutes).toBe(value);
        input.value = "60";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        expect((await submit()).estimatedDurationMinutes).toBe(60);
      } finally {
        await cleanup();
      }
    });
  }

  test("saving another title leaves every moment as it was", async () => {
    const berlin = { timeZone: "Europe/Berlin", locale: "de" };
    const saved = async (item: Partial<SpaceItem>, dateConfig: ItemFormProps["dateConfig"]) => {
      const { document, submit, cleanup } = await mount({ item, dateConfig });
      try {
        const title = document.querySelector<HTMLTextAreaElement>('textarea[name="title"]')!;
        title.value = "Another title";
        title.dispatchEvent(new Event("input", { bubbles: true }));
        const { deadline, startsAt, endsAt } = await submit();
        return { deadline, startsAt, endsAt };
      } finally {
        await cleanup();
      }
    };
    // the second 02:30 of the night the clocks go back, and a deadline that has seconds
    for (const deadline of ["2026-10-25T01:30:00.000Z", "2026-10-08T16:00:30.000Z"])
      expect(await saved({ deadline }, berlin)).toMatchObject({ deadline });
    // a whole day that was made in Berlin, opened in New York
    const day = { startsAt: "2027-01-13T23:00:00.000Z", endsAt: "2027-01-14T23:00:00.000Z" };
    expect(await saved({ ...day, allDay: true }, { timeZone: "America/New_York", locale: "en" })).toMatchObject(day);
  });

  test("one event of a series, changed on its own, offers no repetition", async () => {
    const day = { startsAt: "2026-10-08T09:00:00Z", endsAt: "2026-10-08T10:00:00Z" };
    for (const single of [false, true]) {
      const { document, cleanup } = await mount({ item: day, single });
      try {
        expect({ single, repeats: document.body.textContent!.includes("Wiederholen") }).toEqual({ single, repeats: !single });
      } finally {
        await cleanup();
      }
    }
  });

  test("events have no estimate field", async () => {
    const { document, cleanup } = await mount({ item: { startsAt: "2026-10-08T09:00:00Z", endsAt: "2026-10-08T10:00:00Z" } });
    try {
      expect(document.querySelector('input[name="estimate"]')).toBeNull();
    } finally {
      await cleanup();
    }
  });
}
