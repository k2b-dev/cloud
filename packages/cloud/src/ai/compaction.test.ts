import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { compact, memoryStore, nessi, type Provider, type ProviderRequest, type Usage } from "@k2b/nessi";
import type { GenerateResult } from "@k2b/nessi/ai";
import { streamAnswer } from "./answer-stream.test-fixture";
import { createCloudCompaction } from "./compaction";
import * as structuredRuns from "./structured-runs";

const usage: Usage = { input: 120, output: 30, total: 150 };
const summary: GenerateResult = {
  message: {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "private calculations" },
      { type: "text", text: "Check the invoice." },
    ],
  },
  finishReason: "stop",
  usage,
};

const setup = (additionalInstructions = "Keep all invoice numbers.") => {
  const complete = mock<(request: ProviderRequest) => Promise<GenerateResult>>(async () => summary);
  const record = spyOn(structuredRuns, "safelyRecordStructuredRun").mockResolvedValue(undefined);
  const provider: Provider = {
    name: "test",
    family: "openai-compatible",
    model: "test-summary-model",
    contextWindow: 128_000,
    capabilities: { streaming: true, tools: false, images: false, thinking: false, usage: true },
    async *stream(request) {
      yield* streamAnswer(await complete(request));
    },
  };
  const chat = mock<(request: ProviderRequest) => Promise<GenerateResult>>(async () => ({
    message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
    usage: { input: 10, output: 2, total: 12 },
    finishReason: "stop",
  }));
  const main: Provider = {
    ...provider,
    model: "conversation",
    contextWindow: 4_096,
    async *stream(request) {
      yield* streamAnswer(await chat(request));
    },
  };
  const store = memoryStore();
  const controller = new AbortController();
  const compaction = createCloudCompaction({
    modelId: "summary-profile",
    providerType: "openai-compatible",
    provider,
    additionalInstructions,
  });
  const seed = async (size = 20_000) => {
    await store.append({ role: "user", content: ["Prepare the report."] });
    await store.append({ role: "assistant", content: [{ type: "text", text: "x".repeat(size) }] });
    await store.append({ role: "user", content: ["Latest instruction"] });
  };
  const run = async (automatic = false) => {
    const options = { store, provider: main, context: { compaction: compaction.resolve, keepRecentRatio: 0 }, signal: controller.signal };
    const operation = automatic ? nessi(options) : compact(options);
    for await (const event of operation) {
      if (event.type === "compaction_end") await compaction.record("chat", "turn", event);
      if (event.type === "loop_end") return event;
    }
    throw new Error("Missing loop end");
  };
  return { complete, record, seed, run, store, chat, controller };
};

afterEach(() => mock.restore());

for (const automatic of [true, false]) {
  test(`${automatic ? "automatic" : "manual"} compaction keeps the newest request and accounts for exactly one summary`, async () => {
    const f = setup();
    await f.seed(100_000);
    const end = await f.run(automatic);
    expect(end.reason).toBe("stop");
    expect(f.complete).toHaveBeenCalledTimes(1);
    expect(f.record).toHaveBeenCalledTimes(1);
    expect(f.record).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "ok",
        usage,
        modelId: "summary-profile",
        providerModel: "test-summary-model",
        attribution: { conversationId: "chat", turnId: "turn" },
      }),
    );
    const request = f.complete.mock.calls[0]?.[0];
    expect(request?.systemPrompt).toContain("Keep all invoice numbers.");
    expect(request?.maxOutputTokens).toBe(1024);
    expect(JSON.stringify(request?.messages)).not.toContain("Latest instruction");
    expect(JSON.stringify(request?.messages).length).toBeLessThan(60_000);
    const active = await f.store.load();
    expect(active[0]).toMatchObject({
      kind: "summary",
      seq: 2,
      message: { role: "assistant", content: [{ type: "text", text: "Earlier conversation summary:\nCheck the invoice." }] },
    });
    expect(active[1]).toMatchObject({ seq: 3, message: { role: "user", content: ["Latest instruction"] } });
    expect(JSON.stringify(active)).not.toContain("private calculations");
    if (automatic) {
      expect(end).toMatchObject({ aggregate: { usage: { input: 130, output: 32, total: 162 }, compactions: [{ applied: true, usage }] } });
      expect(f.chat).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(f.chat.mock.calls[0]?.[0].messages)).toContain("Check the invoice.");
    } else {
      expect(end).toMatchObject({ result: { applied: true, entriesBefore: 3, entriesAfter: 2, usage } });
      expect(f.chat).not.toHaveBeenCalled();
    }
  });
}

test("a first task retains its exact instructions and steering across a cut between completed batches", async () => {
  const f = setup();
  const task = { role: "user" as const, content: ["Find receipts"] };
  const correction = { role: "user" as const, content: ["Only this quarter"] };
  await f.store.append(task);
  const batch = async (id: string) => {
    await f.store.append({ role: "assistant", content: [{ type: "tool_call", name: "list", id, args: {} }] });
    await f.store.append({ role: "tool_result", name: "list", callId: id, result: "x".repeat(12_000) });
  };
  await batch("first");
  await f.store.append(correction, { steering: true });
  await batch("second");
  expect(await f.run()).toMatchObject({ result: { applied: true } });
  expect(await f.store.load()).toMatchObject([
    { kind: "summary", seq: 4, retained: [task, correction] },
    { seq: 5, message: { role: "assistant" } },
    { seq: 6, message: { role: "tool_result", callId: "second" } },
  ]);
  await batch("third");
  expect(await f.run()).toMatchObject({ result: { applied: true } });
  expect((await f.store.load())[0]).toMatchObject({ kind: "summary", seq: 6, retained: [task, correction] });
});

test("no safe boundary across unfinished parallel tool calls leaves the full history intact", async () => {
  const f = setup();
  await f.store.append({ role: "user", content: ["Check"] });
  await f.store.append({
    role: "assistant",
    content: ["a", "b"].map((id) => ({ type: "tool_call" as const, name: "read", id, args: {} })),
  });
  await f.store.append({ role: "tool_result", callId: "a", name: "read", result: "x".repeat(8_000) });
  expect(await f.run()).toMatchObject({ result: { applied: false, entriesAfter: 3 } });
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.record).not.toHaveBeenCalled();
});

test("short chats below threshold skip the summary request and its accounting", async () => {
  const f = setup();
  await f.seed(100);
  await f.run(true);
  expect(f.chat).toHaveBeenCalledTimes(1);
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.record).not.toHaveBeenCalled();
});

test("an oversized organization prompt leaves no room for a transcript and makes no provider request", async () => {
  const f = setup("X".repeat(65_000));
  await f.seed();
  expect(await f.run()).toMatchObject({ reason: "error", result: { applied: false } });
  expect(f.complete).not.toHaveBeenCalled();
  expect(f.record).not.toHaveBeenCalled();
});

for (const finishReason of ["error", "interrupted", "aborted", "max_tokens", "tool_use"] as const) {
  test(`a ${finishReason} summary never replaces history and still counts reported usage`, async () => {
    const f = setup();
    await f.seed();
    f.complete.mockResolvedValue({ ...summary, finishReason });
    expect(await f.run()).toMatchObject({ reason: "error", result: { applied: false } });
    expect(f.record).toHaveBeenCalledTimes(1);
    expect(f.record).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", usage }));
    expect(await f.store.load()).toHaveLength(3);
  });
}

for (const content of [[], [{ type: "thinking" as const, thinking: "private" }], [{ type: "text" as const, text: "   " }]]) {
  test(`a summary without usable text (${content[0]?.type ?? "empty"}) fails before archive`, async () => {
    const f = setup();
    await f.seed();
    f.complete.mockResolvedValue({ ...summary, message: { role: "assistant", content } });
    expect(await f.run()).toMatchObject({ reason: "error", result: { applied: false } });
    expect(await f.store.load()).toHaveLength(3);
  });
}

test("provider failure records a failed attempt without inventing token usage", async () => {
  const f = setup();
  await f.seed();
  f.complete.mockRejectedValue(new Error("provider unavailable"));
  expect(await f.run()).toMatchObject({ reason: "error", result: { applied: false } });
  expect(f.record).toHaveBeenCalledTimes(1);
  expect(f.record.mock.calls[0]?.[0]).toMatchObject({ status: "failed", providerModel: "test-summary-model" });
  expect(f.record.mock.calls[0]?.[0].usage).toBeUndefined();
  expect(await f.store.load()).toHaveLength(3);
});

test("a rejected checkpoint keeps the inference charge without recording a successful cut", async () => {
  const f = setup();
  await f.seed();
  spyOn(f.store, "append").mockRejectedValue(new Error("Lease expired"));
  expect(await f.run()).toMatchObject({ reason: "error", result: { applied: false, usage } });
  expect(f.record).toHaveBeenCalledTimes(1);
  expect(f.record).toHaveBeenCalledWith(expect.objectContaining({ status: "failed", usage }));
  expect(await f.store.load()).toHaveLength(3);
});

test("an abort reaches the summary provider and prevents the checkpoint", async () => {
  const f = setup();
  await f.seed();
  f.complete.mockImplementation(async (request) => {
    f.controller.abort();
    expect(request.signal?.aborted).toBe(true);
    return summary;
  });
  expect(await f.run()).toMatchObject({ reason: "aborted", result: { applied: false } });
  expect(f.complete).toHaveBeenCalledTimes(1);
  expect(await f.store.load()).toHaveLength(3);
});
