import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import * as navigation from "@k2b/ssr/nav";
import { createRoot } from "solid-js";
import { createDomTestHarness } from "../../../../../packages/ui/test/dom";
import { usePageSwap } from "../src/frontend/lib/page-swap";

describe("Accounts page swaps", () => {
  let cleanup = () => {};
  beforeEach(() => {
    cleanup = createDomTestHarness().cleanup;
  });
  afterEach(() => cleanup());

  test("show the current page again in place, and open other pages in the column", async () => {
    const swapped = spyOn(navigation, "swapPage").mockResolvedValue();
    const refreshed = spyOn(navigation, "refreshCurrentPath").mockResolvedValue("refreshed");
    window.history.replaceState(null, "", "/app/accounts/groups?scope=all#ignored");
    try {
      await createRoot(async (dispose) => {
        const { showChanges, openPage } = usePageSwap();
        await showChanges();
        await openPage("/app/accounts/users");
        // a closed dialog's address takes the place of the open one, so Back skips it
        await openPage("/app/accounts/agents/a", { replace: true });
        dispose();
      });
      // A soft refresh: the column updates in place and keeps scroll, focus, open dialogs and unsaved input.
      expect(refreshed).toHaveBeenCalledTimes(1);
      expect(swapped.mock.calls).toEqual([["/app/accounts/users"], ["/app/accounts/agents/a", { replace: true }]]);
    } finally {
      swapped.mockRestore();
      refreshed.mockRestore();
    }
  });

  test("an action that finishes after its island left the page navigates nowhere", async () => {
    const swapped = spyOn(navigation, "swapPage").mockResolvedValue();
    const refreshed = spyOn(navigation, "refreshCurrentPath").mockResolvedValue("refreshed");
    try {
      const { showChanges, openPage } = createRoot((dispose) => {
        const pageSwap = usePageSwap();
        dispose();
        return pageSwap;
      });
      await showChanges();
      await openPage("/app/accounts/groups");
      expect(swapped).not.toHaveBeenCalled();
      expect(refreshed).not.toHaveBeenCalled();
    } finally {
      swapped.mockRestore();
      refreshed.mockRestore();
    }
  });
});
