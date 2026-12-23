import { expect, setSystemTime, spyOn, test } from "bun:test";
import { defineTool, type LoopAggregate, memoryStore, nessi, type Provider, type ProviderEvent } from "@k2b/nessi";
import { complete, RequestBlockedError } from "@k2b/nessi/ai";
import { z } from "zod";
import { AiBackgroundCostError, type AiCallContext, type AiCallDetails, type AiCallStatus, type AiCallUsage } from "./inference-calls";
import { withProviderErrors } from "./provider-errors";
import { AiProviderAdmissionError, blockedAiCall, inferenceProvider } from "./quota-provider";
import type { AiModelProfile } from "./types";

const profile: AiModelProfile = {
  modelId: "a",
  providerId: "a",
  variantLabel: "Standard",
  description: "",
  icon: { kind: "provider" },
  showInPicker: true,
  id: "a",
  label: "A",
  provider: "openai",
  model: "a",
  enabled: true,
  capabilities: [],
  dataBoundary: "hosted",
  pricing: { inputPerMillion: 1, outputPerMillion: 2 },
};
const request = { messages: [] };
const pricedUsage = { input: 8, output: 2, total: 10, cost: { amount: 0.000012, currency: "EUR" } };
const refusedUsage = { input: 0, output: 0, total: 0 };
const event: ProviderEvent = { type: "usage", usage: { input: 8, output: 2, total: 10 } };
function fixture(events: ProviderEvent[]) {
  const booked: {
    usage: AiCallUsage | undefined;
    status: AiCallStatus;
    details?: AiCallDetails;
  }[] = [];
  const contexts: (AiCallContext & { requestId: string })[] = [];
  const observed: (AiCallUsage | undefined)[] = [];
  let calls = 0;
  const provider: Provider = {
    name: "fixture",
    family: "openai-compatible",
    model: "fixture",
    capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
    async *stream() {
      calls++;
      yield* events;
    },
  };
  const lifecycle = {
    begin: async (
      _profile: AiModelProfile,
      context: AiCallContext & { requestId: string },
      _inputTokens?: number,
      _requestedOutput?: number,
      _unmeasuredInput?: boolean,
    ) => {
      contexts.push(context);
      return { id: crypto.randomUUID(), maxOutputTokens: 100 };
    },
    finish: async (_id: string, usage: AiCallUsage | undefined, status: AiCallStatus, details?: AiCallDetails) => {
      booked.push({ usage, status, details });
    },
    heartbeat: async (_id: string) => {},
  };
  const wrap = () =>
    inferenceProvider(
      withProviderErrors(provider),
      profile,
      {
        kind: "chat",
        task: "chat",
        onUsage: (usage) => {
          observed.push(usage);
        },
      },
      lifecycle,
    );
  return {
    provider,
    lifecycle,
    wrap,
    booked,
    observed,
    contexts,
    get calls() {
      return calls;
    },
  };
}
const drain = async (provider: Provider) => {
  for await (const _ of provider.stream(request)) {
  }
};

test("usage snapshots count once", async () => {
  const f = fixture([event, event]);
  await drain(f.wrap());
  expect(f.booked.map((b) => b.usage)).toEqual([pricedUsage]);
  expect(f.contexts.map((c) => c.kind)).toEqual(["chat"]);
  expect(f.observed).toEqual(f.booked.map((b) => b.usage));
});
test("every actual model call is recorded separately", async () => {
  const f = fixture([event]);
  const p = f.wrap();
  await complete(p, request);
  await complete(p, request);
  expect(f.calls).toBe(2);
  expect(f.booked).toHaveLength(2);
});
test("rejected admission never invokes provider", async () => {
  const f = fixture([event]);
  f.lifecycle.begin = async () => {
    throw new AiBackgroundCostError();
  };
  await expect(drain(f.wrap())).rejects.toBeInstanceOf(RequestBlockedError);
  expect(f.calls).toBe(0);
  expect(f.observed).toEqual([]);
});
test("accounting completion failure never retries successful inference", async () => {
  const f = fixture([event]);
  f.lifecycle.finish = async () => {
    throw new Error("database unavailable");
  };
  await drain(f.wrap());
  expect(f.calls).toBe(1);
  expect(f.observed).toEqual([pricedUsage]);
});
test("a lost acknowledgement retries settlement once with the same call and usage", async () => {
  const f = fixture([event]);
  const ids: string[] = [];
  f.lifecycle.finish = async (id, usage) => {
    ids.push(id);
    expect(usage).toEqual(pricedUsage);
    if (ids.length === 1) throw new Error("reply lost");
  };
  await drain(f.wrap());
  expect(ids).toHaveLength(2);
  expect(ids[0]).toBe(ids[1]);
  expect(f.calls).toBe(1);
  expect(f.observed).toEqual([pricedUsage]);
});
test("observer failure cannot change inference or book it twice", async () => {
  const f = fixture([event]);
  await drain(
    inferenceProvider(
      f.provider,
      profile,
      {
        kind: "chat",
        task: "chat",
        onUsage: () => {
          throw new Error("observer");
        },
      },
      f.lifecycle,
    ),
  );
  expect(f.calls).toBe(1);
  expect(f.booked).toHaveLength(1);
});
test("consumer return preserves already reported usage", async () => {
  const f = fixture([event, event]);
  for await (const _ of f.wrap().stream(request)) break;
  expect(f.booked[0]?.usage).toEqual(pricedUsage);
});
test("known context rejection costs zero and permits compaction", async () => {
  const f = fixture([{ type: "issue", issue: { kind: "provider_error", message: "context", contextOverflow: true, retryable: false } }]);
  await drain(f.wrap());
  expect(f.booked[0]?.usage).toEqual(refusedUsage);
});
test("a request the provider refused costs nothing; one without any measurements may have been processed", async () => {
  for (const [report, usage] of [
    [{ status: 429 }, refusedUsage],
    [{ connectionCode: "ECONNREFUSED" }, refusedUsage],
    [{ status: 502 }, undefined],
  ] as const) {
    const f = fixture([]);
    f.provider.stream = async function* (request) {
      // nessi reports the settled request before the error reaches its caller.
      request.onTransport?.({ startedAt: Date.now(), ...("status" in report ? { headersAt: Date.now() } : {}), ...report });
      yield { type: "issue", issue: { kind: "provider_error", message: "rejected", retryable: true } };
    };
    await drain(f.wrap());
    expect(f.booked[0]?.usage).toEqual(usage);
  }
});
test("normal missing or synthetic zero usage remains unknown", async () => {
  for (const events of [[], [{ type: "usage" as const, usage: { input: 0, output: 0, total: 0 } }]]) {
    const f = fixture(events);
    await drain(f.wrap());
    expect(f.booked[0]?.usage).toBeUndefined();
    expect(f.observed).toEqual([undefined]);
  }
});
test("early return estimates partial output including final-only tool blocks", async () => {
  const f = fixture([
    { type: "block_end", blockId: "tool", index: 0, block: { type: "tool_call", id: "call", name: "search", args: { query: "weather" } } },
  ]);
  for await (const _ of f.wrap().stream(request)) break;
  expect(f.booked[0]?.usage?.estimated).toBe(true);
  expect(f.booked[0]!.usage!.output).toBeGreaterThan(0);
});
test("a stream exception without any delivery signal has unknown usage", async () => {
  const f = fixture([]);
  f.provider.stream = async function* () {
    throw new Error("timeout");
  };
  await expect(complete(f.wrap(), { messages: [], systemPrompt: "S".repeat(100) })).rejects.toThrow("AI provider request failed.");
  expect(f.booked).toHaveLength(1);
  expect(f.booked[0]).toMatchObject({ status: "failed", usage: undefined });
  expect(f.observed).toEqual(f.booked.map((b) => b.usage));
});
test("chunking does not change estimates and encoded file data is excluded", async () => {
  const failure: ProviderEvent = { type: "issue", issue: { kind: "provider_error", message: "lost", retryable: true } };
  const a = fixture([{ type: "block_delta", blockId: "a", delta: "hello world" }, failure]);
  const b = fixture([...Array.from("hello world", (delta) => ({ type: "block_delta" as const, blockId: "a", delta })), failure]);
  // Timing details derive from Date.now(); a frozen clock makes both runs comparable as a whole.
  setSystemTime(new Date("2026-01-01T00:00:00Z"));
  try {
    for (const f of [a, b])
      for await (const _ of f.wrap().stream({
        messages: [{ role: "user", content: [{ type: "file", data: "A".repeat(f === a ? 100000 : 4), mediaType: "image/png" }] }],
        systemPrompt: "S".repeat(400),
      })) {
      }
  } finally {
    setSystemTime();
  }
  expect(a.booked).toEqual(b.booked);
  expect(a.booked[0]!.usage!.output).toBe(3);
  // Nessi budgets a fixed image allowance, independent of the encoded payload.
  expect(a.booked[0]!.usage!.input).toBeGreaterThan(100);
});
test("arguments a lost connection cut off while previewed are charged, and a final call is not charged twice", async () => {
  const failure: ProviderEvent = { type: "issue", issue: { kind: "provider_error", message: "lost", retryable: true } };
  const preview = (delta: string): ProviderEvent => ({ type: "tool_args_delta", callId: "call", name: "code_write", delta });
  const cut = fixture([preview('{"content":"'), preview("x".repeat(388)), failure]);
  await drain(cut.wrap());
  expect(cut.booked[0]?.usage).toMatchObject({ estimated: true, output: 100 });
  // The final call's block repeats the arguments; stopped before its end, they still count once.
  const json = JSON.stringify({ content: "x".repeat(386) });
  const final = fixture([
    preview(json.slice(0, 12)),
    preview(json.slice(12)),
    { type: "block_start", blockId: "tool", index: 0, kind: "tool_call", callId: "call", name: "code_write" },
    { type: "block_delta", blockId: "tool", delta: json },
    failure,
  ]);
  await drain(final.wrap());
  expect(final.booked[0]?.usage?.output).toBe(Math.ceil(json.length / 4));
  // Without previews the same delta is the only measurement. Text blocks always survive.
  const unpreviewed = fixture([
    { type: "block_start", blockId: "tool", index: 0, kind: "tool_call", callId: "call", name: "code_write" },
    { type: "block_delta", blockId: "tool", delta: json },
    failure,
  ]);
  await drain(unpreviewed.wrap());
  expect(unpreviewed.booked[0]?.usage).toEqual(final.booked[0]?.usage);
  const completed = fixture([
    preview(json),
    { type: "block_start", kind: "tool_call", blockId: "tool", index: 0, callId: "call", name: "code_write" },
    { type: "block_delta", blockId: "tool", delta: json },
    { type: "block_end", blockId: "tool", index: 0, block: { type: "tool_call", id: "call", name: "code_write", args: JSON.parse(json) } },
    { type: "block_delta", blockId: "text", delta: "done" },
  ]);
  const seen = [];
  for await (const event of completed.wrap().stream(request)) seen.push(event.type);
  expect(seen).toEqual(["tool_args_delta", "block_start", "block_end", "block_delta", "usage"]);
  expect(completed.booked[0]?.usage?.output).toBe(Math.ceil((json.length + "code_write".length + 4) / 4));
  // Stopped right after the final block started, the previews still count.
  const started = fixture([
    preview(json),
    { type: "block_start", blockId: "tool", index: 0, kind: "tool_call", callId: "call", name: "code_write" },
  ]);
  for await (const event of started.wrap().stream(request)) if (event.type === "block_start") break;
  expect(started.booked[0]?.usage).toMatchObject({ estimated: true, output: Math.ceil(json.length / 4) });
});
test("an aborted stream without delivery or measurement stays unknown", async () => {
  const f = fixture([{ type: "usage", usage: { input: 0, output: 0, total: 0 }, finishReason: "aborted" }]);
  await drain(f.wrap());
  expect(f.booked[0]?.usage).toBeUndefined();
  expect(f.booked[0]?.status).toBe("aborted");
});

test("unrestricted admission preserves undefined provider output defaults", async () => {
  const f = fixture([event]);
  f.provider.contextWindow = 200_000;
  const observed: (number | undefined)[] = [];
  f.provider.stream = async function* (request) {
    observed.push(request.maxOutputTokens);
    yield event;
  };
  const wrapped = inferenceProvider(
    f.provider,
    profile,
    { kind: "background", task: "default" },
    {
      ...f.lifecycle,
      begin: async (_profile, _context, _input, requested) => ({ id: crypto.randomUUID(), maxOutputTokens: requested }),
    },
  );
  await drain(wrapped);
  for await (const _ of wrapped.stream({ messages: [], maxOutputTokens: 123 })) {
  }
  expect(observed).toEqual([undefined, 123]);
});

test("a real loop stops on a blocked attempt without use, retry or provider diagnostics", async () => {
  const f = fixture([event]);
  let admissions = 0;
  f.lifecycle.begin = async () => {
    admissions++;
    throw new AiBackgroundCostError();
  };
  let reason: string | undefined;
  for await (const event of nessi({ systemPrompt: "Test", provider: f.wrap(), store: memoryStore(), input: "Hello" })) {
    if (event.type === "loop_end") {
      reason = event.reason;
      if (event.reason === "blocked") {
        expect(event.meta).toEqual({ reason: "ai_background_cost_stop" });
        expect(blockedAiCall(event.meta)).toBeInstanceOf(AiBackgroundCostError);
      }
    }
  }
  expect(reason).toBe("blocked");
  expect(admissions).toBe(1);
  expect(f.calls).toBe(0);
  expect(f.booked).toHaveLength(0);
  expect(blockedAiCall({ reason: "secret", message: "PRIVATE" }).message).not.toContain("PRIVATE");
});

test("a technical turn limit caps the model output", async () => {
  const f = fixture([event]);
  f.provider.contextWindow = 131_072;
  f.provider.capabilities.thinking = true;
  const sent: (number | undefined)[] = [];
  const requestedLimits: number[] = [];
  f.provider.stream = async function* (request) {
    sent.push(request.maxOutputTokens);
    yield event;
  };
  const wrapped = inferenceProvider(
    f.provider,
    { ...profile, outputTokenLimit: 65_536 },
    { kind: "chat", task: "chat" },
    {
      ...f.lifecycle,
      begin: async (_profile, _context, _input, requested) => {
        requestedLimits.push(requested!);
        return { id: crypto.randomUUID(), maxOutputTokens: Math.min(requested!, 50_000) };
      },
    },
  );
  await drain(wrapped);
  expect(requestedLimits).toEqual([65_536]);
  expect(sent).toEqual([50_000]);
});
test("a provider timeout is retained as the call's error and is not a cancellation", async () => {
  const f = fixture([
    {
      type: "issue",
      issue: { kind: "timeout", scope: "provider_first_byte", message: "SSE stream first byte timeout after 60000ms.", retryable: true },
    },
  ]);
  await drain(f.wrap());
  expect(f.booked[0]).toMatchObject({
    status: "failed",
    details: { error: "AI provider request timed out.", cancelled: false },
  });
  expect(f.booked[0]!.details!.requestStartedAt).toBeGreaterThan(0);
});
test("a caller abort is recorded as aborted without an error", async () => {
  const controller = new AbortController();
  const f = fixture([{ type: "block_delta", blockId: "a", delta: "partial" }]);
  f.provider.stream = async function* (request) {
    yield { type: "block_delta", blockId: "a", delta: "partial" };
    controller.abort();
    request.signal?.throwIfAborted();
  };
  await expect(
    (async () => {
      for await (const _ of f.wrap().stream({ ...request, signal: controller.signal })) {
      }
    })(),
  ).rejects.toThrow();
  expect(f.booked[0]).toMatchObject({ status: "aborted", details: { error: null, cancelled: true } });
  expect(f.booked[0]!.usage!.estimated).toBe(true);
});
test("a thrown provider error uses fixed text and keeps the timing of the first visible block", async () => {
  const f = fixture([]);
  f.provider.stream = async function* () {
    yield { type: "block_start", blockId: "a", index: 0, kind: "text" };
    yield { type: "block_delta", blockId: "a", delta: "partial" };
    throw new Error("openai-compatible connection failed: socket hang up");
  };
  await expect(drain(f.wrap())).rejects.toThrow("AI provider request failed.");
  expect(f.booked[0]).toMatchObject({
    status: "failed",
    details: { error: "AI provider request failed.", cancelled: false },
  });
  expect(f.booked[0]!.details!.firstBlockMs).toBeGreaterThanOrEqual(0);
});

test("a provider-stopped stream records a failure detail while preserving measured usage once", async () => {
  const f = fixture([event, { ...event, finishReason: "error" }]);
  await drain(f.wrap());
  expect(f.booked).toHaveLength(1);
  expect(f.booked[0]).toMatchObject({
    usage: { input: 8, output: 2 },
    status: "failed",
    details: { error: "The provider finished with error." },
  });
});

for (const ending of ["provider_stop", "provider_error", "abort"] as const)
  test(`${ending}: a real loop accounts reported failed-turn usage exactly once`, async () => {
    const controller = new AbortController();
    const f = fixture([]);
    f.provider.stream = async function* () {
      yield { type: "block_start", blockId: "text", index: 0, kind: "text" };
      yield { type: "block_end", blockId: "text", index: 0, block: { type: "text", text: "Partial" } };
      yield {
        type: "usage",
        usage: { input: 8, output: 2, total: 10 },
        finishReason: ending === "provider_stop" ? "error" : undefined,
      };
      if (ending === "provider_error")
        yield { type: "issue", issue: { kind: "provider_error", retryable: false, message: "connection lost" } };
      if (ending === "abort") {
        controller.abort();
        controller.signal.throwIfAborted();
      }
    };
    const store = memoryStore();
    let aggregate: LoopAggregate | undefined;
    let turnEnds = 0;
    let reason: string | undefined;
    for await (const event of nessi({
      systemPrompt: "Test",
      provider: f.wrap(),
      store,
      input: "Hello",
      signal: controller.signal,
    })) {
      if (event.type === "turn_end") {
        turnEnds++;
        expect(event.message.stopReason).toBe(ending === "abort" ? "interrupted" : "error");
      }
      if (event.type === "loop_end") {
        aggregate = event.aggregate;
        reason = event.reason;
      }
    }
    expect(turnEnds).toBe(1);
    expect(reason).toBe(ending === "abort" ? "aborted" : "error");
    expect(aggregate?.usage).toEqual(pricedUsage);
    expect(aggregate?.assistantMessageCount).toBe(1);
    expect(f.booked).toHaveLength(1);
    expect(f.booked[0]).toMatchObject({ usage: { input: 8, output: 2 }, status: ending === "abort" ? "aborted" : "failed" });
    const history = await store.load();
    expect(history.filter((entry) => entry.message.role === "assistant")).toHaveLength(1);
    expect(history.at(-1)?.message).toMatchObject({ stopReason: ending === "abort" ? "interrupted" : "error" });
  });

test("dispatch admission rejection costs zero without estimated usage", async () => {
  const f = fixture([]);
  const rejection = new AiProviderAdmissionError("Access revoked before dispatch");
  f.provider.stream = async function* () {
    throw rejection;
  };
  // The trusted dispatch guard wraps an already normalized adapter, as in openai-api.ts.
  const guarded = inferenceProvider(f.provider, profile, { kind: "chat", task: "chat" }, f.lifecycle);
  await expect(drain(guarded)).rejects.toBe(rejection);
  expect(f.booked.map((booking) => booking.usage)).toEqual([refusedUsage]);
  expect(f.booked.every((booking) => booking.status === "failed")).toBe(true);
  expect(f.calls).toBe(0);
});

test("measured cache reads survive provider accounting snapshots; malformed cache counts never undercharge", async () => {
  for (const cacheRead of [6, 0, 9, -1, 1.5, NaN]) {
    const f = fixture([{ type: "usage", usage: { input: 8, output: 2, total: 10, cacheRead } }]);
    await drain(f.wrap());
    expect(f.booked[0]?.usage).toEqual({ ...pricedUsage, ...([6, 0].includes(cacheRead) ? { cacheRead } : { cost: undefined }) });
  }
});

test("out-of-range audio cannot create a reference charge or hide a real gateway charge", async () => {
  const reportedCost = { amount: 0.12, currency: "GBP" };
  for (const audioSeconds of [NaN, Infinity, -1, 2147483.648]) {
    const f = fixture([{ type: "usage", usage: { input: 0, output: 0, total: 0, audioSeconds, reportedCost } }]);
    await drain(
      inferenceProvider(f.provider, { ...profile, pricing: { audioPerSecond: 1 } }, { kind: "background", task: "sample" }, f.lifecycle),
    );
    expect(f.booked).toHaveLength(1);
    expect(f.booked[0]?.usage?.audioSeconds).toBeUndefined();
    expect(f.booked[0]?.usage?.cost).toBeUndefined();
    expect(f.booked[0]?.usage?.reportedCost).toEqual(reportedCost);
  }
});
test("the final usage snapshot alone defines a request's cache reads, including unknown and zero", async () => {
  for (const cacheRead of [0, 5, undefined]) {
    const f = fixture([
      { type: "usage", usage: { input: 8, output: 1, total: 9, cacheRead: 2 } },
      { type: "usage", usage: { input: 8, output: 3, total: 11, ...(cacheRead === undefined ? {} : { cacheRead }) } },
    ]);
    await drain(f.wrap());
    expect(f.booked.map((call) => call.usage)).toStrictEqual([
      { input: 8, output: 3, total: 11, cost: { amount: 0.000014, currency: "EUR" }, ...(cacheRead === undefined ? {} : { cacheRead }) },
    ]);
  }
});

test("non-text parts reach shared admission as unmeasured input without changing provider input", async () => {
  const f = fixture([event]);
  const begin = spyOn(f.lifecycle, "begin");
  const input = { messages: [{ role: "user" as const, content: [{ type: "file" as const, data: "encoded", mediaType: "image/png" }] }] };
  for await (const _ of f.wrap().stream(input)) {
    /* drain */
  }
  expect(begin.mock.calls[0]?.at(4)).toBe(true);
  begin.mockRestore();
});

test("12 to 14 usage snapshots replace each other in both the loop and the quota ledger", async () => {
  const f = fixture([
    { type: "usage", usage: { input: 12, output: 2, total: 14 } },
    { type: "usage", usage: { input: 14, output: 3, total: 17 }, finishReason: "stop" },
  ]);
  let aggregate: LoopAggregate | undefined;
  for await (const event of nessi({ systemPrompt: "Test", provider: f.wrap(), input: "Hello", store: memoryStore() }))
    if (event.type === "loop_end") aggregate = event.aggregate;
  expect(aggregate?.usage).toEqual({ input: 14, output: 3, total: 17, cost: { amount: 0.00002, currency: "EUR" } });
  expect(f.booked.map((booking) => booking.usage)).toEqual([
    { input: 14, output: 3, total: 17, cost: { amount: 0.00002, currency: "EUR" } },
  ]);
});

test("resuming a pending tool excludes historical tokens from new quota bookings and invocation usage", async () => {
  const store = memoryStore();
  await store.append({
    role: "assistant",
    content: [{ type: "tool_call", id: "read", name: "read", args: {}, replay: "safe" }],
    usage: { input: 120, output: 30, total: 150 },
    stopReason: "tool_use",
  });
  const f = fixture([{ ...event, finishReason: "stop" }]);
  const tool = defineTool({ name: "read", description: "Read", inputSchema: z.object({}), replay: "safe" }).server(async () => "found");
  let aggregate: LoopAggregate | undefined;
  for await (const event of nessi({ systemPrompt: "Test", provider: f.wrap(), store, tools: [tool] }))
    if (event.type === "loop_end") aggregate = event.aggregate;
  expect(aggregate?.usage).toEqual(pricedUsage);
  expect(aggregate?.turns[0]?.usage).toBeUndefined();
  expect(aggregate?.turns[0]?.message.usage).toEqual({ input: 120, output: 30, total: 150 });
  expect(f.booked.map((booking) => booking.usage)).toEqual([pricedUsage]);
});

test("a failed stream retains the last 12 to 14 snapshot once in the quota ledger", async () => {
  const f = fixture([
    { type: "usage", usage: { input: 12, output: 2, total: 14 } },
    { type: "usage", usage: { input: 14, output: 3, total: 17 } },
    { type: "issue", issue: { kind: "provider_error", message: "Disconnected", retryable: false } },
  ]);
  await drain(f.wrap());
  expect(f.booked).toMatchObject([{ usage: { input: 14, output: 3 }, status: "failed" }]);
});
