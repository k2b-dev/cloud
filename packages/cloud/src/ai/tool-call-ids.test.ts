import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { defineTool, memoryStore, nessi, type Provider, type ProviderEvent } from "@k2b/nessi";
import { z } from "zod";
import { retryTransientProviderErrors } from "./provider-retry";
import { scopeAiToolCallIds } from "./tool-call-ids";

const provider = (stream: Provider["stream"]): Provider => ({
  name: "fixture",
  family: "openai-compatible",
  model: "fixture",
  capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
  stream,
});
const call: ProviderEvent = {
  type: "block_end",
  blockId: "tool",
  index: 0,
  block: { type: "tool_call", id: "reused", name: "read", args: {} },
};
const freezeIds = () => {
  let id = 0;
  spyOn(crypto, "randomUUID").mockImplementation(() => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`);
};
afterEach(() => mock.restore());

test("previews, starts, final calls and issues share one scoped ID, different requests get different IDs", async () => {
  freezeIds();
  const wrapped = scopeAiToolCallIds(
    provider(async function* () {
      yield { type: "tool_args_delta", callId: "reused", name: "read", delta: "{" };
      yield { type: "block_start", blockId: "tool", index: 0, kind: "tool_call", callId: "reused", name: "read" };
      yield call;
      yield {
        type: "issue",
        issue: {
          kind: "malformed_tool_call",
          callId: "reused",
          name: "read",
          message: "Invalid arguments",
          reason: "invalid_tool_arguments",
        },
      };
    }),
  );
  const snapshots = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const events = [];
    for await (const event of wrapped.stream({ messages: [] })) events.push(event);
    snapshots.push(events);
  }
  for (const [index, events] of snapshots.entries()) {
    const id = `call_00000000000040008000${String(index + 1).padStart(12, "0")}_0`;
    expect(events).toMatchObject([{ callId: id }, { callId: id }, { block: { id } }, { issue: { callId: id } }]);
  }
});

test("two model requests reusing an ID execute and persist as distinct Cloud calls", async () => {
  freezeIds();
  let requests = 0;
  let executed = 0;
  const store = memoryStore();
  const wrapped = scopeAiToolCallIds(
    provider(async function* () {
      if (++requests <= 2) yield call;
      yield { type: "usage", usage: { input: 1, output: 1, total: 2 }, finishReason: requests <= 2 ? "tool_use" : "stop" };
    }),
  );
  const tool = defineTool({ name: "read", description: "Read", inputSchema: z.object({}) }).server(async () => ++executed);
  for await (const _event of nessi({ systemPrompt: "Test", input: "Read twice", provider: wrapped, store, tools: [tool] })) {
  }
  const results = (await store.load()).flatMap(({ message }) => (message.role === "tool_result" ? [message] : []));
  expect(executed).toBe(2);
  expect(results.map((result) => result.result)).toEqual([1, 2]);
  expect(results[0]?.callId).not.toBe(results[1]?.callId);
});

test("duplicate IDs in one response remain ambiguous and cannot execute a tool", async () => {
  freezeIds();
  let executed = 0;
  const tool = defineTool({ name: "read", description: "Read", inputSchema: z.object({}) }).server(async () => ++executed);
  const wrapped = scopeAiToolCallIds(
    provider(async function* () {
      yield call;
      yield { ...call, blockId: "second", index: 1 };
      yield { type: "usage", usage: { input: 1, output: 1, total: 2 }, finishReason: "tool_use" };
    }),
  );
  let reason: string | undefined;
  for await (const event of nessi({ systemPrompt: "Test", input: "Read", provider: wrapped, store: memoryStore(), tools: [tool] }))
    if (event.type === "loop_end") reason = event.reason;
  expect(reason).toBe("error");
  expect(executed).toBe(0);
});

test("retry cleanup receives the same scoped preview ID that was shown, before the next request gets another", async () => {
  freezeIds();
  let requests = 0;
  const previews: string[] = [];
  const retry = retryTransientProviderErrors(
    scopeAiToolCallIds(
      provider(async function* () {
        if (++requests === 1) {
          yield { type: "tool_args_delta", callId: "reused", name: "read", delta: "{" };
          yield { type: "issue", issue: { kind: "provider_error", message: "Retry", status: 503, retryable: true } };
        } else yield call;
      }),
    ),
    {
      deadline: null,
      delaysMs: [0],
      onRetry: async ({ previewedCallIds }) => {
        previews.push(...previewedCallIds);
      },
    },
  );
  const events = [];
  for await (const event of retry.stream({ messages: [] })) events.push(event);
  expect(events[0]).toMatchObject({ callId: previews[0] });
  expect(events.at(-1)).toMatchObject({ block: { id: "call_00000000000040008000000000000002_0" } });
  expect(previews).toEqual(["call_00000000000040008000000000000001_0"]);
});

test.each(["", "   ", "malformed_000000000000000000000000"])(
  "scoping preserves the rejection of a missing or reserved ID: %s",
  async (id) => {
    freezeIds();
    let executed = 0;
    const tool = defineTool({ name: "read", description: "Read", inputSchema: z.object({}) }).server(async () => ++executed);
    const wrapped = scopeAiToolCallIds(
      provider(async function* () {
        yield { ...call, block: { type: "tool_call", id, name: "read", args: {} } };
        yield { type: "usage", usage: { input: 1, output: 1, total: 2 }, finishReason: "tool_use" };
      }),
    );
    let reason: string | undefined;
    for await (const event of nessi({ systemPrompt: "Test", input: "Read", provider: wrapped, store: memoryStore(), tools: [tool] }))
      if (event.type === "loop_end") reason = event.reason;
    expect(reason).toBe("error");
    expect(executed).toBe(0);
  },
);
