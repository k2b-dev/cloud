import type { Message } from "@k2b/nessi";
import { z } from "zod";
import { compileCapabilities } from "../_internal/capabilities";
import { reviewFixture } from "../_internal/capability-review.test-fixture";
import { defineCapabilities } from "../contracts/capabilities";
import { buildAiCapabilityCatalog } from "./capabilities";
import type { AiStoredMessage } from "./types";

export const formAt = "2026-12-01T12:00:00.000Z";
export const formApp = {
  appId: "art",
  appName: "Art",
  appIcon: "ti ti-box",
  appDescription: "Art",
  endpoint: "http://art:3000",
  manifest: compileCapabilities(
    "art",
    defineCapabilities({
      protocolVersion: 2,
      queries: {
        inspect: {
          title: "Inspect",
          description: "Inspect an item",
          input: z.strictObject({
            title: z.string().describe("Title"),
            count: z.number().describe("Count"),
            revision: z.number().describe("Revision"),
          }),
          data: z.object({}),
          openWorld: false,
          run: async () => ({ ok: true, data: { data: {} } }),
        },
      },
      actions: {
        save: {
          title: "Save",
          description: "Save an item",
          input: z.strictObject({
            title: z.string().describe("Title"),
            count: z.number().describe("Count"),
            revision: z.number().describe("Revision"),
          }),
          data: z.object({}),
          openWorld: false,
          destructive: true,
          idempotency: "required",
          policy: { ask: "cannot_undo" },
          review: async () => ({ ok: true, data: { ...reviewFixture(), ask: "cannot_undo" } }),
          run: async () => ({ ok: true, data: { data: {} } }),
        },
      },
    }),
  ).manifest,
};
export const formCatalog = buildAiCapabilityCatalog([formApp]);
export const storedFormMessage = (
  seq: number,
  message: Message,
  meta: AiStoredMessage["meta"] = null,
  loopId = "turn-1",
): AiStoredMessage => ({
  id: `message-${seq}`,
  shortId: `Msg00${seq}`,
  conversationId: "conversation-1",
  seq,
  kind: "message",
  message,
  loopId,
  modelId: null,
  providerModel: null,
  usage: null,
  stopReason: null,
  loopAggregate: null,
  loopDoneReason: null,
  compactedAt: null,
  meta,
  createdAt: formAt,
});
export const formResult = (then: { query: string } | { action: string } = { query: "art.query.inspect" }, fixedInput = true) => ({
  data: {},
  view: {
    version: 1,
    blocks: [
      {
        kind: "Section",
        title: "Item",
        children: [
          {
            kind: "Form",
            id: "item",
            title: "Edit item",
            submit: "Save",
            then,
            ...(fixedInput ? { input: { revision: 3 } } : {}),
            fields: [
              { kind: "text", name: "title", label: "Title", required: true, pattern: "[A-Z].*", maxLength: 40, value: "Old" },
              { kind: "number", name: "count", label: "Count", required: true, min: 0, max: 10, step: 0.1 },
              ...(!fixedInput ? [{ kind: "number", name: "revision", label: "Revision", required: true }] : []),
            ],
          },
        ],
      },
    ],
  },
});
export const formHistory = (turnId = "turn-1", callId = "call-1", seq = 1, then?: { query: string } | { action: string }) => [
  storedFormMessage(
    seq,
    { role: "assistant", content: [{ type: "tool_call", id: callId, name: "art__query__edit", args: {} }] },
    {
      toolPresentations: {
        [callId]: { kind: "capability", appId: "art", appName: "Art", appIcon: "ti ti-box", title: "Edit", capabilityKind: "query" },
      },
    },
    turnId,
  ),
  storedFormMessage(seq + 1, { role: "tool_result", callId, name: "art__query__edit", result: formResult(then) }, null, turnId),
];
export const formTarget = {
  turnId: "turn-1",
  toolCallId: "call-1",
  blockId: "item",
  values: { title: "New", count: 0.3 },
  catalog: formCatalog,
};
