import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { CompactContext, Message, Provider, ProviderRequest, StoreEntry, Usage } from "@k2b/nessi";
import { defineTool, nessi } from "@k2b/nessi";
import type { GenerateResult } from "@k2b/nessi/ai";
import { z } from "zod";
import { streamAnswer } from "./answer-stream.test-fixture";
import { createCloudCompactFn } from "./compaction";
import { aiConversations } from "./store";
import * as structuredRuns from "./structured-runs";

const usage: Usage = { input: 120, output: 30, total: 150 };
const entries: StoreEntry[] = Array.from({ length: 8 }, (_, index) => ({
  seq: index + 1,
  kind: "message",
  message:
    index % 2 === 0
      ? { role: "user", content: [{ type: "text", text: `Request ${index}` }] }
      : { role: "assistant", content: [{ type: "text", text: `Answer ${index}` }] },
}));

const setup = (force = false) => {
  const complete = mock<(request: ProviderRequest) => Promise<GenerateResult>>(async () => ({
    message: { role: "assistant", content: [{ type: "text", text: "Keep working on the request." }] },
    finishReason: "stop",
    usage,
  }));
  const record = spyOn(structuredRuns, "safelyRecordStructuredRun").mockResolvedValue(undefined);
  const compactMessages = spyOn(aiConversations, "compactMessages").mockResolvedValue(undefined);
  const provider: Provider = {
    name: "test",
    family: "openai-compatible",
    model: "test-summary-model",
    capabilities: { streaming: false, tools: false, images: false, thinking: false, usage: true },
    async *stream(request) {
      yield* streamAnswer(await complete(request));
    },
  };
  const context: CompactContext = {
    entries,
    signal: new AbortController().signal,
    store: { load: async () => entries, append: async () => undefined },
    provider,
    usage: { input: 0, output: 0, total: 0 },
    force,
    fillRatio: force ? 0.1 : 0.9,
  };
  const compact = createCloudCompactFn({
    conversationId: "test-conversation",
    modelId: "summary-profile",
    providerType: "openai-compatible",
    // The summary call is accounted on its own provider, apart from the loop's.
    provider,
    additionalInstructions: "",
    signal: new AbortController().signal,
    ...(force ? { keepRecentLoops: 1 } : {}),
  });
  return { compact, context, complete, record, compactMessages };
};

afterEach(() => mock.restore());

describe("compaction inference accounting", () => {
  test("summarizes result views without sending raw view blocks to the model", async () => {
    const { compact, context, complete } = setup(true);
    const history: StoreEntry[] = [
      { seq: 1, kind: "message", message: { role: "user", content: [{ type: "text", text: "List the items" }] } },
      {
        seq: 2,
        kind: "message",
        message: { role: "assistant", content: [{ type: "tool_call", id: "list", name: "catalog_list", args: {} }] },
      },
      {
        seq: 3,
        kind: "message",
        message: {
          role: "tool_result",
          callId: "list",
          name: "catalog_list",
          result: {
            data: { items: [{ label: "Count", value: 3 }] },
            view: { version: 1, blocks: [{ kind: "Stats", items: { from: ["items"] } }] },
          },
        },
      },
    ];
    await compact({ ...context, entries: history });
    const request = JSON.stringify(complete.mock.calls[0]?.[0]);
    expect(request).toContain("viewSummary");
    expect(request).toContain("Shown: stats (1)");
    expect(request).not.toContain('\\"blocks\\"');
    expect(history[2]).toMatchObject({ message: { result: { view: { version: 1 } } } });
  });

  for (const force of [false, true]) {
    test(`${force ? "manual" : "automatic"} compaction retains provider and reasoning metadata in the next model request`, async () => {
      const fixture = setup(force);
      const assistant: Message = {
        role: "assistant",
        provider: "anthropic",
        model: "fixture",
        stopReason: "stop",
        content: [
          { type: "thinking", thinking: "Recent plan", signature: "signed-reasoning" },
          { type: "thinking", thinking: "", redacted: "encrypted", details: [{ type: "reasoning.encrypted", data: "opaque", index: 0 }] },
          { type: "text", text: "Recent answer", signature: "signed-text" },
        ],
      };
      const original: StoreEntry[] = [...entries.slice(0, -1), { seq: 8, kind: "message", message: structuredClone(assistant) }];
      const snapshot = structuredClone(original);
      let history = original;
      fixture.compactMessages.mockImplementation(async ({ checkpointSeq, summary }) => {
        history = [{ seq: checkpointSeq, kind: "summary", message: summary }, ...history.filter((entry) => entry.seq > checkpointSeq)];
      });
      const store = {
        load: async () => history,
        append: async (message: Message) => {
          history.push({ seq: history.at(-1)!.seq + 1, kind: "message", message });
        },
      };
      await fixture.compact({ ...fixture.context, entries: original, store });
      expect(fixture.compactMessages).toHaveBeenCalledTimes(1);
      expect(fixture.compactMessages.mock.calls[0]?.[0].checkpointSeq).toBe(force ? 6 : 4);
      expect(history.slice(1)).toEqual(snapshot.slice(force ? 6 : 4));
      expect(JSON.stringify(fixture.complete.mock.calls[0]?.[0].messages)).not.toContain("Recent plan");
      const requests: ProviderRequest[] = [];
      const provider: Provider = {
        ...fixture.context.provider,
        capabilities: { ...fixture.context.provider.capabilities, streaming: true, thinking: true },
        async *stream(request) {
          requests.push(request);
          yield { type: "usage", usage: { input: 1, output: 1, total: 2 }, finishReason: "stop" };
        },
      };
      for await (const _event of nessi({ systemPrompt: "Test", store, provider, input: "Continue" })) {
      }
      expect(requests).toHaveLength(1);
      expect(requests[0]?.messages.slice(1, -1)).toEqual(snapshot.slice(force ? 6 : 4).map((entry) => entry.message));
      expect(requests[0]?.messages.at(-2)).toEqual(assistant);
      expect(original).toEqual(snapshot);
    });
  }

  test("Nessi compacts an oversized first tool result before requesting its second model turn", async () => {
    const fixture = setup();
    let history: StoreEntry[] = [];
    let seq = 0;
    fixture.compactMessages.mockImplementation(async ({ checkpointSeq, summary }) => {
      history = [{ seq: checkpointSeq, kind: "message", message: summary }, ...history.filter((entry) => entry.seq > checkpointSeq)];
    });
    let requests = 0;
    const provider: Provider = {
      ...fixture.context.provider,
      contextWindow: 1000,
      capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
      async *stream(request) {
        requests++;
        if (requests === 1) {
          yield { type: "block_start", blockId: "read", index: 0, kind: "tool_call", callId: "read", name: "read" };
          yield { type: "block_end", blockId: "read", index: 0, block: { type: "tool_call", id: "read", name: "read", args: {} } };
          yield { type: "usage", usage: { input: 20, output: 10, total: 30 }, finishReason: "tool_use" };
        } else {
          expect(fixture.compactMessages).toHaveBeenCalledTimes(1);
          expect(JSON.stringify(request.messages)).toContain("Conversation summary");
          expect(JSON.stringify(request.messages)).not.toContain("LARGE_FILE_PAYLOAD");
          yield { type: "block_start", blockId: "done", index: 0, kind: "text" };
          yield { type: "block_end", blockId: "done", index: 0, block: { type: "text", text: "Done" } };
          yield { type: "usage", usage: { input: 30, output: 2, total: 32 }, finishReason: "stop" };
        }
      },
    };
    const loop = nessi({
      provider,
      systemPrompt: "Analyze",
      input: "Read the file",
      maxTurns: 2,
      tools: [
        defineTool({ name: "read", description: "Read", inputSchema: z.object({}) }).server(async () => "LARGE_FILE_PAYLOAD".repeat(500)),
      ],
      compact: fixture.compact,
      store: {
        load: async () => history,
        append: async (message) => {
          history.push({ seq: ++seq, kind: "message", message });
        },
      },
    });
    for await (const _event of loop) {
      /* Drain the real Nessi event loop. */
    }
    expect(requests).toBe(2);
    expect(fixture.compactMessages.mock.calls[0]?.[0].checkpointSeq).toBe(3);
  });
  test("compacts completed tool rounds during the first user loop", async () => {
    const { compact, context, compactMessages } = setup();
    const firstLoop: StoreEntry[] = [
      { seq: 1, kind: "message", message: { role: "user", content: [{ type: "text", text: "Build the dashboard" }] } },
    ];
    for (let index = 0; index < 4; index++) {
      firstLoop.push({
        seq: firstLoop.length + 1,
        kind: "message",
        message: { role: "assistant", content: [{ type: "tool_call", id: `call-${index}`, name: "read_file", args: {} }] },
      });
      firstLoop.push({
        seq: firstLoop.length + 1,
        kind: "message",
        message: { role: "tool_result", callId: `call-${index}`, name: "read_file", result: "data" },
      });
    }
    await compact({ ...context, entries: firstLoop });
    expect(compactMessages.mock.calls[0]?.[0].checkpointSeq).toBe(5);
  });

  test("can summarize one oversized completed tool round before the second model request", async () => {
    const { compact, context, compactMessages } = setup();
    const firstLoop: StoreEntry[] = [
      { seq: 1, kind: "message", message: { role: "user", content: [{ type: "text", text: "Analyze all files" }] } },
      {
        seq: 2,
        kind: "message",
        message: { role: "assistant", content: [{ type: "tool_call", id: "read", name: "read_file", args: {} }] },
      },
      { seq: 3, kind: "message", message: { role: "tool_result", callId: "read", name: "read_file", result: "large result" } },
    ];
    await compact({ ...context, entries: firstLoop, force: true });
    expect(compactMessages.mock.calls[0]?.[0].checkpointSeq).toBe(3);
  });

  test("can recover context pressure after just two rounds in the first loop", async () => {
    const { compact, context, compactMessages } = setup();
    const firstLoop: StoreEntry[] = [
      { seq: 1, kind: "message", message: { role: "user", content: [{ type: "text", text: "Build" }] } },
      {
        seq: 2,
        kind: "message",
        message: { role: "assistant", content: [{ type: "tool_call", id: "read", name: "read_file", args: {} }] },
      },
      { seq: 3, kind: "message", message: { role: "tool_result", callId: "read", name: "read_file", result: "large data" } },
      { seq: 4, kind: "message", message: { role: "assistant", content: [{ type: "text", text: "Continue analysis" }] } },
    ];
    await compact({ ...context, entries: firstLoop, force: true });
    expect(compactMessages.mock.calls[0]?.[0].checkpointSeq).toBe(3);
  });

  test("never archives an unanswered tool call across the split", async () => {
    const { compact, context, complete } = setup();
    const firstLoop: StoreEntry[] = [
      { seq: 1, kind: "message", message: { role: "user", content: [{ type: "text", text: "Build" }] } },
      {
        seq: 2,
        kind: "message",
        message: { role: "assistant", content: [{ type: "tool_call", id: "pending", name: "code_run", args: {} }] },
      },
      ...[3, 4, 5].map((seq) => ({
        seq,
        kind: "message" as const,
        message: { role: "assistant" as const, content: [{ type: "text" as const, text: "Working" }] },
      })),
    ];
    expect(compact({ ...context, entries: firstLoop, force: true })).toBeNull();
    expect(complete).not.toHaveBeenCalled();
  });

  for (const force of [false, true]) {
    test(`${force ? "manual" : "automatic"} compaction records inference usage once`, async () => {
      const { compact, context, complete, record, compactMessages } = setup(force);
      await compact(context);
      expect(complete).toHaveBeenCalledTimes(1);
      expect(record).toHaveBeenCalledTimes(1);
      expect(record.mock.calls[0]?.[0]).toEqual({
        task: "chat-compaction",
        attribution: { conversationId: "test-conversation", turnId: undefined },
        appId: "core",
        modelId: "summary-profile",
        providerModel: "test-summary-model",
        status: "ok",
        durationMs: expect.any(Number),
        usage,
      });
      expect(compactMessages).toHaveBeenCalledTimes(1);
    });
  }

  test("optional compaction below the threshold incurs no inference or usage record", async () => {
    const { compact, context, complete, record, compactMessages } = setup();
    expect(compact({ ...context, fillRatio: 0.5 })).toBeNull();
    expect(complete).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
    expect(compactMessages).not.toHaveBeenCalled();
  });

  test("summary persistence failure preserves one successful inference charge", async () => {
    const { compact, context, complete, record, compactMessages } = setup(true);
    compactMessages.mockImplementation(async () => {
      expect(record).toHaveBeenCalledTimes(1);
      throw new Error("summary write failed");
    });
    await expect(compact(context)).rejects.toThrow("summary write failed");
    expect(complete).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]?.[0]).toMatchObject({ status: "ok", usage });
  });

  test("provider failure records model and failure metadata without fabricated usage", async () => {
    const { compact, context, complete, record, compactMessages } = setup(true);
    complete.mockRejectedValue(new Error("provider unavailable"));
    await expect(compact(context)).rejects.toThrow("provider unavailable");
    expect(record).toHaveBeenCalledTimes(1);
    expect(record.mock.calls[0]?.[0]).toEqual({
      task: "chat-compaction",
      attribution: { conversationId: "test-conversation", turnId: undefined },
      appId: "core",
      modelId: "summary-profile",
      providerModel: "test-summary-model",
      status: "failed",
      durationMs: expect.any(Number),
      error: "provider unavailable",
    });
    expect(compactMessages).not.toHaveBeenCalled();
  });

  test("an optional automatic compaction whose model call fails is skipped and the turn keeps its history", async () => {
    const { compact, context, complete, record, compactMessages } = setup(false);
    const error = new Error("provider unavailable");
    complete.mockRejectedValue(error);
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    await expect(compact(context)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith("Skipped optional AI context compaction", error);
    expect(compactMessages).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", error: error.message }));
  });
});

for (const finishReason of ["error", "interrupted", "aborted", "max_tokens", "tool_use"] as const)
  test(`a ${finishReason} compaction response never replaces provider history`, async () => {
    const fixture = setup(true);
    fixture.complete.mockResolvedValue({
      message: { role: "assistant", content: [{ type: "text", text: "Incomplete summary" }], stopReason: finishReason },
      finishReason,
      usage,
    });
    await expect(fixture.compact(fixture.context)).rejects.toThrow();
    expect(fixture.compactMessages).not.toHaveBeenCalled();
    expect(fixture.record).toHaveBeenCalledTimes(1);
    expect(fixture.record).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", usage }));
  });

test("compaction persists only summary text without reasoning", async () => {
  const fixture = setup(true);
  fixture.complete.mockResolvedValue({
    message: {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "secret plan", signature: "s" },
        { type: "text", text: "Real summary" },
      ],
    },
    finishReason: "stop",
    usage,
  });
  await fixture.compact(fixture.context);
  expect(fixture.compactMessages).toHaveBeenCalledTimes(1);
  expect(fixture.compactMessages.mock.calls[0]?.[0].summary).toMatchObject({
    role: "assistant",
    content: [{ type: "text", text: "Conversation summary:\nReal summary" }],
  });
});

test("thinking-only compaction leaves provider history unchanged", async () => {
  const fixture = setup(true);
  fixture.complete.mockResolvedValue({
    message: { role: "assistant", content: [{ type: "thinking", thinking: "secret plan", signature: "s" }] },
    finishReason: "stop",
    usage,
  });
  await expect(fixture.compact(fixture.context)).rejects.toThrow();
  expect(fixture.compactMessages).not.toHaveBeenCalled();
  expect(fixture.record).toHaveBeenCalledTimes(1);
  expect(fixture.record).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", usage }));
});

test("an empty summary fails visibly without replacing history", async () => {
  const fixture = setup(true);
  fixture.complete.mockResolvedValue({
    message: { role: "assistant", content: [{ type: "text", text: "  " }] },
    finishReason: "stop",
    usage,
  });
  await expect(fixture.compact(fixture.context)).rejects.toThrow();
  expect(fixture.compactMessages).not.toHaveBeenCalled();
  expect(fixture.record).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", usage }));
});

test("the loop compaction signal cancels the summarizer without replacing history", async () => {
  const fixture = setup(true);
  const controller = new AbortController();
  fixture.complete.mockImplementation(async (request) => {
    expect(request.signal?.aborted).toBe(false);
    controller.abort(new Error("Compaction cancelled"));
    expect(request.signal?.aborted).toBe(true);
    return { message: { role: "assistant", content: [{ type: "text", text: "Late summary" }] }, finishReason: "stop", usage };
  });
  await expect(fixture.compact({ ...fixture.context, signal: controller.signal })).rejects.toThrow("Compaction cancelled");
  expect(fixture.compactMessages).not.toHaveBeenCalled();
});
