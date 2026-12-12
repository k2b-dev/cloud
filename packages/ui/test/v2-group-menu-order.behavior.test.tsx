import { expect, test } from "bun:test";
import { render } from "solid-js/web";
import { createDomTestHarness } from "./dom";

const load = async () => {
  const dom = createDomTestHarness();
  try {
    return await import("../src/v2");
  } finally {
    await dom.cleanup();
  }
};
const { Group } = await load();
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

for (const folded of [false, true])
  test(`a ${folded ? "folded" : "plain"} group's menu follows its actions and still opens`, async () => {
    const dom = createDomTestHarness();
    const calls: string[] = [];
    const dispose = render(
      () => (
        <Group
          title="Delivery 104"
          folded={folded}
          actions={[
            { label: "Edit", onClick: () => calls.push("edit") },
            { label: "Send", onClick: () => calls.push("send") },
          ]}
          menu={{ label: "More", items: [{ label: "Archive", onClick: () => calls.push("archive") }] }}
        />
      ),
      dom.root,
    );
    try {
      await settle();
      const buttons = [...dom.root.querySelectorAll<HTMLButtonElement>(".k2-gh-end button")];
      expect(buttons.map((button) => button.getAttribute("aria-label") ?? button.textContent?.trim())).toEqual([
        "Edit",
        "Send",
        "More",
        ...(folded ? ["Delivery 104"] : []),
      ]);
      buttons[0]!.click();
      buttons[1]!.click();
      expect(calls).toEqual(["edit", "send"]);
      buttons[2]!.click();
      for (let attempt = 0; attempt < 20 && !dom.document.querySelector('[role="menuitem"]'); attempt++) await settle();
      const archive = dom.document.querySelector<HTMLElement>('[role="menuitem"]');
      expect(archive?.textContent).toContain("Archive");
      archive!.click();
      await settle();
      expect(calls).toEqual(["edit", "send", "archive"]);
    } finally {
      dispose();
      await settle();
      await dom.cleanup();
    }
  });
