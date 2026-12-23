import { describe, expect, test } from "bun:test";
import type { LoopAggregate, Message, Usage } from "@k2b/nessi";
import type { AiStoredMessage } from "../types";
import {
  aiToolIcon,
  capabilityErrorDescription,
  describeResponseEnd,
  displayToolName,
  fetchFileErrorPresentation,
  isFeatCodeTool,
  latestLoopUsage,
  latestUsage,
  latestUsageSnapshot,
  memoryToolPresentation,
} from "./message-utils";

const storedAssistant = (input: { usage: Usage; aggregate?: LoopAggregate }): AiStoredMessage => {
  const message: Message = {
    role: "assistant",
    content: [{ type: "text", text: "Done" }],
    usage: input.usage,
    stopReason: "stop",
  };
  return {
    id: "message-1",
    shortId: "mSg234",
    conversationId: "conversation-1",
    seq: 1,
    kind: "message",
    message,
    loopId: "loop-1",
    modelId: "model-1",
    providerModel: "provider/model",
    usage: input.usage,
    stopReason: "stop",
    loopAggregate: input.aggregate ?? null,
    loopDoneReason: input.aggregate ? "stop" : null,
    compactedAt: null,
    meta: null,
    createdAt: new Date(0).toISOString(),
  };
};

const aggregate = (lastRequest: Usage, loopUsage: Usage): LoopAggregate => ({
  turns: [
    {
      message: { role: "assistant", content: [{ type: "text", text: "Working" }], stopReason: "tool_use" },
      usage: { input: 8_598, output: 118, total: 8_716 },
      stopReason: "tool_use",
      toolCalls: [],
    },
    {
      message: { role: "assistant", content: [{ type: "text", text: "Done" }], stopReason: "stop" },
      usage: lastRequest,
      stopReason: "stop",
      toolCalls: [],
    },
  ],
  usage: loopUsage,
  issueCount: 0,
  issues: [],
  toolCallCount: 0,
  toolErrorCount: 0,
  toolIssueCount: 0,
  toolMalformedCount: 0,
  toolCancelledCount: 0,
  toolIssues: [],
  assistantMessageCount: 2,
});

describe("AI usage selectors", () => {
  test("updates request usage after each response while retaining loop consumption across compaction", () => {
    const first = storedAssistant({ usage: { input: 1000, output: 100, total: 1100 } });
    const second = { ...storedAssistant({ usage: { input: 1400, output: 50, total: 1450 } }), id: "message-2", seq: 2 };
    expect(latestUsageSnapshot([first, second])).toMatchObject({ request: second.usage, loop: { input: 2400, output: 150, total: 2550 } });
    const third = { ...storedAssistant({ usage: { input: 300, output: 20, total: 320 } }), id: "message-3", seq: 3 };
    expect(latestUsageSnapshot([{ ...first, compactedAt: new Date(0).toISOString() }, second, third])).toMatchObject({
      request: third.usage,
      loop: { input: 2700, output: 170, total: 2870 },
    });
    expect(
      latestUsageSnapshot([first, second, { ...third, usage: null, message: { role: "assistant", content: [], stopReason: "stop" } }]),
    ).toBeNull();
  });
  test("fallback loop totals keep cache writes and identify estimates across tool calls", () => {
    const first = storedAssistant({ usage: { input: 20, output: 1, total: 21, cacheRead: 2, cacheWrite: 5, estimated: true } });
    const request = { input: 15, output: 2, total: 17, cacheWrite: 3 };
    const final = storedAssistant({ usage: request });
    expect(latestUsageSnapshot([first, final])).toEqual({
      request,
      loop: { input: 35, output: 3, total: 38, cacheRead: 2, cacheWrite: 8, estimated: true },
      modelId: "model-1",
    });
  });
  test("separates the final provider request from cumulative loop usage", () => {
    const finalRequest = { input: 15_876, output: 32, total: 15_908 };
    const loopUsage = { input: 69_944, output: 819, total: 70_763 };
    const messages = [storedAssistant({ usage: loopUsage, aggregate: aggregate(finalRequest, loopUsage) })];

    expect(latestUsage(messages)).toEqual(finalRequest);
    expect(latestLoopUsage(messages)).toEqual(loopUsage);
    expect(latestUsageSnapshot(messages)).toEqual({ request: finalRequest, loop: loopUsage, modelId: "model-1" });
  });

  test("an unmeasured final request does not inherit the previous request's measured tokens", () => {
    const usage = { input: 12, output: 2, total: 14 };
    const prior = storedAssistant({ usage });
    const cumulative = aggregate(usage, usage);
    cumulative.turns[1] = { message: { role: "assistant", content: [], stopReason: "stop" }, toolCalls: [] };
    const final = { ...storedAssistant({ usage, aggregate: cumulative }), usage: null };
    expect(latestUsageSnapshot([prior, final])).toBeNull();
  });

  test("falls back to stored turn usage for legacy single-turn messages", () => {
    const requestUsage = { input: 400, output: 20, total: 420 };
    const messages = [storedAssistant({ usage: requestUsage })];

    expect(latestUsage(messages)).toEqual(requestUsage);
    expect(latestLoopUsage(messages)).toEqual(requestUsage);
  });
});

describe("AI tool icons", () => {
  test("humanizes technical fallback names without metadata", () => {
    expect(displayToolName("search_tools", "en")).toBe("Search tools");
    expect(displayToolName("custom_tool", "en")).toBe("Custom tool");
    expect(displayToolName("local_bash", "en")).toBe("Local Bash");
  });

  test.each([
    ["search_project", "ti ti-folder-search"],
    ["read_project_knowledge", "ti ti-notebook"],
    ["list_files", "ti ti-file-spark"],
    ["read_file", "ti ti-file-spark"],
    ["write_file", "ti ti-file-spark"],
    ["fetch_file", "ti ti-world-download"],
    ["markdown_to_pdf", "ti ti-file-type-pdf"],
    ["html_to_pdf", "ti ti-file-type-pdf"],
    ["present", "ti ti-file-spark"],
    ["view_image", "ti ti-photo-spark"],
    ["memory", "ti ti-brain"],
    ["calculate", "ti ti-calculator"],
    ["web_search", "ti ti-search"],
    ["web_extract", "ti ti-world-download"],
    ["search_tools", "ti ti-ai-gateway"],
    ["load_tools", "ti ti-ai-gateway"],
    ["load_skill", "ti ti-sparkles"],
    ["list_apps", "ti ti-apps"],
    ["current_view", "ti ti-layout-sidebar-right"],
    ["read_cloud_resource", "ti ti-ai-gateway"],
    ["local_bash", "ti ti-terminal-2"],
    ["card", "ti ti-layout-cards"],
    ["survey", "ti ti-forms"],
    ["text_editor", "ti ti-edit"],
  ])("maps %s to its semantic family", (name, icon) => {
    expect(aiToolIcon(name)).toBe(icon);
  });

  test("keeps app identity and uses the AI gateway only as the capability fallback", () => {
    expect(aiToolIcon("contacts__query__list", "ti ti-address-book")).toBe("ti ti-address-book");
    expect(aiToolIcon("contacts__query__list")).toBe("ti ti-ai-gateway");
    expect(aiToolIcon("custom_tool")).toBe("ti ti-tool");
  });
});

describe("feat/code tools", () => {
  test("chat Code runs and Code authoring carry the brand", () => {
    for (const name of [
      "code_run",
      "code_inspect",
      "code_stop",
      "code_export",
      "code_secret",
      "code_init",
      "code_pull",
      "code_sdk",
      "code_test",
      "code_simulate",
      "code_submit",
      "code_diff",
      "code_review",
      "code_read",
      "code_write",
      "code_check",
    ])
      expect(isFeatCodeTool(name)).toBe(true);
    for (const name of ["code_files", "code_file_stat", "code_file_copy", "web_search"]) expect(isFeatCodeTool(name)).toBe(false);
  });
});

describe("capability error presentation", () => {
  test("uses the canonical error without exposing raw structured details", () => {
    expect(capabilityErrorDescription({ code: "CONFLICT", message: "Reload the Skill before saving." })).toBe(
      "CONFLICT: Reload the Skill before saving.",
    );
  });

  test("bounds and flattens provider errors for a single chat row", () => {
    expect(capabilityErrorDescription(`Bad input\n${"x".repeat(600)}`)).toBe(`Bad input ${"x".repeat(487)}...`);
  });
});

describe("fetch_file error presentation", () => {
  test("separates a categorized title from its actionable explanation", () => {
    expect(fetchFileErrorPresentation("File not found — The linked file does not exist.")).toEqual({
      label: "File not found",
      description: "The linked file does not exist.",
    });
  });

  test("keeps unknown failures useful without inventing a category", () => {
    expect(fetchFileErrorPresentation({ error: "Connection reset" })).toEqual({
      label: "File download failed",
      description: "Connection reset",
    });
  });
});

describe("memory tool presentation", () => {
  test("shows an added memory once without technical result fields", () => {
    expect(
      memoryToolPresentation(
        { action: "add", content: "Valentin is in Reichardtsroth until Wednesday." },
        { ok: true, message: "Remembered: Valentin is in Reichardtsroth until Wednesday." },
      ),
    ).toEqual({ label: "Remembered", description: "Valentin is in Reichardtsroth until Wednesday.", failed: false });
  });

  test("uses the affected entry for deletion copy", () => {
    expect(memoryToolPresentation({ action: "delete", id: "memory-id" }, { ok: true, message: "Forgot memory: First visit." })).toEqual({
      label: "Forgot memory",
      description: "First visit.",
      failed: false,
    });
  });

  test("labels each change in the reader's language", () => {
    expect(
      memoryToolPresentation({ action: "add", content: "Ein Fakt" }, { ok: true, message: "Remembered: Ein Fakt" }, "de-DE"),
    ).toMatchObject({ label: "Gemerkt", description: "Ein Fakt" });
    expect(fetchFileErrorPresentation({}, "de")).toEqual({
      label: "Datei konnte nicht geladen werden",
      description: "Die verlinkte Datei konnte nicht in diesen Chat übernommen werden.",
    });
  });

  test("keeps failed updates visible", () => {
    expect(memoryToolPresentation({ action: "add", content: "A fact" }, { ok: false, message: "Memory is full." })).toEqual({
      label: "Memory not updated",
      description: "Memory is full.",
      failed: true,
    });
  });
});

describe("describeResponseEnd", () => {
  test("names how a response ended in the reader's language instead of raw codes", () => {
    expect(describeResponseEnd({ loopDoneReason: "stop", stopReason: "stop" }, "de")).toBe("Abgeschlossen");
    expect(describeResponseEnd({ loopDoneReason: "stop", stopReason: "stop" }, "en")).toBe("Completed");
    expect(describeResponseEnd({ loopDoneReason: "aborted", stopReason: "aborted" }, "de")).toBe("Gestoppt");
    expect(describeResponseEnd({ loopDoneReason: "max_turns", stopReason: "tool_use" }, "en")).toBe("Step limit reached");
  });

  test("adds the last message's stop only when it says more, and keeps unknown provider codes", () => {
    expect(describeResponseEnd({ loopDoneReason: "stop", stopReason: "max_tokens" }, "de")).toBe(
      "Abgeschlossen · Maximale Antwortlänge erreicht",
    );
    expect(describeResponseEnd({ loopDoneReason: null, stopReason: "stop" }, "en")).toBe("Completed");
    expect(describeResponseEnd({ loopDoneReason: "stop", stopReason: "content_filter" }, "en")).toBe("Completed · content_filter");
    expect(describeResponseEnd({ loopDoneReason: null, stopReason: "toString" }, "en")).toBe("toString");
    expect(describeResponseEnd({ loopDoneReason: null, stopReason: null }, "de")).toBe("Unbekannt");
  });
});

test("a failed or interrupted message never describes itself as Completed", () => {
  for (const [locale, failed, interrupted] of [
    ["en", "Failed", "Interrupted"],
    ["de", "Fehlgeschlagen", "Unterbrochen"],
  ]) {
    expect(describeResponseEnd({ loopDoneReason: "stop", stopReason: "error" }, locale!)).toBe(failed!);
    expect(describeResponseEnd({ loopDoneReason: "stop", stopReason: "interrupted" }, locale!)).toBe(interrupted!);
    expect(describeResponseEnd({ loopDoneReason: "error", stopReason: "error" }, locale!)).toBe(failed!);
  }
});

test("local file tool labels and icons match their user-visible actions", () => {
  const tools = [
    ["local_list", "List local files", "Lokale Dateien auflisten", "ti ti-folder"],
    ["local_read", "Read local file", "Lokale Datei lesen", "ti ti-file-text"],
    ["local_upload", "Upload local files", "Lokale Dateien hochladen", "ti ti-upload"],
    ["local_download", "Save to local folder", "In lokalen Ordner speichern", "ti ti-download"],
    ["local_write", "Write local file", "Lokale Datei schreiben", "ti ti-file-pencil"],
    ["local_move", "Move local files", "Lokale Dateien verschieben", "ti ti-arrows-move"],
    ["load_local_skill", "Load local Skill", "Lokalen Skill laden", "ti ti-book"],
  ] as const;
  for (const [name, en, de, icon] of tools) {
    expect(displayToolName(name, "en")).toBe(en);
    expect(displayToolName(name, "de")).toBe(de);
    expect(aiToolIcon(name)).toBe(icon);
  }
});
