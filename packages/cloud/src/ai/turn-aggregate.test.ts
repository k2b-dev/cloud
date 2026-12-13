import { expect, test } from "bun:test";
import type { LoopAggregate, LoopTurnAggregate, Message, Usage } from "@k2b/nessi";
import { latestUsageSnapshot } from "./chat/message-utils";
import { aggregateAiTurn } from "./turn-aggregate";
import type { AiStoredMessage } from "./types";

const stored = (seq: number, message: Message): AiStoredMessage => ({
  id: `message-${seq}`,
  shortId: `Msg00${seq}`,
  conversationId: "chat",
  seq,
  kind: "message",
  message,
  loopId: "loop",
  modelId: "model",
  providerModel: "fixture",
  usage: message.role === "assistant" ? (message.usage ?? null) : null,
  stopReason: message.role === "assistant" ? (message.stopReason ?? null) : null,
  loopAggregate: null,
  loopDoneReason: null,
  compactedAt: "2026-01-01T00:00:00.000Z",
  meta: null,
  createdAt: "2026-01-01T00:00:00.000Z",
});
const aggregate = (turns: LoopTurnAggregate[], usage?: Usage): LoopAggregate => ({
  turns,
  usage,
  assistantMessageCount: turns.length,
  toolCallCount: 1,
  toolErrorCount: 0,
  issueCount: 0,
  issues: [],
  toolIssueCount: 0,
  toolMalformedCount: 0,
  toolCancelledCount: 0,
  toolIssues: [],
});

test("durable turn totals include archived requests once while a resumed invocation excludes historical tokens", () => {
  const call = (input: number): Message => ({
    role: "assistant",
    content: [{ type: "tool_call", id: "reused", name: "read", args: {} }],
    usage: { input, output: 2, total: input + 2 },
    stopReason: "tool_use",
  });
  const first = call(100);
  const pending = call(200);
  if (pending.role !== "assistant") throw new Error("fixture");
  const previous = [
    stored(1, first),
    stored(2, { role: "tool_result", callId: "reused", name: "read", result: "first", isError: true }),
    stored(3, pending),
  ];
  const usage = { input: 14, output: 3, total: 17 };
  const answer = { role: "assistant" as const, content: [{ type: "text" as const, text: "Done" }], usage, stopReason: "stop" as const };
  const invocation = aggregate(
    [
      { message: pending, toolCalls: [{ callId: "reused", name: "read", args: {}, result: "second", isError: false }] },
      { message: answer, usage, toolCalls: [] },
    ],
    usage,
  );
  const cumulative = aggregateAiTurn(previous, invocation, true);
  expect(invocation.usage).toEqual(usage);
  expect(cumulative.usage).toEqual({ input: 314, output: 7, total: 321 });
  expect(cumulative.assistantMessageCount).toBe(3);
  expect(cumulative.toolCallCount).toBe(2);
  expect(cumulative.toolErrorCount).toBe(1);
  expect(cumulative.turns[0]?.toolCalls[0]?.result).toBe("first");
  expect(cumulative.turns[1]?.toolCalls[0]?.result).toBe("second");
  const saved = { ...stored(4, answer), loopAggregate: cumulative, compactedAt: null };
  expect(latestUsageSnapshot([...previous, saved])).toEqual({
    request: usage,
    loop: { input: 314, output: 7, total: 321 },
    modelId: "model",
  });
});

test("a fresh attempt after a completed historical response keeps both requests without treating one as resumed", () => {
  const prior = stored(1, { role: "assistant", content: [], usage: { input: 12, output: 0, total: 12 } });
  const usage = { input: 14, output: 0, total: 14 };
  const current = aggregate([{ message: { role: "assistant", content: [], usage }, usage, toolCalls: [] }], usage);
  expect(aggregateAiTurn([prior], current, false).usage).toEqual({ input: 26, output: 0, total: 26 });
  expect(aggregateAiTurn([], current, false)).toBe(current);
});

test("recovering a malformed stored response does not turn its failed placeholder into an executable tool count", () => {
  const previous = [
    stored(1, {
      role: "assistant",
      content: [{ type: "tool_call", id: "malformed_000000000000000000000000", name: "read", args: {} }],
      usage: { input: 12, output: 2, total: 14 },
    }),
  ];
  const current = aggregate([], { input: 14, output: 3, total: 17 });
  expect(aggregateAiTurn(previous, current, false).toolCallCount).toBe(0);
});
