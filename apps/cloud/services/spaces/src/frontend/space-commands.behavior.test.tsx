import { expect, mock, test } from "bun:test";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";
import { buttonNamed, installV2Globals } from "../../test/v2-dom";

if (!isServer)
  test("cancelling the Space chooser returns to the explicit source; a read-only target is not silently replaced", async () => {
    const dom = createDomTestHarness();
    installV2Globals(dom);
    const { openCommand } = await import("@k2b/cloud/browser/commands");
    const { createSpaceCommands } = await import("./space-commands");
    const originalFetch = globalThis.fetch;
    const requests: string[] = [];
    globalThis.fetch = Object.assign(
      async (url: RequestInfo | URL) => {
        requests.push(String(url));
        return Response.json({ permission: "read" });
      },
      { preconnect: originalFetch.preconnect },
    );
    const dispose = render(() => {
      createSpaceCommands({});
      return null;
    }, dom.root);
    try {
      const opened = openCommand("spaces.task.compose", {}, { returnTo: "/app/mail?view=waiting&conversation=Conv01" });
      // without a Space the picker asks in a v2 dialog (its code comes with the first use); Cancel answers none. The
      // test's timeout bounds the wait.
      let cancel = buttonNamed(dom, "Cancel");
      while (!cancel) {
        await Bun.sleep(10);
        cancel = buttonNamed(dom, "Cancel");
      }
      expect(dom.document.body.textContent).toContain("Where should it go?");
      cancel.click();
      await opened;
      expect(window.location.pathname + window.location.search).toBe("/app/mail?view=waiting&conversation=Conv01");
      // the picker searched the Spaces, and nothing was opened for one
      expect(requests.filter((url) => !url.includes("/space.browse"))).toEqual([]);
      expect(buttonNamed(dom, "Cancel")).toBeUndefined();
      // an explicit Space asks nothing: a read-only one is refused, not replaced by a pick
      await expect(openCommand("spaces.task.compose", { spaceId: "Space1" })).rejects.toThrow("You cannot create items in this Space.");
      expect(buttonNamed(dom, "Cancel")).toBeUndefined();
      expect(requests.filter((url) => !url.includes("/space.browse"))).toEqual(["/api/spaces/Space1/settings-context"]);
    } finally {
      dispose();
      globalThis.fetch = originalFetch;
      dom.cleanup();
    }
  });

if (!isServer)
  test("event invitation Command authorizes the current event and opens a form without a write", async () => {
    const dom = createDomTestHarness();
    installV2Globals(dom);
    // The form opens as a v2 dialog; here the opening is counted, not drawn.
    const open = mock(async () => undefined);
    mock.module("./lib/open-dialog", () => ({ openDialog: open }));
    const { openCommand } = await import("@k2b/cloud/browser/commands");
    const { createSpaceCommands } = await import("./space-commands");
    const originalFetch = globalThis.fetch;
    let denied = false;
    const requests: { url: string; method: string }[] = [];
    globalThis.fetch = Object.assign(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: String(url), method: init?.method ?? "GET" });
        if (String(url).endsWith("/spaces/item.read"))
          return denied
            ? Response.json({ code: "FORBIDDEN", message: "No access" }, { status: 403 })
            : Response.json({ data: { kind: "event", spaceId: "Space1", title: "Review" } });
        if (String(url).endsWith("/invitation-context")) return Response.json({ mailboxes: [{ id: "Box001" }], canCancel: false });
        throw new Error(`Unexpected request ${url}`);
      },
      { preconnect: originalFetch.preconnect },
    );
    const dispose = render(() => {
      createSpaceCommands({});
      return null;
    }, dom.root);
    try {
      await openCommand("spaces.event.invite", { itemId: "Event1" });
      expect(open).toHaveBeenCalledTimes(1);
      expect(requests.map((request) => request.url)).toEqual([
        "/api/capabilities/v1/queries/spaces/item.read",
        "/api/spaces/Space1/items/Event1/invitation-context",
      ]);
      await expect(openCommand("spaces.event.invite", { itemId: "Event1", method: "cancel" })).rejects.toThrow("invitation");
      expect(open).toHaveBeenCalledTimes(1);
      denied = true;
      await expect(openCommand("spaces.event.invite", { itemId: "Event1" })).rejects.toThrow("No access");
      expect(open).toHaveBeenCalledTimes(1);
      expect(requests.filter((request) => !request.url.includes("/queries/")).every((request) => request.method === "GET")).toBe(true);
    } finally {
      dispose();
      mock.restore();
      globalThis.fetch = originalFetch;
      dom.cleanup();
    }
  });
