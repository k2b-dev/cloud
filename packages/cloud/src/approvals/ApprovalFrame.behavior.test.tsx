import { expect, test } from "bun:test";
import type { ChatOutcomeTone } from "@k2b/ui";
import { createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";
import type { ApprovalFrameProps } from "./ApprovalFrame";

const domTest = isServer ? test.skip : test;
const waitFor = async (condition: () => boolean) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error("Approval detail interaction did not settle");
};

domTest("withdraw remains available in complete details, keeps a failed answer visible, and retries once", async () => {
  const dom = createDomTestHarness();
  const { ApprovalFrame } = await import("./ApprovalFrame");
  let attempts = 0;
  const dispose = render(
    () => (
      <ApprovalFrame
        locale="de"
        state="open"
        source={{ name: "Code", icon: "ti ti-code" }}
        sentence="Version 5 wartet auf einen Admin."
        reason={{ text: "Version 4 bleibt eingeschaltet" }}
        more={[
          {
            label: "Zurückziehen",
            onSelect: async () => {
              if (++attempts === 1) throw new Error("offline");
            },
          },
        ]}
        confirm={{
          label: "Einschalten",
          disabled: true,
          onSelect: () => {
            throw new Error("Unavailable approval must not run");
          },
        }}
      />
    ),
    dom.root,
  );
  try {
    const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
    const button = (label: string) => buttons().find((b) => b.textContent?.trim() === label)!;
    expect(dom.root.querySelector("[data-approval-primary]")?.hasAttribute("disabled")).toBe(true);
    expect(button("Zurückziehen")).toBeUndefined();
    button("Alles ansehen").click();
    await waitFor(() => Boolean(document.querySelector(".cloud-approval-details")));
    button("Zurückziehen").click();
    await waitFor(() => attempts === 1 && Boolean(document.querySelector(".cloud-approval-details [role=alert]")?.textContent));
    expect(document.querySelector(".cloud-approval-details [role=alert]")?.textContent).toBe(
      "Deine Antwort konnte nicht gespeichert werden. Versuch es noch einmal.",
    );
    button("Zurückziehen").click();
    await waitFor(() => attempts === 2);
    expect(document.querySelector(".cloud-approval-details")).not.toBeNull();
  } finally {
    dispose();
    dom.cleanup();
  }
});

// The phone's height (data-reserve: the card holds what it reached): only the person's own final answer, and a receipt
// drawn as one, take their content's height. A change that comes by itself moves nothing.
const reserveTest = (name: string, run: (frame: FrameDriver) => Promise<void>) =>
  domTest(name, async () => {
    const dom = createDomTestHarness();
    const { ApprovalFrame } = await import("./ApprovalFrame");
    const [state, setState] = createSignal<ApprovalFrameProps["state"]>("open");
    const [status, setStatus] = createSignal<ApprovalFrameProps["status"]>();
    const [own, setOwn] = createSignal(false);
    let answer: () => void | Promise<void> = () => {};
    const draw = () =>
      render(
        () => (
          <ApprovalFrame
            locale="de"
            state={state()}
            status={status()}
            own={own()}
            source={{ name: "Mail", icon: "ti ti-mail" }}
            sentence="Nachricht senden?"
            reason={{ text: "Mail fragt nach" }}
            confirm={state() === "open" ? { label: "Senden", onSelect: () => answer() } : undefined}
          />
        ),
        dom.root,
      );
    let dispose = draw();
    const become = (next: ApprovalFrameProps["state"], tone?: ChatOutcomeTone, accepted = false) => {
      setOwn(accepted);
      setStatus(tone ? { tone, label: "x" } : undefined);
      setState(next);
    };
    try {
      await run({
        become,
        onAnswer: (run) => {
          answer = run;
        },
        answer: () => dom.root.querySelector<HTMLButtonElement>("[data-approval-primary]")!.click(),
        redraw: () => {
          dispose();
          dom.root.replaceChildren();
          dispose = draw();
        },
        holds: () => dom.root.querySelector(".cloud-approval-frame")!.hasAttribute("data-reserve"),
        focused: () => document.activeElement,
        card: () => dom.root.querySelector(".cloud-approval-frame"),
      });
    } finally {
      dispose();
      dom.cleanup();
    }
  });
type FrameDriver = {
  become: (state: ApprovalFrameProps["state"], tone?: ChatOutcomeTone, accepted?: boolean) => void;
  onAnswer: (run: () => void | Promise<void>) => void;
  answer: () => void;
  redraw: () => void;
  holds: () => boolean;
  focused: () => Element | null;
  card: () => Element | null;
};

reserveTest("after the person's own answer the receipt gives up the held height at once, and the focus stays on it", async (frame) => {
  frame.onAnswer(() => frame.become("sending", "running"));
  expect(frame.holds()).toBe(true);
  (frame.card()!.querySelector("[data-approval-primary]") as HTMLElement).focus();
  frame.answer();
  expect(frame.holds()).toBe(true);
  frame.become("decided", "done", true);
  await waitFor(() => !frame.holds());
  await waitFor(() => frame.focused() === frame.card());
  // After a reload the same receipt is drawn compact.
  frame.redraw();
  expect(frame.holds()).toBe(false);
});

reserveTest("a decision that comes by itself keeps the height", async (frame) => {
  for (const [state, tone] of [
    ["decided", "done"],
    ["decided", "off"],
    ["expired", "off"],
  ] as const) {
    frame.become("open");
    frame.become(state, tone);
    await Bun.sleep(0);
    expect([state, tone, frame.holds()]).toEqual([state, tone, true]);
  }
});

reserveTest("a failed answer keeps the height, and a later end by itself moves nothing", async (frame) => {
  frame.onAnswer(() => frame.become("decided", "warning"));
  frame.answer();
  await Bun.sleep(0);
  expect(frame.holds()).toBe(true);
  frame.become("decided", "off");
  await Bun.sleep(0);
  expect(frame.holds()).toBe(true);
});

reserveTest("an answer that was not accepted is nobody's: the end that comes keeps the height", async (frame) => {
  frame.onAnswer(() => frame.become("sending", "running"));
  frame.answer();
  await Bun.sleep(0);
  frame.become("decided", "off");
  await Bun.sleep(0);
  expect(frame.holds()).toBe(true);
});

reserveTest("a click that answers nothing keeps the height of what waits", async (frame) => {
  frame.answer();
  await Bun.sleep(0);
  frame.become("expired", "off");
  await Bun.sleep(0);
  expect(frame.holds()).toBe(true);
});

reserveTest("the next question in the same frame starts anew: its end by itself keeps the height", async (frame) => {
  // First an answer of the person's own, then a receipt drawn as one; both questions after them end by themselves.
  frame.onAnswer(() => frame.become("sending", "running"));
  frame.answer();
  frame.become("decided", "done", true);
  await waitFor(() => !frame.holds());
  frame.become("open");
  expect(frame.holds()).toBe(true);
  frame.become("decided", "off");
  await Bun.sleep(0);
  expect(frame.holds()).toBe(true);
  frame.become("decided", "done", true);
  frame.redraw();
  expect(frame.holds()).toBe(false);
  frame.become("open");
  frame.become("decided", "off");
  await Bun.sleep(0);
  expect(frame.holds()).toBe(true);
});

domTest("a deliberate focus move to the secondary control wins over an answer completing", async () => {
  const dom = createDomTestHarness();
  const { ApprovalFrame } = await import("./ApprovalFrame");
  let finish: (() => void) | undefined;
  const dispose = render(
    () => (
      <ApprovalFrame
        locale="de"
        state="open"
        source={{ name: "Mail", icon: "ti ti-mail" }}
        sentence="Nachricht senden?"
        reason={{ text: "Mail fragt nach" }}
        details={{ label: "Details von Mail", content: "Der Vorschlag" }}
        confirm={{
          label: "Senden",
          onSelect: () =>
            new Promise<void>((resolve) => {
              finish = resolve;
            }),
        }}
      />
    ),
    dom.root,
  );
  try {
    const primary = dom.root.querySelector<HTMLButtonElement>("[data-approval-primary]")!;
    const secondary = [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Alles ansehen")!;
    primary.focus();
    primary.click();
    await waitFor(() => primary.disabled && Boolean(finish));
    secondary.focus();
    finish!();
    await waitFor(() => !primary.disabled);
    await Bun.sleep(0);
    expect(document.activeElement).toBe(secondary);
  } finally {
    dispose();
    dom.cleanup();
  }
});

domTest("a failed detail module stays visible on the card and See everything retries it", async () => {
  const dom = createDomTestHarness();
  const { ApprovalFrame } = await import("./ApprovalFrame");
  let loads = 0;
  const dispose = render(
    () => (
      <ApprovalFrame
        locale="de"
        state="open"
        source={{ name: "Mail", icon: "ti ti-mail" }}
        sentence="Nachricht senden?"
        reason={{ text: "Mail fragt nach" }}
        details={{
          label: "Details von Mail",
          load: async () => {
            if (++loads === 1) throw new Error("chunk unavailable");
          },
          content: () => "Der vollständige Vorschlag",
        }}
      />
    ),
    dom.root,
  );
  try {
    const more = [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Alles ansehen")!;
    more.click();
    await waitFor(
      () =>
        loads === 1 && [...dom.root.querySelectorAll("[role=alert]")].some((n) => n.textContent?.includes("konnte nicht geladen werden")),
    );
    expect(document.querySelector(".cloud-approval-details")).toBeNull();
    expect(dom.root.textContent).toContain("Der vollständige Vorschlag konnte nicht geladen werden");
    more.click();
    await waitFor(() => Boolean(document.querySelector(".cloud-approval-details")));
    expect(loads).toBe(2);
    expect(document.querySelector(".cloud-approval-details")?.textContent).toContain("Der vollständige Vorschlag");
  } finally {
    dispose();
    dom.cleanup();
  }
});

domTest("discarding an editable draft then answering again invokes the result action instead of reopening details", async () => {
  const dom = createDomTestHarness();
  const { ApprovalFrame } = await import("./ApprovalFrame");
  const [failed, setFailed] = createSignal(false);
  let discards = 0;
  let retries = 0;
  const dispose = render(
    () => (
      <ApprovalFrame
        locale="de"
        state={failed() ? "decided" : "open"}
        mode="edit"
        source={{ name: "Mail", icon: "ti ti-mail" }}
        sentence={failed() ? "Deine Antwort konnte nicht gespeichert werden." : "Nachricht senden?"}
        reason={{ text: "Nichts ging raus" }}
        details={{ label: "Details von Mail", content: "Der Entwurf" }}
        secondary={
          failed()
            ? undefined
            : {
                label: "Verwerfen",
                onSelect: async () => {
                  discards++;
                  setFailed(true);
                  throw new Error("persist failed");
                },
              }
        }
        confirm={{
          label: failed() ? "Noch einmal antworten" : "Senden …",
          onSelect: () => {
            retries++;
            setFailed(false);
          },
        }}
      />
    ),
    dom.root,
  );
  try {
    [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Verwerfen")!.click();
    await waitFor(
      () =>
        Boolean(dom.root.textContent?.includes("Noch einmal antworten")) &&
        !dom.root.querySelector<HTMLButtonElement>("[data-approval-primary]")!.disabled,
    );
    dom.root.querySelector<HTMLButtonElement>("[data-approval-primary]")!.click();
    await waitFor(() => retries === 1);
    expect(discards).toBe(1);
    expect(document.querySelector(".cloud-approval-details")).toBeNull();
  } finally {
    dispose();
    dom.cleanup();
  }
});

for (const choice of ["confirm", "secondary"] as const)
  domTest(`only the ${choice} decision spins while both card controls are disabled`, async () => {
    const dom = createDomTestHarness();
    const { ApprovalFrame } = await import("./ApprovalFrame");
    let finish: (() => void) | undefined;
    const run = () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      });
    const dispose = render(
      () => (
        <ApprovalFrame
          locale="de"
          state="open"
          source={{ name: "Code", icon: "ti ti-code" }}
          sentence="Version 5 wartet auf deine Entscheidung."
          reason={{ text: "Version 4 bleibt eingeschaltet" }}
          confirm={{ label: "Version 5 freigeben", onSelect: run }}
          secondary={{ label: "Ablehnen oder ändern …", onSelect: run }}
        />
      ),
      dom.root,
    );
    try {
      const primary = dom.root.querySelector<HTMLButtonElement>("[data-approval-primary]")!;
      const secondary = [...dom.root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b !== primary)!;
      (choice === "confirm" ? primary : secondary).click();
      await waitFor(() => Boolean(finish));
      expect(primary.disabled).toBe(true);
      expect(secondary.disabled).toBe(true);
      expect(primary.getAttribute("aria-busy")).toBe(choice === "confirm" ? "true" : null);
      expect(secondary.getAttribute("aria-busy")).toBe(choice === "secondary" ? "true" : null);
      finish!();
      await waitFor(() => !primary.disabled && !secondary.disabled);
    } finally {
      finish?.();
      dispose();
      dom.cleanup();
    }
  });
