import type { FormValues } from "../blocks/forms";
import type { Block, BoundBlockView, ViewFormField } from "../blocks/schema";
import { viewForm } from "../blocks/view-form";
import type { AiStoredMessage, AiToolPresentation } from "./types";

export type AiFormState = { state: "open" | "answered" | "superseded"; values?: FormValues; answeredAt?: string };
export type AiFormProvenance = {
  appId: string;
  appName: string;
  turnId: string;
  toolCallId: string;
  blockId: string;
  values: FormValues;
  at: string;
};

const key = (turnId: string, callId: string, blockId: string) => JSON.stringify([turnId, callId, blockId]);

/** Only stored capability attribution can issue a form. Gustav's own views cannot issue app calls. */
export function formEntries(messages: readonly AiStoredMessage[], viewOf: (stored: AiStoredMessage) => BoundBlockView | null) {
  const calls = new Map<string, Record<string, AiToolPresentation>>();
  const names = new Map<string, Record<string, string>>();
  const answers = new Map<string, AiFormProvenance>();
  for (const stored of messages) {
    if (stored.message.role === "assistant" && stored.loopId) {
      calls.set(stored.loopId, { ...calls.get(stored.loopId), ...stored.meta?.toolPresentations });
      const current = names.get(stored.loopId) ?? {};
      for (const block of stored.message.content) if (block.type === "tool_call") current[block.id] = block.name;
      names.set(stored.loopId, current);
    }
    if (stored.message.role === "user" && stored.meta?.form) {
      const answer = stored.meta.form;
      answers.set(key(answer.turnId, answer.toolCallId, answer.blockId), answer);
    }
  }
  const forms = messages.flatMap((stored) => {
    const result = stored.message;
    if (result.role !== "tool_result" || result.isError || !stored.loopId) return [];
    const presentation = calls.get(stored.loopId)?.[result.callId];
    if (presentation?.kind !== "capability" || names.get(stored.loopId)?.[result.callId] !== result.name) return [];
    // Both canonical and provider names identify the answering app; built-ins such as show/present never do.
    // Long provider names keep their first 50 characters plus a hash; the stored call attribution owns the full identity.
    const providerPrefix = `${presentation.appId}__${presentation.capabilityKind}__`.slice(0, 50);
    if (!result.name.startsWith(`${presentation.appId}.`) && !result.name.startsWith(providerPrefix)) return [];
    const view = viewOf(stored);
    const form = view && viewForm(view.blocks);
    if (!form) return [];
    // The form's own record outlives its message, which a retry can remove.
    const answer = stored.meta?.formAnswer ?? answers.get(key(stored.loopId, result.callId, form.id));
    const state: AiFormState = { state: "open" };
    return [{ stored, form, presentation, answer, state }];
  });
  const newerApps = new Set<string>();
  for (const entry of forms.toReversed()) {
    entry.state = entry.answer
      ? { state: "answered", values: entry.answer.values, answeredAt: entry.answer.at }
      : { state: newerApps.has(entry.presentation.appId) ? "superseded" : "open" };
    newerApps.add(entry.presentation.appId);
  }
  return forms;
}

/** Paged history must never reopen a form already settled by a newer server snapshot. */
export function reconcileProjectedAiForms(messages: readonly AiStoredMessage[]): AiStoredMessage[] {
  const states = new Map(formEntries(messages, (stored) => stored.meta?.resultView ?? null).map((entry) => [entry.stored.id, entry.state]));
  return messages.map((stored) => {
    const current = stored.meta?.resultForm;
    const next = states.get(stored.id);
    if (!next || (current && current.state !== "open" && next.state !== "answered")) return stored;
    return { ...stored, meta: { ...stored.meta, resultForm: next } };
  });
}

/** A settled form shows the submitted values, also to another tab or after a reload. */
export function answeredFormBlocks(blocks: readonly Block[], state?: AiFormState): readonly Block[] {
  if (state?.state !== "answered" || !state.values) return blocks;
  const values = state.values;
  const fieldValue = (field: ViewFormField): ViewFormField => {
    const value = values[field.name];
    if (value == null) return { ...field, value: undefined };
    if (field.kind === "number") return typeof value === "number" ? { ...field, value } : field;
    if (field.kind === "choice") {
      if (field.mode === "many") return Array.isArray(value) ? { ...field, value } : field;
      return typeof value === "string" ? { ...field, value } : field;
    }
    return typeof value === "string" ? { ...field, value } : field;
  };
  return blocks.map((block): Block => {
    if (block.kind === "Section") return { ...block, children: [...answeredFormBlocks(block.children, state)] };
    if (block.kind === "Form" && "then" in block) return { ...block, fields: block.fields.map(fieldValue) };
    return block;
  });
}
