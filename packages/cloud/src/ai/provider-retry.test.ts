import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import type { Provider, ProviderEvent } from "@k2b/nessi";
import { complete } from "@k2b/nessi/ai";
import type { AiCallDetails, AiCallStatus, AiCallUsage } from "./inference-calls";
import { createAiProvider } from "./provider";
import * as connections from "./provider-connections";
import { type AiProviderRetry, retryTransientProviderErrors } from "./provider-retry";
import { inferenceProvider } from "./quota-provider";
import type { AiModelProfile } from "./types";

// Adapter unit tests own HTTP fakes; provider status persistence belongs to its integration seam.
beforeEach(() => spyOn(connections, "recordAiProviderStatus").mockResolvedValue(undefined));
afterEach(() => mock.restore());

const profile: AiModelProfile = {
  modelId: "retry-model",
  providerId: "retry-model",
  variantLabel: "Standard",
  description: "",
  icon: { kind: "provider" },
  showInPicker: true,
  id: "retry-model",
  label: "Retry model",
  provider: "openai-compatible",
  model: "mock",
  enabled: true,
  capabilities: [],
  dataBoundary: "private",
  pricing: { inputPerMillion: 1, outputPerMillion: 2 },
};

const rateLimitIssue = { kind: "provider_error", message: "429 slow down", retryable: true } as const;
const rateLimited: ProviderEvent = { type: "issue", issue: rateLimitIssue };
const answer: ProviderEvent[] = [
  { type: "block_start", blockId: "b0", index: 0, kind: "text" },
  { type: "block_delta", blockId: "b0", delta: "Hello" },
  { type: "block_end", blockId: "b0", index: 0, block: { type: "text", text: "Hello" } },
  { type: "usage", usage: { input: 5, output: 3, total: 8 }, finishReason: "stop" },
];

/** Plays one scripted attempt per provider call. */
const scripted = (...attempts: ProviderEvent[][]) => {
  let calls = 0;
  const provider: Provider = {
    name: "scripted",
    family: "openai-compatible",
    model: "mock",
    capabilities: { streaming: true, tools: false, images: false, thinking: false, usage: true },
    async *stream() {
      yield* attempts[Math.min(calls++, attempts.length - 1)]!;
    },
  };
  return {
    provider,
    get calls() {
      return calls;
    },
  };
};

const collect = async (provider: Provider, signal?: AbortSignal) => {
  const events: ProviderEvent[] = [];
  for await (const event of provider.stream({ messages: [], signal })) events.push(event);
  return events;
};

const retrying = (provider: Provider, options: { deadline?: number | null; delaysMs?: readonly number[] } = {}) => {
  const retries: AiProviderRetry[] = [];
  return {
    retries,
    provider: retryTransientProviderErrors(provider, {
      deadline: options.deadline ?? null,
      delaysMs: options.delaysMs ?? [1, 2],
      onRetry: async (retry) => {
        retries.push(retry);
      },
    }),
  };
};

describe("transient provider retries", () => {
  test("a call that fails before any output is repeated and leaves no trace of the failure", async () => {
    const source = scripted([rateLimited, { type: "usage", usage: { input: 0, output: 0, total: 0 }, finishReason: "error" }], answer);
    const { provider, retries } = retrying(source.provider);
    expect(await collect(provider)).toEqual(answer);
    expect(source.calls).toBe(2);
    expect(retries).toEqual([{ retry: 1, delayMs: 1, issue: rateLimitIssue, previewedCallIds: [] }]);
  });

  test("provider timeouts and lost connections are transient", async () => {
    for (const issue of [
      { kind: "timeout", scope: "provider_first_byte", message: "first byte timeout", retryable: true },
      { kind: "provider_error", message: "openai-compatible connection failed: socket hang up", retryable: true },
    ] as const) {
      const source = scripted([{ type: "issue", issue }], answer);
      expect(await collect(retrying(source.provider).provider)).toEqual(answer);
      expect(source.calls).toBe(2);
    }
  });

  test("a failure after streamed output still ends the call", async () => {
    const midStream: ProviderEvent[] = [answer[0]!, answer[1]!, rateLimited];
    const source = scripted(midStream, answer);
    const { provider, retries } = retrying(source.provider);
    expect(await collect(provider)).toEqual(midStream);
    expect(source.calls).toBe(1);
    expect(retries).toEqual([]);
  });

  test("arguments being written pass at once and leave the call retryable; the retry announces itself after them", async () => {
    const preview: ProviderEvent = { type: "tool_args_delta", callId: "c1", name: "code_write", delta: '{"content":"a' };
    const cutOff: ProviderEvent = {
      type: "issue",
      issue: {
        kind: "cancelled_tool_call",
        callId: "c1",
        name: "code_write",
        reason: "provider_error_before_tool_call",
        message: "cut off",
        argsText: '{"content":"a',
      },
    };
    const source = scripted([preview, cutOff, rateLimited], answer);
    const order: string[] = [];
    const provider = retryTransientProviderErrors(source.provider, {
      deadline: null,
      delaysMs: [1, 2],
      onRetry: async ({ previewedCallIds }) => {
        order.push(`retry ${previewedCallIds.join(",")}`);
      },
    });
    for await (const event of provider.stream({ messages: [] })) order.push(event.type);
    expect(source.calls).toBe(2);
    // The failed attempt's issues leave no trace; the executor takes its previews back on the retry.
    expect(order).toEqual(["tool_args_delta", "retry c1", ...answer.map((event) => event.type)]);
  });

  test("permanent failures and context overflow are not repeated", async () => {
    for (const issue of [
      { kind: "provider_error", message: "401 invalid key", retryable: false },
      { kind: "provider_error", message: "context too long", retryable: false, contextOverflow: true },
      { kind: "runtime_error", message: "unsupported", retryable: false },
    ] as const) {
      const source = scripted([{ type: "issue", issue }], answer);
      expect(await collect(retrying(source.provider).provider)).toEqual([{ type: "issue", issue }]);
      expect(source.calls).toBe(1);
    }
  });

  test("two retries at most, then the last failure reaches the loop", async () => {
    const source = scripted([rateLimited]);
    const { provider, retries } = retrying(source.provider);
    expect(await collect(provider)).toEqual([rateLimited]);
    expect(source.calls).toBe(3);
    expect(retries.map(({ retry, delayMs }) => [retry, delayMs])).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });

  test("a wait that would outlast the turn's run time budget is not started", async () => {
    const source = scripted([rateLimited], answer);
    const { provider, retries } = retrying(source.provider, { deadline: Date.now() + 500, delaysMs: [1_000, 4_000] });
    expect(await collect(provider)).toEqual([rateLimited]);
    expect(source.calls).toBe(1);
    expect(retries).toEqual([]);
  });

  test("stopping the turn ends the wait without another provider call", async () => {
    const source = scripted([rateLimited], answer);
    const controller = new AbortController();
    const provider = retryTransientProviderErrors(source.provider, {
      deadline: null,
      delaysMs: [60_000],
      onRetry: async () => queueMicrotask(() => controller.abort()),
    });
    const startedAt = Date.now();
    await expect(collect(provider, controller.signal)).rejects.toThrow();
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(source.calls).toBe(1);
  });
});

describe("retries against an HTTP provider", () => {
  let server: ReturnType<typeof Bun.serve>;
  let responses: (() => Response)[] = [];
  let requests = 0;

  beforeAll(() => {
    server = Bun.serve({
      port: 0,
      fetch: () => {
        requests++;
        return (responses.shift() ?? completion)();
      },
    });
  });
  afterAll(() => server.stop(true));

  const completion = () =>
    new Response(
      [
        { choices: [{ delta: { role: "assistant", content: "Hello" } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } },
      ]
        .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
        .join("")
        .concat("data: [DONE]\n\n"),
      { headers: { "Content-Type": "text/event-stream" } },
    );
  const rejected = (status: number, headers: Record<string, string>) => () =>
    Response.json({ error: { message: "Rate limit reached" } }, { status, headers });

  const accounted = (baseURL = `http://localhost:${server.port}/v1`) => {
    const booked: { usage?: AiCallUsage; status: AiCallStatus; details?: AiCallDetails }[] = [];
    const raw = createAiProvider({ ...profile, baseURL }, "test");
    const requestIds = new Set<string>();
    const quota = inferenceProvider(
      raw,
      profile,
      { kind: "chat", task: "chat" },
      {
        begin: async (_profile, { requestId }) => {
          requestIds.add(requestId);
          return { id: crypto.randomUUID(), maxOutputTokens: 100 };
        },
        finish: async (_id, usage, status, details) => {
          booked.push({ usage, status, details });
        },
        heartbeat: async () => {},
      },
    );
    return { booked, quota, requestIds };
  };

  test("honors Retry-After and books the rejected attempt at zero, so the answer is charged once", async () => {
    requests = 0;
    responses = [rejected(429, { "retry-after-ms": "20" })];
    const { booked, quota, requestIds } = accounted();
    const waits: { delayMs: number; settled: number }[] = [];
    const provider = retryTransientProviderErrors(quota, {
      deadline: null,
      delaysMs: [5_000, 5_000],
      onRetry: async ({ delayMs }) => {
        waits.push({ delayMs, settled: booked.length });
      },
    });
    const events = await collect(provider);
    expect(events.filter((event) => event.type === "issue")).toEqual([]);
    expect(events.some((event) => event.type === "block_delta" && event.delta === "Hello")).toBe(true);
    expect(requests).toBe(2);
    expect(requestIds.size).toBe(2);
    // The rejected attempt settles before the wait starts.
    expect(waits).toEqual([{ delayMs: 20, settled: 1 }]);
    expect(booked.map(({ usage, status }) => ({ usage, status }))).toEqual([
      { usage: { input: 0, output: 0, total: 0 }, status: "failed" },
      { usage: { input: 5, output: 3, total: 8, cost: { currency: "EUR", amount: 0.000011 } }, status: "ok" },
    ]);
  });

  const prompt = { messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "Summarize the quarterly report." }] }] };

  test("a refused request is booked at zero, an upstream failure without a measurement stays unknown", async () => {
    for (const [status, refused] of [
      [429, true],
      [401, true],
      [503, true],
      [529, true],
      [500, false],
      [502, false],
      [504, false],
    ] as const) {
      responses = [rejected(status, {}), rejected(status, {})];
      const { booked, quota } = accounted();
      for await (const _ of quota.stream(prompt));
      await expect(complete(quota, prompt)).rejects.toThrow("AI provider request failed.");
      const expected = refused ? { input: 0, output: 0, total: 0 } : undefined;
      expect({ status, usage: booked.map(({ usage }) => usage) }).toEqual({ status, usage: [expected, expected] });
      expect(booked.every(({ details }) => details?.notSent === refused)).toBe(true);
    }
  });

  test("a request that never reached the provider is booked at zero", async () => {
    const closed = Bun.serve({ port: 0, fetch: () => new Response() });
    const baseURL = `http://127.0.0.1:${closed.port}/v1`;
    await closed.stop(true);
    const { booked, quota } = accounted(baseURL);
    const events = [];
    for await (const event of quota.stream(prompt)) events.push(event);
    expect(events).toContainEqual({ type: "issue", issue: expect.objectContaining({ kind: "provider_error", retryable: true }) });
    await expect(complete(quota, prompt)).rejects.toThrow("AI provider request failed.");
    expect(booked.map(({ usage }) => usage)).toEqual([
      { input: 0, output: 0, total: 0 },
      { input: 0, output: 0, total: 0 },
    ]);
  });

  test("a provider that asks for more than a minute fails now", async () => {
    requests = 0;
    responses = [rejected(429, { "retry-after": "120" })];
    const { booked, quota } = accounted();
    const { provider, retries } = retrying(quota);
    const events = await collect(provider);
    expect(events).toContainEqual({ type: "issue", issue: expect.objectContaining({ kind: "provider_error", retryable: true }) });
    expect(requests).toBe(1);
    expect(retries).toEqual([]);
    expect(booked).toHaveLength(1);
  });
});
