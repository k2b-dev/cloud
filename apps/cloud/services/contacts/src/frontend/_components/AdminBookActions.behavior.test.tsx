import { afterEach, beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import type { AccessEntry } from "@k2b/cloud/contracts";
import * as navigation from "@k2b/ssr/nav";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness, type DomTestHarness } from "../../../../../../../packages/ui/test/dom";

const accessRow = (dialog: Element, name: string) =>
  Array.from(dialog.querySelectorAll<HTMLElement>('[data-k2-part="Row"]')).find((row) => row.textContent?.includes(name))!;

const chooseLevel = (row: Element, level: string) => {
  row.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click();
  const item = Array.from(row.ownerDocument.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]')).find((option) =>
    option.textContent?.includes(level),
  )!;
  expect(item.getAttribute("aria-disabled")).not.toBe("true");
  item.click();
};

/** happy-dom has no Popover API; the actions menu opens through it. */
const installPopoverApi = (dom: DomTestHarness) => {
  const prototype = dom.window.HTMLElement.prototype as unknown as Record<string, unknown>;
  const open = new WeakSet<object>();
  const matches = prototype.matches as (this: Element, selector: string) => boolean;
  Object.assign(prototype, {
    matches(this: Element, selector: string) {
      return selector === ":popover-open" ? open.has(this) : matches.call(this, selector);
    },
    showPopover(this: object) {
      open.add(this);
    },
    hidePopover(this: object) {
      open.delete(this);
    },
    togglePopover(this: object) {
      if (open.has(this)) open.delete(this);
      else open.add(this);
    },
    scrollIntoView() {},
  });
};

const waitFor = async (condition: () => boolean, label: string) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out waiting for ${label}`);
};

const manager = (id: string, principal: AccessEntry["principal"], displayName: string, extra: Partial<AccessEntry> = {}): AccessEntry => ({
  id,
  principal,
  permission: "admin",
  displayName,
  createdAt: "2026-08-10T10:00:00.000Z",
  ...extra,
});

describe("Contacts administration access", () => {
  if (isServer) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  beforeEach(() => setSystemTime(new Date("2026-10-17T12:00:00.000Z")));
  afterEach(() => setSystemTime());

  const setup = async (fetchImpl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>, open = true) => {
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    installPopoverApi(dom);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(fetchImpl, { preconnect: originalFetch.preconnect });
    const refreshed = spyOn(navigation, "refreshCurrentPath").mockResolvedValue("refreshed");
    const { default: AdminBooks } = await import("./AdminBooks.island");
    delegateEvents(["click", "input", "submit"], dom.document);
    let disposed = false;
    const disposeRender = render(
      () => (
        <AdminBooks
          nav={{ title: "Administration", icon: "settings", groups: [] }}
          rows={[{ id: "book-1", name: "Suppliers", description: null, contactCount: 17, permissionCount: 2 }]}
          summary={{ total: 102, orphaned: 1, totalContacts: 124, totalPermissions: 110 }}
          search="A & B"
          page={2}
          totalPages={2}
        />
      ),
      dom.root,
    );
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      disposeRender();
    };
    const list = dom.root.querySelector('[data-k2-part="Table"]');
    expect(list).not.toBeNull();
    if (open) list!.querySelector<HTMLButtonElement>('button[aria-label="Manage permissions for Suppliers"]')!.click();
    const dialog = () => dom.document.querySelector<HTMLElement>('[data-k2-part="Dialog"]');
    const button = (text: string) =>
      Array.from(dom.document.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.textContent?.trim() === text);
    return {
      dom,
      refreshed,
      dispose,
      dialog,
      button,
      cleanup: async () => {
        dispose();
        await waitFor(() => !dialog(), "the dialog to close");
        refreshed.mockRestore();
        globalThis.fetch = originalFetch;
        await dom.settlePopupTimers();
        await dom.cleanup();
      },
    };
  };

  test("keeps the query while paging and replaces it without carrying the old page into the next search", async () => {
    const swap = spyOn(navigation, "swapPage").mockResolvedValue(undefined);
    const ui = await setup(async () => Response.json([]), false);
    try {
      const root = ui.dom.root;
      expect(root.querySelector('[data-k2-part="Figures"]')?.textContent).toContain("1 of 102 address books");
      expect(root.querySelector('[data-k2-part="Table"]')?.textContent).toContain("2 access entries");
      expect(root.querySelector('a[rel="prev"]')?.getAttribute("href")).toBe("/admin/contacts?search=A%20%26%20B&page=1");
      const form = root.querySelector<HTMLFormElement>('form[role="search"]')!;
      expect(form.getAttribute("action")).toBe("/admin/contacts");
      expect(form.querySelector('[name="page"]')).toBeNull();
      const input = form.querySelector<HTMLInputElement>('input[name="search"]')!;
      expect(input.value).toBe("A & B");
      input.value = "  Paris & Wien  ";
      form.requestSubmit();
      expect(swap).toHaveBeenCalledWith("/admin/contacts?search=Paris%20%26%20Wien", { replace: true });
      input.value = "";
      form.requestSubmit();
      expect(swap).toHaveBeenLastCalledWith("/admin/contacts", { replace: true });
    } finally {
      swap.mockRestore();
      await ui.cleanup();
    }
  });

  test("opens the access dialog with every grant on the book, so a person managing next to an agent is not locked", async () => {
    const entries = [
      manager("access-person", { type: "user", userId: "user-1" }, "Ada Lovelace"),
      manager("access-agent", { type: "service_account", serviceAccountId: "agent-1" }, "CRM sync agent", {
        serviceAccountOwner: "organization",
      }),
    ];
    const ui = await setup(async () => Response.json(entries));
    try {
      await waitFor(() => ui.dialog()?.textContent?.includes("CRM sync agent") === true, "the access dialog");
      expect(ui.dialog()!.textContent).toContain("Access to Suppliers");
      for (const name of ["Ada Lovelace", "CRM sync agent"]) {
        const row = accessRow(ui.dialog()!, name);
        const menu = row.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!;
        expect(menu.disabled).toBe(false);
        menu.click();
        const remove = Array.from(ui.dom.document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find((item) =>
          item.textContent?.includes("Remove"),
        );
        expect(remove).toBeDefined();
        expect(remove!.getAttribute("aria-disabled")).not.toBe("true");
        menu.click();
      }
    } finally {
      await ui.cleanup();
    }
  });

  test("a level change applies on Save, through the admin route", async () => {
    let saved = manager("access-person", { type: "user", userId: "user-1" }, "Ada Lovelace", { permission: "read" });
    const owner = manager("access-owner", { type: "user", userId: "user-2" }, "Mia Hoffmann");
    const writes: string[] = [];
    const ui = await setup(async (input, init) => {
      if (init?.method === "PATCH") {
        writes.push(String(input));
        saved = { ...saved, permission: "write" };
        return new Response(null, { status: 204 });
      }
      return Response.json([owner, saved]);
    });
    try {
      await waitFor(() => ui.dialog()?.textContent?.includes("Ada Lovelace") === true, "the access dialog");
      const row = accessRow(ui.dialog()!, "Ada Lovelace");
      chooseLevel(row, "Edit");
      await waitFor(() => ui.dialog()?.textContent?.includes("1 change") === true, "one change");
      expect(writes).toEqual([]);
      ui.button("Save")!.click();
      await waitFor(() => !ui.dialog(), "the dialog to close");
      expect(writes).toHaveLength(1);
      expect(writes[0]).toContain("/admin/books/book-1/access/access-person");
      // The admin list shows the saved change.
      expect(ui.refreshed).toHaveBeenCalledTimes(1);
    } finally {
      await ui.cleanup();
    }
  });

  test("a failed load explains the failure and retries the same book", async () => {
    const reads: string[] = [];
    const ui = await setup(async (input) => {
      if (String(input).startsWith("/api/accounts/entities?")) return Response.json({ items: [] });
      reads.push(String(input));
      return reads.length === 1 ? Response.json({ message: "offline" }, { status: 503 }) : Response.json([]);
    });
    try {
      await waitFor(() => ui.dom.document.body.textContent?.includes("offline") === true, "the error");
      expect(ui.dialog()).toBeNull();
      ui.button("Try again")!.click();
      await waitFor(() => !!ui.dialog(), "the retried dialog");
      expect(reads).toHaveLength(2);
      expect(reads[0]).toContain("/admin/books/book-1/access");
      expect(reads[1]).toBe(reads[0]!);
    } finally {
      await ui.cleanup();
    }
  });

  test("leaving aborts the pending access request and cannot open a dialog over another page", async () => {
    const response = Promise.withResolvers<Response>();
    let signal: AbortSignal | undefined;
    const ui = await setup(async (_, init) => {
      signal = init?.signal ?? undefined;
      return response.promise;
    });
    try {
      await waitFor(() => !!signal, "the access request");
      ui.dispose();
      expect(signal!.aborted).toBe(true);
      response.resolve(Response.json([]));
      await Bun.sleep(0);
      expect(ui.dialog()).toBeNull();
      expect(ui.refreshed).not.toHaveBeenCalled();
    } finally {
      await ui.cleanup();
    }
  });

  test("a partial save closed after navigation does not refresh the page the person moved on to", async () => {
    const owner = manager("access-owner", { type: "user", userId: "user-2" }, "Mia Hoffmann");
    const lea = manager("access-lea", { type: "user", userId: "user-3" }, "Lea Schmitt", { permission: "read" });
    const ben = manager("access-ben", { type: "user", userId: "user-4" }, "Ben Albers", { permission: "read" });
    const ui = await setup(async (_input, init) => {
      if (init?.method === "PATCH") return new Response(null, { status: 204 });
      if (init?.method === "DELETE") return Response.json({ message: "offline" }, { status: 503 });
      return Response.json([owner, lea, ben]);
    });
    try {
      await waitFor(() => ui.dialog()?.textContent?.includes("Ben Albers") === true, "the access dialog");
      chooseLevel(accessRow(ui.dialog()!, "Lea Schmitt"), "Edit");
      chooseLevel(accessRow(ui.dialog()!, "Ben Albers"), "Remove");
      await waitFor(() => ui.dialog()?.textContent?.includes("2 changes") === true, "two changes");
      ui.button("Save")!.click();
      const confirmation = () => ui.dom.document.querySelector('[role="alertdialog"]');
      await waitFor(() => !!confirmation(), "the removal confirmation");
      Array.from(confirmation()!.querySelectorAll("button"))
        .find((button) => button.textContent?.includes("Remove"))!
        .click();
      await waitFor(
        () => ui.dialog()?.querySelector('[role="alert"]')?.textContent?.includes("Ben Albers · offline") === true,
        "the failed removal",
      );
      // Leaving closes the access dialog too, including a partial save.
      ui.dispose();
      await waitFor(() => !ui.dialog(), "the dialog to close");
      expect(ui.refreshed).not.toHaveBeenCalled();
    } finally {
      await ui.cleanup();
    }
  });
});
