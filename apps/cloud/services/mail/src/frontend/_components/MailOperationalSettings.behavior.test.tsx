import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { createComponent, createSignal } from "solid-js";
import { isServer, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";
import type { MailboxOperationalHealth, RedactedOperatorCommand } from "../../contracts";
import { health, mailbox, operations } from "./mail-operations.test-fixture";

// Compile the browser modules with a document before timing each interaction.
async function loadSettings() {
  const dom = createDomTestHarness();
  try {
    const [{ default: MailOperationalSettings }, { LocaleProvider }] = await Promise.all([
      import("./MailOperationalSettings"),
      import("@k2b/ui"),
    ]);
    return { MailOperationalSettings, LocaleProvider };
  } finally {
    dom.cleanup();
  }
}
const modules = isServer ? undefined : await loadSettings();

describe("Mail folder maintenance", () => {
  if (!modules) {
    test.skip("runs in the dedicated browser-conditions test process", () => {});
    return;
  }

  const { MailOperationalSettings, LocaleProvider } = modules;
  const originalFetch = globalThis.fetch;
  beforeEach(() => setSystemTime(new Date(operations.generatedAt)));
  afterEach(() => {
    setSystemTime();
    globalThis.fetch = originalFetch;
  });

  const renderStatus = (respond: () => Promise<Response>) => {
    globalThis.fetch = Object.assign(respond, { preconnect: originalFetch.preconnect });
    const dom = createDomTestHarness();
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
    return { dom, dispose };
  };

  test("keeps the time of the last synchronization and names each folder by its full path", async () => {
    const { dom, dispose } = renderStatus(async () => Response.json(operations));
    try {
      await Bun.sleep(0);
      expect(dom.root.textContent).toContain("Mailbox synchronized");
      expect(dom.root.querySelector("time[datetime]")?.getAttribute("datetime")).toBe(operations.sync.lastAt);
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

  test("does not claim a synchronization for a new mailbox", async () => {
    const { dom, dispose } = renderStatus(async () => Response.json({ ...operations, sync: { ...operations.sync, lastAt: null } }));
    try {
      await Bun.sleep(0);
      // no provider to name limits of, and nothing done yet: each section says its own
      expect(
        Array.from(dom.root.querySelectorAll('[data-k2-part="Empty"]'), (place) => [
          place.querySelector("h4")?.textContent,
          place.querySelector(".k2-state-text")?.textContent,
        ]),
      ).toEqual([
        ["No mail provider connected", "Connect one to inspect its published limits."],
        ["No maintenance activity yet", "Synchronization and repair work for this mailbox appears here."],
      ]);
      expect(dom.root.textContent).not.toContain("Mailbox synchronized");
    } finally {
      dispose();
      dom.cleanup();
    }
  });

  test("recent maintenance recovers in the shared timeline with status, attempt, error and time", async () => {
    const first = Promise.withResolvers<Response>();
    const command: RedactedOperatorCommand = {
      id: "00000000-0000-4000-8000-000000000001",
      kind: "sync_mailbox",
      state: "failed",
      errorCode: "OFFLINE",
      attempt: 1,
      providerEffectStarted: false,
      createdAt: operations.generatedAt,
      updatedAt: operations.generatedAt,
      actions: [],
    };
    const recentCommands: RedactedOperatorCommand[] = [
      command,
      { ...command, id: "00000000-0000-4000-8000-000000000002", kind: "sync_folder", state: "confirmed", attempt: 2, errorCode: null },
    ];
    let requests = 0;
    const { dom, dispose } = renderStatus(async () =>
      ++requests === 1 ? first.promise : Response.json({ ...operations, recentCommands }),
    );
    try {
      await Bun.sleep(0);
      expect(dom.root.querySelector('[data-k2-part="Loading"] [data-timeline]')).not.toBeNull();
      first.resolve(Response.json({ message: "Unavailable" }, { status: 503 }));
      await Bun.sleep(0);
      const failed = dom.root.querySelector('[data-k2-part="Failed"]')!;
      expect(failed.querySelector("h4")?.textContent).toBe("Maintenance status not loaded");
      expect(failed.querySelector(".k2-state-text")?.textContent).toBe("Unavailable. You can try again.");
      failed.querySelector<HTMLButtonElement>("button")!.click();
      await Bun.sleep(0);
      expect(requests).toBe(2);
      expect(dom.root.textContent).not.toContain("Unavailable");
      const list = dom.root.querySelector('[role="list"][aria-label="Recent mailbox activity"][data-timeline]');
      const rows = list!.querySelectorAll('[data-k2-part="Digest.Entry"]');
      expect(rows).toHaveLength(2);
      expect(rows[0]!.textContent).toContain("Mailbox synchronization");
      expect(rows[0]!.textContent).toContain("Failed");
      expect(rows[0]!.textContent).toContain("Error OFFLINE");
      expect(rows[0]!.querySelector("time")?.dateTime).toBe(command.updatedAt);
      expect(rows[1]!.textContent).toContain("Folder synchronization");
      expect(rows[1]!.textContent).toContain("Attempt 2");
    } finally {
      dispose();
      dom.cleanup();
    }
  });

  test("offers Sync now only when the account is connected", () => {
    globalThis.fetch = Object.assign(async () => Response.json(operations), { preconnect: originalFetch.preconnect });
    const dom = createDomTestHarness();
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

  test("counts messages that could not be loaded quietly while the mailbox stays active", () => {
    globalThis.fetch = Object.assign(async () => Response.json(operations), { preconnect: originalFetch.preconnect });
    const dom = createDomTestHarness();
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

  test("explains a timed-out synchronization instead of the generic degraded status", () => {
    globalThis.fetch = Object.assign(async () => Response.json(operations), { preconnect: originalFetch.preconnect });
    const dom = createDomTestHarness();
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
