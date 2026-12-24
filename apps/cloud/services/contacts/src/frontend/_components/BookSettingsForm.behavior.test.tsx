import { afterEach, beforeEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import type { AccessDialogProps } from "@k2b/cloud/access/v2";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { delegateEvents, isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";
import type { ContactBook } from "../../service";

let editor: (AccessDialogProps & { afterSave: () => Promise<void> }) | undefined;
if (!isServer)
  mock.module("@k2b/cloud/access/v2", () => ({
    AccessEditor: (props: AccessDialogProps & { afterSave: () => Promise<void> }) => {
      editor = props;
      return null;
    },
    ResourceApiKeys: () => null,
  }));
const load = async () => {
  const dom = createDomTestHarness();
  try {
    return (await import("./BookSettingsForm")).default;
  } finally {
    dom.cleanup();
  }
};
const BookSettingsForm = isServer ? undefined : await load();

const now = "2026-10-17T12:00:00.000Z";
const book: ContactBook = {
  id: "book-1",
  name: "Suppliers",
  description: "External suppliers",
  createdAt: now,
  updatedAt: now,
};

describe("Contact book settings reconciliation", () => {
  if (!BookSettingsForm) {
    test.skip("runs with browser export conditions", () => {});
    return;
  }

  beforeEach(() => setSystemTime(new Date(now)));
  afterEach(() => setSystemTime());

  test("keeps a failed settings reload visible in shared warning guidance until retry succeeds", async () => {
    const dom = createDomTestHarness();
    delegateEvents(["click", "input"], dom.document);
    const updatedBook = { ...book, name: "Team suppliers" };
    let reloads = 0;
    const onReconcile = mock(async () => {
      reloads += 1;
      if (reloads === 1) throw new Error("offline");
    });
    const originalFetch = globalThis.fetch;
    const requests: { url: string; method: string | undefined; body: unknown }[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (init?.method !== "PATCH" || !url.endsWith("/api/contacts/books/book-1")) {
          throw new Error(`Unexpected request: ${init?.method} ${url}`);
        }
        requests.push({ url, method: init.method, body: JSON.parse(String(init.body)) });
        return Response.json(updatedBook);
      },
      { preconnect: originalFetch.preconnect },
    );
    let dispose: (() => void) | undefined;
    const guidance = () => dom.document.querySelector('[role="alert"]');
    const waitFor = async (condition: () => boolean) => {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        if (condition()) return;
        await Bun.sleep(10);
      }
      throw new Error("Timed out waiting for settings reconciliation");
    };
    try {
      dispose = render(
        () => (
          <BookSettingsForm
            context={() => ({ book, accessEntries: [], apiKeys: [], tags: [] })}
            onClose={() => {}}
            onDeleted={() => {}}
            onWorkspaceChange={() => {}}
            onReconcile={onReconcile}
          />
        ),
        dom.root,
      );
      expect(guidance()).toBeNull();
      const name = dom.document.querySelector<HTMLInputElement>('input[name="book-name"]')!;
      name.value = updatedBook.name;
      name.dispatchEvent(new Event("input", { bubbles: true }));
      const save = Array.from(dom.document.querySelectorAll<HTMLButtonElement>(".k2-settings-actions button")).find(
        (button) => button.textContent?.trim() === "Save",
      )!;
      expect(save).toBeDefined();
      expect(save.disabled).toBe(false);
      save.click();
      await waitFor(() => reloads === 1);
      expect(requests).toHaveLength(1);
      expect(requests[0]?.body).toEqual({ name: updatedBook.name, description: book.description });
      expect(onReconcile).toHaveBeenCalledTimes(1);
      await waitFor(() => guidance() !== null);
      expect(guidance()?.textContent).toContain("The change was saved, but address book settings could not be reloaded.");
      const retry = Array.from(guidance()!.querySelectorAll<HTMLButtonElement>("button")).find(
        (button) => button.textContent?.trim() === "Retry",
      )!;
      expect(retry).toBeDefined();
      retry.click();
      await waitFor(() => onReconcile.mock.calls.length === 2 && guidance() === null);
      expect(onReconcile).toHaveBeenCalledTimes(2);
      expect(guidance()).toBeNull();
      expect(requests).toHaveLength(1);
    } finally {
      dispose?.();
      await Promise.resolve();
      globalThis.fetch = originalFetch;
      dom.cleanup();
    }
  });

  test("access changes save together in the dialog; a half-failed, discarded save still reloads once", async () => {
    const dom = createDomTestHarness();
    dom.document.documentElement.lang = "en";
    delegateEvents(["click", "input"], dom.document);

    const entry = (id: string, name: string, permission: AccessEntry["permission"]): AccessEntry => ({
      id,
      principal: { type: "user", userId: `user-${id}` },
      permission,
      displayName: name,
      createdAt: now,
    });
    const mia = entry("mia", "Mia Hoffmann", "admin");
    const lea = entry("lea", "Lea Schmitt", "read");
    const ben = entry("ben", "Ben Albers", "read");
    const writes: string[] = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        // The dialog reads e-mail addresses and the number of people from the directory; this test is not about them.
        if (url.includes("/api/accounts/entities")) return Response.json({ items: [] });
        writes.push(`${init?.method} ${url.split("/access/")[1]}`);
        if (init?.method === "DELETE") return Response.json({ message: "offline" }, { status: 503 });
        return new Response(null, { status: 204 });
      },
      { preconnect: originalFetch.preconnect },
    );
    const onWorkspaceChange = mock(() => {});
    const onReconcile = mock(async () => {});
    let dispose: (() => void) | undefined;
    try {
      dispose = render(
        () => (
          <BookSettingsForm
            context={() => ({ book, accessEntries: [mia, lea, ben], apiKeys: [], tags: [] })}
            initialTab="access"
            onClose={() => {}}
            onDeleted={() => {}}
            onWorkspaceChange={onWorkspaceChange}
            onReconcile={onReconcile}
          />
        ),
        dom.root,
      );
      expect(editor!.initialEntries).toEqual([mia, lea, ben]);
      await editor!.updateAccess(lea.id, "write");
      await expect(editor!.revokeAccess(ben.id)).rejects.toThrow();
      await editor!.afterSave();
      expect(writes).toEqual(["PATCH lea", "DELETE ben"]);
      expect(onWorkspaceChange).toHaveBeenCalledTimes(1);
      expect(onReconcile).toHaveBeenCalledTimes(1);
    } finally {
      dispose?.();
      await Promise.resolve();
      globalThis.fetch = originalFetch;
      dom.cleanup();
    }
  });
});
