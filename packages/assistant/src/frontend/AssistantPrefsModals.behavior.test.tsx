import { expect, spyOn, test } from "bun:test";
import type { AiMemory, AiSkill, AiUserPrefs } from "@k2b/cloud/ai";
import { createDomTestHarness } from "../../../ui/test/dom";
import { assistantApi } from "../api/client";

const tick = () => new Promise((resolve) => setTimeout(resolve, 25));
const saveButton = () => Array.from(document.querySelectorAll("button")).find((button) => button.textContent?.trim() === "Save changes")!;

test("saving one personalization switch does not record a choice for learning", async () => {
  const dom = createDomTestHarness();
  dom.root.className = "k2b-ui";
  const { dialogCore, toast } = await import("@k2b/ui");
  const { openAssistantPrefsModal } = await import("./AssistantPrefsModals");
  const prefs: AiUserPrefs = {
    userId: "user",
    memoryEnabled: true,
    memoryLearningEnabled: true,
    suggestNextMessage: true,
    selection: null,
    about: { name: "", role: "", answerStyle: null },
    updatedAt: new Date(0).toISOString(),
  };
  const getPrefs = spyOn(assistantApi, "getPrefs").mockResolvedValue(prefs);
  const listMemories = spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  const updatePrefs = spyOn(assistantApi, "updatePrefs").mockImplementation(async ({ about, ...input }) => ({
    ...prefs,
    ...input,
    about: { ...prefs.about, ...about },
  }));
  const saved = spyOn(toast, "success").mockReturnValue({ dismiss() {}, update() {} });
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => Response.json([]), { preconnect: globalThis.fetch.preconnect }),
  );
  try {
    const dialog = openAssistantPrefsModal();
    await tick();
    const switches = Array.from(dom.document.querySelectorAll<HTMLInputElement>('input[role="switch"]'));
    expect(switches.map((input) => input.checked)).toEqual([true, true]);

    switches[0]!.click();
    await tick();
    saveButton().click();
    await tick();
    expect(updatePrefs.mock.calls).toEqual([[{ memoryEnabled: false }]]);

    switches[1]!.click();
    await tick();
    saveButton().click();
    await tick();
    expect(updatePrefs.mock.calls[1]).toEqual([{ memoryLearningEnabled: false }]);

    dialogCore.close();
    await dialog;
  } finally {
    while (dialogCore.isOpen()) dialogCore.close();
    getPrefs.mockRestore();
    listMemories.mockRestore();
    updatePrefs.mockRestore();
    saved.mockRestore();
    fetchMock.mockRestore();
    dom.cleanup();
  }
});

test("searching personalization keeps the field, its focus and the previous results while the next results load", async () => {
  const dom = createDomTestHarness();
  dom.root.className = "k2b-ui";
  const { dialogCore } = await import("@k2b/ui");
  const { openAssistantPrefsModal } = await import("./AssistantPrefsModals");
  const prefs: AiUserPrefs = {
    userId: "user",
    memoryEnabled: true,
    memoryLearningEnabled: true,
    suggestNextMessage: true,
    selection: null,
    about: { name: "", role: "", answerStyle: null },
    updatedAt: new Date(0).toISOString(),
  };
  const memory = (id: string, content: string): AiMemory => ({
    id,
    shortId: id,
    userId: "user",
    kind: "preference",
    content,
    priority: "normal",
    source: "user",
    sourceConversationId: null,
    sourceMessageId: null,
    resourceRef: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
  });
  const pending = new Map<string, (items: AiMemory[]) => void>();
  const getPrefs = spyOn(assistantApi, "getPrefs").mockResolvedValue(prefs);
  const listMemories = spyOn(assistantApi, "listMemories").mockImplementation(
    (input = {}) => new Promise<AiMemory[]>((resolve) => pending.set(input.q ?? "", resolve)),
  );
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => Response.json([]), { preconnect: globalThis.fetch.preconnect }),
  );
  const entries = () => Array.from(dom.document.querySelectorAll(".k2b-settings-collection__item"), (item) => item.textContent ?? "");
  try {
    const dialog = openAssistantPrefsModal();
    await tick();
    expect(dom.document.body.textContent).toContain("Loading personalization");
    pending.get("")!([memory("one", "Answer in German"), memory("two", "Prefer short answers")]);
    await tick();

    const search = dom.document.querySelector<HTMLInputElement>('input[aria-label="Search personalization"]')!;
    search.focus();
    search.value = "short";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    await tick();
    // The next results are still loading: same field, still focused, and the list keeps its rows.
    expect(listMemories.mock.calls.at(-1)?.[0]).toMatchObject({ q: "short" });
    expect(dom.document.querySelector('input[aria-label="Search personalization"]')).toBe(search);
    expect(dom.document.activeElement).toBe(search);
    expect(dom.document.body.textContent).not.toContain("Loading personalization");
    expect(entries()).toHaveLength(2);

    pending.get("short")!([memory("two", "Prefer short answers")]);
    await tick();
    expect(entries()).toHaveLength(1);
    expect(entries()[0]).toContain("Prefer short answers");
    expect(dom.document.activeElement).toBe(search);

    dialogCore.close();
    await dialog;
  } finally {
    while (dialogCore.isOpen()) dialogCore.close();
    getPrefs.mockRestore();
    listMemories.mockRestore();
    fetchMock.mockRestore();
    dom.cleanup();
  }
});

test("API access appears only while the operator offers the OpenAI-compatible API", async () => {
  const dom = createDomTestHarness();
  dom.root.className = "k2b-ui";
  const { dialogCore } = await import("@k2b/ui");
  const { openAssistantPrefsModal } = await import("./AssistantPrefsModals");
  const prefs: AiUserPrefs = {
    userId: "user",
    memoryEnabled: true,
    memoryLearningEnabled: true,
    suggestNextMessage: true,
    selection: null,
    about: { name: "", role: "", answerStyle: null },
    updatedAt: new Date(0).toISOString(),
  };
  let enabled = true;
  const getPrefs = spyOn(assistantApi, "getPrefs").mockResolvedValue(prefs);
  const listMemories = spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: string | URL | Request) =>
        String(input instanceof Request ? input.url : input).includes("/ai/status")
          ? Response.json({
              openaiApi: { enabled },
              status: "ok",
              selection: null,
              effectiveDefault: { class: "balanced" },
              classes: [{ class: "balanced", variantId: "flash" }],
              options: [
                {
                  id: "flash",
                  label: "Flash",
                  description: "Everyday work",
                  icon: { kind: "mark", text: "AI", color: "0" },
                  classes: ["balanced"],
                },
              ],
            })
          : Response.json([]),
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  const tabLabels = () => Array.from(dom.document.querySelectorAll('[role="tab"]'), (tab) => tab.textContent?.trim());
  try {
    const dialog = openAssistantPrefsModal("api-access");
    await tick();
    expect(tabLabels()).toContain("API access");
    const text = dom.document.body.textContent ?? "";
    expect(text).toContain(`${globalThis.location.origin}/api/ai/openai/v1`);
    expect(text).toContain("flash");
    expect(text).not.toContain("whisper");
    expect(dom.document.querySelector('a[href="/me/security"]')).not.toBeNull();
    dialogCore.close();
    await dialog;

    enabled = false;
    const hidden = openAssistantPrefsModal();
    await tick();
    expect(tabLabels()).not.toContain("API access");
    dialogCore.close();
    await hidden;
  } finally {
    while (dialogCore.isOpen()) dialogCore.close();
    getPrefs.mockRestore();
    listMemories.mockRestore();
    fetchMock.mockRestore();
    dom.cleanup();
  }
});

test("a Skill link opens that Skill's editor directly", async () => {
  const dom = createDomTestHarness();
  dom.root.className = "k2b-ui";
  const { dialogCore } = await import("@k2b/ui");
  const { openAssistantPrefsModal } = await import("./AssistantPrefsModals");
  const prefs: AiUserPrefs = {
    userId: "user",
    memoryEnabled: true,
    memoryLearningEnabled: true,
    suggestNextMessage: true,
    selection: null,
    about: { name: "", role: "", answerStyle: null },
    updatedAt: new Date(0).toISOString(),
  };
  const skill: AiSkill = {
    source: null,
    id: "SkL123",
    shortId: "SkL123",
    name: "release-notes",
    description: "Write release notes.",
    permission: "read",
    enabled: true,
    manualOnly: false,
    revision: 1,
    referenceCount: 0,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    instructions: "Summarize the changes.",
    extraFrontmatter: {},
    references: [],
  };
  const getPrefs = spyOn(assistantApi, "getPrefs").mockResolvedValue(prefs);
  const getSkill = spyOn(assistantApi, "getSkill").mockResolvedValue(skill);
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => Response.json([]), { preconnect: globalThis.fetch.preconnect }),
  );
  try {
    const dialog = openAssistantPrefsModal("skills", { skillId: "SkL123" });
    await tick();
    expect(getSkill.mock.calls).toEqual([["SkL123"]]);
    const values = Array.from(dom.document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")).map(
      (field) => field.value,
    );
    expect(values).toContain("release-notes");

    dialogCore.close();
    await dialog;
  } finally {
    while (dialogCore.isOpen()) dialogCore.close();
    getPrefs.mockRestore();
    getSkill.mockRestore();
    fetchMock.mockRestore();
    dom.cleanup();
  }
});

test("the Chat tab turns the suggested next message off at once and turns it back when saving fails", async () => {
  const dom = createDomTestHarness();
  dom.root.className = "k2b-ui";
  const { dialogCore, toast } = await import("@k2b/ui");
  const { openAssistantPrefsModal } = await import("./AssistantPrefsModals");
  const prefs: AiUserPrefs = {
    userId: "user",
    memoryEnabled: true,
    memoryLearningEnabled: true,
    suggestNextMessage: true,
    selection: null,
    about: { name: "", role: "", answerStyle: null },
    updatedAt: new Date(0).toISOString(),
  };
  const getPrefs = spyOn(assistantApi, "getPrefs").mockResolvedValue(prefs);
  const listMemories = spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  let fail = false;
  const updatePrefs = spyOn(assistantApi, "updatePrefs").mockImplementation(async ({ about, ...input }) => {
    if (fail) throw new Error("Failed to save AI preferences");
    return { ...prefs, ...input, about: { ...prefs.about, ...about } };
  });
  const failed = spyOn(toast, "error").mockReturnValue({ dismiss() {}, update() {} });
  const fetchMock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(async () => Response.json([]), { preconnect: globalThis.fetch.preconnect }),
  );
  const toggle = () => {
    const switches = Array.from(dom.document.querySelectorAll<HTMLInputElement>('input[role="switch"]'));
    expect(switches).toHaveLength(1);
    expect(switches[0]!.closest("label, .k2b-switch, div")?.textContent).toContain("Suggest next message");
    return switches[0]!;
  };
  try {
    const dialog = openAssistantPrefsModal("chat");
    await tick();
    expect(toggle().checked).toBe(true);

    // No Save button: the switch applies at once.
    toggle().click();
    await tick();
    expect(updatePrefs.mock.calls).toEqual([[{ suggestNextMessage: false }]]);
    expect(toggle().checked).toBe(false);

    // Leaving the tab and coming back shows the saved choice, not the one the dialog opened with.
    const tab = (name: string) =>
      Array.from(dom.document.querySelectorAll<HTMLElement>('[role="tab"]')).find((item) => item.textContent?.trim() === name)!;
    tab("Personalization").click();
    await tick();
    tab("Chat").click();
    await tick();
    expect(toggle().checked).toBe(false);

    fail = true;
    toggle().click();
    await tick();
    expect(updatePrefs.mock.calls[1]).toEqual([{ suggestNextMessage: true }]);
    expect(toggle().checked).toBe(false);
    expect(failed).toHaveBeenCalledTimes(1);

    dialogCore.close();
    await dialog;
  } finally {
    while (dialogCore.isOpen()) dialogCore.close();
    getPrefs.mockRestore();
    listMemories.mockRestore();
    updatePrefs.mockRestore();
    failed.mockRestore();
    fetchMock.mockRestore();
    dom.cleanup();
  }
});
