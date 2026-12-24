import { expect, mock, test } from "bun:test";
import type { AiProject } from "@k2b/cloud/ai";
import type { AccessEntry } from "@k2b/cloud/contracts";
import { createDomTestHarness } from "../../../../../../packages/ui/test/dom";

type DialogProps = {
  initialEntries?: AccessEntry[];
  updateAccess: (accessId: string, permission: AccessEntry["permission"]) => Promise<void>;
};
let editor: DialogProps | undefined;
mock.module("@k2b/cloud/access/v2", () => ({
  AccessEditor: (props: DialogProps) => {
    editor = props;
    return null;
  },
}));
const tick = () => new Promise((resolve) => setTimeout(resolve, 25));

test("Project settings count unsaved changes in the page's language and discard them in place", async () => {
  const dom = createDomTestHarness();
  dom.document.documentElement.lang = "de";
  dom.root.className = "k2b-ui";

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
  const status = () => dom.document.querySelector(".k2-settings-actions")?.textContent;
  const button = (label: string) =>
    Array.from(dom.document.querySelectorAll("button")).find((element) => element.textContent?.trim() === label)!;
  try {
    const dialog = openAssistantProjectSettingsDialog(project, createAssistantLiveHub());
    await tick();
    expect(status()).toBe("");
    expect(button("Schließen")).toBeDefined();

    const name = dom.document.querySelector<HTMLInputElement>('input[maxlength="120"]')!;
    name.value = "Vertrieb Nord";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    expect(status()).toContain("1 Änderung");

    button("Verwerfen").click();
    await tick();
    expect(name.value).toBe("Vertrieb");
    expect(status()).toBe("");
    expect(button("Schließen")).toBeDefined();

    button("Schließen").click();
    await dialog;
  } finally {
    dom.cleanup();
  }
});

test("the project settings embed access and forward a role change for the same project", async () => {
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

  const originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      const method = init?.method ?? "GET";
      if (!url.includes("/access")) return Response.json({ message: "not part of this test" }, { status: 503 });
      if (method === "GET") {
        reads += 1;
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

  try {
    const dialog = openAssistantProjectSettingsDialog(project, createAssistantLiveHub());
    await until(() => !!Array.from(dom.document.querySelectorAll('[role="tab"]')).find((tab) => tab.textContent?.trim() === "Access"));
    Array.from(dom.document.querySelectorAll<HTMLElement>('[role="tab"]'))
      .find((tab) => tab.textContent?.trim() === "Access")!
      .click();
    await tick();
    expect(button("Edit access")).toBeUndefined();
    expect(editor?.initialEntries?.map((item) => item.id)).toEqual(["mia", "lea"]);
    await editor!.updateAccess("lea", "write");
    expect(writes).toEqual(["PATCH lea"]);
    expect(stored[1]?.permission).toBe("write");
    expect(reads).toBe(1);
    button("Close")!.click();
    await dialog;
  } finally {
    editor = undefined;
    globalThis.fetch = originalFetch;
    dom.cleanup();
  }
});
