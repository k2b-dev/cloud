import { expect, test } from "bun:test";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { createDomTestHarness } from "../../test/dom";

test("the action in an empty state keeps focus while busy and only admits another click when ready", async () => {
  const dom = createDomTestHarness();
  const { Empty } = await import("./states");
  const [busy, setBusy] = createSignal(false);
  let clicks = 0;
  const submit = () => {
    clicks++;
    setBusy(true);
  };
  const dispose = render(
    () => <Empty icon="mail" text="You can {action} here." inlineAction={{ label: "create a mailbox", onClick: submit, busy: busy() }} />,
    dom.root,
  );
  try {
    const button = dom.root.querySelector("button");
    if (!button) throw new Error("Missing inline action");
    button.focus();
    button.click();
    expect(dom.document.activeElement).toBe(button);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    button.click();
    expect(clicks).toBe(1);
    setBusy(false);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(button.hasAttribute("aria-busy")).toBe(false);
    button.click();
    expect(clicks).toBe(2);
  } finally {
    dispose();
    await dom.cleanup();
  }
});
