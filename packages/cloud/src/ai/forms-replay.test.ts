import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { memoryStore, nessi, type Provider } from "@k2b/nessi";
import { reviewFixture } from "../_internal/capability-review.test-fixture";
import { person } from "../_internal/define-app.test-fixture";
import type { dispatchCapability } from "../api/capabilities";
import { createAiToolResolver, createRunToolStore } from "./capabilities";
import { executeAiCapability, reviewAiCapability } from "./capability-execution";
import { resolveAiForm } from "./forms";
import { formApp, formAt, formHistory, formTarget } from "./forms.test-fixture";
import { aiToolAudit } from "./tool-audit";

afterEach(() => mock.restore());

test.each(["query", "action"] as const)(
  "the admitted form's pending %s uses current capability dispatch before inference, with normal approval",
  async (kind) => {
    const resolved = resolveAiForm(
      formHistory("turn-1", "call-1", 1, kind === "query" ? { query: "art.query.inspect" } : { action: "art.action.save" }),
      formTarget,
      { locale: "en", timeZone: "UTC" },
      formAt,
    );
    const entry = resolved.then.entry;
    const authority = {
      actor: { kind: "user" as const, user: person },
      accessSubject: { type: "user" as const, userId: person.id },
      credentialKind: "session" as const,
      scopes: [],
    };
    const store = memoryStore();
    await store.append({ role: "user", content: [{ type: "text", text: resolved.text }] });
    await store.append({
      role: "assistant",
      content: [{ type: "tool_call", id: "form-call", name: entry.providerName, args: resolved.then.input }],
    });
    const steps: string[] = [];
    spyOn(aiToolAudit, "noteCapabilityDispatch").mockResolvedValue(true);
    const dependencies = {
      dispatch: async (request: Parameters<typeof dispatchCapability>[0]) => {
        expect(request.authority).toEqual(authority);
        expect(request.input).toEqual({ revision: 3, title: "New", count: 0.3 });
        steps.push(request.review ? "review" : "dispatch");
        return Response.json(request.review ? { ...reviewFixture(), ask: "cannot_undo" } : { data: { saved: true } });
      },
    };
    const tools = createAiToolResolver({
      conversationId: "conversation",
      actor: authority.actor,
      authority,
      staticTools: [],
      store: createRunToolStore([entry.name]),
      listApps: async () => [{ id: "art", name: "Art", description: "Art", icon: "ti ti-box", routes: [], baseUrl: "http://art:3000" }],
      listRegistry: async () => [formApp],
      review: (operation, args, context) =>
        reviewAiCapability({ conversationId: "conversation", turnId: "turn", authority, entry: operation, args, context, dependencies }),
      execute: (operation, args, context) =>
        executeAiCapability({ conversationId: "conversation", turnId: "turn", authority, entry: operation, args, context, dependencies }),
    });
    const provider: Provider = {
      name: "form-test",
      family: "openai-compatible",
      model: "fixture",
      contextWindow: 32_000,
      capabilities: { streaming: true, tools: true, images: false, thinking: false, usage: false },
      stream: async function* (request) {
        steps.push("model");
        expect(request.messages.at(-1)).toMatchObject({ role: "tool_result", callId: "form-call", result: { data: { saved: true } } });
        yield { type: "usage", usage: { input: 10, output: 1, total: 11 }, finishReason: "stop" };
      },
    };
    const loop = nessi({ loopId: "turn", store, provider, tools, systemPrompt: "Test" });
    for await (const event of loop) {
      if (event.type === "tool_action_request") {
        expect(kind).toBe("action");
        expect(steps).toEqual(["review"]);
        expect(event.kind).toBe("custom_approval");
        steps.push("approval");
        loop.push({ type: "approval_response", callId: event.callId, approved: true });
      }
    }
    expect(steps).toEqual(kind === "action" ? ["review", "approval", "dispatch", "model"] : ["dispatch", "model"]);
  },
);
