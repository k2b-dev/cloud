import { describe, expect, mock, test } from "bun:test";
import { createComponent } from "solid-js";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../ui/test/dom";
import type { AccessEntry } from "../contracts/shared";
import type { PendingAccessEntry } from "./access-draft";

const manager: AccessEntry = {
  id: "10000000-0000-4000-8000-000000000001",
  principal: { type: "user", userId: "20000000-0000-4000-8000-000000000001" },
  permission: "admin",
  displayName: "Manager",
  createdAt: "2026-12-05T00:00:00.000Z",
};
const proposal: PendingAccessEntry = {
  principal: { type: "service_account", serviceAccountId: "30000000-0000-4000-8000-000000000001" },
  permission: "write",
  display: {
    displayName: "Code of Inventory",
    serviceAccountOwner: "code",
    serviceAccountDescription: "Service account of an item",
    serviceAccountHref: "/code/c_inventory",
  },
};
const waitFor = async (condition: () => boolean, label: string) => {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

describe("rendered pending access proposals", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }
  test.each(["AccessDialog", "AccessDialogV2"] as const)("%s names the pending row and asks before discarding it", async (variant) => {
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    delegateEvents(["click", "input", "keydown"], dom.document);
    const Dialog =
      variant === "AccessDialog" ? (await import("./AccessDialog")).AccessDialog : (await import("./AccessDialogV2")).AccessDialogV2;
    const close = mock((_saved: boolean) => {});
    const grant = mock(async (): Promise<AccessEntry> => {
      throw new Error("Opening or closing a proposal must not grant access");
    });
    const dispose = render(
      () =>
        createComponent(Dialog, {
          resourceName: "Inventory",
          initialEntries: [manager],
          pendingEntries: [proposal],
          grantAccess: grant,
          updateAccess: async () => {},
          revokeAccess: async () => {},
          close,
        }),
      dom.root,
    );
    const buttons = () => [...dom.document.querySelectorAll<HTMLButtonElement>("button")];
    try {
      await waitFor(() => !!dom.document.querySelector('a[href="/code/c_inventory"]'), "the pending row");
      const link = dom.document.querySelector<HTMLAnchorElement>('a[href="/code/c_inventory"]')!;
      const row = link.closest('li, [role="listitem"]')!;
      // The row is a list item; its native link has the principal's accessible name in either presentation.
      expect(row).not.toBeNull();
      expect(row.tagName === "LI" || row.getAttribute("role") === "listitem").toBe(true);
      expect(link.tagName).toBe("A");
      const labelledBy = link.getAttribute("aria-labelledby");
      expect(labelledBy ? dom.document.getElementById(labelledBy)?.textContent?.trim() : link.textContent?.trim()).toBe(
        proposal.display.displayName,
      );
      expect(row.textContent).toContain("New");
      const summaryHeading = [...dom.document.querySelectorAll("h3")].find((heading) => heading.textContent?.includes("What changes"));
      expect(summaryHeading).toBeDefined();
      expect(summaryHeading!.closest("section")?.textContent).toContain("Code of Inventory gets Edit");
      expect(grant).not.toHaveBeenCalled();
      const dismiss = buttons().find((button) =>
        variant === "AccessDialog" ? button.textContent?.trim() === "Cancel" : button.getAttribute("aria-label") === "Close",
      );
      expect(dismiss).toBeDefined();
      dismiss!.click();
      await waitFor(() => buttons().some((button) => button.textContent?.trim() === "Keep editing"), "the discard confirmation");
      expect(dom.document.body.textContent).toContain("Discard changes?");
      expect(dom.document.body.textContent).toContain("1 change is not saved yet.");
      expect(buttons().some((button) => button.textContent?.trim() === "Discard")).toBe(true);
      expect(close).not.toHaveBeenCalled();
      buttons()
        .find((button) => button.textContent?.trim() === "Keep editing")!
        .click();
      await waitFor(() => !buttons().some((button) => button.textContent?.trim() === "Keep editing"), "the confirmation to close");
      expect(dom.document.body.textContent).toContain("Code of Inventory gets Edit");
      expect(close).not.toHaveBeenCalled();
      expect(grant).not.toHaveBeenCalled();
    } finally {
      dispose();
      await dom.settlePopupTimers();
      await dom.cleanup();
    }
  });
});
