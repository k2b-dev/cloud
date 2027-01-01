import { describe, expect, test } from "bun:test";
import type { AiStoredMessage } from "../types";
import { laterMessages } from "./retry-question";

// How many messages "Delete N messages?" names: what stands in the window after the answer that is made anew.

let seq = 0;
const stored = (id: string, message: AiStoredMessage["message"], loopId: string | null, meta: AiStoredMessage["meta"] = null) =>
  ({
    id,
    shortId: id,
    conversationId: "chat",
    seq: ++seq,
    kind: "message",
    message,
    loopId,
    modelId: null,
    providerModel: null,
    usage: null,
    stopReason: null,
    loopAggregate: null,
    loopDoneReason: message.role === "assistant" ? "stop" : null,
    compactedAt: null,
    meta,
    createdAt: "2026-11-04T09:00:00.000Z",
  }) satisfies AiStoredMessage;
const user = (id: string, loopId: string | null, meta: AiStoredMessage["meta"] = null) =>
  stored(id, { role: "user", content: [{ type: "text", text: id }] }, loopId, meta);
const answer = (id: string, loopId: string | null, meta: AiStoredMessage["meta"] = null) =>
  stored(id, { role: "assistant", content: [{ type: "text", text: id }] }, loopId, meta);
/** An answer of several steps: a tool call, its result, and the words. */
const steps = (id: string, loopId: string) => [
  stored(`${id}-call`, { role: "assistant", content: [{ type: "tool_call", id: `${id}-c`, name: "web_search", args: {} }] }, loopId),
  stored(`${id}-result`, { role: "tool_result", callId: `${id}-c`, name: "web_search", result: "ok" }, loopId),
  answer(id, loopId),
];
const count = (messages: AiStoredMessage[], of: string, turnId?: string) =>
  laterMessages({ messages: () => messages, activeTurn: () => (turnId ? { turnId } : null) }, { id: of });

describe("messages a retry deletes beyond the ones it makes anew", () => {
  test("the newest answer deletes none, however many steps it took", () => {
    const chat = [user("u1", "a"), answer("a1", "a"), user("u2", "b"), ...steps("a2", "b")];
    expect(count(chat, "u2")).toBe(0);
    expect(count(chat, "u1")).toBe(2);
  });

  test("an answer of several steps counts once", () => {
    const chat = [user("u1", "a"), answer("a1", "a"), user("u2", "b"), ...steps("a2", "b")];
    expect(count(chat, "u1")).toBe(2);
  });

  test("a message without an answer counts only what follows it", () => {
    const chat = [user("u1", "a"), answer("a1", "a"), user("u2", "b")];
    expect(count(chat, "u2")).toBe(0);
    expect(count(chat, "u1")).toBe(1);
    // The unanswered one in the middle: its follower and that one's answer stay to be counted.
    const middle = [user("u1", "a"), user("u2", "b"), answer("a2", "b")];
    expect(count(middle, "u1")).toBe(2);
  });

  test("the quiet line of an automation is no message, a message an automation wrote is one", () => {
    const fact = user("alarm", null, { wakeupEvent: { type: "set" } as never });
    const chat = [user("u1", "a"), answer("a1", "a"), fact];
    expect(count(chat, "u1")).toBe(0);
    const written = user("auto", "b", { origin: { kind: "automation", id: "code", name: "Belege" } as never });
    expect(count([...chat, written, answer("a2", "b")], "u1")).toBe(2);
  });

  test("a delivered routine result is no answer to the person's message", () => {
    const result = answer("r", null, { scheduledTask: { occurrenceId: "o" } as never });
    expect(count([user("u1", "a"), result], "u1")).toBe(1);
  });

  test("guidance sent during an answer and what Gustav writes after it are later messages", () => {
    const chat = [user("u1", "a"), answer("a1", "a"), user("steer", "a", { steerId: "s" }), answer("a1-rest", "a")];
    expect(count(chat, "u1")).toBe(2);
    expect(count(chat, "steer")).toBe(0);
  });

  test("a turn that runs or waits counts with its message and its answer, unless it is the answer made anew", () => {
    const chat = [user("u1", "a"), answer("a1", "a"), user("u2", "b")];
    expect(count(chat, "u1", "b")).toBe(2);
    expect(count(chat, "u2", "b")).toBe(0);
    expect(count([...chat, answer("a2", "b")], "u1", "b")).toBe(2);
  });

  test("a message the window no longer shows asks nothing", () => {
    expect(count([user("u1", "a")], "gone")).toBe(0);
  });
});
