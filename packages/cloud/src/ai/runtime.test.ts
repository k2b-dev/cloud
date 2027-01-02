import { describe, expect, spyOn, test } from "bun:test";
import type { RequestActor } from "../server";
import { userResourceContext } from "./resource-context.test-fixture";
import { __aiRuntimeTest, abortAiTurn, registerAiTurnAbortHandler } from "./runtime";
import { aiConversations } from "./store";

describe("AI action response idempotency", () => {
  test("accepts only an identical replay", () => {
    expect(
      __aiRuntimeTest.actionMatchesResolvedEvent(
        { type: "approval_response", approved: true },
        { type: "approval_response", callId: "call-1", approved: true },
        "call-1",
      ),
    ).toBe(true);
    expect(
      __aiRuntimeTest.actionMatchesResolvedEvent(
        { type: "approval_response", approved: false },
        { type: "approval_response", callId: "call-1", approved: true },
        "call-1",
      ),
    ).toBe(false);
    expect(
      __aiRuntimeTest.actionMatchesResolvedEvent(
        { type: "tool_result", result: { nested: { ok: true }, values: [1, 2] } },
        { type: "tool_result", callId: "call-2", result: { nested: { ok: true }, values: [1, 2] } },
        "call-2",
      ),
    ).toBe(true);
    expect(
      __aiRuntimeTest.actionMatchesResolvedEvent(
        { type: "tool_result", result: { ok: false } },
        { type: "tool_result", callId: "call-2", result: { ok: true } },
        "call-2",
      ),
    ).toBe(false);
  });
});

test("review submission hooks cannot block cancellation of an ordinary turn", async () => {
  let calls = 0;
  const dispose = registerAiTurnAbortHandler(async () => {
    calls++;
    throw new Error("Review host unavailable");
  });
  const config = spyOn(aiConversations, "getTurnRunConfig").mockResolvedValue({ kind: "chat", input: "ordinary" });
  const active = spyOn(aiConversations, "getActiveTurn").mockResolvedValue(null);
  const request = spyOn(aiConversations, "requestTurnAbort").mockResolvedValue({ found: false });
  try {
    expect(
      await abortAiTurn({
        conversationId: "chat",
        turnId: "turn",
        asker: null,
        actor: userResourceContext({ type: "user", userId: "11111111-1111-4111-8111-111111111111" }).actor,
      }),
    ).toEqual({ ok: true });
    expect(calls).toBe(0);
  } finally {
    dispose();
    config.mockRestore();
    active.mockRestore();
    request.mockRestore();
  }
});

test("Composer cancellation closes a review host's submission gate before aborting the turn", async () => {
  const steps: string[] = [];
  const dispose = registerAiTurnAbortHandler(async () => {
    steps.push("submission-gate-closed");
  });
  const config = spyOn(aiConversations, "getTurnRunConfig").mockResolvedValue({
    kind: "chat",
    input: "fixed",
    codeReview: { codeId: "c_review", versionId: "11111111-1111-4111-8111-111111111111" },
  });
  const active = spyOn(aiConversations, "getActiveTurn").mockResolvedValue(null);
  const request = spyOn(aiConversations, "requestTurnAbort").mockImplementation(async () => {
    steps.push("turn-aborted");
    return { found: false };
  });
  try {
    await abortAiTurn({
      conversationId: "chat",
      turnId: "turn",
      asker: null,
      actor: userResourceContext({ type: "user", userId: "11111111-1111-4111-8111-111111111111" }).actor,
    });
    expect(steps).toEqual(["submission-gate-closed", "turn-aborted"]);
  } finally {
    dispose();
    config.mockRestore();
    active.mockRestore();
    request.mockRestore();
  }
});

describe("interactive cancellation intent", () => {
  const person = userResourceContext({ type: "user", userId: "11111111-1111-4111-8111-111111111111" }).actor;
  const machine: RequestActor = {
    kind: "service_account",
    serviceAccount: {
      id: "44444444-4444-4444-8444-444444444444",
      name: "Automation",
      kind: "standalone",
      status: "active",
      delegatedUserId: null,
      appId: null,
      resourceType: null,
      resourceId: null,
      createdBy: null,
      createdAt: "2026-11-18T00:00:00Z",
    },
    delegatedUser: null,
    scopes: ["write"],
  };
  test.each([
    { actor: person, reason: undefined, expected: "user" },
    { actor: machine, reason: undefined, expected: "service_account" },
    { actor: person, reason: "retry" as const, expected: "retry" },
    { actor: machine, reason: "retry" as const, expected: "retry" },
  ])("uses $expected cancellation for the caller's intent", async ({ actor, reason, expected }) => {
    const active = spyOn(aiConversations, "getActiveTurn").mockResolvedValue(null);
    const request = spyOn(aiConversations, "requestTurnAbort").mockResolvedValue({ found: false });
    try {
      await abortAiTurn({ conversationId: "chat", turnId: "turn", asker: null, actor, reason });
      expect(request).toHaveBeenCalledWith(expect.objectContaining({ conversationId: "chat", turnId: "turn", reason: expected }));
    } finally {
      request.mockRestore();
      active.mockRestore();
    }
  });
});
