import { expect, mock, test } from "bun:test";
import type { AiProject } from "@k2b/cloud/ai";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { createDomTestHarness } from "../../../ui/test/dom";

/**
 * The shared access dialog (`@k2b/cloud/access/v2`) is tested where it lives, in its own browser tests. Here it stands
 * in as the seams it calls on Save, so the test checks what the project settings do with them: the list they read
 * afterwards, the failure they show, and when the dialog may open again.
 */
type DialogProps = {
  initialEntries?: AccessEntry[];
  updateAccess: (accessId: string, permission: AccessEntry["permission"]) => Promise<void>;
};
type OpenDialog = { props: DialogProps; close: (saved: boolean) => void; open: boolean };
const dialogs: OpenDialog[] = [];
mock.module("@k2b/cloud/access/v2", () => ({
  openAccessDialog: (props: DialogProps) =>
    new Promise<boolean>((resolve) => {
      const opened: OpenDialog = {
        props,
        open: true,
        close: (saved) => {
          opened.open = false;
          resolve(saved);
        },
      };
      dialogs.push(opened);
    }),
}));

const tick = () => new Promise((resolve) => setTimeout(resolve, 25));

test("Project settings count unsaved changes in the page's language and discard them in place", async () => {
  const dom = createDomTestHarness();
  dom.document.documentElement.lang = "de";
  dom.root.className = "k2b-ui";
  const { dialogCore } = await import("@k2b/ui");
  const { openAssistantProjectSettingsDialog } = await import("./AssistantProjectSettingsDialog");
  const { createAssistantLiveHub } = await import("./assistant-live");
  const project: AiProject = {
    id: "project123",
    shortId: "project123",
    name: "Vertrieb",
    description: "Angebote und Wochenberichte",
    icon: "ti ti-folder",
    instructions: "Schreibe kurz.",
    defaultModel: null,
    // Write access keeps the dialog to its General tab, without loading Project access.
    permission: "write",
    revision: 1,
    createdAt: "2026-08-12T08:00:00.000Z",
    updatedAt: "2026-08-12T08:00:00.000Z",
  };
  const status = () => dom.document.querySelector(".k2b-settings-panel-footer__status")?.textContent;
  const button = (label: string) =>
    Array.from(dom.document.querySelectorAll("button")).find((element) => element.textContent?.trim() === label)!;
  try {
    const dialog = openAssistantProjectSettingsDialog(project, createAssistantLiveHub());
    await tick();
    expect(status()).toBe("Keine ungespeicherten Änderungen");
    expect(dom.document.querySelector(".k2b-markdown-editor__stats")?.textContent).toBe("1 Zeile2 Wörter14 Zeichen");

    const name = dom.document.querySelector<HTMLInputElement>('input[maxlength="120"]')!;
    name.value = "Vertrieb Nord";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    expect(status()).toBe("1 ungespeicherte Änderung");

    button("Verwerfen").click();
    await tick();
    expect(name.value).toBe("Vertrieb");
    expect(status()).toBe("Keine ungespeicherten Änderungen");

    dialogCore.close();
    await dialog;
  } finally {
    while (dialogCore.isOpen()) dialogCore.close();
    dom.cleanup();
  }
});

test("Project access is edited in the access dialog: changes save on Save and the list reads the result once", async () => {
  const dom = createDomTestHarness();
  dom.document.documentElement.lang = "en";
  dom.root.className = "k2b-ui";
  const { delegateEvents } = await import("solid-js/web");
  delegateEvents(["click", "input"], dom.document);
  const entry = (id: string, name: string, permission: AccessEntry["permission"]): AccessEntry => ({
    id,
    principal: { type: "user", userId: `user-${id}` },
    permission,
    displayName: name,
    createdAt: "2026-08-12T08:00:00.000Z",
  });
  let stored = [entry("mia", "Mia Hoffmann", "admin"), entry("lea", "Lea Schmitt", "read")];
  const writes: string[] = [];
  let reads = 0;
  let hold: PromiseWithResolvers<void> | null = null;
  let failNextRead = false;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? "GET";
      if (!url.includes("/access")) return Response.json({ message: "not part of this test" }, { status: 503 });
      if (method === "GET") {
        reads += 1;
        await hold?.promise;
        if (failNextRead) {
          failNextRead = false;
          return Response.json({ message: "offline" }, { status: 503 });
        }
        return Response.json({ access: stored });
      }
      const accessId = url.split("/access/")[1];
      writes.push(`${method} ${accessId}`);
      const { permission } = JSON.parse(String(init?.body)) as { permission: AccessEntry["permission"] };
      stored = stored.map((item) => (item.id === accessId ? { ...item, permission } : item));
      return Response.json({});
    },
    { preconnect: originalFetch.preconnect },
  );
  const { dialogCore } = await import("@k2b/ui");
  const { openAssistantProjectSettingsDialog } = await import("./AssistantProjectSettingsDialog");
  const { createAssistantLiveHub } = await import("./assistant-live");
  const project: AiProject = {
    id: "project123",
    shortId: "project123",
    name: "Sales",
    description: "",
    icon: "ti ti-folder",
    instructions: "",
    defaultModel: null,
    permission: "admin",
    revision: 1,
    createdAt: "2026-08-12T08:00:00.000Z",
    updatedAt: "2026-08-12T08:00:00.000Z",
  };
  const until = async (condition: () => boolean) => {
    while (!condition()) await tick();
  };
  const button = (label: string) =>
    Array.from(dom.document.querySelectorAll<HTMLButtonElement>("button")).find((element) => element.textContent?.trim() === label);
  const accessPanel = () => dialogs.find((opened) => opened.open);
  try {
    const dialog = openAssistantProjectSettingsDialog(project, createAssistantLiveHub());
    await until(() => !!Array.from(dom.document.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent?.trim() === "Access"));
    Array.from(dom.document.querySelectorAll<HTMLElement>('[role="tab"]'))
      .find((tab) => tab.textContent?.trim() === "Access")!
      .click();
    await until(() => button("Edit access")?.disabled === false);
    expect(button("Remove Lea Schmitt")).toBeUndefined();
    button("Edit access")!.click();
    await until(() => accessPanel() !== undefined);
    expect(writes).toEqual([]);
    const readsBefore = reads;
    // The read after saving fails, so the list still shows View and offers Retry.
    failNextRead = true;
    await accessPanel()!.props.updateAccess("lea", "write");
    accessPanel()!.close(true);
    await until(() => !accessPanel() && reads === readsBefore + 1);
    expect(writes).toEqual(["PATCH lea"]);
    await until(() => dom.document.body.textContent?.includes("Access could not be reloaded.") === true);
    // Retry is still running when the person opens the dialog again: it waits instead of opening the old list.
    const held = Promise.withResolvers<void>();
    hold = held;
    Array.from(dom.document.querySelectorAll<HTMLElement>(".k2b-notice-card, [class*='notice']"))
      .flatMap((card) => Array.from(card.querySelectorAll<HTMLButtonElement>("button")))
      .find((element) => element.textContent?.trim() === "Retry")!
      .click();
    await tick();
    Array.from(dom.document.querySelectorAll<HTMLButtonElement>("button"))
      .find((element) => element.textContent?.trim() === "Edit access")!
      .click();
    await tick();
    expect(accessPanel()).toBeUndefined();
    hold = null;
    held.resolve();
    await until(() => accessPanel() !== undefined);
    // it opens on the list read after the save
    expect(accessPanel()!.props.initialEntries?.find((item) => item.id === "lea")?.permission).toBe("write");
    accessPanel()!.close(false);
    await until(() => !accessPanel());
    dialogCore.close();
    await dialog;
  } finally {
    while (dialogCore.isOpen()) dialogCore.close();
    dialogs.length = 0;
    globalThis.fetch = originalFetch;
    dom.cleanup();
  }
});
