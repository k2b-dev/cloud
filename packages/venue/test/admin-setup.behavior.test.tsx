import { describe, expect, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../ui/test/dom";
import type { OpeningRule, OpeningRuleInput, ShiftTemplateInput } from "../src/contracts";

const flush = async () => {
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let index = 0; index < 20; index += 1) await Promise.resolve();
};

/** The v2 dialog may stand outside the render root, so every query reads the whole document. */
const buttonNamed = (dom: DomTestHarness, name: string) => {
  const button = [...dom.document.querySelectorAll<HTMLButtonElement>("button")].find((entry) => entry.textContent?.trim() === name);
  if (!button) throw new Error(`No button named ${name}`);
  return button;
};

const field = (dom: DomTestHarness, name: string) => {
  const input = dom.document.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  if (!input) throw new Error(`No field named ${name}`);
  return input;
};

/** The option of a `Choice` whose words are `label`. */
const option = (dom: DomTestHarness, label: string) => {
  const choice = [...dom.document.querySelectorAll<HTMLLabelElement>("label.k2-choice")].find(
    (entry) => entry.textContent?.trim() === label,
  );
  const input = choice?.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error(`No option ${label}`);
  return input;
};

/** Types `value` into the input the way a browser reports it. */
const type = (input: HTMLInputElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("Venue setup behavior", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  test("a new shift on several weekdays saves one template per day, and fields say what is missing", async () => {
    const dom = createDomTestHarness();
    const { LocaleProvider } = await import("@k2b/ui");
    const { ShiftTemplateDialog } = await import("../src/frontend/_components/venue-workspace/schedule");
    const saved: ShiftTemplateInput[][] = [];
    const closed: boolean[] = [];
    const dispose = render(
      () => (
        <LocaleProvider locale="en">
          <ShiftTemplateDialog
            timeZone="Europe/Berlin"
            today="2030-05-17"
            submit={async (inputs) => {
              saved.push(inputs);
              return null;
            }}
            close={(value) => closed.push(value)}
          />
        </LocaleProvider>
      ),
      dom.root,
    );
    try {
      await flush();
      const weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].map((day) => option(dom, day));
      // Monday is chosen at first; add Tuesday to Friday.
      expect(weekdays.map((input) => input.checked)).toEqual([true, false, false, false, false, false, false]);
      for (const input of weekdays.slice(1, 5)) input.click();
      await flush();

      buttonNamed(dom, "Add 5 shifts").click();
      await flush();
      expect(saved).toEqual([]);
      expect(dom.document.body.textContent).toContain("Title is required.");

      type(field(dom, "title"), "Counter");
      type(field(dom, "startTime"), "14");
      type(field(dom, "endTime"), "1230");
      buttonNamed(dom, "Add 5 shifts").click();
      await flush();
      // what reads as a time shows as one; the end before the start keeps the save back
      expect([field(dom, "startTime").value, field(dom, "endTime").value]).toEqual(["14:00", "12:30"]);
      expect(dom.document.body.textContent).toContain("The end must be after the start.");
      expect(saved).toEqual([]);

      type(field(dom, "endTime"), "18:00");
      buttonNamed(dom, "Add 5 shifts").click();
      await flush();
      expect(saved).toHaveLength(1);
      expect(saved[0]!.map((input) => [input.weekday, input.title, input.startTime, input.endTime])).toEqual(
        [1, 2, 3, 4, 5].map((weekday) => [weekday, "Counter", "14:00", "18:00"]),
      );
      expect(closed).toEqual([true]);
    } finally {
      dispose();
      // the dialog hands the focus back in a microtask after it unmounted; it runs before the document goes
      await flush();
      dom.cleanup();
    }
  });

  test("a one-off shift saves one shift for its date instead of weekdays", async () => {
    const dom = createDomTestHarness();
    const { LocaleProvider } = await import("@k2b/ui");
    const { ShiftTemplateDialog } = await import("../src/frontend/_components/venue-workspace/schedule");
    const saved: ShiftTemplateInput[][] = [];
    const dispose = render(
      () => (
        <LocaleProvider locale="en">
          <ShiftTemplateDialog
            timeZone="Europe/Berlin"
            today="2030-05-17"
            submit={async (inputs) => {
              saved.push(inputs);
              return null;
            }}
            close={() => {}}
          />
        </LocaleProvider>
      ),
      dom.root,
    );
    try {
      await flush();
      option(dom, "Once").click();
      await flush();
      expect(dom.document.querySelector('input[name="weekdays"]')).toBeNull();
      expect(dom.document.body.textContent).toContain("A single shift on one date.");
      type(field(dom, "title"), "Summer party");
      await flush();
      buttonNamed(dom, "Add").click();
      await flush();
      expect(saved).toHaveLength(1);
      expect(saved[0]).toEqual([
        {
          title: "Summer party",
          date: "2030-05-17",
          startTime: "09:00",
          endTime: "13:00",
          minPeople: 1,
          maxPeople: null,
          requireTargetForOpening: false,
          active: true,
        },
      ]);
    } finally {
      dispose();
      // the dialog hands the focus back in a microtask after it unmounted; it runs before the document goes
      await flush();
      dom.cleanup();
    }
  });

  test("an opening until midnight saves unchanged as 24:00, and 24:00 cannot start one", async () => {
    const dom = createDomTestHarness();
    const { LocaleProvider } = await import("@k2b/ui");
    const { OpeningRuleDialog } = await import("../src/frontend/_components/venue-workspace/schedule");
    const saved: OpeningRuleInput[] = [];
    const rule: OpeningRule = {
      id: "Rule01",
      venueId: "Cafe01",
      weekday: 5,
      startTime: "18:00",
      endTime: "24:00",
      note: "Late bar",
      position: 0,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    };
    const dispose = render(
      () => (
        <LocaleProvider locale="en">
          <OpeningRuleDialog
            initial={rule}
            submit={async (input) => {
              saved.push(input);
              return null;
            }}
            close={() => {}}
          />
        </LocaleProvider>
      ),
      dom.root,
    );
    try {
      await flush();
      buttonNamed(dom, "Save").click();
      await flush();
      expect(saved).toEqual([{ weekday: 5, startTime: "18:00", endTime: "24:00", note: "Late bar" }]);

      type(field(dom, "startTime"), "24");
      type(field(dom, "endTime"), "24");
      buttonNamed(dom, "Save").click();
      await flush();
      // The end takes 24:00; the start refuses it, keeps the text with the reason and blocks the save.
      expect([field(dom, "startTime").value, field(dom, "endTime").value]).toEqual(["24", "24:00"]);
      expect(dom.document.body.textContent).toContain("23:59 at the latest.");
      expect(field(dom, "startTime").getAttribute("aria-invalid")).toBe("true");
      expect(field(dom, "endTime").getAttribute("aria-invalid")).not.toBe("true");
      expect(saved).toHaveLength(1);
    } finally {
      dispose();
      // the dialog hands the focus back in a microtask after it unmounted; it runs before the document goes
      await flush();
      dom.cleanup();
    }
  });
});
