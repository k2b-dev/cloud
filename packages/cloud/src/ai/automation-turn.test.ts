import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import type { Provider, ProviderRequest } from "@k2b/nessi";
import { AUTOMATION_TURN_BUDGET, createCodeAuthoringTurnBudget, isAutomaticAiChatTurn } from "./code-authoring-turn";
import { retryTransientProviderErrors } from "./provider-retry";
import { AiTurnInferenceLimit } from "./turn-failure";

beforeEach(() => setSystemTime(new Date("2026-11-17T09:00:00.000Z")));
afterEach(() => setSystemTime());

const budget = (priorCalls = { calls: 0, inputTokens: 0 }) =>
  createCodeAuthoringTurnBudget({ priorCalls, finishedToolCalls: [], selected: false, nonPerson: true });
const consume = async (provider: Provider, request: ProviderRequest = { messages: [] }) => {
  for await (const _ of provider.stream(request)) {
    /* drain the provider */
  }
};
const fixture = (call: () => void): Provider => ({
  name: "fixture",
  model: "fixture",
  family: "openai-compatible",
  contextWindow: 128_000,
  capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
  async *stream() {
    call();
    yield { type: "usage", usage: { input: 100, output: 1, total: 101 } };
  },
});

test("automatic work is bounded from its first attempt without loading the authoring Skill", async () => {
  let calls = 0;
  const guard = budget();
  const provider = guard.wrap(fixture(() => calls++));
  for (let i = 0; i < AUTOMATION_TURN_BUDGET.modelCalls + 1; i++) await consume(provider);
  expect(calls).toBe(AUTOMATION_TURN_BUDGET.modelCalls);
  expect(guard.automationStopped()).toEqual({ reason: "model_calls" });
  expect(guard.stopped()).toBeNull();
});

test("worker recovery restores the turn-wide allowance; compaction and tool activity cannot refill it", async () => {
  let calls = 0;
  const guard = budget({ calls: AUTOMATION_TURN_BUDGET.modelCalls - 1, inputTokens: 1_000 });
  const base = fixture(() => calls++);
  await consume(guard.wrap(base, "compaction"));
  guard.noteToolCall({ name: "read_file", args: {}, status: "completed", result: "source" });
  await consume(guard.wrap(base));
  expect(calls).toBe(1);
  expect(guard.automationStopped()).toEqual({ reason: "model_calls" });
  // A compaction stop must never become a stored summary.
  expect(await Array.fromAsync(guard.wrap(base, "compaction").stream({ messages: [] }))).toEqual([]);
  expect(calls).toBe(1);
});

test("input admission covers instructions and schemas; higher reported input exhausts the same allowance", async () => {
  let calls = 0;
  const base = fixture(() => calls++);
  const oversized = budget();
  await consume(oversized.wrap(base), { messages: [], systemPrompt: "x".repeat(AUTOMATION_TURN_BUDGET.inputTokens * 4) });
  expect(calls).toBe(0);
  expect(oversized.automationStopped()).toEqual({ reason: "input_tokens" });
  const guard = budget();
  await consume(
    guard.wrap({
      ...base,
      async *stream() {
        yield {
          type: "usage",
          usage: { input: AUTOMATION_TURN_BUDGET.inputTokens, output: 1, total: AUTOMATION_TURN_BUDGET.inputTokens + 1 },
        };
      },
    }),
  );
  await consume(guard.wrap(base));
  expect(calls).toBe(0);
  expect(guard.automationStopped()).toEqual({ reason: "input_tokens" });
});

test("transient provider retries consume model attempts before dispatch, even when they return no usage", async () => {
  let calls = 0;
  const guard = budget({ calls: AUTOMATION_TURN_BUDGET.modelCalls - 1, inputTokens: 0 });
  const failing: Provider = {
    ...fixture(() => {}),
    async *stream() {
      calls++;
      yield { type: "issue", issue: { kind: "provider_error", message: "503 unavailable", retryable: true } };
    },
  };
  await consume(retryTransientProviderErrors(guard.wrap(failing), { deadline: null, delaysMs: [0] }));
  expect(calls).toBe(1);
  expect(guard.automationStopped()).toEqual({ reason: "model_calls" });
});

test("ordinary person turns retain their existing policy until authoring actually starts", async () => {
  let calls = 0;
  const guard = createCodeAuthoringTurnBudget({ priorCalls: { calls: 0, inputTokens: 0 }, finishedToolCalls: [], selected: false });
  for (let i = 0; i < 17; i++) await consume(guard.wrap(fixture(() => calls++)));
  expect(calls).toBe(17);
  expect(guard.automationStopped()).toBeNull();
});

test("automatic authoring retains its saved progress receipt under the same hard allocation", async () => {
  const guard = createCodeAuthoringTurnBudget({
    priorCalls: { calls: AUTOMATION_TURN_BUDGET.modelCalls, inputTokens: 0 },
    finishedToolCalls: [],
    selected: true,
    nonPerson: true,
  });
  await consume(
    guard.wrap(
      fixture(() => {
        throw new Error("No extra call");
      }),
    ),
  );
  expect(guard.stopped()).toMatchObject({ reason: "model_calls", drafts: 0 });
  expect(guard.automationStopped()).toBeNull();
});

test("Code attempts without input usage consume an authoritative context window", async () => {
  let calls = 0;
  const guard = createCodeAuthoringTurnBudget({
    priorCalls: { calls: 0, inputTokens: 0 },
    finishedToolCalls: [],
    selected: false,
    nonPerson: true,
    inputTokenCeiling: 128000,
  });
  const base = {
    ...fixture(() => {}),
    async *stream() {
      calls++;
    },
  };
  for (let i = 0; i < 6; i++) await consume(guard.wrap(base));
  // 192,000 input tokens admit two attempts that each count as a whole 128k window.
  expect(calls).toBe(2);
  expect(guard.automationStopped()).toEqual({ reason: "input_tokens" });
});

test("tool inference exhausting the durable allowance still emits the visible local stop", async () => {
  for (const reason of ["model_calls", "input_tokens", "output_tokens"] as const) {
    const guard = budget();
    const provider = guard.wrap({
      ...fixture(() => {}),
      async *stream() {
        throw new AiTurnInferenceLimit(reason);
      },
    });
    const events = await Array.fromAsync(provider.stream({ messages: [] }));
    expect(guard.automationStopped()).toEqual({ reason });
    expect(events.at(-1)).toMatchObject({ type: "block_end", block: { type: "text", text: "" } });
  }
});

test("context thresholds reserve output and account for the turn's own allowance", () => {
  expect(budget().compactionThreshold(128_000)).toBe(32_000 / 128_000);
  const person = createCodeAuthoringTurnBudget({ priorCalls: { calls: 0, inputTokens: 0 }, finishedToolCalls: [], selected: false });
  expect(person.compactionThreshold(128_000)).toBe(0.85);
  expect(person.compactionThreshold(128_000, 32_000)).toBe(0.75);
  expect(person.compactionThreshold(undefined)).toBe(0.85);
  const authoring = createCodeAuthoringTurnBudget({ priorCalls: { calls: 0, inputTokens: 0 }, finishedToolCalls: [], selected: true });
  expect(authoring.compactionThreshold(128_000)).toBe(64_000 / 128_000);
});

test("only explicit automatic triggers use the automatic allocation; reviews keep authoring", () => {
  expect(isAutomaticAiChatTurn({})).toBe(false);
  expect(isAutomaticAiChatTurn({ turnTrigger: { kind: "person", id: "person" } })).toBe(false);
  expect(isAutomaticAiChatTurn({ turnTrigger: { kind: "automation", id: "code" } })).toBe(true);
  expect(isAutomaticAiChatTurn({ turnTrigger: { kind: "chat", id: "source" } })).toBe(true);
  expect(isAutomaticAiChatTurn({ turnTrigger: { kind: "wakeup", id: "alarm" } })).toBe(true);
  expect(
    isAutomaticAiChatTurn({ turnTrigger: { kind: "automation", id: "code" }, codeReview: { codeId: "code", versionId: "version" } }),
  ).toBe(false);
});

test("a review revision keeps the authoring allocation and compaction threshold", async () => {
  const review = { codeReview: { codeId: "code", versionId: "version" }, turnTrigger: { kind: "automation" as const, id: "code" } };
  let calls = 0;
  const guard = createCodeAuthoringTurnBudget({
    priorCalls: { calls: 0, inputTokens: 0 },
    finishedToolCalls: [],
    selected: true,
    nonPerson: isAutomaticAiChatTurn(review),
  });
  for (let i = 0; i < AUTOMATION_TURN_BUDGET.modelCalls + 1; i++) await consume(guard.wrap(fixture(() => calls++)));
  expect(calls).toBe(AUTOMATION_TURN_BUDGET.modelCalls + 1);
  expect(guard.stopped()).toBeNull();
  expect(guard.compactionThreshold(128_000)).toBe(64_000 / 128_000);
});

test.each([
  { reason: "model_calls", calls: AUTOMATION_TURN_BUDGET.modelCalls, tokens: 0, expected: 0 },
  { reason: "input_tokens", calls: 0, tokens: AUTOMATION_TURN_BUDGET.inputTokens, expected: 0 },
  { reason: "repeated_error", calls: AUTOMATION_TURN_BUDGET.modelCalls - 1, tokens: 1000, expected: 1 },
  { reason: "repeated_error", calls: AUTOMATION_TURN_BUDGET.modelCalls, tokens: 1000, expected: 0 },
  { reason: "repeated_error", calls: 1, tokens: AUTOMATION_TURN_BUDGET.inputTokens, expected: 0 },
] as const)(
  "automatic authoring closes only inside its allocation ($reason, $calls calls, $tokens tokens)",
  async ({ reason, calls, tokens, expected }) => {
    const guard = createCodeAuthoringTurnBudget({
      priorCalls: { calls, inputTokens: tokens },
      finishedToolCalls: [],
      selected: true,
      nonPerson: true,
      // Even a mislabelled caller cannot lift the automation allowance.
      billable: true,
    });
    if (reason === "repeated_error")
      for (let index = 0; index < 3; index++)
        guard.noteToolCall({ name: "code_test", args: { codeId: "c_done" }, status: "completed", result: { ok: false, error: "same" } });
    guard.noteToolCall({
      name: "code_submit",
      args: { codeId: "c_done" },
      status: "completed",
      result: { submission: { version: { id: "saved" } } },
    });
    let dispatched = 0;
    const provider = guard.wrap({
      ...fixture(() => {}),
      async *stream(request) {
        dispatched++;
        expect(request.tools).toEqual([]);
        yield { type: "block_start", blockId: "closing", index: 0, kind: "text" };
        yield { type: "block_end", blockId: "closing", index: 0, block: { type: "text", text: "Submitted; no tools remain." } };
        yield { type: "usage", usage: { input: 100, output: 1, total: 101 } };
      },
    });
    await consume(provider);
    expect(dispatched).toBe(expected);
    if (expected) expect(guard.stopped()).toBeNull();
    else expect(guard.stopped()).toMatchObject({ reason, drafts: 1, unsubmitted: 0 });
    expect(guard.automationStopped()).toBeNull();
    await consume(provider);
    expect(dispatched).toBe(expected);
  },
);

test("durable inference admission of an automatic closing attempt preserves its pause receipt", async () => {
  const guard = createCodeAuthoringTurnBudget({
    priorCalls: { calls: 0, inputTokens: 0 },
    finishedToolCalls: [],
    selected: true,
    nonPerson: true,
  });
  for (let index = 0; index < 3; index++)
    guard.noteToolCall({ name: "code_test", args: { codeId: "c_done" }, status: "completed", result: { ok: false, error: "same" } });
  guard.noteToolCall({
    name: "code_submit",
    args: { codeId: "c_done" },
    status: "completed",
    result: { submission: { version: { id: "saved" } } },
  });
  const events = await Array.fromAsync(
    guard
      .wrap({
        ...fixture(() => {}),
        async *stream() {
          throw new AiTurnInferenceLimit("output_tokens");
        },
      })
      .stream({ messages: [] }),
  );
  expect(events.at(-1)).toMatchObject({ type: "block_end", block: { type: "text", text: "" } });
  expect(guard.stopped()).toMatchObject({ reason: "repeated_error", drafts: 1, unsubmitted: 0 });
});
