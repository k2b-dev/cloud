import { afterEach, describe, expect, mock, test } from "bun:test";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { delegateEvents, isServer } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";
import { DEFAULT_MAIL_CONTACT_DIRECTORY } from "../../contact-directory-settings";
import type { MailboxSettingsContext } from "../../settings-context";

import { context as mailboxContext, mailboxId, now } from "./mailbox-settings.test-fixture";

const context = mailboxContext("read", { spacesCalendar: true });

// The shared editor has browser coverage. Capture its typed write callbacks to check Mail's scoped levels.
type DialogProps = {
  target?: { type: string; id: string };
  initialEntries?: AccessEntry[];
  grantAccess: (
    principal: AccessEntry["principal"],
    permission: "read" | "write" | "admin",
    display?: unknown,
    scope?: string,
  ) => Promise<AccessEntry>;
  updateAccess: (accessId: string, permission: "read" | "write" | "admin", scope?: string) => Promise<void>;
  revokeAccess: (accessId: string) => Promise<void>;
};
let editor: DialogProps | undefined;
if (!isServer)
  mock.module("@k2b/cloud/access/v2", () => ({
    PermissionEditor: () => null,
    ServiceAccounts: () => null,
    AccessEditor: (props: DialogProps) => {
      editor = props;
      return null;
    },
  }));
// The UI module needs a document. Compile the settings graph once, outside the time budget of the first interaction.
const load = async () => {
  const dom = createDomTestHarness();
  try {
    return await import("./MailboxSettingsDialog");
  } finally {
    dom.cleanup();
  }
};
const modules = isServer ? undefined : await load();

const close = () => document.querySelector<HTMLButtonElement>('[data-k2-part="Dialog"] button[aria-label="Close"]')?.click();
const settle = async () => {
  await Promise.resolve();
  await Bun.sleep(20);
};

const responseFetch = (response: Response): typeof fetch =>
  Object.assign(() => Promise.resolve(response), { preconnect: globalThis.fetch.preconnect });

describe("Mailbox settings dialog query lifecycle", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  const { openMailboxSettingsDialog } = modules!;
  const originalFetch = globalThis.fetch;
  afterEach(async () => {
    globalThis.fetch = originalFetch;
    editor = undefined;
    await settle();
  });

  test("a failed next page leaves restored mailbox choices and retries the same cursor", async () => {
    const dom = createDomTestHarness();
    const requests: string[] = [];
    const page = (name: string, nextCursor: string | null) => Response.json({ items: [{ id: name, name, deletedAt: now }], nextCursor });
    const responses = [page("North", "next"), Response.json({ message: "Temporarily unavailable" }, { status: 503 }), page("South", null)];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL) => {
        requests.push(String(input instanceof Request ? input.url : input));
        return responses.shift()!;
      },
      { preconnect: globalThis.fetch.preconnect },
    );
    const { dialogCore } = await import("@k2b/ui");
    const { openDeletedMailboxesDialog } = await import("./DeletedMailboxesDialog");
    const result = openDeletedMailboxesDialog();
    const press = (label: string) =>
      Array.from(dom.document.querySelectorAll("button"))
        .find((el) => el.textContent?.includes(label))!
        .click();
    try {
      await settle();
      press("Load more");
      await settle();
      expect(dom.document.body.textContent).toContain("North");
      expect(dom.document.body.textContent).toContain("Temporarily unavailable");
      press("Retry");
      await settle();
      expect(dom.document.body.textContent).toContain("South");
      expect(requests[2]).toBe(requests[1]);
    } finally {
      dialogCore.close();
      await result;
      dom.cleanup();
    }
  });
  test("renders settings after the settings context request completes", async () => {
    const dom = createDomTestHarness();
    delegateEvents(["click", "input"], dom.document);
    globalThis.fetch = responseFetch(Response.json(context));

    const result = openMailboxSettingsDialog({
      mailboxId,
      contactDirectory: DEFAULT_MAIL_CONTACT_DIRECTORY,
      currentUserEmail: "reader@example.test",
      initialTab: "reading",
    });
    try {
      await settle();
      expect(dom.document.body.textContent).toContain("Message display");
      expect(dom.document.body.textContent).not.toContain("Loading mailbox settings");
    } finally {
      close();
      await result;
      dom.cleanup();
    }
  });

  test("does not keep loading after an empty successful response", async () => {
    const dom = createDomTestHarness();
    delegateEvents(["click", "input"], dom.document);
    const responses = [Response.json(null), Response.json(context)];
    globalThis.fetch = Object.assign(() => Promise.resolve(responses.shift()!), { preconnect: globalThis.fetch.preconnect });

    const result = openMailboxSettingsDialog({
      mailboxId,
      contactDirectory: DEFAULT_MAIL_CONTACT_DIRECTORY,
      currentUserEmail: "reader@example.test",
    });
    try {
      await settle();
      expect(dom.document.body.textContent).toContain("The mailbox settings could not be loaded.");
      expect(dom.document.body.textContent).not.toContain("Loading mailbox settings");
      expect(dom.document.querySelector('[data-k2-part="Failed"] .k2-state-title')).toBeNull();
      const retry = Array.from(dom.document.querySelectorAll("button")).find((button) => button.textContent === "Retry");
      expect(retry).toBeDefined();
      retry!.click();
      await settle();
      expect(dom.document.body.textContent).toContain("Message display");
      expect(dom.document.body.textContent).not.toContain("The mailbox settings could not be loaded.");
    } finally {
      close();
      await result;
      dom.cleanup();
    }
  });

  test("a mailbox administrator renames the mailbox in General and only its name is sent", async () => {
    const dom = createDomTestHarness();
    delegateEvents(["click", "input"], dom.document);
    const adminContext: MailboxSettingsContext = {
      ...context,
      permission: "admin",
      admin: { accessEntries: [], code: null, messageCount: null, bindings: [], connections: [], folders: [], identities: [] },
    };
    const requests: { method: string; url: string; body: unknown }[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(new URL(input instanceof Request ? input.url : String(input), "http://cloud.test"), init);
        const body = request.method === "PATCH" ? await request.json() : null;
        requests.push({ method: request.method, url: new URL(request.url).pathname, body });
        if (request.method === "PATCH") {
          const patch = body as { name: string; description: string | null };
          return Response.json({ ...adminContext.mailbox, name: patch.name, description: patch.description });
        }
        return Response.json(adminContext);
      },
      { preconnect: globalThis.fetch.preconnect },
    );

    const result = openMailboxSettingsDialog({
      mailboxId,
      contactDirectory: DEFAULT_MAIL_CONTACT_DIRECTORY,
      currentUserEmail: "admin@example.test",
    });
    try {
      await settle();
      const tabs = Array.from(dom.document.querySelectorAll('[role="tab"]'), (tab) => tab.textContent);
      expect(tabs.slice(0, 8)).toEqual([
        "Mailbox",
        "Status",
        "Mailing lists",
        "External images",
        "Shared attachments",
        "Email links",
        "Reading",
        "General",
      ]);
      expect(dom.document.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("General");
      const input = dom.document.querySelector<HTMLInputElement>('input[name="mailbox-name"]')!;
      expect(input.value).toBe("Support");

      const save = () => Array.from(dom.document.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Save")!;
      input.value = "   ";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      expect(dom.document.body.textContent).toContain("Name is required");
      expect(save().disabled).toBe(true);

      input.value = "x".repeat(161);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      expect(dom.document.body.textContent).toContain("Use at most 160 characters");
      expect(save().disabled).toBe(true);

      input.value = "  Sales North  ";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      expect(save().disabled).toBe(false);
      save().click();
      await settle();

      const patch = requests.find((request) => request.method === "PATCH");
      expect(patch?.url).toBe(`/api/mail/mailboxes/${mailboxId}`);
      expect(patch?.body).toEqual({
        name: "Sales North",
        description: "Conversations",
        composeSafety: { internalDomains: ["example.test"], largeRecipientThreshold: 20 },
      });
      expect(input.value).toBe("Sales North");
      expect(save()).toBeUndefined();
      close();
      expect(await result).toEqual({ deleted: false, workspaceChanged: "settings" });
    } finally {
      close();
      await result;
      dom.cleanup();
    }
  });

  // N1-mail-inline, mockup v31 `editor · A`: Mail shares a mailbox through the embedded access editor. The handle is looked
  // up as it is typed, the hit names what it is, and Code rows have their own section with link and explanation.
  test("a mailbox administrator shares the mailbox through the embedded access editor", async () => {
    const dom = createDomTestHarness();
    delegateEvents(["click", "input"], dom.document);
    const accountId = "20000000-0000-4000-8000-000000000001";
    const manager: AccessEntry = {
      id: "grant-manager",
      principal: { type: "user", userId: "manager" },
      displayName: "Mia Admin",
      permission: "admin",
      createdAt: now,
    };
    const stored: AccessEntry = {
      id: "grant-code",
      principal: { type: "service_account", serviceAccountId: "20000000-0000-4000-8000-000000000002" },
      displayName: "Code of support@example.test",
      permission: "write",
      serviceAccountOwner: "code",
      serviceAccountDescription: "Service account of a mailbox",
      serviceAccountHref: `/app/mail/${mailboxId}/code`,
      createdAt: now,
    };
    const added: AccessEntry = {
      id: "grant-new",
      principal: { type: "service_account", serviceAccountId: accountId },
      displayName: "Code of Werkstatt",
      permission: "write",
      serviceAccountOwner: "code",
      serviceAccountDescription: "Service account of an app",
      createdAt: now,
    };
    let entries = [manager, stored];
    const adminContext = (): MailboxSettingsContext => ({
      ...context,
      permission: "admin",
      admin: { accessEntries: entries, code: null, messageCount: null, bindings: [], connections: [], folders: [], identities: [] },
    });
    const requests: { method: string; url: URL; body: unknown }[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(new URL(input instanceof Request ? input.url : String(input), "http://cloud.test"), init);
        const url = new URL(request.url);
        const body = request.method === "POST" ? await request.json() : null;
        requests.push({ method: request.method, url, body });
        if (url.pathname === "/api/accounts/entities")
          return Response.json({
            items: [
              {
                kind: "service_account",
                serviceAccount: {
                  id: accountId,
                  serviceAccountOwner: "code",
                  name: "Code of Werkstatt",
                  handle: "code-7k2q9m4xwt",
                  description: "Service account of an app",
                },
              },
            ],
          });
        if (request.method === "POST" && url.pathname.endsWith(`/mailboxes/${mailboxId}/access`)) {
          entries = [...entries, added];
          return Response.json(added);
        }
        return Response.json(adminContext());
      },
      { preconnect: globalThis.fetch.preconnect },
    );
    const buttons = () => Array.from(dom.document.querySelectorAll<HTMLButtonElement>("button"));
    const button = (text: string) => buttons().find((node) => node.textContent?.trim() === text);

    const result = openMailboxSettingsDialog({
      mailboxId,
      contactDirectory: DEFAULT_MAIL_CONTACT_DIRECTORY,
      currentUserEmail: "admin@example.test",
      initialTab: "access",
    });
    try {
      await settle();
      // The tab shows who has access and one way into the dialog; it has no search, step or rows of its own.
      expect(button("Search")).toBeUndefined();
      expect(dom.document.querySelector('input[aria-label="Handle of the service account"]')).toBeNull();
      expect(button("Edit access")).toBeUndefined();
      await settle();
      // the dialog gets the mailbox as its target (its handle lookup asks Core with it) and the stored grants
      expect(editor!.target).toEqual({ type: "mail.mailbox", id: mailboxId });
      expect(editor!.initialEntries?.map((entry) => entry.id)).toEqual(["grant-manager", "grant-code"]);
      expect(requests.some((request) => request.method === "POST")).toBe(false);
      // Save adds the account found by its handle, at the level a code account starts with
      await editor!.grantAccess({ type: "service_account", serviceAccountId: accountId }, "write", {
        displayName: "Code of Werkstatt",
        serviceAccountOwner: "code",
      });

      await settle();
      await settle();
      const grant = requests.find((request) => request.method === "POST")!;
      expect(grant.url.pathname).toBe(`/api/mail/mailboxes/${mailboxId}/access`);
      expect(grant.body).toEqual({
        principal: { type: "service_account", serviceAccountId: accountId },
        permission: "write",
        scope: "mailbox",
      });
      expect(entries).toContain(added);
    } finally {
      close();
      await result;
      dom.cleanup();
    }
  });

  // A save can fail halfway: the saved part stays saved, and after Discard the tab still reads the stored list again.
  test("the embedded editor saves the assigned scope and reports a refused removal", async () => {
    const dom = createDomTestHarness();
    delegateEvents(["click", "input"], dom.document);
    const person = (id: string, displayName: string, permission: AccessEntry["permission"], scope?: string): AccessEntry => ({
      id,
      principal: { type: "user", userId: `user-${id}` },
      displayName,
      permission,
      ...(scope ? { scope } : {}),
      createdAt: now,
    });
    let entries = [
      person("grant-mia", "Mia Admin", "admin"),
      person("grant-jonas", "Jonas Weber", "write"),
      person("grant-lea", "Lea Schmitt", "read"),
    ];
    const adminContext = (): MailboxSettingsContext => ({
      ...context,
      permission: "admin",
      admin: { accessEntries: entries, code: null, messageCount: null, bindings: [], connections: [], folders: [], identities: [] },
    });
    const requests: { method: string; path: string; body: unknown }[] = [];
    globalThis.fetch = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(new URL(input instanceof Request ? input.url : String(input), "http://cloud.test"), init);
        const path = new URL(request.url).pathname;
        const body = request.method === "PATCH" ? await request.json() : null;
        requests.push({ method: request.method, path, body });
        if (request.method === "PATCH" && path.endsWith("/access/grant-jonas")) {
          entries = entries.map((entry) => (entry.id === "grant-jonas" ? { ...entry, scope: "assigned" } : entry));
          return new Response(null, { status: 204 });
        }
        if (request.method === "DELETE") return Response.json({ message: "The mailbox is busy." }, { status: 503 });
        return Response.json(adminContext());
      },
      { preconnect: globalThis.fetch.preconnect },
    );
    const buttons = () => Array.from(dom.document.querySelectorAll<HTMLButtonElement>("button"));
    const button = (text: string) =>
      buttons()
        .filter((node) => node.textContent?.trim() === text)
        .at(-1);
    const reads = () => requests.filter((request) => request.method === "GET" && !request.path.includes("/access")).length;

    const result = openMailboxSettingsDialog({
      mailboxId,
      contactDirectory: DEFAULT_MAIL_CONTACT_DIRECTORY,
      currentUserEmail: "admin@example.test",
      initialTab: "access",
    });
    try {
      await settle();
      expect(button("Edit access")).toBeUndefined();
      await settle();
      const dialog = editor!;
      const before = reads();
      // Save sends the scoped level, then the removal, which the server refuses
      await dialog.updateAccess("grant-jonas", "write", "assigned");
      await expect(dialog.revokeAccess("grant-lea")).rejects.toThrow();
      expect(requests.find((request) => request.method === "PATCH")).toEqual({
        method: "PATCH",
        path: `/api/mail/mailboxes/${mailboxId}/access/grant-jonas`,
        body: { permission: "write", scope: "assigned" },
      });
      expect(requests.some((request) => request.method === "DELETE")).toBe(true);
      // Nothing reads the list while the dialog still holds the open change.
      await settle();
      expect(reads()).toBe(before);
      expect(entries.find((entry) => entry.id === "grant-jonas")?.scope).toBe("assigned");
    } finally {
      close();
      await result;
      dom.cleanup();
    }
  });
});
