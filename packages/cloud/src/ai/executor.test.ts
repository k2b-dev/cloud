import { beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";
import {
  defineTool,
  type Message,
  memoryStore,
  type NessiLoop,
  nessi,
  type OutboundEvent,
  type Provider,
  type ProviderRequest,
  type Tool,
  type ToolCallBlock,
  type ToolStreamIssue,
} from "@k2b/nessi";
import { openAICompatible } from "@k2b/nessi/ai";
import { z } from "zod";
import { compileCapabilities } from "../_internal/capabilities";
import { reviewFixture } from "../_internal/capability-review.test-fixture";
import { capabilityCallDigest } from "../capabilities/calls";
import type { CapabilityActionReview } from "../contracts/capabilities";
import { defineCapabilities } from "../contracts/capabilities";
import { approvalArgsDigest } from "../services/approvals";
import {
  AI_WEBSITE_APPROVAL_TOOL,
  aiTurnAllowsRememberedApprovals,
  aiTurnAllowsWebsiteApprovals,
  aiWebsiteApprovalScope,
  parseAiWebsiteApprovalScope,
} from "./approvals";
import * as draftEdit from "./draft-edit";

beforeEach(() => {
  spyOn(draftEdit, "editedDraftArguments").mockImplementation(async ({ args }) => ({ args, fields: [] }));
});

import { buildAiCapabilityCatalog } from "./capabilities";
import { AUTOMATION_TURN_BUDGET, CODE_AUTHORING_TURN_BUDGET, createCodeAuthoringTurnBudget } from "./code-authoring-turn";
import { aiCodeReviewToolAllowed } from "./code-review-turn";
import { __aiExecutorTest, AiTurnExecutor } from "./executor";
import { isMalformedToolCallId } from "./malformed-tool-calls";
import { type AiTurnBlock, applyWireEventToBlocks, buildBlocksFromMessages, messageBlockId, streamBlockId, toolBlockId } from "./protocol";
import { aiConversations } from "./store";
import * as stream from "./stream";
import { aiToolAudit } from "./tool-audit";
import { prepareAiTools } from "./tools";
import { AiTurnInterruption } from "./turn-interruption";
import * as turnTiming from "./turn-timing";
import type { AiPendingTurnActionRecord, AiStoredMessage, AiTurnSteer } from "./types";

const { createEventMapper, rebuildAttemptBaseline, rebuildBlocksFromMessages } = __aiExecutorTest;

const turn = { agentId: "cloud", loopId: "turn-1", turnId: "turn-1:turn:0", turnIndex: 0 };

describe("malformed tool calls in a chat turn", () => {
  // nessi answers a malformed call itself; its result names what went wrong and asks for a new call.
  const repairResult = expect.stringContaining("Invalid JSON");
  const at = "2026-10-11T00:00:00.000Z";
  const issue: ToolStreamIssue = {
    kind: "malformed_tool_call",
    reason: "invalid_tool_arguments",
    callId: "bad-call",
    name: "code_run",
    message: "Invalid JSON",
  };
  const userSteer = (id: string): AiTurnSteer => ({
    id,
    conversationId: "chat",
    turnId: "turn",
    seq: 1,
    clientRequestId: id,
    text: `User steer ${id}`,
    status: "consumed",
    messageId: null,
    createdAt: new Date(0).toISOString(),
    consumedAt: null,
  });

  const run = async (
    malformedResponses: number,
    withUserSteers = false,
    options: {
      previousMessages?: Message[];
      overflow?: boolean;
      issue?: ToolStreamIssue;
      providerFailure?: boolean;
      validCall?: boolean;
      unavailablePlaceCall?: boolean;
      emptyAnswer?: boolean;
      steerAfterTextAnswer?: boolean;
      /** The first response calls a tool that succeeds, optionally after a text of its own. */
      successfulCall?: { textBefore?: string };
      /** Continue the stored turn without new input, as a resumed worker does. */
      resume?: boolean;
    } = {},
  ) => {
    const appliedSteers: AiTurnSteer[] = [];
    const shownSteers: AiTurnSteer[] = [];
    const requests: ProviderRequest[] = [];
    let steeringReads = 0;
    let lateSteerPending = options.steerAfterTextAnswer;
    let userPolicyResets = 0;
    const mapper = createEventMapper(1, []);
    const liveBlocks: AiTurnBlock[] = [];
    const store = memoryStore();
    if (options.overflow) {
      await store.append({ role: "user", content: ["Previous request ".repeat(200)] });
      await store.append({ role: "assistant", content: [{ type: "text", text: "Previous answer." }] });
    }
    await store.append({ role: "user", content: [{ type: "text", text: "Run" }] });
    for (const message of options.previousMessages ?? []) await store.append(message);
    let compactions = 0;
    const steering = __aiExecutorTest.createChatSteering({
      appliedSteers,
      takePendingSteers: async () => {
        steeringReads++;
        // A real steer arrives before the second request, then another while its events are still in flight.
        const steers = withUserSteers && (steeringReads === 2 || steeringReads === 3) ? [userSteer(String(steeringReads))] : [];
        if (lateSteerPending && requests.length === malformedResponses + 1) {
          lateSteerPending = false;
          steers.push(userSteer("late"));
        }
        for (const steer of steers) await store.append({ role: "user", content: [{ type: "text", text: steer.text }] });
        return steers;
      },
      noteSteering: () => {
        userPolicyResets++;
      },
    });
    const provider: Provider = {
      name: "fixture",
      family: "openai-compatible",
      model: "fixture",
      capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: true },
      async *stream(request) {
        requests.push(request);
        if (options.overflow && requests.length === 2) {
          yield { type: "issue", issue: { kind: "provider_error", message: "Context full", retryable: false, contextOverflow: true } };
          return;
        }
        if (options.successfulCall && requests.length === 1) {
          const { textBefore } = options.successfulCall;
          if (textBefore) {
            yield { type: "block_start", blockId: "status", index: 0, kind: "text" };
            yield { type: "block_end", blockId: "status", index: 0, block: { type: "text", text: textBefore } };
          }
          yield { type: "block_start", blockId: "lookup", index: 1, kind: "tool_call", callId: "lookup-call", name: "lookup" };
          yield { type: "block_delta", blockId: "lookup", index: 1, delta: "{}" };
          yield {
            type: "block_end",
            blockId: "lookup",
            index: 1,
            block: { type: "tool_call", id: "lookup-call", name: "lookup", args: {} },
          };
        } else if (requests.length <= malformedResponses) {
          if (options.providerFailure) {
            yield { type: "block_start", blockId: "partial", index: 0, kind: "text" };
            yield { type: "block_end", blockId: "partial", index: 0, block: { type: "text", text: "Partial" } };
          }
          yield { type: "issue", issue: options.issue ?? issue };
          if (options.validCall) {
            yield { type: "block_start", blockId: "valid", index: 0, kind: "tool_call", callId: "valid-call", name: "missing_tool" };
            yield { type: "block_delta", blockId: "valid", index: 0, delta: "{}" };
            yield {
              type: "block_end",
              blockId: "valid",
              index: 0,
              block: { type: "tool_call", id: "valid-call", name: "missing_tool", args: {} },
            };
          }
          if (options.providerFailure) {
            yield { type: "issue", issue: { kind: "provider_error", message: "Disconnected", retryable: false } };
            return;
          }
        } else if (!options.emptyAnswer && (!options.steerAfterTextAnswer || requests.length === malformedResponses + 1)) {
          yield { type: "block_start", blockId: "answer", index: 0, kind: "text" };
          yield { type: "block_end", blockId: "answer", index: 0, block: { type: "text", text: "Done" } };
        }
        yield { type: "usage", usage: { input: 1, output: 1, total: 2 }, finishReason: "stop" };
      },
    };
    const loop = nessi({
      loopId: "turn",
      agentId: "cloud",
      ...(options.resume ? {} : { input: "Run" }),
      systemPrompt: "",
      provider,
      // Cloud's session store persists input/real steering elsewhere and ignores nessi-appended user messages.
      store: {
        load: store.load,
        append: async (message, opts) => {
          if (message.role !== "user") {
            await store.append(message, opts);
            for (const op of mapper.storedMessage(message, at)) {
              if (op.type === "block_set") liveBlocks.push(op.block);
            }
          }
        },
      },
      context: options.overflow
        ? {
            compaction: () => ({
              provider: {
                ...provider,
                async *stream() {
                  compactions++;
                  yield { type: "block_end", blockId: "summary", index: 0, block: { type: "text", text: "Earlier work." } };
                  yield { type: "usage", usage: { input: 4, output: 1, total: 5 }, finishReason: "stop" };
                },
              },
            }),
          }
        : undefined,
      steering,
      ...(options.successfulCall
        ? {
            tools: [
              defineTool({ name: "lookup", description: "Look up", inputSchema: z.object({}), timeoutMs: false }).server(async () => ({
                found: [],
              })),
            ],
          }
        : {}),
      coalesce: { ms: 25, maxChars: 512 },
      maxTurns: 5,
    });
    const executor = new AiTurnExecutor({ leaseOwner: "worker", heartbeatMs: 1000, enqueueContinuation: async () => {} });
    executor["startHeartbeat"] = () => () => {};
    const pipeline = new __aiExecutorTest.StreamPipeline({
      conversationId: "chat",
      turnId: "turn",
      attempt: 1,
      startSeq: 0,
      leaseOwner: "worker",
      seedBlocks: [],
      maySkipCards: true,
      allowRememberedApprovals: false,
    });
    pipeline.apply = async (event) => {
      for (const mapped of mapper.translate(event)) {
        if (mapped.type === "block_set") liveBlocks.push(mapped.block);
      }
      pipeline.blocks = [...new Map(liveBlocks.map((block) => [block.id, block])).values()];
    };
    pipeline.applySteer = async (steer) => {
      shownSteers.push(steer);
    };
    pipeline.flush = async () => {};
    pipeline.timing.event = async () => {
      await Bun.sleep(1);
    };
    const timing = spyOn(turnTiming, "withDurableTurnTiming").mockImplementation(async (_turnId, aggregate) => aggregate);
    const aggregate = spyOn(aiConversations, "setLatestAssistantLoopAggregate").mockImplementation(async () => {});
    try {
      const outcome = await executor["driveChatLoop"]({
        loop,
        pipeline,
        initialRoundFailed: false,
        previousMessages: [],
        rejectedToolCallIds: new Set<string>(),
        unavailablePlaceToolNames: new Set(options.unavailablePlaceCall ? ["missing_tool"] : []),
        conversationId: "chat",
        turnId: "turn",
        abortController: new AbortController(),
        interruption: new AiTurnInterruption(() => {}),
        prepared: prepareAiTools({ tools: [] }),
        personId: undefined,
        allowRememberedApprovals: false,
        rememberableCapabilityApprovals: new Map(),
        capabilityActionReviews: new Map(),
        approvalTargets: new Map(),
        linkedApprovals: new Map(),
        appliedSteers,
        noteToolRound: () => {},
        noteToolCall: () => {},
        failureReason: { current: null },
      });
      return {
        outcome,
        requests,
        shownSteers,
        appliedSteers,
        userPolicyResets,
        steeringReads,
        compactions,
        messages: (await store.load()).map((row) => ({ ...row, createdAt: at })),
        liveBlocks,
        doneReason: aggregate.mock.calls.at(-1)?.[0].doneReason,
      };
    } finally {
      timing.mockRestore();
      aggregate.mockRestore();
    }
  };

  test("an empty answer after a stored malformed call fails and stamps the assistant's loop as error", async () => {
    const result = await run(1, false, { emptyAnswer: true });
    expect(result.outcome).toMatchObject({ kind: "finished", status: "failed", failure: { error: { code: "tool_failed" } } });
    expect(result.doneReason).toBe("error");
  });

  // #3755: a step that succeeds, then a stop without text, ended as a completed turn nobody could read.
  test("an empty stop after a successful step fails visibly instead of completing in silence", async () => {
    const result = await run(0, false, { successfulCall: {}, emptyAnswer: true });
    expect(result.requests).toHaveLength(2);
    expect(result.outcome).toMatchObject({ kind: "finished", status: "failed", failure: { error: { code: "provider_stopped" } } });
    expect(result.doneReason).toBe("error");
  });

  test("an empty stop after a step keeps the turn completed when its text before the step is the answer", async () => {
    const result = await run(0, false, { successfulCall: { textBefore: "Three hotels compared." }, emptyAnswer: true });
    expect(result.outcome).toMatchObject({ kind: "finished", status: "completed", failure: null });
    expect(result.doneReason).toBe("stop");
  });

  test("a text answer clears a failed tool round before late steering and an empty stop", async () => {
    const result = await run(1, false, { steerAfterTextAnswer: true });
    expect(result.requests).toHaveLength(3);
    expect(result.requests[2]?.messages).toContainEqual(
      expect.objectContaining({ role: "assistant", content: [{ type: "text", text: "Done" }], stopReason: "stop" }),
    );
    expect(result.shownSteers.map((steer) => steer.id)).toEqual(["late"]);
    expect(result.outcome).toMatchObject({ kind: "finished", status: "completed", failure: null });
    expect(result.doneReason).toBe("stop");
  });

  test("a malformed issue before a valid call keeps live and history tool steps in the same order", async () => {
    const result = await run(1, false, { validCall: true });
    const liveIds = [...new Set(result.liveBlocks.filter((block) => block.kind === "tool").map((block) => block.id))];
    const historyIds = buildBlocksFromMessages(result.messages)
      .filter((block) => block.kind === "tool")
      .map((block) => block.id);
    expect(liveIds).toEqual(historyIds);
    expect(liveIds[0]).toBe(toolBlockId("valid-call"));
    expect(liveIds).toHaveLength(2);
  });

  test("a dropped malformed call sends repair guidance to the next model request", async () => {
    const result = await run(1);
    expect(result.outcome).toMatchObject({ kind: "finished", status: "completed", failure: null });
    expect(result.requests).toHaveLength(2);
    expect(result.requests[1]?.messages).toContainEqual({
      role: "tool_result",
      callId: expect.stringMatching(/^malformed_[0-9a-f]{24}$/),
      name: "code_run",
      result: repairResult,
      isError: true,
      reason: "malformed_tool_call",
    });
    const assistant = result.requests[1]?.messages[1];
    const toolResult = result.requests[1]?.messages[2];
    expect(assistant).toMatchObject({
      role: "assistant",
      content: [{ type: "tool_call", id: expect.stringMatching(/^malformed_[0-9a-f]{24}$/), name: "code_run", args: {} }],
    });
    if (assistant?.role !== "assistant" || toolResult?.role !== "tool_result") throw new Error("Missing durable repair");
    expect(assistant.content[0]).toMatchObject({ id: toolResult.callId });
    expect(toolResult.callId).not.toBe(issue.callId);
    expect(result.requests[1]?.messages.filter((message) => message.role === "user")).toEqual([
      { role: "user", content: [{ type: "text", text: "Run" }] },
    ]);
    expect(result.userPolicyResets).toBe(0);
    expect(result.shownSteers).toEqual([]);
    expect(result.appliedSteers).toEqual([]);
  });

  test("context overflow retries with the stored repair and stores it once", async () => {
    const result = await run(1, false, { overflow: true });
    expect(result.outcome).toMatchObject({ kind: "finished", status: "completed", failure: null });
    expect(result.requests).toHaveLength(3);
    expect(result.compactions).toBe(1);
    expect(result.requests[2]?.messages.slice(1)).toEqual(result.requests[1]?.messages.slice(2));
    expect(result.requests[2]?.messages.at(-1)).toMatchObject({ role: "tool_result", result: repairResult, isError: true });
    expect(result.messages.filter(({ message }) => message.role === "tool_result" && isMalformedToolCallId(message.callId))).toHaveLength(
      1,
    );
  });

  test("a resumed turn keeps the repair budget its two stored malformed responses spent", async () => {
    const previousMessages: Message[] = ["a", "b"].flatMap((letter): Message[] => {
      const callId = `malformed_${letter.repeat(24)}`;
      return [
        { role: "assistant", stopReason: "tool_use", content: [{ type: "tool_call", id: callId, name: "code_run", args: {} }] },
        { role: "tool_result", callId, name: "code_run", result: "Invalid JSON", isError: true, reason: "malformed_tool_call" },
      ];
    });
    const result = await run(1, false, { previousMessages, resume: true });
    expect(result.requests).toHaveLength(1);
    expect(result.outcome).toMatchObject({ kind: "finished", status: "failed", failure: { error: { code: "failed" } } });
  });

  test("stored history preserves the live failed step, including a safe tool name", async () => {
    for (const name of ["code_run", "notes__action__create", "invalid.tool", undefined]) {
      const result = await run(1, false, { issue: { ...issue, name } });
      const live = result.liveBlocks.find((block) => block.kind === "tool" && isMalformedToolCallId(block.callId));
      const history = buildBlocksFromMessages(result.messages).find(
        (block) => block.kind === "tool" && isMalformedToolCallId(block.callId),
      );
      if (live?.kind !== "tool" || history?.kind !== "tool") throw new Error("Missing failed step");
      expect(live).toEqual(history);
      expect(live.at).toBe(at);
      expect(live.args).toEqual({});
      expect(history.result).toEqual(repairResult);
      const expectedName = name === "code_run" ? "code_run" : name === "notes__action__create" ? "notes.create" : "unknown_tool";
      expect(live.name).toBe(expectedName);
      expect(history.name).toBe(expectedName);
    }
  });

  test("a partial assistant response keeps its text on provider failure, without the unusable call", async () => {
    const result = await run(1, false, { providerFailure: true });
    expect(result.outcome).toMatchObject({ kind: "finished", status: "failed" });
    expect(result.messages[1]?.message).toMatchObject({
      role: "assistant",
      stopReason: "error",
      content: [{ type: "text", text: "Partial" }],
    });
    // nessi stores a malformed call only with a completed response; this one never reaches the model again.
    expect(result.messages.some(({ message }) => message.role === "tool_result")).toBe(false);
  });

  test("an ordinary provider stop completes without repair guidance", async () => {
    const result = await run(0);
    expect(result.outcome).toMatchObject({ kind: "finished", status: "completed", failure: null });
    expect(result.requests).toHaveLength(1);
  });

  test("two repairs may succeed, while a third malformed response fails visibly with its reason", async () => {
    expect((await run(2)).outcome).toMatchObject({ kind: "finished", status: "completed" });
    const result = await run(3);
    expect(result.requests).toHaveLength(3);
    // Since nessi 0.17.1 continues after a malformed response itself, steering is read only before each provider turn,
    // no longer again after the response; the exhausted repair then fails before the fourth read.
    expect(result.steeringReads).toBe(3);
    expect(result.outcome).toMatchObject({
      kind: "finished",
      status: "failed",
      failure: { error: { code: "failed" }, detail: "AI execution failed." },
    });
  });

  test("a newly forced unavailable place tool is audited as rejected", async () => {
    const completed = spyOn(aiToolAudit, "noteToolCompleted").mockResolvedValue(undefined);
    try {
      await run(1, false, { validCall: true, unavailablePlaceCall: true });
      expect(completed).toHaveBeenCalledWith({ turnId: "turn", callId: "valid-call", isError: true, rejected: true });
    } finally {
      completed.mockRestore();
    }
  });

  test("repairs never consume real user steers", async () => {
    const result = await run(1, true);
    expect(result.outcome).toMatchObject({ kind: "finished", status: "completed" });
    expect(result.shownSteers).toEqual([userSteer("2"), userSteer("3")]);
    expect(result.userPolicyResets).toBe(2);
    expect(result.appliedSteers).toEqual([]);
  });

  test("real user steering gives the model a new repair budget", async () => {
    // Steers before the second and third request each start nessi's count of malformed responses again.
    const result = await run(3, true);
    expect(result.requests).toHaveLength(4);
    expect(result.outcome).toMatchObject({ kind: "finished", status: "completed" });
  });
});

test("website approvals apply only to a turn a person started in a signed-in session", () => {
  const mandate = { id: crypto.randomUUID(), revision: 1 };
  const background = { taskId: "task01", occurrenceId: "run001", context: [] };
  expect(aiTurnAllowsWebsiteApprovals({ kind: "chat", input: "Run", signedInSession: true })).toBe(true);
  // `cld` or an API key starts a turn without the marker.
  expect(aiTurnAllowsWebsiteApprovals({ kind: "chat", input: "Run" })).toBe(false);
  expect(aiTurnAllowsWebsiteApprovals({ kind: "chat", input: "Run", signedInSession: true, mandate, background })).toBe(false);
  expect(aiTurnAllowsWebsiteApprovals({ kind: "chat", input: "Run", signedInSession: true, background })).toBe(false);
  expect(aiTurnAllowsWebsiteApprovals({ kind: "compact" })).toBe(false);
  expect(aiTurnAllowsWebsiteApprovals(null)).toBe(false);
});

test("a website approval names one exact origin, in a chat or for one Studio app", () => {
  expect(aiWebsiteApprovalScope("https://api.example.com")).toBe("https://api.example.com");
  expect(parseAiWebsiteApprovalScope(aiWebsiteApprovalScope("https://api.example.com", "Ab3dEf"))).toEqual({
    origin: "https://api.example.com",
    resourceId: "Ab3dEf",
  });
  expect(parseAiWebsiteApprovalScope("https://api.example.com")).toEqual({ origin: "https://api.example.com", resourceId: null });
});

test("remembered approvals reject mandate-backed chats even when kind is omitted", () => {
  const mandate = { id: crypto.randomUUID(), revision: 1 };
  expect(aiTurnAllowsRememberedApprovals({ input: "Run", mandate })).toBe(false);
  expect(aiTurnAllowsRememberedApprovals({ kind: "chat", input: "Run", mandate })).toBe(false);
  expect(aiTurnAllowsRememberedApprovals({ input: "Run", background: { taskId: "task01", occurrenceId: "run001", context: [] } })).toBe(
    false,
  );
  expect(aiTurnAllowsRememberedApprovals({ input: "Run" })).toBe(true);
  expect(aiTurnAllowsRememberedApprovals({ kind: "compact" })).toBe(true);
});

test("remembered approvals reject background runs with or without a mandate", () => {
  const mandate = { id: crypto.randomUUID(), revision: 1 };
  const background = { taskId: crypto.randomUUID(), occurrenceId: crypto.randomUUID(), context: [] };
  expect(aiTurnAllowsRememberedApprovals({ input: "Run", background })).toBe(false);
  expect(aiTurnAllowsRememberedApprovals({ kind: "chat", input: "Run", background, mandate })).toBe(false);
  expect(aiTurnAllowsWebsiteApprovals({ input: "Run", background, signedInSession: true })).toBe(false);
  expect(aiTurnAllowsRememberedApprovals({ input: "Run", signedInSession: true })).toBe(true);
});

describe("nessi block event mapping", () => {
  test("completed tools expose bound views while preserving the raw result", () => {
    const mapper = createEventMapper(1, []);
    const tool = { ...turn, callId: "call-view", name: "catalog__query__list", args: {} };
    const result = {
      data: { items: [{ label: "Count", value: 3 }] },
      view: { version: 1, blocks: [{ kind: "Stats", items: { from: ["items"] } }] },
    };
    mapper.translate({ ...tool, type: "tool_execution_start" });
    const [done] = mapper.translate({ ...tool, type: "tool_execution_end", result, isError: false });
    expect(done).toMatchObject({
      type: "block_set",
      block: {
        result,
        view: { version: 1, blocks: [{ kind: "Stats", items: [{ label: "Count", value: 3 }] }] },
      },
    });
    expect(result.view.blocks[0]?.items).toEqual({ from: ["items"] });
  });

  test.each(["completed", "failed", "rejected"] as const)("timestamps the %s outcome, not running or waiting", (status) => {
    const mapper = createEventMapper(1, []);
    const tool = { ...turn, callId: "call-time", name: "send", args: {} };
    const started = mapper.translate({ ...tool, type: "tool_execution_start" });
    expect(started[0]).toMatchObject({ block: { status: "running", at: undefined } });
    const waiting = mapper.translate({ ...tool, type: "tool_action_request", kind: "approval", message: "Send?" });
    expect(waiting[0]).toMatchObject({ block: { status: "awaiting_approval", at: undefined } });
    if (status === "rejected") mapper.setRejectedCallIds(new Set([tool.callId]));
    const before = Date.now();
    const [done] = mapper.translate({ ...tool, type: "tool_execution_end", result: {}, isError: status !== "completed" });
    if (done?.type !== "block_set" || done.block.kind !== "tool") throw new Error("Expected tool block");
    expect(done.block.status).toBe(status);
    const outcomeTime = Date.parse(done.block.at ?? "");
    expect(outcomeTime).toBeGreaterThanOrEqual(before);
    expect(outcomeTime).toBeLessThanOrEqual(Date.now());
    // A later patch without an outcome keeps the recorded time.
    const resumed = mapper.translate({
      ...tool,
      type: "block_end",
      blockId: "block-time",
      index: 0,
      block: { type: "tool_call", id: tool.callId, name: tool.name, args: {} },
    });
    expect(resumed[0]).toMatchObject({ block: { at: done.block.at } });
  });

  test("a malformed call shows as a failed tool step once its error result is saved", () => {
    const mapper = createEventMapper(1, []);
    const issue: ToolStreamIssue = {
      kind: "malformed_tool_call",
      reason: "invalid_tool_arguments",
      callId: "bad-call",
      name: "code_run",
      message: "Invalid JSON",
      argsText: "huge arguments".repeat(10_000),
    };
    const event: OutboundEvent = { ...turn, type: "issue", issue };
    expect(mapper.translate(event)).toEqual([]);
    const callId = `malformed_${"a".repeat(24)}`;
    const result = "Invalid JSON Re-send the call with its exact tool name and complete, valid JSON arguments.";
    const at = "2026-10-11T00:00:00.000Z";
    expect(mapper.storedMessage({ role: "tool_result", callId, name: "code_run", result, isError: true }, at)).toMatchObject([
      {
        type: "block_set",
        block: { id: toolBlockId(callId), callId, name: "code_run", args: {}, status: "failed", at, result, isError: true },
      },
    ]);
    expect(mapper.storedMessage({ role: "tool_result", callId: "ordinary", name: "code_run", result }, at)).toEqual([]);
    expect(mapper.translate({ ...event, issue: { kind: "runtime_error", message: "Other issue", retryable: false } })).toEqual([]);
  });
  test("text blocks map to attempt+turn scoped ids across start, delta, end", () => {
    const mapper = createEventMapper(2, []);
    const id = streamBlockId(2, 0, "block-0");

    const start = mapper.translate({ ...turn, type: "block_start", blockId: "block-0", index: 0, kind: "text" } as OutboundEvent);
    expect(start).toEqual([{ type: "block_set", block: { id, kind: "text", text: "" } }]);

    const delta = mapper.translate({ ...turn, type: "block_delta", blockId: "block-0", delta: "Hello" } as OutboundEvent);
    expect(delta).toEqual([{ type: "block_delta", blockId: id, blockKind: "text", delta: "Hello" }]);

    const end = mapper.translate({
      ...turn,
      type: "block_end",
      blockId: "block-0",
      index: 0,
      block: { type: "text", text: "Hello world" },
    } as OutboundEvent);
    expect(end).toEqual([{ type: "block_set", block: { id, kind: "text", text: "Hello world" } }]);
  });

  test("same nessi blockId in different turns and attempts never collides", () => {
    expect(streamBlockId(1, 0, "block-0")).not.toBe(streamBlockId(1, 1, "block-0"));
    expect(streamBlockId(1, 0, "block-0")).not.toBe(streamBlockId(2, 0, "block-0"));
  });

  test("tool_call blocks route to callId-keyed tool blocks and their arg deltas are hidden", () => {
    const mapper = createEventMapper(1, []);

    const start = mapper.translate({
      ...turn,
      type: "block_start",
      blockId: "block-1",
      index: 1,
      kind: "tool_call",
      callId: "call-1",
      name: "web_search",
    } as OutboundEvent);
    expect(start).toEqual([
      {
        type: "block_set",
        block: {
          id: toolBlockId("call-1"),
          kind: "tool",
          callId: "call-1",
          name: "web_search",
          args: undefined,
          status: "running",
          result: undefined,
          isError: undefined,
          approval: undefined,
          frontendMode: undefined,
        },
      },
    ]);

    // Raw args JSON streams as deltas on the tool block — never rendered.
    const argsDelta = mapper.translate({ ...turn, type: "block_delta", blockId: "block-1", delta: '{"query":' } as OutboundEvent);
    expect(argsDelta).toEqual([]);

    const end = mapper.translate({
      ...turn,
      type: "block_end",
      blockId: "block-1",
      index: 1,
      block: { type: "tool_call", id: "call-1", name: "web_search", args: { query: "hi" } },
    } as OutboundEvent);
    expect(end).toHaveLength(1);
    expect(end[0]).toMatchObject({
      type: "block_set",
      block: { id: toolBlockId("call-1"), kind: "tool", args: { query: "hi" }, status: "running" },
    });

    const done = mapper.translate({
      ...turn,
      type: "tool_execution_end",
      callId: "call-1",
      name: "web_search",
      result: { results: [] },
      isError: false,
    } as OutboundEvent);
    expect(done[0]).toMatchObject({ type: "block_set", block: { status: "completed", result: { results: [] } } });
  });

  describe("arguments the model is still writing", () => {
    const preview = (callId: string, delta: string) =>
      ({ ...turn, type: "tool_args_delta", callId, name: "write_file", delta }) as OutboundEvent;
    const toolOf = (op: unknown) => {
      const value = op as { type?: string; block?: Extract<AiTurnBlock, { kind: "tool" }> };
      return value?.type === "block_set" && value.block?.kind === "tool" ? value.block : null;
    };
    const writer = () => {
      const mapper = createEventMapper(1, []);
      mapper.setStreamArgs(new Map([["write_file", ["path", "content"]]]));
      return mapper;
    };

    test("a tool that streams arguments shows its path and the end of its content, bounded and a few times per second", () => {
      setSystemTime(new Date("2026-11-11T12:00:00.000Z"));
      try {
        const mapper = writer();
        // A nested project with a file of the same key never counts.
        const [first] = mapper.translate(
          preview("call-2", '{"project":{"files":{"content":"old"}},"path":"code.ts","content":"line 1\\nline'),
        );
        expect(first).toMatchObject({
          type: "block_set",
          block: {
            id: toolBlockId("call-2"),
            callId: "call-2",
            name: "write_file",
            status: "running",
            args: { path: "code.ts", content: "line 1\nline" },
            liveArgs: { omittedLines: { path: 0, content: 0 } },
          },
        });
        // Within the interval each fragment is only read.
        expect(mapper.translate(preview("call-2", " 2\\n"))).toEqual([]);
        setSystemTime(new Date("2026-11-11T12:00:01.000Z"));
        const long = Array.from({ length: 2000 }, (_, index) => `const line${index + 3} = ${index};`).join("\\n");
        // Fragments arrive in any size, also cut inside an escape.
        const chunks = long.match(/[\s\S]{1,7}/g) ?? [];
        for (const chunk of chunks.slice(0, -1)) mapper.translate(preview("call-2", chunk));
        setSystemTime(new Date("2026-11-11T12:00:02.000Z"));
        const block = toolOf(mapper.translate(preview("call-2", chunks.at(-1) ?? ""))[0]);
        const content = (block?.args as { content: string }).content;
        expect(content.length).toBeLessThanOrEqual(4096);
        expect(content.startsWith("const line")).toBe(true);
        expect(content.endsWith("const line2002 = 1999;")).toBe(true);
        // Lines before the shown end are counted, so the step numbers its lines like the whole file (2002 lines).
        expect((block?.liveArgs?.omittedLines.content ?? 0) + content.split("\n").length).toBe(2002);
        // The complete call replaces the live view.
        const [end] = mapper.translate({
          ...turn,
          type: "block_end",
          blockId: "block-2",
          index: 2,
          block: { type: "tool_call", id: "call-2", name: "write_file", args: { path: "code.ts", content: "done" } },
        } as OutboundEvent);
        expect(toolOf(end)).toMatchObject({ args: { path: "code.ts", content: "done" }, status: "running" });
        expect(toolOf(end)?.liveArgs).toBeUndefined();
        // A late fragment of the same call id never turns the final call back into a preview.
        setSystemTime(new Date("2026-11-11T12:00:03.000Z"));
        expect(mapper.translate(preview("call-2", '"}'))).toEqual([]);
      } finally {
        setSystemTime();
      }
    });

    test("only tools that declare streamArgs show anything while written", () => {
      const mapper = writer();
      expect(
        mapper.translate({ ...turn, type: "tool_args_delta", callId: "c", name: "web_search", delta: '{"query":"x"}' } as OutboundEvent),
      ).toEqual([]);
      // Nothing shows before a value starts.
      expect(mapper.translate(preview("c2", '{"pa'))).toEqual([]);
    });

    test("a call cut off or malformed while written disappears, and a retried model call takes its previews back", () => {
      const mapper = writer();
      expect(toolOf(mapper.translate(preview("cut", '{"path":"a.ts","content":"x'))[0])?.liveArgs).toBeDefined();
      const issue = (kind: "cancelled_tool_call" | "malformed_tool_call", callId: string) =>
        ({
          ...turn,
          type: "issue",
          issue: { kind, callId, name: "write_file", reason: "stream_ended_before_tool_call", message: "cut off", argsText: "" },
        }) as OutboundEvent;
      expect(mapper.translate(issue("cancelled_tool_call", "cut"))).toEqual([{ type: "block_remove", blockId: toolBlockId("cut") }]);
      expect(
        applyWireEventToBlocks([{ id: toolBlockId("cut"), kind: "tool", callId: "cut", name: "write_file", status: "running" }], {
          v: 1,
          conversationId: "c",
          turnId: "t",
          attempt: 1,
          seq: 2,
          type: "block_remove",
          blockId: toolBlockId("cut"),
        }),
      ).toEqual([]);

      mapper.translate(preview("bad", '{"path":"b.ts","content":"y'));
      expect(mapper.translate(issue("malformed_tool_call", "bad"))).toEqual([{ type: "block_remove", blockId: toolBlockId("bad") }]);

      mapper.translate(preview("retried", '{"path":"c.ts","content":"z'));
      mapper.translate(preview("kept", '{"path":"d.ts","content":"w'));
      expect(mapper.retirePreviews(["retried", "never-shown"])).toEqual([{ type: "block_remove", blockId: toolBlockId("retried") }]);
      // A preview the loop delivers after the retry began is stale and shows nothing; other calls keep theirs.
      expect(mapper.translate(preview("retried", "more"))).toEqual([]);
      expect(mapper.retirePreviews(["retried"])).toEqual([]);
    });

    test("a call nessi finds malformed after its previews leaves no running step behind", async () => {
      const originalFetch = globalThis.fetch;
      const records = ['{"path":"code.ts",', '"content":"cut'].map((args, index) => ({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  ...(index === 0 ? { id: "call-bad", type: "function" } : {}),
                  function: { ...(index === 0 ? { name: "write_file" } : {}), arguments: args },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }));
      const sse = `${records.map((record) => `data: ${JSON.stringify(record)}\n\n`).join("")}data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`;
      globalThis.fetch = (async () => new Response(sse, { headers: { "Content-Type": "text/event-stream" } })) as unknown as typeof fetch;
      setSystemTime(new Date("2026-11-11T12:00:00.000Z"));
      try {
        const mapper = writer();
        const loop = nessi({
          provider: openAICompatible({ name: "mock", model: "mock", baseURL: "https://example.test/v1" }),
          store: memoryStore(),
          systemPrompt: "sys",
          input: "write",
          maxTurns: 1,
          toolArgsPreview: true,
        });
        let blocks: AiTurnBlock[] = [];
        let seq = 0;
        for await (const event of loop) {
          for (const op of mapper.translate(event))
            blocks = applyWireEventToBlocks(blocks, { v: 1, conversationId: "c", turnId: "t", attempt: 1, seq: ++seq, ...op });
          if (event.type === "issue") break;
        }
        expect(seq).toBeGreaterThan(1);
        expect(blocks.filter((block) => block.kind === "tool")).toEqual([]);
      } finally {
        globalThis.fetch = originalFetch;
        setSystemTime();
      }
    });

    test("nessi's opt-in previews from a streaming OpenAI-compatible call reach the step before the call is final", async () => {
      const originalFetch = globalThis.fetch;
      const fragments = ['{"path":"code.ts",', '"content":"const a = 1;\\n', 'const b = 2;"}'];
      const records = fragments.map((args, index) => ({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                {
                  index: 0,
                  ...(index === 0 ? { id: "call-live", type: "function" } : {}),
                  function: { ...(index === 0 ? { name: "write_file" } : {}), arguments: args },
                },
              ],
            },
            finish_reason: null,
          },
        ],
      }));
      const sse = `${records.map((record) => `data: ${JSON.stringify(record)}\n\n`).join("")}data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n`;
      globalThis.fetch = (async () => new Response(sse, { headers: { "Content-Type": "text/event-stream" } })) as unknown as typeof fetch;
      setSystemTime(new Date("2026-11-11T12:00:00.000Z"));
      try {
        const mapper = writer();
        const loop = nessi({
          provider: openAICompatible({ name: "mock", model: "mock", baseURL: "https://example.test/v1" }),
          store: memoryStore(),
          systemPrompt: "sys",
          input: "write",
          maxTurns: 1,
          toolArgsPreview: true,
        });
        const shown: Array<Extract<AiTurnBlock, { kind: "tool" }>> = [];
        for await (const event of loop) {
          for (const op of mapper.translate(event)) {
            const block = toolOf(op);
            if (block) shown.push(block);
          }
          if (event.type === "block_end") loop.abort();
        }
        // The first fragment with a value shows at once; the final call replaces the preview.
        expect(shown[0]).toMatchObject({ callId: "call-live", args: { path: "code.ts" }, liveArgs: { omittedLines: { path: 0 } } });
        expect(shown.at(-1)).toMatchObject({ callId: "call-live", args: { path: "code.ts", content: "const a = 1;\nconst b = 2;" } });
        expect(shown.at(-1)?.liveArgs).toBeUndefined();
      } finally {
        globalThis.fetch = originalFetch;
        setSystemTime();
      }
    });
  });

  test("tool_action_request marks the tool block awaiting with approval metadata", () => {
    const mapper = createEventMapper(1, []);
    const review = {
      message: "Sure?",
      details: [{ label: "Body", value: "Hello", display: "block" as const }],
      links: [{ rel: "edit" as const, href: "/app/mail/drafts/one" }],
      approvalScope: "skills",
    };
    mapper.setApprovalReviews(new Map([["call-9", review]]), new Map([["call-9", "skills"]]));
    const ops = mapper.translate({
      ...turn,
      type: "tool_action_request",
      kind: "custom_approval",
      callId: "call-9",
      name: "danger",
      args: { a: 1 },
      message: "Sure?",
    } as OutboundEvent);
    expect(ops[0]).toMatchObject({
      type: "block_set",
      block: { id: toolBlockId("call-9"), status: "awaiting_approval", approval: { message: "Sure?", review, allowAlways: true } },
    });
  });

  test("custom approval keeps the review from its parent tool call", () => {
    const mapper = createEventMapper(1, []);
    const review = {
      message: "Update the draft.",
      details: [{ label: "Proposed body", value: "Hello Ada", display: "block" as const }],
    };
    mapper.setApprovalReviews(new Map([["call-9", review]]));

    const ops = mapper.translate({
      ...turn,
      type: "tool_action_request",
      kind: "custom_approval",
      callId: "call-9-approval-0",
      name: "mail__action__draft_dot_update",
      args: { draft: { body: "Hello Ada" } },
      message: review.message,
    } as OutboundEvent);

    expect(ops[0]).toMatchObject({
      type: "block_set",
      block: {
        id: toolBlockId("call-9"),
        callId: "call-9-approval-0",
        status: "awaiting_approval",
        approval: { message: review.message, review },
      },
    });
  });

  test("tool approval policy is reflected in the live approval block", () => {
    const mapper = createEventMapper(1, []);
    mapper.setApprovalPolicies(new Map([["danger", { kind: "user-configurable", default: "once", scope: "danger" }]]));

    const ops = mapper.translate({
      ...turn,
      type: "tool_action_request",
      kind: "approval",
      callId: "call-10",
      name: "danger",
      args: {},
      message: "Sure?",
    } as OutboundEvent);

    expect(ops[0]).toMatchObject({
      type: "block_set",
      block: { approval: { allowAlways: true } },
    });
  });

  test("background approval blocks never offer Always Allow for tools or capability scopes", () => {
    const mapper = createEventMapper(
      1,
      [
        {
          id: toolBlockId("old-call"),
          kind: "tool",
          callId: "old-call",
          name: "danger",
          status: "awaiting_approval",
          approval: { message: "Old request", allowAlways: true },
        },
      ],
      false,
    );
    expect(
      mapper.translate({ ...turn, type: "tool_execution_start", callId: "old-call", name: "danger", args: {} } as OutboundEvent)[0],
    ).toMatchObject({ block: { approval: { allowAlways: false } } });
    mapper.setApprovalPolicies(new Map([["danger", "always"]]));
    mapper.setApprovalReviews(new Map([["call-10", { message: "Sure?", approvalScope: "resource:one" }]]));
    for (const kind of ["approval", "custom_approval"] as const) {
      const ops = mapper.translate({
        ...turn,
        type: "tool_action_request",
        kind,
        callId: kind === "custom_approval" ? "call-10-approval-0" : "call-10",
        name: "danger",
        args: {},
        message: "Sure?",
      } as OutboundEvent);
      expect(ops[0]).toMatchObject({ type: "block_set", block: { approval: { allowAlways: false } } });
    }
  });

  test("a code run's approval offers the chat reach of its website or Action, never of the run", () => {
    const mapper = createEventMapper(1, []);
    mapper.setApprovalPolicies(new Map([["code_run", "never"]]));
    mapper.setApprovalTargets(
      new Map([
        ["run-approval-0", { toolName: AI_WEBSITE_APPROVAL_TOOL, approvalScope: "https://query1.finance.yahoo.com", always: false }],
        ["run-approval-1", { toolName: "spaces.task.create", approvalScope: "space:team", always: true }],
      ]),
    );
    const request = (callId: string) =>
      mapper.translate({
        ...turn,
        type: "tool_action_request",
        kind: "custom_approval",
        callId,
        name: "code_run",
        args: {},
        message: "?",
      } as OutboundEvent)[0];
    expect(request("run-approval-0")).toMatchObject({
      block: { approval: { allowAlways: false, allowChat: true, website: "https://query1.finance.yahoo.com" } },
    });
    expect(request("run-approval-1")).toMatchObject({ block: { approval: { allowAlways: true, allowChat: true } } });
    expect((request("run-approval-1") as { block: { approval: { website?: string } } }).block.approval.website).toBeUndefined();
    // An approval without a target is the run itself, which is never remembered.
    expect(request("run-approval-2")).toMatchObject({ block: { approval: { allowAlways: false, allowChat: false } } });
    const background = createEventMapper(1, [], false);
    background.setApprovalTargets(
      new Map([["run-approval-0", { toolName: AI_WEBSITE_APPROVAL_TOOL, approvalScope: "https://a.example", always: false }]]),
    );
    expect(
      background.translate({
        ...turn,
        type: "tool_action_request",
        kind: "custom_approval",
        callId: "run-approval-0",
        name: "code_run",
        args: {},
        message: "?",
      } as OutboundEvent)[0],
    ).toMatchObject({ block: { approval: { allowAlways: false, allowChat: false } } });
  });

  test("website receipts stay on a call through its later approval card and its failure", () => {
    const mapper = createEventMapper(1, []);
    mapper.setApprovalTargets(
      new Map([["run-approval-0", { toolName: AI_WEBSITE_APPROVAL_TOOL, approvalScope: "https://a.example", always: false }]]),
    );
    mapper.translate({ ...turn, type: "tool_execution_start", callId: "run", name: "code_run", args: {} } as OutboundEvent);
    expect(mapper.addReceipts("run", [{ index: 1, method: "GET", url: "https://a.example/2" }])).toEqual([
      { method: "GET", url: "https://a.example/2" },
    ]);
    // A replay reports the same index again; it replaces itself, and order follows the index.
    expect(
      mapper.addReceipts("run", [
        { index: 0, method: "GET", url: "https://a.example/1" },
        { index: 1, method: "GET", url: "https://a.example/2" },
      ]),
    ).toEqual([
      { method: "GET", url: "https://a.example/1" },
      { method: "GET", url: "https://a.example/2" },
    ]);
    const receipts = [
      { method: "GET", url: "https://a.example/1" },
      { method: "GET", url: "https://a.example/2" },
    ];
    const asking = mapper.translate({
      ...turn,
      type: "tool_action_request",
      kind: "custom_approval",
      callId: "run-approval-0",
      name: "code_run",
      args: {},
      message: "GET https://b.example",
    } as OutboundEvent)[0];
    expect(asking).toMatchObject({ block: { id: "tool-run", status: "awaiting_approval", receipts } });
    const failed = mapper.translate({
      ...turn,
      type: "tool_execution_end",
      callId: "run",
      name: "code_run",
      result: "Request failed with HTTP 401.",
      isError: true,
    } as OutboundEvent)[0];
    expect(failed).toMatchObject({ block: { id: "tool-run", status: "failed", receipts } });
    // A rebuilt turn keeps them too.
    const rebuilt = createEventMapper(2, [{ ...(failed as { block: AiTurnBlock }).block }]);
    expect(rebuilt.addReceipts("run", [{ index: 2, method: "HEAD", url: "https://a.example/3" }])).toEqual([
      ...receipts,
      { method: "HEAD", url: "https://a.example/3" },
    ]);
  });

  test("reconnect rebuild replaces the parent call with its pending custom approval", () => {
    const blocks = rebuildBlocksFromMessages(
      [
        {
          seq: 1,
          message: {
            role: "assistant",
            content: [{ type: "tool_call", id: "call-9", name: "mail__action__conversation_dot_mark", args: { read: true } }],
          },
        },
      ] as never,
      [
        {
          callId: "call-9-approval-0",
          kind: "custom_approval",
          name: "mail__action__conversation_dot_mark",
          args: { read: true },
          message: "Mark read.",
          review: { message: "Mark read." },
          allowAlways: true,
          frontendMode: null,
        },
      ] as never,
    );

    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      id: toolBlockId("call-9"),
      callId: "call-9-approval-0",
      status: "awaiting_approval",
    });
  });

  test("attempt baseline keeps resolved frontend tools in persisted message order", () => {
    const result = { action: "submit", content: "Final draft" };
    const blocks = rebuildAttemptBaseline({
      loopMessages: [
        { seq: 1, message: { role: "assistant", content: [{ type: "text", text: "Here is the draft:" }] } },
        {
          seq: 2,
          message: {
            role: "assistant",
            content: [{ type: "tool_call", id: "editor", name: "text_editor", args: { content: "Draft" } }],
          },
        },
      ] as never,
      pendingRecords: [],
      resolvedRecords: [
        {
          callId: "editor",
          kind: "client_tool",
          frontendMode: "client_interaction",
          resolvedEvent: { type: "tool_result", callId: "editor", result },
        },
      ] as never,
      turnSteers: [],
    });

    expect(blocks.map((block) => block.id)).toEqual([messageBlockId(1, 0), toolBlockId("editor")]);
    expect(blocks[1]).toMatchObject({ kind: "tool", callId: "editor", status: "completed", result });
  });

  test("attempt baseline does not downgrade a tool result already persisted by the loop", () => {
    const persistedResult = { saved: true };
    const blocks = rebuildAttemptBaseline({
      loopMessages: [
        {
          seq: 1,
          message: {
            role: "assistant",
            content: [{ type: "tool_call", id: "editor", name: "text_editor", args: { content: "Draft" } }],
          },
        },
        {
          seq: 2,
          createdAt: "2026-10-07T10:23:45.000Z",
          message: { role: "tool_result", callId: "editor", name: "text_editor", result: persistedResult },
        },
      ] as never,
      pendingRecords: [],
      resolvedRecords: [
        {
          callId: "editor",
          kind: "client_tool",
          frontendMode: "client_interaction",
          resolvedEvent: { type: "tool_result", callId: "editor", result: { stale: true } },
        },
      ] as never,
      turnSteers: [],
    });

    expect(blocks[0]).toMatchObject({
      kind: "tool",
      callId: "editor",
      status: "completed",
      result: persistedResult,
      at: "2026-10-07T10:23:45.000Z",
    });
  });

  test("capability presentation follows a live call through completion", () => {
    const mapper = createEventMapper(1, []);
    const presentation = {
      kind: "capability" as const,
      appId: "contacts",
      appName: "Contacts",
      appIcon: "ti ti-address-book",
      title: "List contacts",
      capabilityKind: "query" as const,
    };
    mapper.setPresentations(new Map([["contacts__query__list", presentation]]));
    mapper.setCanonicalNames(new Map([["contacts__query__list", "contacts.list"]]));
    const start = mapper.translate({
      ...turn,
      type: "tool_execution_start",
      callId: "call-capability",
      name: "contacts__query__list",
      args: {},
    } as OutboundEvent);
    expect(start[0]).toMatchObject({ type: "block_set", block: { name: "contacts.list", presentation } });

    const done = mapper.translate({
      ...turn,
      type: "tool_execution_end",
      callId: "call-capability",
      name: "contacts__query__list",
      result: { data: [] },
    } as OutboundEvent);
    expect(done[0]).toMatchObject({ type: "block_set", block: { name: "contacts.list", status: "completed", presentation } });
  });

  test("client tool action requests carry the tool's real frontend mode", () => {
    const mapper = createEventMapper(1, []);
    mapper.setFrontendModes(new Map([["survey", "client_interaction"]]));
    const ops = mapper.translate({
      ...turn,
      type: "tool_action_request",
      kind: "client_tool",
      callId: "call-7",
      name: "survey",
      args: { title: "Feedback" },
      message: "",
    } as OutboundEvent);
    // "client" here would let the frontend auto-answer the survey with a fake
    // result before the user sees it (the "AI action request not found" bug).
    expect(ops[0]).toMatchObject({
      type: "block_set",
      block: { id: toolBlockId("call-7"), status: "awaiting_client", frontendMode: "client_interaction" },
    });

    // Unknown client tools fall back to plain "client".
    const fallback = mapper.translate({
      ...turn,
      type: "tool_action_request",
      kind: "client_tool",
      callId: "call-8",
      name: "unknown-tool",
      args: {},
      message: "",
    } as OutboundEvent);
    expect(fallback[0]).toMatchObject({ type: "block_set", block: { frontendMode: "client" } });
  });

  test("issues with a callId mark an unfinished tool block failed", () => {
    const mapper = createEventMapper(1, []);
    mapper.translate({ ...turn, type: "tool_execution_start", callId: "call-2", name: "web_extract", args: {} } as OutboundEvent);
    const ops = mapper.translate({
      ...turn,
      type: "issue",
      issue: { kind: "timeout", scope: "tool", message: "Tool timed out", retryable: false, callId: "call-2", name: "web_extract" },
    } as OutboundEvent);
    expect(ops[0]).toMatchObject({
      type: "block_set",
      block: { id: toolBlockId("call-2"), status: "failed", isError: true, at: expect.any(String) },
    });

    // Issues for completed tools or without callId are ignored.
    const ignored = mapper.translate({
      ...turn,
      type: "issue",
      issue: { kind: "runtime_error", message: "boom", retryable: false },
    } as OutboundEvent);
    expect(ignored).toEqual([]);
  });

  test("seeded tool blocks keep their metadata across attempts", () => {
    const mapper = createEventMapper(3, [
      {
        id: toolBlockId("call-1"),
        kind: "tool",
        callId: "call-1",
        name: "danger",
        args: { a: 1 },
        status: "awaiting_approval",
        approval: { allowAlways: true },
      },
    ]);
    const ops = mapper.translate({
      ...turn,
      type: "tool_execution_end",
      callId: "call-1",
      name: "danger",
      result: { done: true },
    } as OutboundEvent);
    expect(ops[0]).toMatchObject({ type: "block_set", block: { args: { a: 1 }, status: "completed", approval: undefined } });
  });

  test("keeps rejected calls rejected while their continuation settles", () => {
    const mapper = createEventMapper(3, []);
    mapper.setRejectedCallIds(new Set(["call-1"]));

    expect(
      mapper.translate({ ...turn, type: "tool_execution_start", callId: "call-1", name: "danger", args: { a: 1 } } as OutboundEvent),
    ).toEqual([]);
    expect(
      mapper.translate({
        ...turn,
        type: "issue",
        issue: {
          kind: "tool_execution_error",
          reason: "execution_failed",
          message: "Capability Action was rejected by the user.",
          retryable: false,
          callId: "call-1",
          name: "danger",
        },
      } as OutboundEvent),
    ).toEqual([]);
    expect(
      mapper.translate({
        ...turn,
        type: "tool_execution_end",
        callId: "call-1",
        name: "danger",
        result: "Capability Action was rejected by the user.",
        isError: true,
      } as OutboundEvent)[0],
    ).toMatchObject({ type: "block_set", block: { status: "rejected", isError: true } });
  });

  test("marks approved calls, including the parent of a custom approval, so their receipt survives", () => {
    const mapper = createEventMapper(3, []);
    mapper.setApprovedCallIds(new Set(["call-1"]));
    const end = mapper.translate({
      ...turn,
      type: "tool_execution_end",
      callId: "call-1",
      name: "danger",
      result: { done: true },
    } as OutboundEvent);
    expect(end[0]).toMatchObject({ type: "block_set", block: { status: "completed", approved: true } });
    const other = mapper.translate({
      ...turn,
      type: "tool_execution_start",
      callId: "call-2",
      name: "read_file",
      args: {},
    } as OutboundEvent);
    expect(other[0]).toMatchObject({ type: "block_set", block: { callId: "call-2" } });
    expect((other[0] as { block: { approved?: boolean } }).block.approved).toBeUndefined();
  });

  test("rebuilds a resolved approval as approved before its result is saved", () => {
    const blocks = rebuildAttemptBaseline({
      loopMessages: [
        {
          id: "m1",
          shortId: "m1",
          conversationId: "c",
          seq: 1,
          kind: "message",
          message: { role: "assistant", content: [{ type: "tool_call", id: "call-1", name: "danger", args: {} }] },
          loopId: "turn-1",
          modelId: null,
          providerModel: null,
          usage: null,
          stopReason: null,
          loopAggregate: null,
          loopDoneReason: null,
          compactedAt: null,
          meta: null,
          createdAt: "2026-10-07T10:00:00.000Z",
        },
      ],
      pendingRecords: [],
      resolvedRecords: [
        {
          turnId: "turn-1",
          conversationId: "c",
          callId: "call-1",
          kind: "approval",
          status: "resolved",
          name: "danger",
          args: {},
          approvalScope: "danger",
          allowAlways: false,
          resolvedEvent: { type: "approval_response", callId: "call-1", approved: true },
        },
      ],
      turnSteers: [],
    });
    expect(blocks[0]).toMatchObject({ kind: "tool", status: "running", approved: true });
  });

  test("loop lifecycle and usage events map to nothing", () => {
    const mapper = createEventMapper(1, []);
    expect(mapper.translate({ type: "loop_start", agentId: "cloud", loopId: "turn-1" } as OutboundEvent)).toEqual([]);
    expect(mapper.translate({ ...turn, type: "turn_start" } as OutboundEvent)).toEqual([]);
    expect(mapper.translate({ ...turn, type: "usage", usage: { input: 1, output: 1, total: 2 } } as OutboundEvent)).toEqual([]);
  });
});

test("web search sources retain the query above the activity description", async () => {
  const index = spyOn(aiConversations, "indexConversationSource").mockResolvedValue(undefined);
  try {
    await __aiExecutorTest.indexConversationToolSource({
      conversationId: "conversation",
      turnId: "turn",
      callId: "search",
      name: "web_search",
      args: { query: "  Wetter Ulm  " },
      result: [],
      isError: false,
    });
    expect(index).toHaveBeenCalledWith({
      conversationId: "conversation",
      turnId: "turn",
      callId: "search",
      // One entry per normalized query, so every search stays visible.
      source: { kind: "activity", key: "web_search:wetter ulm", title: "Wetter Ulm", preview: "Searched the web", icon: "ti ti-world" },
    });
  } finally {
    index.mockRestore();
  }
});

test("a presented view records what it shows as its sign; another file keeps the file sign", async () => {
  const index = spyOn(aiConversations, "indexConversationSource").mockResolvedValue(undefined);
  try {
    const present = (path: string, view?: unknown) =>
      __aiExecutorTest.indexConversationToolSource({
        conversationId: "conversation",
        turnId: "turn",
        callId: path,
        name: "present",
        args: { title: "Offene Aufgaben" },
        result: { path, ...(view ? { view } : {}) },
        isError: false,
      });
    await present("/views/aufgaben.view.json", { view: "chart", kind: "bar", title: "Offene Aufgaben" });
    await present("/views/liste.view.json", { view: "table", title: "Liste", rows: 3, footer: false, columns: 2 });
    await present("/report.pdf");
    expect(index.mock.calls.map(([call]) => call.source.icon)).toEqual(["ti ti-chart-bar", "ti ti-table", "ti ti-file"]);
  } finally {
    index.mockRestore();
  }
});

test("present indexes real resources as results without turning their app route into a file", async () => {
  const index = spyOn(aiConversations, "indexConversationSource").mockResolvedValue(undefined);
  try {
    for (const app of ["sketches", "proposals"]) {
      await __aiExecutorTest.indexConversationToolSource({
        conversationId: "conversation",
        turnId: "turn",
        callId: app,
        name: "present",
        isError: false,
        args: { ref: { type: `${app}.item`, id: "one" }, title: "Untrusted hint" },
        result: { resource: { type: `${app}.item`, id: "one", revision: "2", title: "Provider title", href: `/app/${app}/one` } },
      });
      expect(index.mock.calls.at(-1)?.[0].source).toMatchObject({
        kind: "result",
        key: `resource:${JSON.stringify([`${app}.item`, "one"])}`,
        ref: { type: `${app}.item`, id: "one" },
        title: "Provider title",
      });
      expect(index.mock.calls.at(-1)?.[0].source).not.toHaveProperty("path");
      // The authorized reader supplies a fresh route when the result is opened again.
      expect(index.mock.calls.at(-1)?.[0].source).not.toHaveProperty("href");
    }
  } finally {
    index.mockRestore();
  }
});

test("retired Studio opens never create executable app results", async () => {
  const index = spyOn(aiConversations, "indexConversationSource").mockResolvedValue(undefined);
  const call = {
    conversationId: "conversation",
    turnId: "turn",
    callId: "open",
    name: "code_open",
    args: { id: "App002" },
    isError: false,
  };
  try {
    // A browser tool ends when the turn continues, with what the browser reported and without isError, also on failure.
    for (const result of [{ error: "Browser workspace disconnected" }, "opened", null])
      await __aiExecutorTest.indexConversationToolSource({ ...call, result });
    expect(index).not.toHaveBeenCalled();
    await __aiExecutorTest.indexConversationToolSource({ ...call, result: { opened: "App002", started: false } });
    expect(index).not.toHaveBeenCalled();
  } finally {
    index.mockRestore();
  }
});

test("direct code tools index returned resource references without a capability wrapper", async () => {
  const index = spyOn(aiConversations, "indexConversationResources").mockResolvedValue(undefined);
  const call = {
    conversationId: "conversation",
    turnId: "turn",
    callId: "create",
    name: "code_init",
    args: {},
    result: { refs: [{ type: "core.code", id: "code-id", title: "Dashboard" }] },
    isError: false,
  };
  try {
    await __aiExecutorTest.indexConversationToolSource(call);
    expect(index).toHaveBeenCalledWith({
      conversationId: "conversation",
      turnId: "turn",
      callId: "create",
      resources: [{ ref: { type: "core.code", id: "code-id" }, title: "Dashboard" }],
    });
    index.mockClear();
    await __aiExecutorTest.indexConversationToolSource({ ...call, isError: true });
    expect(index).not.toHaveBeenCalled();
  } finally {
    index.mockRestore();
  }
});

describe("saved live state", () => {
  test("follows every event within one interval, also without a further event, and stops when the attempt ends", async () => {
    const saved: number[] = [];
    const save = spyOn(aiConversations, "saveTurnLiveState").mockImplementation(async (input) => {
      saved.push(input.seq);
      return true;
    });
    const publish = spyOn(stream, "publishAiWireEvent").mockResolvedValue(undefined);
    try {
      const pipeline = new __aiExecutorTest.StreamPipeline({
        conversationId: "chat",
        turnId: "turn",
        attempt: 1,
        startSeq: 0,
        leaseOwner: "worker",
        seedBlocks: [],
        maySkipCards: true,
        allowRememberedApprovals: false,
      });
      // A new attempt saves its baseline at once.
      await pipeline.emitTurnStarted("model");
      await pipeline.emitBaseline();
      expect(saved).toEqual([1]);

      // Changes inside the interval are saved when it ends, although nothing follows them.
      await pipeline.applyCompaction("running");
      await pipeline.emitMessage({
        id: "m1",
        shortId: "m1",
        conversationId: "chat",
        seq: 1,
        kind: "message",
        message: { role: "assistant", content: [] },
        loopId: "turn",
        modelId: null,
        providerModel: null,
        usage: null,
        stopReason: null,
        loopAggregate: null,
        loopDoneReason: null,
        compactedAt: null,
        meta: null,
        createdAt: new Date(0).toISOString(),
      });
      expect(saved).toEqual([1]);
      await Bun.sleep(stream.AI_LIVE_SNAPSHOT_INTERVAL_MS + 200);
      expect(saved).toEqual([1, 3]);

      // The attempt ends: a later save would overwrite what suspension or the next attempt saved.
      await pipeline.applyCompaction("completed");
      await pipeline.flush();
      await Bun.sleep(stream.AI_LIVE_SNAPSHOT_INTERVAL_MS + 200);
      expect(saved).toEqual([1, 3]);
    } finally {
      save.mockRestore();
      publish.mockRestore();
    }
  });

  test("saves one after another, so an older state never lands last, and the attempt's end waits for them", async () => {
    const log: string[] = [];
    const save = spyOn(aiConversations, "saveTurnLiveState").mockImplementation(async (input) => {
      log.push(`start ${input.seq}`);
      // The database stalls on the second save.
      await Bun.sleep(input.seq === 2 ? 1_500 : 10);
      log.push(`end ${input.seq}`);
      return true;
    });
    const publish = spyOn(stream, "publishAiWireEvent").mockResolvedValue(undefined);
    try {
      const pipeline = new __aiExecutorTest.StreamPipeline({
        conversationId: "chat",
        turnId: "turn",
        attempt: 1,
        startSeq: 0,
        leaseOwner: "worker",
        seedBlocks: [],
        maySkipCards: true,
        allowRememberedApprovals: false,
      });
      await pipeline.emitTurnStarted("model");
      await pipeline.emitBaseline();
      await pipeline.applyCompaction("running");
      // The interval ends and saves event 2; the next change waits for the interval after it.
      await Bun.sleep(stream.AI_LIVE_SNAPSHOT_INTERVAL_MS + 100);
      await pipeline.applyCompaction("completed");
      await Bun.sleep(stream.AI_LIVE_SNAPSHOT_INTERVAL_MS);
      await pipeline.flush();
      expect(log).toEqual(["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
    } finally {
      save.mockRestore();
      publish.mockRestore();
    }
  });
});

test("turn policy ignores malformed-only rounds and counts mixed rounds by their ordinary calls", () => {
  const malformed = { type: "tool_call", id: `malformed_${"a".repeat(24)}`, name: "send", args: {} } satisfies ToolCallBlock;
  const entry: AiStoredMessage = {
    id: "m",
    shortId: "m",
    conversationId: "c",
    seq: 1,
    kind: "message",
    message: { role: "assistant", stopReason: "stop", content: [malformed] },
    loopId: "t",
    modelId: null,
    providerModel: null,
    usage: null,
    stopReason: "stop",
    loopAggregate: null,
    loopDoneReason: null,
    compactedAt: null,
    meta: null,
    createdAt: new Date(0).toISOString(),
  };
  const malformedResult: AiStoredMessage = {
    ...entry,
    seq: 2,
    message: { role: "tool_result", callId: malformed.id, name: "send", result: "Failed", isError: true },
  };
  expect(__aiExecutorTest.toolRoundState([entry])).toEqual({ issued: 0, completed: 0 });
  expect(__aiExecutorTest.toolRoundState([entry, malformedResult])).toEqual({ issued: 0, completed: 0 });
  const mixed: AiStoredMessage = {
    ...entry,
    message: {
      role: "assistant",
      stopReason: "tool_use",
      content: [malformed, { type: "tool_call", id: "ordinary", name: "send", args: {} }],
    },
  };
  const ordinaryResult: AiStoredMessage = {
    ...entry,
    seq: 3,
    message: { role: "tool_result", callId: "ordinary", name: "send", result: "Done" },
  };
  expect(__aiExecutorTest.toolRoundState([mixed, malformedResult])).toEqual({ issued: 1, completed: 0 });
  expect(__aiExecutorTest.toolRoundState([mixed, ordinaryResult])).toEqual({ issued: 1, completed: 1 });
});

for (const stopReason of ["error", "interrupted", "aborted", "max_tokens"] as const)
  test(`a ${stopReason} answer never counts as an issued or completed tool round`, () => {
    const message = {
      role: "assistant" as const,
      stopReason,
      content: [{ type: "tool_call" as const, id: "call", name: "send", args: {} }],
    };
    const entry = {
      id: "m",
      shortId: "m",
      conversationId: "c",
      seq: 1,
      kind: "message" as const,
      message,
      loopId: "t",
      modelId: null,
      providerModel: null,
      usage: null,
      stopReason,
      loopAggregate: null,
      loopDoneReason: null,
      compactedAt: null,
      meta: null,
      createdAt: new Date(0).toISOString(),
    };
    expect(__aiExecutorTest.toolRoundState([entry])).toEqual({ issued: 0, completed: 0 });
    expect(
      __aiExecutorTest.toolRoundState([
        entry,
        {
          ...entry,
          seq: 2,
          message: {
            role: "tool_result",
            callId: "call",
            name: "send",
            result: "interrupted",
            isError: true,
          },
        },
      ]),
    ).toEqual({ issued: 0, completed: 0 });
  });

for (const stopReason of ["tool_use", "error", "interrupted", "aborted"] as const)
  test(`executor handles ${stopReason} turn_end without counting unexecuted calls as completed rounds`, async () => {
    const executor = new AiTurnExecutor({ leaseOwner: "worker", heartbeatMs: 1000, enqueueContinuation: async () => {} });
    executor["startHeartbeat"] = () => () => {};
    const pipeline = new __aiExecutorTest.StreamPipeline({
      conversationId: "chat",
      turnId: "turn",
      attempt: 1,
      startSeq: 0,
      leaseOwner: "worker",
      seedBlocks: [],
      maySkipCards: true,
      allowRememberedApprovals: false,
    });
    pipeline.apply = async () => {};
    pipeline.flush = async () => {};
    pipeline.timing.event = async () => {};
    const loop: NessiLoop = {
      async *[Symbol.asyncIterator]() {
        yield {
          ...turn,
          type: "turn_end",
          message: { role: "assistant", stopReason, content: [{ type: "tool_call", id: "call", name: "send", args: {} }] },
        };
      },
      push: () => {},
      steer: () => {},
      abort: () => {},
    };
    let rounds = 0;
    const input = {
      loop,
      pipeline,
      initialRoundFailed: false,
      previousMessages: [],
      rejectedToolCallIds: new Set<string>(),
      conversationId: "chat",
      turnId: "turn",
      abortController: new AbortController(),
      interruption: new AiTurnInterruption(() => {}),
      prepared: prepareAiTools({ tools: [] }),
      personId: undefined,
      allowRememberedApprovals: false,
      rememberableCapabilityApprovals: new Map<string, string>(),
      capabilityActionReviews: new Map<string, CapabilityActionReview>(),
      approvalTargets: new Map(),
      linkedApprovals: new Map(),
      appliedSteers: [],
      noteToolRound: () => {
        rounds++;
      },
      noteToolCall: () => {},
      failureReason: { current: null },
    };
    await executor["driveChatLoop"](input);
    expect(rounds).toBe(stopReason === "tool_use" ? 1 : 0);
    rounds = 0;
    input.abortController.abort();
    await executor["driveChatLoop"](input);
    expect(rounds).toBe(0);
  });

test.each(["fast", "late", "interaction", "code_open", "abort"] as const)("%s client result uses the correct lease path", async (mode) => {
  const signal = new AbortController();
  const name = mode === "interaction" ? "survey" : mode === "code_open" ? "code_open" : "local_list";
  const event: Extract<OutboundEvent, { type: "tool_action_request" }> = {
    ...turn,
    type: "tool_action_request",
    kind: "client_tool",
    callId: "local-1",
    name,
    args: { path: "." },
  };
  const pending: AiPendingTurnActionRecord = {
    conversationId: "chat-1",
    turnId: "turn-1",
    callId: "local-1",
    kind: "client_tool",
    status: "pending",
    name,
    args: event.args,
    approvalScope: name,
    allowAlways: false,
    allowChat: false,
    frontendMode: mode === "interaction" ? "client_interaction" : "client",
    resolvedEvent: null,
  };
  const resolved: AiPendingTurnActionRecord = {
    ...pending,
    status: "resolved",
    resolvedEvent: { type: "tool_result", callId: "local-1", result: { status: "completed", path: "/work", entries: [], nextAfter: null } },
  };
  const config = spyOn(aiConversations, "getTurnRunConfig").mockResolvedValue({ kind: "chat", input: "List files" });
  const save = spyOn(aiConversations, "savePendingTurnAction").mockResolvedValue(true);
  const get = spyOn(aiConversations, "getPendingTurnAction").mockResolvedValue(mode === "fast" ? resolved : pending);
  const markInline = spyOn(aiConversations, "markPendingTurnActionConsumedInline").mockResolvedValue(undefined);
  const suspend = spyOn(aiConversations, "suspendTurn").mockResolvedValue(true);
  const audit = spyOn(aiToolAudit, "noteToolCall").mockResolvedValue(undefined);
  const pipeline = new __aiExecutorTest.StreamPipeline({
    conversationId: "chat-1",
    turnId: "turn-1",
    attempt: 1,
    startSeq: 0,
    leaseOwner: "test",
    seedBlocks: [],
    maySkipCards: true,
    allowRememberedApprovals: false,
  });
  const apply = spyOn(pipeline, "apply").mockResolvedValue(undefined);
  const flush = spyOn(pipeline, "flush").mockResolvedValue(undefined);
  const loop = nessi({
    provider: {
      name: "mock",
      family: "openai-compatible",
      model: "mock",
      contextWindow: 8000,
      capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: false },
      stream: async function* () {
        throw new Error("Model must not run in this test");
      },
    },
    store: memoryStore(),
    tools: [],
    input: "List files",
    systemPrompt: "test",
  });
  const push = spyOn(loop, "push");
  const heartbeatMs = mode === "abort" ? 2000 : 40;
  const executor = new AiTurnExecutor({ leaseOwner: "test", heartbeatMs, enqueueContinuation: async () => {} });
  const timer = mode === "abort" ? setTimeout(() => signal.abort(), 5) : undefined;
  const started = performance.now();
  try {
    expect(
      await executor["handleActionRequest"]({
        event,
        loop,
        pipeline,
        conversationId: "chat-1",
        turnId: "turn-1",
        prepared: {
          tools: [],
          canonicalNames: new Map(),
          approvalPolicies: new Map([[name, "never"]]),
          frontendModes: new Map([[name, mode === "interaction" ? "client_interaction" : "client"]]),
          streamArgs: new Map(),
        },
        personId: undefined,
        allowRememberedApprovals: false,
        rememberableCapabilityApprovals: new Map(),
        capabilityActionReviews: new Map(),
        approvalTargets: new Map(),
        linkedApprovals: new Map(),
        signal: signal.signal,
        interruption: new AiTurnInterruption(() => signal.abort()),
      }),
    ).toBe(mode !== "fast");
    expect(save).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith(event);
    if (mode === "fast") {
      expect(flush).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledTimes(1);
      expect(push).toHaveBeenCalledWith(resolved.resolvedEvent!);
      expect(markInline).toHaveBeenCalledTimes(1);
      expect(markInline).toHaveBeenCalledWith({ conversationId: "chat-1", turnId: "turn-1", callId: event.callId });
      expect(push.mock.invocationCallOrder[0]).toBeGreaterThan(markInline.mock.invocationCallOrder[0]!);
      expect(suspend).not.toHaveBeenCalled();
      expect(get.mock.invocationCallOrder[0]).toBeGreaterThan(flush.mock.invocationCallOrder[0]!);
    } else {
      expect(suspend).toHaveBeenCalledTimes(1);
      expect(push).not.toHaveBeenCalled();
      expect(markInline).not.toHaveBeenCalled();
      if (mode === "interaction" || mode === "code_open") expect(get).not.toHaveBeenCalled();
      if (mode === "late") expect(get).toHaveBeenCalled();
      if (mode === "abort") expect(performance.now() - started).toBeLessThan(heartbeatMs / 2);
    }
  } finally {
    clearTimeout(timer);
    loop.abort();
    config.mockRestore();
    save.mockRestore();
    get.mockRestore();
    markInline.mockRestore();
    suspend.mockRestore();
    audit.mockRestore();
    apply.mockRestore();
    flush.mockRestore();
    push.mockRestore();
  }
});

test("executor never offers remembering a silent review that asks, even with scope", () => {
  const mapper = createEventMapper(1, []);
  const review = { ...reviewFixture(), scope: "mail", ask: "sends" as const };
  mapper.setApprovalReviews(new Map([["call-9", review]]));
  expect(
    mapper.translate({
      ...turn,
      type: "tool_action_request",
      kind: "custom_approval",
      callId: "call-9",
      name: "send",
      args: {},
      message: "Send?",
    })[0],
  ).toMatchObject({ type: "block_set", block: { approval: { review, allowAlways: false, allowChat: false } } });
});

test("executor ignores a scope on an asking policy and uses only authorized remember scopes", () => {
  const review = { ...reviewFixture(), scope: "mail" };
  for (const rememberable of [false, true]) {
    const mapper = createEventMapper(1, []);
    mapper.setApprovalReviews(new Map([["call-9", review]]), rememberable ? new Map([["call-9", "mail"]]) : new Map());
    expect(
      mapper.translate({
        ...turn,
        type: "tool_action_request",
        kind: "custom_approval",
        callId: "call-9-approval-0",
        name: "send",
        args: {},
        message: "Send?",
      })[0],
    ).toMatchObject({ type: "block_set", block: { approval: { allowAlways: rememberable, allowChat: rememberable } } });
  }
});

test("the pipeline keeps the review and check after an approval and execution end", async () => {
  const save = spyOn(aiConversations, "saveTurnLiveState").mockResolvedValue(true);
  const publish = spyOn(stream, "publishAiWireEvent").mockResolvedValue(undefined);
  const review = reviewFixture();
  const pipeline = new __aiExecutorTest.StreamPipeline({
    conversationId: "chat",
    turnId: "turn",
    attempt: 1,
    startSeq: 0,
    leaseOwner: "worker",
    seedBlocks: [{ id: toolBlockId("send"), kind: "tool", callId: "send", name: "demo.send", args: {}, status: "running" }],
    maySkipCards: true,
    allowRememberedApprovals: true,
  });
  try {
    await pipeline.setToolReview("send", review);
    await pipeline.apply({
      agentId: "agent",
      loopId: "turn",
      turnId: "round",
      turnIndex: 0,
      type: "tool_action_request",
      kind: "custom_approval",
      callId: "send-approval-0",
      name: "demo.send",
      args: {},
      message: "Send?",
    });
    expect(pipeline.blocks[0]).toMatchObject({ status: "awaiting_approval", review });
    await pipeline.setToolCheck("send", { state: "checking" });
    expect(pipeline.blocks[0]).toMatchObject({ status: "running", review, check: { state: "checking" } });
    await pipeline.setToolCheck("send", { state: "done", receipt: { text: "Queued" } });
    await pipeline.apply({
      agentId: "agent",
      loopId: "turn",
      turnId: "round",
      turnIndex: 0,
      type: "tool_execution_end",
      callId: "send",
      name: "demo.send",
      result: { data: null },
      isError: false,
    });
    expect(pipeline.blocks[0]).toMatchObject({ status: "completed", review, check: { state: "done", receipt: { text: "Queued" } } });
    expect(pipeline.blocks[0]).toMatchObject({ approval: undefined });
    expect(publish.mock.calls.at(-1)?.[0]).toMatchObject({ type: "block_set", block: { review, check: { state: "done" } } });
  } finally {
    await pipeline.flush();
    save.mockRestore();
    publish.mockRestore();
  }
});

test("chat approval snapshots use the loaded target contract and exclude model-only wording", () => {
  const manifest = compileCapabilities(
    "demo",
    defineCapabilities({
      protocolVersion: 2,
      types: { book: { title: "Book", description: "A book." } },
      actions: {
        move: {
          title: "Move",
          description: "Move a contact.",
          target: "book",
          refs: { destination: "book" },
          input: z.object({ contactId: z.string().describe("Contact ID.") }).strict(),
          data: z.object({}).strict(),
          destructive: false,
          openWorld: false,
          idempotency: "none",
          approval: "rememberable",
          review: () => ({ ok: true, data: { message: "Move contact?", approvalScope: "move-contact" } }),
          run: () => ({ ok: true, data: { data: {} } }),
        },
      },
    }),
  ).manifest;
  const entry = buildAiCapabilityCatalog([
    {
      appId: "demo",
      appName: "Demo",
      appIcon: "ti ti-book",
      appDescription: "Demo",
      endpoint: "http://demo.test",
      manifest,
    },
  ])[0]!;
  const args = { book: "source", destination: "destination", contactId: "contact", approvalReason: "Needed for this task." };
  const call = __aiExecutorTest.capabilityApprovalArgs(entry, args);
  expect(call).toEqual({
    capability: "demo.move",
    target: { type: "demo.book", id: "source" },
    refs: { destination: { type: "demo.book", id: "destination" } },
    input: { contactId: "contact" },
  });
  const normalized = {
    capability: "demo.move",
    target: { type: "demo.book", id: "source" },
    refs: { destination: { type: "demo.book", id: "destination" } },
    input: { contactId: "contact" },
  };
  expect(approvalArgsDigest(call)).toBe(capabilityCallDigest(normalized));
  expect(approvalArgsDigest(__aiExecutorTest.capabilityApprovalArgs(entry, { ...args, book: "other" }))).not.toBe(approvalArgsDigest(call));
  const legacy = { ...entry, operation: { ...entry.operation, target: undefined, refs: undefined } };
  expect(__aiExecutorTest.capabilityApprovalArgs(legacy, args)).toBe(args);
  const appWideArgs = { contactId: "contact" };
  const migratedAppWide = { capability: "demo.move", target: null, refs: {}, input: appWideArgs };
  expect(__aiExecutorTest.capabilityApprovalArgs(legacy, appWideArgs, migratedAppWide)).toEqual(migratedAppWide);
  expect(approvalArgsDigest(__aiExecutorTest.capabilityApprovalArgs(legacy, appWideArgs, migratedAppWide))).toBe(
    capabilityCallDigest(migratedAppWide),
  );
  expect(__aiExecutorTest.capabilityApprovalArgs(undefined, args)).toBe(args);
});

describe("Send now contract regressions", () => {
  test.each(["approval", "custom_approval"] as const)("a skipped %s is not answered with a person's refusal (#3514)", async (kind) => {
    const executor = new AiTurnExecutor({ leaseOwner: "worker", heartbeatMs: 1000, enqueueContinuation: async () => {} });
    executor["startHeartbeat"] = () => () => {};
    const controller = new AbortController();
    const interruption = new AiTurnInterruption(() => controller.abort());
    interruption.begin("other-effect");
    interruption.request();
    interruption.confirm();
    const store = memoryStore();
    const session = spyOn(aiConversations, "createSessionStore").mockReturnValue(store);
    const pushed: unknown[] = [];
    const loop: NessiLoop = {
      async *[Symbol.asyncIterator]() {
        yield {
          ...turn,
          type: "tool_action_request",
          kind,
          callId: kind === "approval" ? "call" : "call-approval-0",
          name: "send",
          args: {},
        };
      },
      push: (event) => {
        pushed.push(event);
      },
      steer: () => {},
      abort: () => {},
    };
    const pipeline = new __aiExecutorTest.StreamPipeline({
      conversationId: "chat",
      turnId: "turn",
      attempt: 1,
      startSeq: 0,
      leaseOwner: "worker",
      seedBlocks: [],
      maySkipCards: true,
      allowRememberedApprovals: false,
    });
    pipeline.timing.event = async () => {};
    pipeline.apply = async () => {};
    pipeline.flush = async () => {};
    try {
      await executor["driveChatLoop"]({
        loop,
        pipeline,
        initialRoundFailed: false,
        previousMessages: [],
        rejectedToolCallIds: new Set(),
        conversationId: "chat",
        turnId: "turn",
        abortController: controller,
        interruption,
        prepared: prepareAiTools({ tools: [] }),
        personId: undefined,
        allowRememberedApprovals: false,
        rememberableCapabilityApprovals: new Map(),
        capabilityActionReviews: new Map(),
        approvalTargets: new Map(),
        linkedApprovals: new Map(),
        appliedSteers: [],
        noteToolRound: () => {},
        noteToolCall: () => {},
        failureReason: { current: null },
      });
      expect(pushed).toEqual([]);
      const messages = await store.load();
      expect(messages).toHaveLength(1);
      expect(messages[0]?.message).toMatchObject({
        role: "tool_result",
        callId: "call",
        reason: kind === "approval" ? "not_run" : "not_returned",
        result: { code: "QUEUE_INTERRUPTED" },
      });
      expect(JSON.stringify(messages)).not.toContain("denied");
      const blocks = buildBlocksFromMessages([
        { seq: 1, message: { role: "assistant", content: [{ type: "tool_call", id: "call", name: "send", args: {} }] } },
        ...messages.map((entry) => ({ ...entry, seq: 2 })),
      ]);
      expect(blocks[0]).toMatchObject({ kind: "tool", status: "running", isError: false });
    } finally {
      session.mockRestore();
    }
  });

  test("a successful heartbeat withdraws an already delivered interrupt before the running effect settles (#3515)", async () => {
    const executor = new AiTurnExecutor({ leaseOwner: "worker", heartbeatMs: 60_000, enqueueContinuation: async () => {} });
    const controller = new AbortController();
    const interruption = new AiTurnInterruption(() => controller.abort());
    interruption.begin("effect");
    interruption.request();
    const heartbeat = spyOn(aiConversations, "heartbeatTurn").mockResolvedValue(true);
    const get = spyOn(aiConversations, "getTurn").mockResolvedValue({
      id: "turn",
      shortId: "turn",
      conversationId: "chat",
      status: "running",
      attempt: 1,
      modelId: null,
      createdAt: "2026-11-17T00:00:00Z",
      completedAt: null,
      error: null,
      cancellationReason: null,
      cancelRequestedAt: null,
    });
    const stop = executor["startHeartbeat"]("chat", "turn", controller, interruption);
    try {
      await Bun.sleep(0);
      interruption.settled("effect");
      expect(controller.signal.aborted).toBe(false);
      expect(interruption.draining).toBe(false);
      expect(() => interruption.begin("next-effect")).not.toThrow();
    } finally {
      stop();
      heartbeat.mockRestore();
      get.mockRestore();
    }
  });

  test("a queue interrupt cannot keep a worker alive after losing its lease (#3515)", async () => {
    const executor = new AiTurnExecutor({ leaseOwner: "worker", heartbeatMs: 60_000, enqueueContinuation: async () => {} });
    const controller = new AbortController();
    const interruption = new AiTurnInterruption(() => controller.abort());
    interruption.begin("effect");
    const heartbeat = spyOn(aiConversations, "heartbeatTurn").mockResolvedValue(false);
    const get = spyOn(aiConversations, "getTurn").mockResolvedValue({
      id: "turn",
      shortId: "turn",
      conversationId: "chat",
      status: "running",
      attempt: 1,
      modelId: null,
      createdAt: "2026-11-17T00:00:00Z",
      completedAt: null,
      error: null,
      cancellationReason: "queue_interrupt",
      cancelRequestedAt: "2026-11-17T11:59:59Z",
    });
    const stop = executor["startHeartbeat"]("chat", "turn", controller, interruption);
    try {
      await Bun.sleep(0);
      expect(heartbeat).toHaveBeenCalledTimes(2);
      expect(controller.signal.aborted).toBe(true);
    } finally {
      stop();
      heartbeat.mockRestore();
      get.mockRestore();
    }
  });

  test("a queue interrupt cannot override an expired turn deadline (#3515)", async () => {
    const now = spyOn(Date, "now").mockReturnValue(Date.parse("2026-11-17T12:00:00Z"));
    const executor = new AiTurnExecutor({ leaseOwner: "worker", heartbeatMs: 60_000, enqueueContinuation: async () => {} });
    const controller = new AbortController();
    const interruption = new AiTurnInterruption(() => controller.abort());
    interruption.begin("effect");
    const heartbeat = spyOn(aiConversations, "heartbeatTurn").mockResolvedValue(false);
    const get = spyOn(aiConversations, "getTurn").mockResolvedValue({
      id: "turn",
      shortId: "turn",
      conversationId: "chat",
      status: "running",
      attempt: 1,
      modelId: null,
      createdAt: "2026-11-17T00:00:00Z",
      completedAt: null,
      error: null,
      cancellationReason: "queue_interrupt",
      cancelRequestedAt: "2026-11-17T11:59:59Z",
      deadline: "2026-11-17T11:59:59Z",
      runBudgetMs: 60_000,
    });
    const stop = executor["startHeartbeat"]("chat", "turn", controller, interruption);
    try {
      await Bun.sleep(0);
      expect(controller.signal.aborted).toBe(true);
      expect(controller.signal.reason?.turnError()).toEqual({ code: "time_limit", limitMinutes: 1 });
    } finally {
      stop();
      heartbeat.mockRestore();
      get.mockRestore();
      now.mockRestore();
    }
  });
});

describe("Send now tool-start races", () => {
  const startLoop = (tool: Tool) => {
    const store = memoryStore();
    let calls = 0;
    const loop = nessi({
      agentId: "fixture",
      loopId: "turn",
      input: "Run the effect",
      systemPrompt: "",
      store,
      tools: [tool],
      maxTurns: 2,
      provider: {
        name: "fixture",
        family: "openai-compatible",
        model: "fixture",
        capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: false },
        async *stream() {
          if (calls++ === 0) {
            yield { type: "block_start", blockId: "call", index: 0, kind: "tool_call", callId: "effect", name: tool.def.name };
            yield {
              type: "block_end",
              blockId: "call",
              index: 0,
              block: { type: "tool_call", id: "effect", name: tool.def.name, args: {} },
            };
          }
          yield { type: "usage", usage: { input: 1, output: 1, total: 2 }, finishReason: "stop" };
        },
      },
    });
    const result = Promise.withResolvers<Extract<OutboundEvent, { type: "tool_execution_end" }>>();
    const finished = (async () => {
      for await (const event of loop) if (event.type === "tool_execution_end") result.resolve(event);
      return (await store.load()).flatMap(({ message }) => (message.role === "tool_result" ? [message] : []));
    })();
    return { result: result.promise, finished };
  };

  test.each(["automatic", "authoring"] as const)(
    "queue interruption cannot bypass or refill automatic and authoring tool limits (%s)",
    async (mode) => {
      const controller = new AbortController();
      const interruption = new AiTurnInterruption(() => controller.abort());
      const held = Promise.withResolvers<void>();
      const waiting = interruption.waitForDecision.bind(interruption);
      const wait = spyOn(interruption, "waitForDecision").mockImplementation((signal) => {
        held.resolve();
        return waiting(signal);
      });
      const audit = spyOn(aiToolAudit, "noteToolStarted").mockResolvedValue(true);
      const allocation = mode === "automatic" ? AUTOMATION_TURN_BUDGET : CODE_AUTHORING_TURN_BUDGET;
      const guard = createCodeAuthoringTurnBudget({
        selected: true,
        nonPerson: mode === "automatic",
        priorCalls: { calls: allocation.modelCalls, inputTokens: 1234 },
        finishedToolCalls: Array.from({ length: 3 }, (_, i) => ({
          callId: `prior-${i}`,
          name: "code_test",
          args: { codeId: "c6" },
          status: "failed" as const,
          result: "same failure",
        })),
      });
      let effects = 0;
      const body = defineTool({ name: "code_test", description: "Check", inputSchema: z.object({}), timeoutMs: false }).server(async () => {
        effects++;
        return { ok: true };
      });
      const [bounded] = guard.tools([body]);
      const review = { kind: "chat" as const, input: "Review", codeReview: { codeId: "c6", versionId: "v6" } };
      expect(["code_test", "write_file", "code_run"].filter((name) => aiCodeReviewToolAllowed(review, name))).toEqual(["code_test"]);
      if (!bounded || bounded.kind !== "server") throw new Error("Missing bounded server tool");
      const tool = __aiExecutorTest.guardToolStart(bounded, {
        conversationId: "chat",
        turnId: "turn",
        toolName: "code_test",
        signal: controller.signal,
        interruption,
        assertMayGoOn: async () => {},
      });
      interruption.request();
      const run = startLoop(tool);
      try {
        await held.promise;
        expect(effects).toBe(0);
        expect(audit).not.toHaveBeenCalled();
        interruption.withdraw();
        const results = await run.finished;
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ result: { error: { code: "code_authoring_turn_limit" } } });
        expect(effects).toBe(0);
        expect(audit).toHaveBeenCalledTimes(1);
        let upstream = 0;
        const provider: Provider = {
          name: "bounded",
          model: "fixture",
          family: "openai-compatible",
          capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: false },
          async *stream() {
            upstream++;
            yield { type: "block_end", blockId: "answer", index: 0, block: { type: "text", text: "Forbidden" } };
          },
        };
        for (let retry = 0; retry < 2; retry++)
          for await (const _ of guard.wrap(provider).stream({ messages: [] })) {
            /* consume terminal local response */
          }
        expect(upstream).toBe(0);
        expect(["code_test", "write_file"].filter((name) => aiCodeReviewToolAllowed(review, name))).toEqual(["code_test"]);
      } finally {
        interruption.withdraw();
        controller.abort();
        await run.finished;
        wait.mockRestore();
        audit.mockRestore();
      }
    },
  );
  test.each(["question for access", "audit"] as const)(
    "withdrawal while the %s waits resumes the same call without execution_failed",
    async (waits) => {
      const controller = new AbortController();
      const interruption = new AiTurnInterruption(() => controller.abort());
      const entered = Promise.withResolvers<void>();
      const answered = Promise.withResolvers<void>();
      const pause = async (at: typeof waits) => {
        if (at !== waits) return;
        entered.resolve();
        await answered.promise;
      };
      const held = Promise.withResolvers<void>();
      let executions = 0;
      const audit = spyOn(aiToolAudit, "noteToolStarted").mockImplementation(async () => {
        await pause("audit");
        return true;
      });
      const waitForDecision = interruption.waitForDecision.bind(interruption);
      const wait = spyOn(interruption, "waitForDecision").mockImplementation((signal) => {
        if (interruption.draining) held.resolve();
        return waitForDecision(signal);
      });
      const tool = __aiExecutorTest.guardToolStart(
        defineTool({ name: "effect", description: "Effect", inputSchema: z.object({}), timeoutMs: false }).server(async () => {
          executions++;
          return { done: true };
        }),
        {
          conversationId: "chat",
          turnId: "turn",
          toolName: "effect",
          signal: controller.signal,
          interruption,
          assertMayGoOn: () => pause("question for access"),
        },
      );
      const run = startLoop(tool);
      try {
        await entered.promise;
        interruption.request();
        // The database has already withdrawn the request: its audit succeeds.
        // Local withdrawal arrives only after the audit has returned.
        answered.resolve();
        await Promise.race([held.promise, run.finished]);
        interruption.withdraw();
        const results = await run.finished;
        expect(results).toHaveLength(1);
        expect(results[0]).toMatchObject({ result: { done: true } });
        expect(results[0]?.isError).not.toBe(true);
        expect(executions).toBe(1);
        expect(audit).toHaveBeenCalledTimes(1);
      } finally {
        interruption.withdraw();
        answered.resolve();
        await run.finished;
        wait.mockRestore();
        audit.mockRestore();
      }
    },
  );

  test.each(["initial barrier", "audit retry", "audit wait", "final barrier"] as const)(
    "a tool timeout at %s cannot start the body after withdrawal",
    async (phase) => {
      const controller = new AbortController();
      const interruption = new AiTurnInterruption(() => controller.abort());
      const settled = Promise.withResolvers<void>();
      const audited = Promise.withResolvers<boolean>();
      let executions = 0;
      let auditCalls = 0;
      const audit = spyOn(aiToolAudit, "noteToolStarted").mockImplementation(async () => {
        if (auditCalls++ === 0) {
          if (phase === "audit wait") return audited.promise;
          if (phase !== "initial barrier") interruption.request();
          return phase !== "audit retry";
        }
        return true;
      });
      if (phase === "initial barrier") interruption.request();
      const guarded = __aiExecutorTest.guardToolStart(
        defineTool({ name: "effect", description: "Effect", inputSchema: z.object({}), timeoutMs: 20 }).server(async () => {
          executions++;
          return { done: true };
        }),
        {
          conversationId: "chat",
          turnId: "turn",
          toolName: "effect",
          signal: controller.signal,
          interruption,
          assertMayGoOn: async () => {},
        },
      );
      const run = startLoop({
        ...guarded,
        execute: async (args, context) => {
          try {
            return await guarded.execute(args, context);
          } finally {
            settled.resolve();
          }
        },
      });
      try {
        const result = await run.result;
        interruption.withdraw();
        audited.resolve(true);
        await settled.promise;
        const results = await run.finished;
        expect(result).toMatchObject({ isError: true, result: expect.stringContaining("timed out") });
        expect(results[0]?.reason).toBe("timeout");
        expect(results).toHaveLength(1);
        expect(executions).toBe(0);
        expect(audit).toHaveBeenCalledTimes(phase === "initial barrier" ? 0 : 1);
      } finally {
        interruption.withdraw();
        audited.resolve(true);
        controller.abort();
        await run.finished;
        await settled.promise;
        audit.mockRestore();
      }
    },
  );
});
