import { afterEach, expect, spyOn, test } from "bun:test";
import type { AiApprovalPreferenceView, AiMemoryView, AiSkill, AiSkillSummary, AiUserPrefsView } from "@k2b/cloud/ai";
import { createSignal } from "solid-js";
import { delegateEvents, render } from "solid-js/web";
import { createDomTestHarness } from "../../../../../../../packages/ui/test/dom";
import type { AssistantPrefsTab } from "../assistant-navigation";
import type { AiGatewayAccount, AiGatewayAddress } from "./assistant-ai-gateway.port";

// Gustav's settings page on v2: Personalization saves only what changed, its search keeps the field and the rows while
// it reads, Chat's switch applies at once and turns back on a failure, Approvals revoke in place, the AI gateway shows
// only while the operator offers it.
const bootstrap = createDomTestHarness();
const { default: AssistantPrefsV2 } = await import("./AssistantPrefsV2.port");
const { LocaleProvider, toast } = await import("@k2b/ui");
const { assistantApi } = await import("../../api/client");
bootstrap.cleanup();

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const waitFor = async (condition: () => boolean) => {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Condition did not settle: ${condition}`);
};

const prefs: AiUserPrefsView = {
  agent: { id: "aGent1", name: "Merle" },
  userId: "user",
  memoryEnabled: true,
  memoryLearningEnabled: true,
  suggestNextMessage: true,
  selection: null,
  about: { name: "", role: "", answerStyle: null },
  updatedAt: new Date(0).toISOString(),
};
const memory = (id: string, content: string): AiMemoryView => ({
  id,
  shortId: id,
  agent: { id: "aGent1", name: "Merle" },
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
const approval: AiApprovalPreferenceView = {
  id: "ap1",
  toolName: "mail.send",
  approvalScope: "tool",
  conversationId: null,
  createdAt: new Date(0).toISOString(),
  lastUsedAt: null,
  expiresAt: null,
  title: "Mail senden",
  app: { id: "mail", name: "Mail", icon: "ti ti-mail" },
  website: null,
};
const access: AiGatewayAddress = {
  baseUrl: "https://cloud.example/api/ai/openai/v1",
  classes: [
    { class: "balanced", variantId: "flash" },
    { class: "fast", variantId: "small", unavailable: { code: "access_revoked" } },
  ],
  options: [
    { id: "flash", label: "Flash", description: "Everyday work", icon: { kind: "mark", text: "AI", color: "0" }, classes: ["balanced"] },
  ],
};

/** The page on `tab`, with the server's settings; every read the page makes answers from `answer`. */
const mount = (start: {
  tab: AssistantPrefsTab;
  /** The Skill the address names (`?skill=`), changed by the page as an address would be. */
  skill?: string;
  /** `unknown`: the server could not read whether the operator offers it. */
  access?: AiGatewayAddress | null | "unknown";
  /** The service accounts in the AI gateway, as the server read them for this page. */
  gatewayAccounts?: AiGatewayAccount[];
  skills?: AiSkillSummary[];
  answer?: (url: URL, init?: RequestInit) => Response | Promise<Response>;
}) => {
  const dom = createDomTestHarness();
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
      requests.push(`${init?.method ?? (input instanceof Request ? input.method : "GET")} ${url.pathname}`);
      return (await start.answer?.(url, init)) ?? Response.json([]);
    },
    { preconnect: originalFetch.preconnect },
  );
  const [tab, setTab] = createSignal<AssistantPrefsTab>(start.tab);
  const [skillId, setSkillId] = createSignal<string | null>(start.skill ?? null);
  const dispose = render(
    () => (
      <LocaleProvider locale="en">
        <AssistantPrefsV2
          basePath="/app/assistant"
          tab={tab()}
          onTab={setTab}
          skill={skillId()}
          onSkill={(id) => setSkillId(id)}
          initial={{
            prefs,
            access: start.access === "unknown" ? undefined : (start.access ?? null),
            ...(start.skills ? { skills: start.skills } : {}),
            ...(start.gatewayAccounts ? { gatewayAccounts: start.gatewayAccounts } : {}),
          }}
          timeZone="Europe/Berlin"
          renderedAt={new Date(0).toISOString()}
        />
      </LocaleProvider>
    ),
    dom.root,
  );
  delegateEvents(["click", "input", "change"]);
  cleanups.push(async () => {
    dispose();
    globalThis.fetch = originalFetch;
    await dom.settlePopupTimers();
    dom.cleanup();
  });
  return { ...dom, requests, tab, setTab, skillId, text: () => dom.document.body.textContent ?? "" };
};

test("a concurrent personalization edit stops the save before any write", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  const read = spyOn(assistantApi, "getPrefs").mockResolvedValue({ ...prefs, memoryEnabled: false });
  const update = spyOn(assistantApi, "updatePrefs").mockResolvedValue(prefs);
  cleanups.push(() => {
    read.mockRestore();
    update.mockRestore();
  });
  const h = mount({ tab: "personalization" });
  const toggle = () => h.root.querySelector<HTMLInputElement>('input[role="switch"]');
  await waitFor(() => !!toggle());
  toggle()!.click();
  const save = () =>
    [...h.root.querySelectorAll<HTMLButtonElement>('[data-k2-part="UnsavedBar"] button')].find(
      (button) => button.textContent?.trim() === "Save",
    );
  await waitFor(() => !!save());
  save()!.click();
  await waitFor(() => h.text().includes("Changed elsewhere"));
  expect(update).not.toHaveBeenCalled();
  expect(h.root.querySelector('[data-k2-part="UnsavedBar"][data-failed]')).not.toBeNull();
});

test("saving one personalization switch does not record a choice for learning", async () => {
  const read = spyOn(assistantApi, "getPrefs").mockResolvedValue(prefs);
  const listMemories = spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  cleanups.push(() => {
    read.mockRestore();
    listMemories.mockRestore();
  });
  const updatePrefs = spyOn(assistantApi, "updatePrefs").mockImplementation(async ({ about, ...input }) => ({
    ...prefs,
    ...input,
    about: { ...prefs.about, ...about },
  }));
  const saved = spyOn(toast, "success").mockReturnValue({ dismiss() {}, update() {} });
  cleanups.push(() => {
    updatePrefs.mockRestore();
    saved.mockRestore();
  });
  const h = mount({ tab: "personalization" });
  const switches = () => [...h.root.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
  await waitFor(() => switches().length === 2);
  expect(switches().map((element) => element.checked)).toEqual([true, true]);
  const save = () =>
    [...h.root.querySelectorAll<HTMLButtonElement>('[data-k2-part="UnsavedBar"] button')].find(
      (button) => button.textContent?.trim() === "Save",
    );

  switches()[0]!.click();
  await waitFor(() => save() !== undefined);
  save()!.click();
  await waitFor(() => updatePrefs.mock.calls.length === 1);
  expect(updatePrefs.mock.calls[0]).toEqual([{ memoryEnabled: false }]);

  await waitFor(() => save() === undefined);
  switches()[1]!.click();
  await waitFor(() => save() !== undefined);
  save()!.click();
  await waitFor(() => updatePrefs.mock.calls.length === 2);
  expect(updatePrefs.mock.calls[1]).toEqual([{ memoryLearningEnabled: false }]);
});

test("a full memory page is not shown as a total", async () => {
  const list = spyOn(assistantApi, "listMemories").mockImplementation(async (input) =>
    input?.offset ? [memory("last", "Last memory")] : Array.from({ length: 50 }, (_, i) => memory(String(i), "Fact " + i)),
  );
  cleanups.push(() => list.mockRestore());
  const h = mount({ tab: "personalization" });
  await waitFor(() => h.text().includes("Fact 0"));
  expect(h.root.querySelector(".gp-facts")?.textContent).not.toContain("50");
  expect(h.root.querySelector(".gp-tabs em")).toBeNull();
});

test("the memories belong to the default agent, so the page says its name", async () => {
  const listMemories = spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  cleanups.push(() => listMemories.mockRestore());
  const h = mount({ tab: "personalization" });
  await waitFor(() => h.text().includes("let Merle learn from chats"));
  expect(h.text()).toContain("What Merle remembers from chats.");
  expect(h.text()).not.toContain("What Gustav remembers");
});

test("searching personalization keeps the field, its focus and the previous results while the next results load", async () => {
  const pending = new Map<string, (items: AiMemoryView[]) => void>();
  const listMemories = spyOn(assistantApi, "listMemories").mockImplementation(
    (input = {}) => new Promise<AiMemoryView[]>((resolve) => pending.set(input.q ?? "", resolve)),
  );
  cleanups.push(() => listMemories.mockRestore());
  const h = mount({ tab: "personalization" });
  const rows = () => [...h.root.querySelectorAll(".gs-memories .gs-r")].map((row) => row.textContent ?? "");
  // The list draws only the rows in view and says its size to assistive technology.
  const size = () => h.root.querySelector(".gs-memories [aria-setsize]")?.getAttribute("aria-setsize");
  await waitFor(() => pending.has(""));
  expect(h.root.querySelector('[data-k2-part="Loading"]')).not.toBeNull();
  // More than ten memories give the list its search.
  pending.get("")!(Array.from({ length: 11 }, (_, index) => memory(`m${index}`, index === 3 ? "Prefer short answers" : `Answer ${index}`)));
  await waitFor(() => size() === "11");

  const search = h.root.querySelector<HTMLInputElement>('input[type="search"]')!;
  search.focus();
  search.value = "short";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await waitFor(() => pending.has("short"));
  // The next results are still loading: same field, still focused, and the list keeps its rows.
  expect(listMemories.mock.calls.at(-1)?.[0]).toMatchObject({ q: "short" });
  expect(h.root.querySelector('input[type="search"]')).toBe(search);
  expect(h.document.activeElement).toBe(search);
  expect(h.root.querySelector('[data-k2-part="Loading"]')).toBeNull();
  expect(size()).toBe("11");

  pending.get("short")!([memory("m3", "Prefer short answers")]);
  await waitFor(() => rows().length === 1);
  expect(rows()[0]).toContain("Prefer short answers");
  expect(h.document.activeElement).toBe(search);
});

test("a failed personalization search takes the rows' place, and its field stays while the whole list comes back", async () => {
  const back = Promise.withResolvers<void>();
  const listMemories = spyOn(assistantApi, "listMemories").mockImplementation(async (input) => {
    if (input?.q) throw new Error("offline");
    if (listMemories.mock.calls.length > 1) await back.promise;
    return Array.from({ length: 11 }, (_, index) => memory(`m${index}`, `Answer ${index}`));
  });
  cleanups.push(() => listMemories.mockRestore());
  const h = mount({ tab: "personalization" });
  const field = () => h.root.querySelector<HTMLInputElement>('input[type="search"]');
  await waitFor(() => field() !== null);
  const search = field()!;
  search.focus();
  search.value = "granite";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  // Rows of the whole list would look like hits of this search.
  await waitFor(() => h.root.querySelector('.gs [data-k2-part="Failed"]') !== null);
  expect(h.root.querySelector(".gs-memories")).toBeNull();
  search.value = "";
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await waitFor(() => listMemories.mock.calls.length === 3);
  expect(field()).toBe(search);
  expect(h.document.activeElement).toBe(search);
  back.resolve();
  await waitFor(() => h.root.querySelector(".gs-memories") !== null);
  expect(field()).toBe(search);
});

test("an AI gateway that could not be read keeps its tab and is read again when it opens", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  const readPrefs = spyOn(assistantApi, "getPrefs").mockResolvedValue(prefs);
  const status = spyOn(assistantApi, "getAiStatus").mockResolvedValue({ openaiApi: { enabled: true }, classes: [], options: [] } as never);
  cleanups.push(
    () => readPrefs.mockRestore(),
    () => status.mockRestore(),
  );
  const h = mount({ tab: "personalization", access: "unknown" });
  await waitFor(() => h.text().includes("AI gateway"));
  expect(status).not.toHaveBeenCalled();
  h.setTab("api-access");
  await waitFor(() => h.text().includes("/api/ai/openai/v1"));
  expect(h.tab()).toBe("api-access");
  expect(status).toHaveBeenCalled();
});

test("adding a personalization asks in a v2 dialog and saves it pinned", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  const createMemory = spyOn(assistantApi, "createMemory").mockImplementation(async (input) => ({
    ...memory("new", input.content),
    ...input,
  }));
  cleanups.push(() => createMemory.mockRestore());
  const h = mount({ tab: "personalization" });
  const add = () => [...h.root.querySelectorAll<HTMLButtonElement>("button.gs-btn")].find((button) => button.textContent?.includes("Add"));
  await waitFor(() => add() !== undefined);
  add()!.click();
  const dialog = () => h.document.querySelector<HTMLElement>('[data-k2-part="Dialog"]');
  await waitFor(() => dialog() !== null);
  const field = dialog()!.querySelector<HTMLTextAreaElement>("textarea")!;
  field.value = "Answer in German";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const confirm = () =>
    [...dialog()!.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Add personalization");
  await waitFor(() => confirm()?.disabled === false);
  confirm()!.click();
  await waitFor(() => createMemory.mock.calls.length === 1);
  expect(createMemory.mock.calls[0]).toEqual([{ kind: "fact", content: "Answer in German", priority: "pinned" }]);
  await waitFor(() => dialog() === null);
});

test("the Chat tab turns the suggested next message off at once and turns it back when saving fails", async () => {
  let fail = false;
  const updatePrefs = spyOn(assistantApi, "updatePrefs").mockImplementation(async ({ about, ...input }) => {
    if (fail) throw new Error("Failed to save AI preferences");
    return { ...prefs, ...input, about: { ...prefs.about, ...about } };
  });
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  cleanups.push(() => updatePrefs.mockRestore());
  const h = mount({ tab: "chat" });
  const toggle = () => h.root.querySelector<HTMLInputElement>('section[aria-labelledby="gs-composer"] input[role="switch"]')!;
  await waitFor(() => h.root.querySelector('input[role="switch"]') !== null);
  expect(h.root.querySelectorAll('input[role="switch"]')).toHaveLength(1);
  expect(toggle().checked).toBe(true);

  // No Save button: the switch applies at once.
  toggle().click();
  await waitFor(() => updatePrefs.mock.calls.length === 1);
  expect(updatePrefs.mock.calls[0]).toEqual([{ suggestNextMessage: false }]);
  await waitFor(() => !toggle().disabled);
  expect(toggle().checked).toBe(false);

  // Leaving the tab and coming back shows the saved choice, not the one the page opened with.
  h.setTab("personalization");
  await waitFor(() => h.root.querySelector('section[aria-labelledby="gs-composer"] input[role="switch"]') === null);
  h.setTab("chat");
  await waitFor(() => h.root.querySelector('section[aria-labelledby="gs-composer"] input[role="switch"]') !== null);
  expect(toggle().checked).toBe(false);

  fail = true;
  toggle().click();
  await waitFor(() => updatePrefs.mock.calls.length === 2);
  expect(updatePrefs.mock.calls[1]).toEqual([{ suggestNextMessage: true }]);
  await waitFor(() => !toggle().disabled);
  expect(toggle().checked).toBe(false);
  await waitFor(() => h.text().includes("Failed to save AI preferences"));
});

test("a remembered approval is revoked in its row and the list reads again", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  let revoked = false;
  const h = mount({
    tab: "approvals",
    answer: (url, init) => {
      if (url.pathname === "/api/ai/approval-preferences") return Response.json({ approvals: revoked ? [] : [approval] });
      if (url.pathname === "/api/ai/approval-preferences/ap1" && init?.method === "DELETE") {
        revoked = true;
        return Response.json({ ok: true });
      }
      return Response.json([]);
    },
  });
  await waitFor(() => h.text().includes("Mail senden"));
  const button = [...h.root.querySelectorAll<HTMLButtonElement>(".gs-r button")].find((element) =>
    (element.getAttribute("aria-label") ?? "").includes("Mail senden"),
  );
  expect(button).toBeDefined();
  button!.click();
  await waitFor(() => h.requests.includes("DELETE /api/ai/approval-preferences/ap1"));
  await waitFor(() => h.text().includes("If you allow an action for good, you can take it back here."));
  await waitFor(() => h.text().includes("Mail senden will ask for approval again"));
});

test("the AI gateway shows only while the operator offers it, with every model ID that its address takes", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  const shown = mount({ tab: "api-access", access, gatewayAccounts: [], skills: [] });
  const tabs = () => [...shown.root.querySelectorAll(".gp-tabs a")].map((link) => link.textContent?.trim());
  await waitFor(() => shown.text().includes("https://cloud.example/api/ai/openai/v1"));
  expect(tabs()).toContain("AI gateway");
  const connection = shown.root.querySelector('section[aria-labelledby="gs-connection"]')!;
  expect([...connection.querySelectorAll("dd")].map((value) => value.textContent)).toEqual([access.baseUrl, "cloud/balanced", "flash"]);
  // the server read the accounts for the first picture, so the page asks for nothing
  await waitFor(() => shown.text().includes("No service account yet."));
  expect(shown.requests).toEqual([]);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();

  const without = mount({ tab: "api-access", access: { ...access, classes: [], options: [] }, gatewayAccounts: [] });
  await waitFor(() => without.text().includes("An administrator has to give you access to an AI model first."));
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();

  const hidden = mount({ tab: "api-access", access: null });
  await waitFor(() => hidden.tab() === "personalization");
  expect(hidden.root.querySelector("#gs-about")).not.toBeNull();
  await waitFor(() => hidden.root.querySelector(".gp-tabs a") !== null);
  expect([...hidden.root.querySelectorAll(".gp-tabs a")].map((link) => link.textContent?.trim())).not.toContain("AI gateway");
});

test("the server's settings stand on the first render: no read of them and no loader", async () => {
  const getPrefs = spyOn(assistantApi, "getPrefs").mockResolvedValue(prefs);
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  cleanups.push(() => getPrefs.mockRestore());
  const h = mount({ tab: "chat" });
  // Right after the first render and a while later: the page and its tab, never the loader in their place.
  expect(h.root.querySelector("h1")).not.toBeNull();
  expect(h.root.querySelector('[data-k2-part="Loading"]')).toBeNull();
  expect(h.root.querySelector('section[aria-labelledby="gs-composer"] input[role="switch"]')).not.toBeNull();
  await Bun.sleep(50);
  expect(h.root.querySelector('[data-k2-part="Loading"]')).toBeNull();
  expect(getPrefs).not.toHaveBeenCalled();
});

test("a system prompt that could not be read says so, and Retry reads it", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  let fail = true;
  const preview = spyOn(assistantApi, "getSystemPromptPreview").mockImplementation(async () => {
    if (fail) throw new Error("offline");
    return { prompt: "Du bist Gustav.", renderedAt: new Date(0).toISOString() };
  });
  cleanups.push(() => preview.mockRestore());
  const h = mount({ tab: "system-prompt" });
  const alert = () => h.root.querySelector<HTMLElement>('[role="alert"]');
  await waitFor(() => alert()?.textContent?.includes("Could not load the system prompt.") === true);
  fail = false;
  alert()!.querySelector("button")!.click();
  await waitFor(() => h.root.querySelector("pre")?.textContent === "Du bist Gustav.");
  expect(alert()).toBeNull();
  expect(preview).toHaveBeenCalledTimes(2);
});

test("a revoke that is done is never offered again: a failed read after it says so in place and only reads again", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  let reads = 0;
  const h = mount({
    tab: "approvals",
    answer: (url, init) => {
      if (url.pathname === "/api/ai/approval-preferences") {
        reads++;
        // The read after the revoke fails once; the one after it answers.
        if (reads === 2) return Response.json({ message: "unavailable" }, { status: 503 });
        return Response.json({ approvals: reads === 1 ? [approval] : [] });
      }
      if (url.pathname === "/api/ai/approval-preferences/ap1" && init?.method === "DELETE") return Response.json({ ok: true });
      return Response.json([]);
    },
  });
  await waitFor(() => h.text().includes("Mail senden"));
  [...h.root.querySelectorAll<HTMLButtonElement>(".gs-r button")]
    .find((element) => (element.getAttribute("aria-label") ?? "").includes("Mail senden"))!
    .click();
  const alert = () => h.root.querySelector<HTMLElement>('[role="alert"]');
  await waitFor(() => alert()?.textContent?.includes("Could not load remembered approvals.") === true);
  await waitFor(() => h.text().includes("Mail senden will ask for approval again"));
  expect(h.text()).not.toContain("Failed to revoke approval");
  alert()!.querySelector("button")!.click();
  await waitFor(() => h.text().includes("If you allow an action for good, you can take it back here."));
  expect(h.requests.filter((request) => request === "DELETE /api/ai/approval-preferences/ap1")).toHaveLength(1);
  expect(reads).toBe(3);
});

test("an entry that is added is never added again: a failed read after it says so in place and only reads again", async () => {
  let reads = 0;
  const listMemories = spyOn(assistantApi, "listMemories").mockImplementation(async () => {
    reads++;
    if (reads === 2) throw new Error("offline");
    return reads === 1 ? [] : [memory("new", "Answer in German")];
  });
  const createMemory = spyOn(assistantApi, "createMemory").mockImplementation(async (input) => ({
    ...memory("new", input.content),
    ...input,
  }));
  cleanups.push(() => {
    listMemories.mockRestore();
    createMemory.mockRestore();
  });
  const h = mount({ tab: "personalization" });
  const add = () => [...h.root.querySelectorAll<HTMLButtonElement>("button.gs-btn")].find((button) => button.textContent?.includes("Add"));
  await waitFor(() => add() !== undefined && reads === 1);
  add()!.click();
  const dialog = () => h.document.querySelector<HTMLElement>('[data-k2-part="Dialog"]');
  await waitFor(() => dialog() !== null);
  const field = dialog()!.querySelector<HTMLTextAreaElement>("textarea")!;
  field.value = "Answer in German";
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const confirm = () =>
    [...dialog()!.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Add personalization");
  await waitFor(() => confirm()?.disabled === false);
  confirm()!.click();
  const alert = () => h.root.querySelector<HTMLElement>('[role="alert"]');
  await waitFor(() => alert()?.textContent?.includes("Could not load the memories.") === true);
  expect(h.text()).not.toContain("Failed to add personalization");
  alert()!.querySelector("button")!.click();
  await waitFor(() => [...h.root.querySelectorAll(".gs-memories .gs-r")].some((row) => row.textContent?.includes("Answer in German")));
  expect(createMemory).toHaveBeenCalledTimes(1);
  expect(reads).toBe(3);
});

const skill = (id: string, name: string, extra: Partial<AiSkillSummary> = {}): AiSkillSummary => ({
  source: null,
  id,
  shortId: id,
  name,
  description: `${name} in short`,
  permission: "admin",
  enabled: true,
  manualOnly: false,
  revision: 1,
  referenceCount: 0,
  createdAt: new Date(0).toISOString(),
  updatedAt: new Date(0).toISOString(),
  ...extra,
});

test("the Skills tab lists each Skill with where it comes from and its state, and its deeds change it in place", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  let disabled = false;
  const listSkills = spyOn(assistantApi, "listSkills").mockImplementation(async () => [
    skill("s1", "release-notes", { referenceCount: 2, enabled: !disabled }),
    skill("s2", "angebote-pruefen", {
      source: { appId: "mail", appName: "Mail", appIcon: "ti ti-mail" },
      manualOnly: true,
      permission: "read",
    }),
  ]);
  const setSkillEnabled = spyOn(assistantApi, "setSkillEnabled").mockImplementation(async (_id, enabled) => {
    disabled = !enabled;
  });
  cleanups.push(() => {
    listSkills.mockRestore();
    setSkillEnabled.mockRestore();
  });
  const h = mount({ tab: "skills" });
  const row = (name: string) => [...h.root.querySelectorAll<HTMLElement>(".gs-r")].find((element) => element.textContent?.includes(name));
  await waitFor(() => row("angebote-pruefen") !== undefined);
  expect(row("angebote-pruefen")!.querySelector(".ti-mail")).not.toBeNull();
  expect(h.root.querySelector(".gp-tabs em")?.textContent).toBe("2");
  expect(listSkills).toHaveBeenCalledTimes(1);
  expect(row("release-notes")!.textContent).toContain("2 references");
  expect(row("angebote-pruefen")!.textContent).toContain("From app Mail");
  expect(row("angebote-pruefen")!.textContent).toContain("Only when selected");
  // A Skill the person only reads offers no access and no delete.
  row("angebote-pruefen")!.querySelector<HTMLButtonElement>('button[aria-label^="Actions for"]')!.click();
  const items = () => [...h.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent?.trim());
  await waitFor(() => items().length > 0);
  expect(items()).toContain("View");
  expect(items()).not.toContain("Delete");
  h.document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitFor(() => items().length === 0);

  row("release-notes")!.querySelector<HTMLButtonElement>('button[aria-label^="Actions for"]')!.click();
  await waitFor(() => items().includes("Disable"));
  [...h.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === "Disable")!.click();
  await waitFor(() => setSkillEnabled.mock.calls.length === 1);
  await waitFor(() => row("release-notes")!.textContent?.includes("Disabled") === true);
  await waitFor(() => h.text().includes("Skill disabled for you"));
});

test("a Skill deed that went through is never offered again: a failed read after it says so in place", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  // Only the read right after the delete fails.
  let deleted = false;
  let failNext = false;
  let readsAfter = 0;
  const listSkills = spyOn(assistantApi, "listSkills").mockImplementation(async () => {
    if (deleted) readsAfter++;
    if (failNext) {
      failNext = false;
      throw new Error("offline");
    }
    return deleted ? [] : [skill("s1", "release-notes")];
  });
  const deleteSkill = spyOn(assistantApi, "deleteSkill").mockImplementation(async () => {
    deleted = true;
    failNext = true;
  });
  cleanups.push(() => {
    listSkills.mockRestore();
    deleteSkill.mockRestore();
  });
  const h = mount({ tab: "skills" });
  await waitFor(() => h.text().includes("release-notes"));
  h.root.querySelector<HTMLButtonElement>('.gs-r button[aria-label^="Actions for"]')!.click();
  await waitFor(() => h.document.querySelector('[role="menuitem"]') !== null);
  [...h.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === "Delete")!.click();
  const question = () => h.document.querySelector<HTMLElement>('[role="alertdialog"]');
  await waitFor(() => question() !== null);
  const yes = [...question()!.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Delete")!;
  expect(yes.hasAttribute("data-danger")).toBe(true);
  yes.click();
  const alert = () => h.root.querySelector<HTMLElement>('[role="alert"]');
  await waitFor(() => alert()?.textContent?.includes("Could not load the skills.") === true);
  // The failed and the empty list are the shared states, each with its motif and one sentence.
  expect(alert()?.querySelector(".k2-state-text")?.textContent).toBe("Could not load the skills. Retry");
  const motif = (part: string) => h.root.querySelector(`[data-k2-part="${part}"] > svg.k2-ill`)?.getAttribute("data-name");
  expect(motif("Failed")).toBe("error");
  expect(h.text()).not.toContain("Failed to delete skill");
  alert()!.querySelector("button")!.click();
  await waitFor(() => h.text().includes("You can create a skill to teach Gustav a task."));
  expect(motif("Empty")).toBe("welcome");
  expect(deleteSkill).toHaveBeenCalledTimes(1);
  expect(readsAfter).toBe(2);
});

test("Back from a Skill restores the filtered count, query and list position", async () => {
  const skills = Array.from({ length: 32 }, (_, i) => skill(`s${i}`, i === 31 ? "other" : `mail-${i}`));
  const getSkill = spyOn(assistantApi, "getSkill").mockResolvedValue({
    ...skills[0]!,
    permission: "read",
    instructions: "Review",
    extraFrontmatter: {},
    references: [],
  });
  cleanups.push(() => getSkill.mockRestore());
  const h = mount({ tab: "skills", skills });
  const count = () => h.root.querySelector('.gp-tabs [aria-current="page"] em')?.textContent;
  const search = () => h.root.querySelector<HTMLInputElement>('input[type="search"]')!;
  expect(count()).toBe("32");
  search().value = "mail";
  search().dispatchEvent(new Event("input", { bubbles: true }));
  expect(count()).toBe("31");
  const body = h.root.querySelector<HTMLElement>(".gp-body--settings")!;
  body.scrollTop = 168;
  h.root.querySelector<HTMLButtonElement>(".gs-open")!.click();
  const back = () => h.root.querySelector<HTMLButtonElement>('button[aria-label="Back to Skills"]');
  await waitFor(() => !!back());
  expect(body.scrollTop).toBe(0);
  back()!.click();
  await waitFor(() => !!search());
  expect(search().value).toBe("mail");
  expect(count()).toBe("31");
  expect(body.scrollTop).toBe(168);
  expect(document.activeElement).toBe(h.root.querySelector(".gs-open"));
  search().value = "none";
  search().dispatchEvent(new Event("input", { bubbles: true }));
  expect(count()).toBe("0");
  expect(h.root.querySelector('[data-k2-part="Empty"] .k2-state-text')?.textContent).toBe(
    "No results for “none”. You can clear the search.",
  );
  expect(h.root.querySelector('[data-k2-part="Empty"] > svg.k2-ill')?.getAttribute("data-name")).toBe("search");
  // The way out stands in the sentence: it empties the field, which has the focus again, and the list is back.
  [...h.root.querySelectorAll<HTMLButtonElement>('[data-k2-part="Empty"] button')]
    .find((button) => button.textContent === "clear the search")!
    .click();
  expect(search().value).toBe("");
  expect(document.activeElement).toBe(search());
  expect(h.root.querySelector('[data-k2-part="Empty"]')).toBeNull();
});

test("a Skill whose description only repeats its name shows the name once", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  const listSkills = spyOn(assistantApi, "listSkills").mockResolvedValue([
    skill("s1", "angebote-pruefen", { description: "Angebote-Pruefen" }),
    // The same words in another Unicode form (a decomposed ü) count as the same.
    skill("s2", "prüfung", { description: "pru\u0308fung" }),
    skill("s3", "wochenplan", { description: "Plant die Woche." }),
  ]);
  cleanups.push(() => listSkills.mockRestore());
  const h = mount({ tab: "skills" });
  const meta = (name: string) =>
    [...h.root.querySelectorAll<HTMLElement>(".gs-r")].find((row) => row.textContent?.includes(name))?.querySelector(".gs-meta")
      ?.textContent ?? null;
  await waitFor(() => meta("wochenplan") !== null);
  expect(meta("angebote-pruefen")).toBe("");
  expect(meta("prüfung")).toBe("");
  expect(meta("wochenplan")).toBe("Plant die Woche.");
  const { sameWords } = await import("./assistant-prefs-tabs.port");
  expect(sameWords("Straße", "STRASSE")).toBe(false);
  expect(sameWords("İstanbul", "istanbul")).toBe(false);
});

test("the Skills tab shows the server's list on its first render: no read and no loader", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  const listSkills = spyOn(assistantApi, "listSkills").mockResolvedValue([]);
  cleanups.push(() => listSkills.mockRestore());
  const h = mount({ tab: "skills", skills: [skill("s1", "release-notes")] });
  expect(h.text()).toContain("release-notes");
  expect(h.root.querySelector('[data-k2-part="Loading"]')).toBeNull();
  await Bun.sleep(50);
  expect(h.text()).toContain("release-notes");
  expect(listSkills.mock.calls.length).toBe(0);
  expect(h.root.querySelector('[role="alert"]')).toBeNull();
});

test("an import of a file that is no Skill says why, and offers no retry that could not help", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  const listSkills = spyOn(assistantApi, "listSkills").mockResolvedValue([]);
  const { files } = await import("@k2b/stdlib/browser");
  const notes = new File(["just notes"], "notes.txt", { type: "text/plain" });
  // The single-file form of the picker; its overloads type the spy as the multi-file one.
  const picker = spyOn(files, "showFileDialog").mockResolvedValue(notes as never);
  cleanups.push(() => {
    listSkills.mockRestore();
    picker.mockRestore();
  });
  const h = mount({ tab: "skills", skills: [] });
  const add = () => [...h.root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === "Add");
  await waitFor(() => add() !== undefined);
  add()!.click();
  await waitFor(() => h.document.querySelector('[role="menuitem"]') !== null);
  [...h.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === "Import skill")!.click();
  await waitFor(() => h.text().includes("Choose a SKILL.md or a skill ZIP."));
  expect(h.text()).not.toContain("Failed to import skill");
  const toast = [...h.document.querySelectorAll<HTMLElement>("[data-k2-part='Toast'], [role='status'], [role='alert']")].find((element) =>
    element.textContent?.includes("Choose a SKILL.md"),
  );
  expect(toast?.querySelector("button")?.textContent ?? "").not.toMatch(/try again|retry/i);
});

test("a Skill's SKILL.md downloads from the list", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  const stored = { ...skill("s1", "release-notes"), instructions: "List what changed.", extraFrontmatter: {}, references: [] } as AiSkill;
  const getSkill = spyOn(assistantApi, "getSkill").mockResolvedValue(stored);
  const written: Blob[] = [];
  const address = spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    written.push(blob as Blob);
    return "blob:skill";
  });
  cleanups.push(() => {
    getSkill.mockRestore();
    address.mockRestore();
  });
  const h = mount({ tab: "skills", skills: [skill("s1", "release-notes")] });
  const item = () =>
    [...h.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((entry) => entry.textContent?.trim() === "Download SKILL.md");
  for (const button of h.root.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="menu"]')) {
    if (item()) break;
    button.click();
    await Bun.sleep(20);
  }
  await waitFor(() => item() !== undefined);
  item()!.click();
  await waitFor(() => written.length === 1);
  expect(await written[0]!.text()).toStartWith("---\nname: release-notes\n");
});

test("a change in the Skills tab stays after another tab and back: the server's list is the first picture only", async () => {
  spyOn(assistantApi, "listMemories").mockResolvedValue([]);
  let enabled = true;
  const listSkills = spyOn(assistantApi, "listSkills").mockImplementation(async () => [skill("s1", "release-notes", { enabled })]);
  const setSkillEnabled = spyOn(assistantApi, "setSkillEnabled").mockImplementation(async (_id, next) => {
    enabled = next;
  });
  cleanups.push(() => {
    listSkills.mockRestore();
    setSkillEnabled.mockRestore();
  });
  const h = mount({ tab: "skills", skills: [skill("s1", "release-notes")] });
  const row = () => [...h.root.querySelectorAll<HTMLElement>(".gs-r")].find((element) => element.textContent?.includes("release-notes"));
  await waitFor(() => row() !== undefined);
  row()!.querySelector<HTMLButtonElement>('button[aria-label^="Actions for"]')!.click();
  await waitFor(() => h.document.querySelector('[role="menuitem"]') !== null);
  [...h.document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.trim() === "Disable")!.click();
  await waitFor(() => row()?.textContent?.includes("Disabled") === true);
  h.setTab("chat");
  await waitFor(() => row() === undefined);
  h.setTab("skills");
  await waitFor(() => row() !== undefined);
  await waitFor(() => row()?.textContent?.includes("Disabled") === true);
  await Bun.sleep(50);
  expect(row()!.textContent).toContain("Disabled");
});

test("a new Skill, once created, goes on in the editor that saves: what is written next saves as a change of it", async () => {
  const created: AiSkill = {
    source: null,
    id: "SkNew1",
    shortId: "SkNew1",
    name: "monthly-close",
    description: "Close the month.",
    permission: "admin",
    enabled: true,
    manualOnly: false,
    revision: 1,
    referenceCount: 0,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    instructions: "",
    extraFrontmatter: {},
    references: [],
  };
  const createSkill = spyOn(assistantApi, "createSkill").mockImplementation(async (input) => ({ ...created, ...input, references: [] }));
  const updateSkill = spyOn(assistantApi, "updateSkill").mockImplementation(async (_id, revision, input) => ({
    ...created,
    ...input,
    references: [],
    revision: revision + 1,
  }));
  const getSkill = spyOn(assistantApi, "getSkill").mockResolvedValue(created);
  const listSkillAccess = spyOn(assistantApi, "listSkillAccess").mockResolvedValue([]);
  cleanups.push(() => {
    for (const spy of [createSkill, updateSkill, getSkill, listSkillAccess]) spy.mockRestore();
  });
  const h = mount({ tab: "skills", skill: "new", skills: [] });
  const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const name = () => h.root.querySelector<HTMLInputElement>("input")!;
  const description = () => h.root.querySelector<HTMLTextAreaElement>("textarea")!;
  const save = () =>
    [...h.document.querySelectorAll<HTMLButtonElement>('[data-k2-part="UnsavedBar"] button')].find(
      (button) => button.textContent?.trim() === "Save",
    );
  await waitFor(() => !!h.root.querySelector("input"));
  type(name(), "monthly-close");
  type(description(), "Close the month.");
  await waitFor(() => save() !== undefined);
  save()!.click();
  await waitFor(() => createSkill.mock.calls.length === 1);
  await waitFor(() => h.skillId() === "SkNew1");
  await waitFor(() => save() === undefined);
  // The person goes on writing in the same place: the bar counts it, and its save changes the stored Skill.
  await waitFor(() => description()?.value === "Close the month.");
  type(description(), "Close the month from the receipts.");
  await waitFor(() => save() !== undefined);
  save()!.click();
  await waitFor(() => updateSkill.mock.calls.length === 1);
  expect(updateSkill.mock.calls[0]?.slice(0, 2)).toEqual(["SkNew1", 1]);
  expect(updateSkill.mock.calls[0]?.[2].description).toBe("Close the month from the receipts.");
  expect(createSkill.mock.calls.length).toBe(1);
});

test("what is typed while a new Skill's first save runs stays, as a change of the created Skill", async () => {
  const created: AiSkill = {
    source: null,
    id: "SkNew2",
    shortId: "SkNew2",
    name: "monthly-close",
    description: "Close the month.",
    permission: "admin",
    enabled: true,
    manualOnly: false,
    revision: 1,
    referenceCount: 0,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    instructions: "",
    extraFrontmatter: {},
    references: [],
  };
  let answer = (_skill: AiSkill) => {};
  const createSkill = spyOn(assistantApi, "createSkill").mockImplementation((input) =>
    new Promise<AiSkill>((resolve) => {
      answer = resolve;
    }).then((skill) => ({ ...skill, ...input, references: [] })),
  );
  const getSkill = spyOn(assistantApi, "getSkill").mockResolvedValue(created);
  const listSkillAccess = spyOn(assistantApi, "listSkillAccess").mockResolvedValue([]);
  cleanups.push(() => {
    for (const spy of [createSkill, getSkill, listSkillAccess]) spy.mockRestore();
  });
  const h = mount({ tab: "skills", skill: "new", skills: [] });
  const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const description = () => h.root.querySelector<HTMLTextAreaElement>("textarea")!;
  const save = () =>
    [...h.document.querySelectorAll<HTMLButtonElement>('[data-k2-part="UnsavedBar"] button')].find(
      (button) => button.textContent?.trim() === "Save",
    );
  await waitFor(() => !!h.root.querySelector("input"));
  type(h.root.querySelector<HTMLInputElement>("input")!, "monthly-close");
  type(description(), "Close the month.");
  await waitFor(() => save() !== undefined);
  save()!.click();
  await waitFor(() => createSkill.mock.calls.length === 1);
  // the save runs; the person goes on writing
  type(description(), "Close the month from the receipts.");
  answer(created);
  await waitFor(() => h.skillId() === "SkNew2");
  await waitFor(() => description()?.value === "Close the month from the receipts.");
  // still a change: the bar offers to save it
  await waitFor(() => save() !== undefined);
});
