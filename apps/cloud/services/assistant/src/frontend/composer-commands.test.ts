import { afterAll, afterEach, beforeEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AiSkillSummary } from "@k2b/cloud/ai";
import type { CloudResourcePickerItem } from "@k2b/cloud/browser/resource-picker";
import { registerSsrTestPlugin } from "../../../../../../packages/ui/test/ssr-test-plugin";

const root = mkdtempSync(join(tmpdir(), "assistant-slash-"));
registerSsrTestPlugin({ dev: true, rootDir: root });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const { assistantCopyFor } = await import("./ui-copy");
const { assistantApi } = await import("../api/client");
const {
  assistantInsertCommands,
  assistantResourceMention,
  assistantBuiltInCommands: builtInCommands,
  assistantComposerCommands: searchCommands,
  assistantCommandScopes,
  assistantCommandSections,
  createAssistantCommandSession,
  createAssistantRecentResources,
  resetAssistantRecentResources,
  assistantRecentCommands,

  overviewSkills,
} = await import("./composer-commands");

beforeEach(() => {
  setSystemTime(new Date("2026-10-10T12:00:00.000Z"));
  resetAssistantRecentResources();
  spyOn(assistantApi, "listSkills").mockResolvedValue([]);
  spyOn(assistantApi, "findSkillsByName").mockResolvedValue([]);
});
afterEach(() => {
  mock.restore();
  setSystemTime();
});
const assistantComposerCommands = (
  input: Omit<Parameters<typeof searchCommands>[0], "session" | "sessionLoader" | "runKeys" | "models" | "chooseModel" | "isRunning">,
) =>
  searchCommands({
    session: 1,
    sessionLoader: createAssistantCommandSession(),

    models: [],
    chooseModel() {},
    isRunning: () => false,
    ...input,
  });
const assistantBuiltInCommands = (input: Omit<Parameters<typeof builtInCommands>[0], "models" | "searchChat" | "recording">) =>
  builtInCommands({ models: [{ id: "model", label: "Current" }], searchChat() {}, recording: false, ...input });
const context = { setValue() {}, submit() {}, focus() {}, openModelSelection: async () => null };

test("Skills are explicit stable references; disabled Skills are excluded", async () => {
  const skill = {
    id: "skill-1",
    shortId: "Sk1234",
    name: "invoices",
    description: "Match invoices",
    permission: "read" as const,
    enabled: true,
    revision: 1,
    source: null,
    manualOnly: false,
    referenceCount: 0,
    createdAt: "",
    updatedAt: "",
  };
  const list = spyOn(assistantApi, "listSkills").mockResolvedValue([skill, { ...skill, id: "disabled", enabled: false }]);
  const signal = new AbortController().signal;
  const commands = await assistantComposerCommands({
    query: "invioces",
    scope: "skill",
    signal,
    locale: "en",
    running: false,
  });
  expect(list).toHaveBeenCalledWith(signal, "invioces");
  expect(commands).toHaveLength(1);
  expect(commands[0]?.action).toBeUndefined();
  expect(commands[0]?.mention?.data).toMatchObject({ kind: "resource", ref: { type: "core.ai.skill", id: "Sk1234" } });
});

test("same-named files keep distinct row ids, so the composer does not merge them", async () => {
  const file: Awaited<ReturnType<typeof assistantApi.listChatFiles>>[number] = {
    path: "/a/report.md",
    version: 1,
    size: 3,
    mediaType: "text/markdown",
    origin: "assistant",
    updatedAt: "",
  };
  spyOn(assistantApi, "listChatFiles").mockResolvedValue([file, { ...file, path: "/b/report.md" }]);
  const commands = await assistantComposerCommands({
    query: "report",
    scope: "file",
    signal: new AbortController().signal,
    locale: "de",
    conversationId: "chat-1",
    running: false,
  });
  expect(commands.map((command) => command.name)).toEqual(["report.md", "report.md"]);
  expect(commands.map((command) => command.description)).toEqual(["Chat-Datei · /a/report.md", "Chat-Datei · /b/report.md"]);
  expect(new Set(commands.map((command) => command.id)).size).toBe(2);
});

test("built-ins have plain localized labels, retain old names and multilingual search words", () => {
  for (const locale of ["de", "en"]) {
    const commands = assistantBuiltInCommands({
      copy: assistantCopyFor(locale),
      running: false,
      hasMessages: true,
      hasAssistantMessage: true,
      compact: async () => {},
      fork: async () => {},
      newChat: async () => {},
    });
    expect(commands.map((command) => command.label)).toEqual(
      locale === "de"
        ? ["Modell wählen", "Chat kompaktieren", "Chat abzweigen", "In diesem Chat suchen", "Neuer Chat"]
        : ["Choose model", "Compact chat", "Fork chat", "Search this chat", "New chat"],
    );
    expect(commands.map((command) => command.id)).toEqual(["model", "compact", "fork", "search", "new"]);
    expect(commands.map((command) => command.name)).toEqual(["model", "compact", "fork", "search", "new"]);
    expect(commands.map((command) => command.keywords)).toEqual([
      ["model", "modell", "ki", "ai", "llm"],
      ["compact", "kompaktieren", "kontext", "zusammenfassen", "platz"],
      ["fork", "abzweigen", "kopie", "verzweigen", "branch"],
      ["search", "suchen", "finden", "find", "durchsuchen"],
      ["new", "neu", "chat", "leer"],
    ]);
    // Matching itself is tested at the shared composer seam; these words support both /kompakt and /compact.
    for (const query of ["kompakt", "compact"]) expect(commands[1]!.keywords!.some((word) => word.includes(query))).toBe(true);
  }
});

test("built-in reasons reflect prerequisites before a running response, and actions keep their outcomes", async () => {
  for (const locale of ["en", "de"]) {
    const copy = assistantCopyFor(locale);
    const input = {
      copy,
      running: false,
      hasMessages: true,
      hasAssistantMessage: true,
      compact: async () => ({ done: copy.compactDone }),
      fork: async () => ({ done: copy.forkDone }),
      newChat: async () => {},
    };
    for (const [state, reasons] of [
      [{ hasMessages: false, hasAssistantMessage: false, running: true }, [copy.commandNeedsIdle, copy.commandNeedsIdle]],
      [{ hasAssistantMessage: false }, [undefined, copy.commandNeedsAnswer]],
      [{ running: true }, [copy.commandNeedsIdle, copy.commandNeedsIdle]],
      [{}, [undefined, undefined]],
    ] as const) {
      const commands = assistantBuiltInCommands({ ...input, ...state });
      expect(commands.slice(1, 3).map((command) => command.reason)).toEqual([...reasons]);
    }
    const commands = assistantBuiltInCommands(input);
    expect(await commands[1]!.action!(context)).toEqual({ done: copy.compactDone });
    expect(await commands[2]!.action!(context)).toEqual({ done: copy.forkDone });
    expect([
      copy.compactFailed({ reason: "Oops" }),
      copy.forkFailed({ reason: "Oops" }),
      copy.newChatFailed({ reason: "Oops" }),
      copy.draftUnchanged,
      copy.forkDraftNotShown({ reason: "Oops" }),
    ]).toEqual(
      locale === "de"
        ? [
            "Kompaktieren hat nicht geklappt: Oops.",
            "Abzweigen hat nicht geklappt: Oops.",
            "Neuen Chat starten hat nicht geklappt: Oops.",
            "Dein Entwurf ist unverändert.",
            "Abgezweigt, aber der neue Chat zeigt deinen Entwurf noch nicht: Oops. Lade die Seite neu.",
          ]
        : [
            "Compacting did not work: Oops.",
            "Forking did not work: Oops.",
            "Starting a new chat did not work: Oops.",
            "Your draft is unchanged.",
            "Forked, but the new chat does not show your draft yet: Oops. Reload the page.",
          ],
    );
  }
});

test("while recording, choose model narrows to the model list instead of opening the replaced control", () => {
  for (const locale of ["en", "de"]) {
    const copy = assistantCopyFor(locale);
    const input = {
      copy,
      running: false,
      recording: true,
      hasMessages: true,
      hasAssistantMessage: true,
      models: [{ id: "model", label: "Current" }],
      searchChat() {},
      compact: async () => {},
      fork: async () => {},
      newChat: async () => {},
    };
    const model = (state: Partial<typeof input>) => builtInCommands({ ...input, ...state }).find((row) => row.id === "model")!;
    expect(model({})).toMatchObject({ scope: "model", reason: undefined, action: undefined });
    expect(model({ running: true }).reason).toBe(copy.commandNeedsIdle);
    expect(model({ models: [] }).reason).toBe(copy.commandNoModel);
    expect(model({ recording: false }).action).toBeFunction();
  }
});

test("sections and bilingual scope words agree, with each locale's narrowing word first", async () => {
  const { resolveChatCommandScope, chatCommandListModel } = await import("../../../../../../packages/ui/src/chat/command-search");
  for (const locale of ["en", "de"]) {
    const copy = assistantCopyFor(locale);
    const scopes = assistantCommandScopes(copy, locale);
    expect(assistantCommandSections(copy).map((section) => section.id)).toEqual(["recent", "insert", "skills", "files", "chat", "apps"]);
    expect(assistantCommandSections(copy).map((section) => Boolean(section.searched))).toEqual([false, false, true, true, false, false]);
    // Recent sits on top: only in the overview, and only with the rows it had when the list opened.
    expect(assistantCommandSections(copy)[0]).toEqual({
      id: "recent",
      label: locale === "de" ? "Zuletzt" : "Recent",
      overviewOnly: true,
      fixedWhileOpen: true,
    });
    // App Commands load with the catalog; their section is last, so rows that arrive only fill the end.
    expect(assistantCommandSections(copy, true).at(-1)).toEqual({
      id: "apps",
      label: locale === "de" ? "In Apps öffnen" : "Open in apps",
      pending: true,
    });
    for (const [word, id] of [
      ["file", "file"],
      ["dateien", "file"],
      ["skills", "skill"],
    ])
      expect(resolveChatCommandScope(word!, scopes)?.id).toBe(id);
    expect(scopes.map((scope) => scope.words[0])).toEqual(locale === "de" ? ["skill", "datei", "modell"] : ["skill", "file", "model"]);
    const commands = assistantBuiltInCommands({
      copy,
      running: false,
      hasMessages: true,
      hasAssistantMessage: true,
      compact: async () => {},
      fork: async () => {},
      newChat: async () => {},
    });
    const result = chatCommandListModel({
      query: "projekt",
      scopes,
      sections: assistantCommandSections(copy),
      commands,
      searchResults: [],
      searchResultsFresh: true,
      searchSettled: true,
      searching: false,
    });
    // Projects are gone: the old word finds no command of the Assistant.
    expect(result.rows).toEqual([]);
  }
});

test("files stay out of overview and return through file scope or a search; legacy one-word prefixes work", async () => {
  const listSkills = spyOn(assistantApi, "listSkills").mockResolvedValue([]);
  const listFiles = spyOn(assistantApi, "listChatFiles").mockResolvedValue([
    { path: "/report.md", version: 1, size: 3, mediaType: "text/markdown", origin: "assistant", updatedAt: "" },
  ]);
  const input = {
    query: "",
    signal: new AbortController().signal,
    locale: "en",
    conversationId: "chat",
    running: false,
  };
  const overview = await assistantComposerCommands(input);
  expect(overview.every((command) => command.section !== "files")).toBe(true);
  expect(listFiles).not.toHaveBeenCalled();
  for (const query of ["file", "datei"]) {
    const rows = await assistantComposerCommands({ ...input, query });
    expect(rows.map((row) => row.section)).toEqual(["files"]);
  }
  expect((await assistantComposerCommands({ ...input, scope: "file" }))[0]?.section).toBe("files");
  expect((await assistantComposerCommands({ ...input, query: "report" })).some((row) => row.section === "files")).toBe(true);
  await assistantComposerCommands({ ...input, query: "skill" });
  expect(listSkills).toHaveBeenLastCalledWith(expect.any(AbortSignal));
});

test("compact and fork hide in inapplicable contexts but remain visible with a running reason", () => {
  const input = {
    copy: assistantCopyFor("en"),
    running: false,
    hasMessages: true,
    hasAssistantMessage: true,
    compact: async () => {},
    fork: async () => {},
    newChat: async () => {},
  };
  for (const context of [{ hasMessages: false, hasAssistantMessage: false }]) {
    const commands = assistantBuiltInCommands({ ...input, ...context });
    expect(commands.slice(1, 3).map((row) => row.hiddenUntilSearch)).toEqual([true, true]);
    const running = assistantBuiltInCommands({ ...input, ...context, running: true });
    expect(running.slice(1, 3).map((row) => row.hiddenUntilSearch)).toEqual([false, false]);
    expect(running.slice(1, 3).map((row) => row.reason)).toEqual([input.copy.commandNeedsIdle, input.copy.commandNeedsIdle]);
  }
  const beforeAnswer = assistantBuiltInCommands({ ...input, hasAssistantMessage: false });
  expect(beforeAnswer.slice(1, 3).map((row) => row.hiddenUntilSearch)).toEqual([false, true]);
  expect(beforeAnswer.every((row) => row.section === "chat")).toBe(true);
});

const skillFixture = (i: number): AiSkillSummary => ({
  id: `skill-${i}`,
  shortId: `Skill${i}`,
  name: `Skill ${i}`,
  description: "",
  permission: "read",
  enabled: true,
  revision: 1,
  source: null,
  manualOnly: false,
  referenceCount: 0,
  createdAt: "2026-10-01T12:00:00.000Z",
  updatedAt: "2026-10-01T12:00:00.000Z",
});

test("overview Skills picks the first four enabled entries without mutating the catalog", () => {
  const skills = Array.from({ length: 7 }, (_, i) => ({ ...skillFixture(i), enabled: i !== 1 }));
  expect(overviewSkills(skills).map((skill) => skill.id)).toEqual(["skill-0", "skill-2", "skill-3", "skill-4"]);
  expect(skills).toHaveLength(7);
});

test.each(["en", "de"])("empty Skill scope offers retry when the full catalog fails (%s)", async (locale) => {
  const listSkills = spyOn(assistantApi, "listSkills").mockRejectedValue(new Error("Skills offline"));
  const rows = await assistantComposerCommands({
    query: "",
    scope: "skill",
    signal: new AbortController().signal,
    locale,
    running: false,
  });
  const copy = assistantCopyFor(locale);
  expect(rows).toEqual([
    {
      id: "skills-retry",
      name: "skills-retry",
      section: "skills",
      label: copy.commandSkillsFailed,
      description: copy.commandTryAgain,
      icon: "ti ti-alert-circle",
      searchAgain: true,
    },
  ]);
  expect(listSkills).toHaveBeenCalledTimes(1);
  expect(listSkills.mock.calls[0]).toHaveLength(1);
});

test("a Cloud insert mention preserves its identity through send and draft hydration", async () => {
  const { aiComposerDraft, aiComposerSendInput } = await import("@k2b/cloud/ai/ui");
  const ref = { type: "notebooks.note", id: "Q3note" };
  const result = {
    mention: assistantResourceMention({
      ref,
      title: "Q3 plan",
      appId: "notebooks",
      appName: "Notebooks",
      appIcon: "ti ti-notebook",
      readable: true,
      href: "/notebooks/Q3note",
    }),
  };
  const sent = aiComposerSendInput({
    text: "Q3 plan",
    attachments: [],
    mentions: [{ start: 0, end: 7, attachment: result.mention }],
    intent: "send",
  });
  const draft = aiComposerDraft(sent.draftContent!);
  expect(draft.text).toBe("Q3 plan");
  expect(draft.mentions[0]!.attachment).toMatchObject({ id: result.mention.id, name: result.mention.name, data: { ref } });
  expect(result.mention.id).toBe("resource:notebooks.note:Q3note");
});

test("references in the text count toward the limit for inserting and attaching alike; files also wait for the response", () => {
  const input = {
    copy: assistantCopyFor("de"),
    locale: "de",
    tags: [
      {
        appId: "notebooks",
        appName: "Notebooks",
        appIcon: "ti ti-notebook",
        tag: "note",
        title: "Notizen",
        description: "",
        aliases: ["notes"],
      },
    ],
    partCount: () => 16,
    excludeRefs: () => [],
    fileSelectionDisabled: false,
  };
  const rows = assistantInsertCommands(input);
  expect(rows.commands[0]!.reason).toBe("Eine Nachricht kann höchstens 16 Elemente enthalten.");
  // The server counts attachments and inline references together (AiConversationDraftInputSchema).
  expect(rows.commands[1]!.reason).toBe(rows.commands[0]!.reason);
  expect(rows.commands[2]!.reason).toBe(rows.commands[0]!.reason);
  expect(rows.fallback({ query: "q3" })?.reason).toBe(rows.commands[0]!.reason);
  const running = assistantInsertCommands({ ...input, partCount: () => 0, fileSelectionDisabled: true });
  expect(running.commands[0]!.reason).toBeUndefined();
  expect(running.commands[1]!.reason).toBe(input.copy.commandNeedsIdle);
  expect(running.scopes.find((scope) => scope.words.includes("app"))).toBeUndefined();
});

for (const withTrack of [false, true]) {
  for (const rowKind of ["insert", "tag", "scoped fallback"] as const) {
    test.each([
      { count: 16, cancelled: false },
      { count: 15, cancelled: false },
      { count: 16, cancelled: true },
    ])(`${rowKind} rechecks a delayed picker result (track: ${withTrack}): %j`, async ({ count, cancelled }) => {
      const picker = await import("@k2b/cloud/browser/resource-picker");
      const picking = Promise.withResolvers<CloudResourcePickerItem | undefined>();
      spyOn(picker, "openCloudResourcePicker").mockReturnValueOnce(picking.promise);
      const item: CloudResourcePickerItem = {
        ref: { type: "notebooks.note", id: "Note1" },
        title: "Plan",
        appId: "assistant",
        appName: "Assistant",
        appIcon: "ti ti-sparkles",
        href: "/notebooks/notes/Note1",
        readable: true,
      };
      let partCount = 14;
      const tracked: Promise<unknown>[] = [];
      const rows = assistantInsertCommands({
        copy: assistantCopyFor("de"),
        locale: "de",
        tags: [
          {
            appId: "notebooks",
            appName: "Notebooks",
            appIcon: "ti ti-notebook",
            tag: "note",
            title: "Notizen",
            description: "",
            aliases: ["notes"],
          },
        ],
        partCount: () => partCount,
        excludeRefs: () => [],
        fileSelectionDisabled: false,
        track: withTrack
          ? (promise) => {
              tracked.push(promise);
              return promise;
            }
          : undefined,
      });
      const row =
        rowKind === "insert"
          ? rows.commands[0]!
          : rowKind === "tag"
            ? rows.commands[2]!
            : rows.fallback({ query: "plan", scope: rows.scopes[0]!.id })!;
      expect(row.reason).toBeUndefined();
      const result = row.action!(context);
      expect(tracked).toHaveLength(withTrack ? 1 : 0);
      if (withTrack) expect(result === tracked[0]).toBe(true);
      partCount = count;
      picking.resolve(cancelled ? undefined : item);
      if (cancelled) expect(await result).toBe("cancelled");
      else if (count === 16) await expect(result).rejects.toThrow("Eine Nachricht kann höchstens 16 Elemente enthalten.");
      else expect(await result).toEqual({ mention: assistantResourceMention(item) });
    });
  }
}

test.each(["de", "de-AT", "en"])("built-in Skill menu copy follows the request locale (%s)", async (locale) => {
  const skill = {
    ...skillFixture(0),
    name: "cloud-weather",
    description:
      "Use for current weather and forecasts through Cloud Weather, including saved locations, unsaved German city lookup, hourly or daily outlooks, and saving or deleting locations. Load it whenever the user asks about weather, temperature, rain, or a forecast for a place.",
    source: { appId: "weather", appName: "Weather" },
  };
  spyOn(assistantApi, "listSkills").mockResolvedValue([skill]);
  const rows = await assistantComposerCommands({
    query: "",
    scope: "skill",
    signal: new AbortController().signal,
    locale,
    running: false,
  });
  expect(rows).toHaveLength(1);
  expect(rows[0]!.label).toBe(locale.startsWith("de") ? "Wetter" : "cloud-weather");
  expect(rows[0]!.description).toBe(
    locale.startsWith("de")
      ? "Skill · Aktuelles Wetter und Vorhersagen für deine Orte abrufen und Orte verwalten."
      : "Skill · Use for current weather and forecasts through Cloud Weather, including saved locations, unsaved German city lookup, hourly or daily outlooks, and saving or deleting locations. Load it whenever the user asks about weather, temperature, rain, or a forecast for a place.",
  );
  expect(rows[0]!.mention?.data).toMatchObject({ ref: { type: "core.ai.skill", id: skill.shortId } });
  expect(skill.description).toBe(
    "Use for current weather and forecasts through Cloud Weather, including saved locations, unsaved German city lookup, hourly or daily outlooks, and saving or deleting locations. Load it whenever the user asks about weather, temperature, rain, or a forecast for a place.",
  );
});

test.each([null, { appId: "third-party", appName: "Custom" }])(
  "a same-named custom Skill keeps its own presentation (%j)",
  async (source) => {
    const skill = { ...skillFixture(0), name: "cloud-weather", description: "Our own weather workflow.", source };
    spyOn(assistantApi, "listSkills").mockResolvedValue([skill]);
    const rows = await assistantComposerCommands({
      query: "",
      scope: "skill",
      signal: new AbortController().signal,
      locale: "de",
      running: false,
    });
    expect(rows[0]!.label).toBe(skill.name);
    expect(rows[0]!.description).toBe(`Skill · ${skill.description}`);
  },
);

test("German Skill titles and descriptions are searchable without changing source discovery", async () => {
  const skill = {
    ...skillFixture(0),
    name: "cloud-weather",
    description:
      "Use for current weather and forecasts through Cloud Weather, including saved locations, unsaved German city lookup, hourly or daily outlooks, and saving or deleting locations. Load it whenever the user asks about weather, temperature, rain, or a forecast for a place.",
    source: { appId: "weather", appName: "Weather" },
  };
  const list = spyOn(assistantApi, "listSkills").mockImplementation(async (_signal, query) => (query === undefined ? [skill] : []));
  for (const query of ["wetter", "vorhersagen"]) {
    const rows = await assistantComposerCommands({
      query,
      scope: "skill",
      signal: new AbortController().signal,
      locale: "de",
      running: false,
    });
    expect(rows.map((row) => row.label)).toEqual(["Wetter"]);
  }
  expect(list).toHaveBeenCalledWith(expect.anything(), "vorhersagen");
});

test("an app Skill without menu translation keeps its source title and description", async () => {
  const skill = {
    ...skillFixture(0),
    name: "custom-forecast",
    description: "Forecasts for our team.",
    source: { appId: "weather", appName: "Weather" },
  };
  spyOn(assistantApi, "listSkills").mockResolvedValue([skill]);
  const rows = await assistantComposerCommands({
    query: "",
    scope: "skill",
    signal: new AbortController().signal,
    locale: "de",
    running: false,
  });
  expect(rows[0]!.label).toBe(skill.name);
  expect(rows[0]!.description).toBe(`Skill · ${skill.description}`);
});

test.each(["en", "de"])("customized built-in descriptions remain visible (%s)", async (locale) => {
  const skill = {
    ...skillFixture(0),
    name: "cloud-weather",
    description: "Our edited weather workflow.",
    source: { appId: "weather", appName: "Weather" },
  };
  spyOn(assistantApi, "listSkills").mockResolvedValue([skill]);
  const rows = await assistantComposerCommands({
    query: "",
    scope: "skill",
    signal: new AbortController().signal,
    locale,
    running: false,
  });
  expect(rows[0]!.label).toBe(skill.name);
  expect(rows[0]!.description).toBe(`Skill · ${skill.description}`);
});

test("translated Skill searches match separate words and deduplicate source matches", async () => {
  const { assistantMessages } = await import("./messages");
  const skill = {
    ...skillFixture(0),
    name: "cloud-mail",
    description: assistantMessages.resolve(["en"]).t.skillCloudMailDescription,
    source: { appId: "mail", appName: "Mail" },
  };
  spyOn(assistantApi, "listSkills").mockImplementation(async (_signal, query) => (query === undefined || query === "mail" ? [skill] : []));
  for (const query of ["E-Mails versenden", "versenden E-Mails", "mail"]) {
    const rows = await assistantComposerCommands({
      query,
      scope: "skill",
      signal: new AbortController().signal,
      locale: "de",
      running: false,
    });
    expect(rows.map((row) => row.label)).toEqual(["Mit E-Mails arbeiten"]);
  }
});

test.each(["de", "en"])("recent Skill rows use localized presentation without changing their references (%s)", async (locale) => {
  const { assistantMessages } = await import("./messages");
  const skill = {
    ...skillFixture(0),
    name: "cloud-weather",
    description: assistantMessages.resolve(["en"]).t.skillCloudWeatherDescription,
    source: { appId: "weather", appName: "Weather" },
  };
  const find = spyOn(assistantApi, "findSkillsByName").mockResolvedValue([skill]);
  const item = {
    ref: { type: "core.ai.skill", id: skill.shortId },
    title: skill.name,
    preview: "English source preview…",
    kind: "Skill",
    appName: "Assistant",
    count: 1,
  };
  const load = mock(async () => [item]);
  const recent = createAssistantRecentResources(load);
  recent.ensure(locale);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const rows = assistantRecentCommands({ items: recent.items(), excludeRefs: [], partCount: () => 0, locale });
  expect(rows[0]!.label).toBe(locale === "de" ? "Wetter" : skill.name);
  expect(rows[0]!.description).toBe(
    locale === "de"
      ? "Skill · Aktuelles Wetter und Vorhersagen für deine Orte abrufen und Orte verwalten."
      : "Skill · English source preview…",
  );
  expect(find).toHaveBeenCalledTimes(locale === "de" ? 1 : 0);
  recent.ensure(locale);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(load).toHaveBeenCalledTimes(1);
  expect(rows[0]!.action?.(context)).toMatchObject({ mention: { data: { ref: item.ref } } });
});

test.each([null, { appId: "third-party", appName: "Custom" }, { appId: "weather", appName: "Weather" }])(
  "recent same-named custom Skills keep their own copy (%j)",
  async (source) => {
    const skill = { ...skillFixture(0), name: "cloud-weather", description: "Custom forecast", source };
    spyOn(assistantApi, "findSkillsByName").mockResolvedValue([skill]);
    const item = {
      ref: { type: "core.ai.skill", id: skill.shortId },
      title: skill.name,
      preview: skill.description,
      kind: "Skill",
      appName: "Assistant",
      count: 1,
    };
    const recent = createAssistantRecentResources(async () => [item]);
    recent.ensure("de");
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(recent.items()).toEqual([item]);
  },
);

test("a failed recent Skill lookup retries on the next opening", async () => {
  const { assistantMessages } = await import("./messages");
  const skill = {
    ...skillFixture(0),
    name: "cloud-weather",
    description: assistantMessages.resolve(["en"]).t.skillCloudWeatherDescription,
    source: { appId: "weather", appName: "Weather" },
  };
  const find = spyOn(assistantApi, "findSkillsByName").mockRejectedValueOnce(new Error("offline")).mockResolvedValue([skill]);
  const item = {
    ref: { type: "core.ai.skill", id: skill.shortId },
    title: skill.name,
    preview: "Source preview",
    kind: "Skill",
    appName: "Assistant",
    count: 1,
  };
  const load = mock(async () => [item]);
  const recent = createAssistantRecentResources(load);
  recent.opened({ opening: 1 }, "de");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(recent.items()).toBeUndefined();
  recent.opened({ opening: 2 }, "de");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(recent.items()?.[0]?.title).toBe("Wetter");
  expect(find).toHaveBeenCalledTimes(2);
});
