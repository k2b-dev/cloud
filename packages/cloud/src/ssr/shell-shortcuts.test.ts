import { expect, test } from "bun:test";
import { platformMessages } from "./platform-messages";
import { shellShortcuts } from "./shell-shortcuts";

test("the panel shortcut is offered only on pages with a slot", () => {
  for (const locale of ["en", "de"]) {
    const t = platformMessages.resolve([locale]).t;
    expect(shellShortcuts(t).map((command) => command.id)).toEqual(["cloud.search"]);
    const shortcuts = shellShortcuts(t, { panel: true });
    expect(shortcuts[1]).toMatchObject({
      id: "cloud.panel",
      title: t.togglePanel,
      description: t.togglePanelDescription,
      shortcut: "mod+j",
    });
    expect(shortcuts.map((command) => command.id)).toEqual(["cloud.search", "cloud.panel"]);
  }
});
