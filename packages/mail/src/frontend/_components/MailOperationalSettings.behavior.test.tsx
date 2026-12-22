import { afterEach, describe, expect, test } from "bun:test";
import { createComponent, createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../ui/test/dom";
import type { MailboxOperationalHealth } from "../../contracts";
import { health, mailbox, operations } from "./mail-operations.test-fixture";

describe("Mail folder maintenance", () => {
  if (isServer) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("names each folder by its full path", async () => {
    globalThis.fetch = Object.assign(async () => Response.json(operations), { preconnect: originalFetch.preconnect });
    const dom = createDomTestHarness();
    const [{ default: MailOperationalSettings }, { LocaleProvider }] = await Promise.all([
      import("./MailOperationalSettings"),
      import("@k2b/ui"),
    ]);
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "en",
          get children() {
            return createComponent(MailOperationalSettings, {
              mailbox,
              health,
              bindings: [],
              connections: [],
              dateConfig: { locale: "en", timeZone: "UTC" },
              reloading: false,
              onReload: async () => undefined,
              onWorkspaceChange: () => undefined,
            });
          },
        }),
      dom.root,
    );
    try {
      await Bun.sleep(30);
      dom.document.querySelector<HTMLButtonElement>('[aria-expanded="false"]')?.click();
      const text = dom.document.body.textContent ?? "";
      expect(text).toContain("Folder maintenance");
      expect(text).toContain("Projekte / 2025 / Archiv");
      expect(dom.document.querySelector('[title="Projekte / 2025 / Archiv"]')).not.toBeNull();
    } finally {
      dispose();
      dom.cleanup();
    }
  });

  test("offers Sync now only when the account is connected", async () => {
    globalThis.fetch = Object.assign(async () => Response.json(operations), { preconnect: originalFetch.preconnect });
    const dom = createDomTestHarness();
    const [{ default: MailOperationalSettings }, { LocaleProvider }] = await Promise.all([
      import("./MailOperationalSettings"),
      import("@k2b/ui"),
    ]);
    const [state, setState] = createSignal<MailboxOperationalHealth["health"]>("connection_required");
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "en",
          get children() {
            return createComponent(MailOperationalSettings, {
              mailbox,
              get health() {
                return { ...health, health: state() };
              },
              bindings: [],
              connections: [],
              dateConfig: { locale: "en", timeZone: "UTC" },
              reloading: false,
              onReload: async () => undefined,
              onWorkspaceChange: () => undefined,
            });
          },
        }),
      dom.root,
    );
    const syncNow = () => Array.from(dom.document.querySelectorAll("button")).find((button) => button.textContent?.includes("Sync now"));
    try {
      expect(syncNow()?.disabled).toBe(true);
      setState("auth_required");
      expect(syncNow()?.disabled).toBe(true);
      // A timed-out sync leaves the account connected, so the next sync can recover the mailbox.
      setState("degraded");
      expect(syncNow()?.disabled).toBe(false);
    } finally {
      dispose();
      dom.cleanup();
    }
  });

  test("counts messages that could not be loaded quietly while the mailbox stays active", async () => {
    globalThis.fetch = Object.assign(async () => Response.json(operations), { preconnect: originalFetch.preconnect });
    const dom = createDomTestHarness();
    const [{ default: MailOperationalSettings }, { LocaleProvider }] = await Promise.all([
      import("./MailOperationalSettings"),
      import("@k2b/ui"),
    ]);
    const [failed, setFailed] = createSignal(1);
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "de",
          get children() {
            return createComponent(MailOperationalSettings, {
              mailbox,
              get health() {
                return { ...health, health: "active" as const, hydration: { complete: 40, pending: 0, failed: failed() } };
              },
              bindings: [],
              connections: [],
              dateConfig: { locale: "de", timeZone: "UTC" },
              reloading: false,
              onReload: async () => undefined,
              onWorkspaceChange: () => undefined,
            });
          },
        }),
      dom.root,
    );
    const count = () => dom.document.querySelector("[data-mail-failed-message-count]");
    try {
      expect(count()?.textContent).toBe("1 Nachricht konnte nicht geladen werden");
      expect(dom.document.querySelector('[data-k2-part="Row"]')?.textContent).toContain("Aktiv");
      expect(dom.document.body.textContent).not.toContain("Prüfung erforderlich");
      setFailed(3);
      expect(count()?.textContent).toBe("3 Nachrichten konnten nicht geladen werden");
      setFailed(0);
      expect(count()).toBeNull();
    } finally {
      dispose();
      dom.cleanup();
    }
  });

  test("explains a timed-out synchronization instead of the generic degraded status", async () => {
    globalThis.fetch = Object.assign(async () => Response.json(operations), { preconnect: originalFetch.preconnect });
    const dom = createDomTestHarness();
    const [{ default: MailOperationalSettings }, { LocaleProvider }] = await Promise.all([
      import("./MailOperationalSettings"),
      import("@k2b/ui"),
    ]);
    const [reason, setReason] = createSignal<string | null>("Failed to establish connection in required time");
    const dispose = render(
      () =>
        createComponent(LocaleProvider, {
          locale: "en",
          get children() {
            return createComponent(MailOperationalSettings, {
              mailbox,
              get health() {
                return { ...health, health: "degraded" as const, healthReason: reason() };
              },
              bindings: [],
              connections: [],
              dateConfig: { locale: "en", timeZone: "UTC" },
              reloading: false,
              onReload: async () => undefined,
              onWorkspaceChange: () => undefined,
            });
          },
        }),
      dom.root,
    );
    const text = () => dom.document.body.textContent ?? "";
    try {
      expect(text()).toContain("Mail cannot reach your provider's mail server and tries again at growing intervals.");
      expect(text()).not.toContain("The saved account is still connected.");
      setReason("IMAP folder listing failed");
      expect(text()).toContain("The saved account is still connected. Review the connection status for details and recovery actions.");
      expect(text()).not.toContain("cannot reach your provider's mail server");
    } finally {
      dispose();
      dom.cleanup();
    }
  });
});
