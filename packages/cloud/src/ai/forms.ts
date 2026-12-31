import { formAsk } from "../api/action-ask";
import { formTimeStyle } from "../blocks/form-dates";
import { checkFormValues, type FormFieldError, type FormValues, formInput } from "../blocks/forms";
import type { ViewFormField } from "../blocks/schema";
import { zoneAt } from "../blocks/text";
import { type CapabilityActionManifest, type CapabilityActionReviewData, capabilityActionPolicy } from "../contracts/capabilities";
import type { AiCapabilityCatalogEntry } from "./capabilities";
import { type AiFormProvenance, formEntries } from "./form-state";
import { capabilityResultView } from "./result-view";
import type { AiStoredMessage } from "./types";

export type AiFormTarget = { turnId: string; toolCallId: string; blockId: string; values: unknown };
export type AiFormSubmission = AiFormTarget & { catalog: readonly AiCapabilityCatalogEntry[] };
/** `fixedInput`: the form also sent values it did not show. */
export type AiFormCall = { callId: string; appId: string; name: string; fixedInput?: true };
export type AiFormCapabilityConsent = (
  entry: AiCapabilityCatalogEntry,
  review: CapabilityActionReviewData | null,
  callId?: string,
) => boolean;

export class AiFormConflict extends Error {
  constructor(readonly code: "form_busy" | "form_closed" | "form_unavailable") {
    super(code);
  }
}
export class AiFormInvalid extends Error {
  constructor(readonly errors: Record<string, FormFieldError>) {
    super("form_invalid");
  }
}

export const conversationForms = (messages: readonly AiStoredMessage[]) =>
  formEntries(messages, (stored) => (stored.message.role === "tool_result" ? capabilityResultView(stored.message.result) : null));

export function projectAiForms(messages: readonly AiStoredMessage[], context: readonly AiStoredMessage[] = messages): AiStoredMessage[] {
  const states = new Map(conversationForms(context).map((entry) => [entry.stored.id, entry.state]));
  return messages.map((stored) => {
    const state = states.get(stored.id);
    return state ? { ...stored, meta: { ...stored.meta, resultForm: state } } : stored;
  });
}

/**
 * What the message in the person's name says about one field. The person reads a day and a time in their own words and
 * zone; the model reads the same text, so a time names its zone. The exact values go to the app with the call.
 */
const answerText = (field: ViewFormField, value: FormValues[string] | undefined, reader: { locale: string; timeZone: string }): string => {
  if ((field.kind !== "date" && field.kind !== "datetime") || typeof value !== "string" || !value) return JSON.stringify(value);
  // A day is the same in every zone.
  const timeZone = field.kind === "date" ? "UTC" : reader.timeZone;
  const at = new Date(value);
  const day = new Intl.DateTimeFormat(reader.locale, { timeZone, dateStyle: "long" }).format(at);
  if (field.kind === "date") return day;
  return `${day}, ${new Intl.DateTimeFormat(reader.locale, { timeZone, ...formTimeStyle(reader.locale) }).format(at)} (${zoneAt(value, timeZone)})`;
};

/** The admission transaction owns this lookup, validation and the first call; no client-supplied action is accepted. */
export function resolveAiForm(
  messages: readonly AiStoredMessage[],
  target: AiFormSubmission,
  reader: { locale: string; timeZone: string },
  at: string,
) {
  const found = conversationForms(messages).find(
    (entry) =>
      entry.stored.loopId === target.turnId &&
      entry.stored.message.role === "tool_result" &&
      entry.stored.message.callId === target.toolCallId &&
      entry.form.id === target.blockId,
  );
  if (!found || found.state.state !== "open") throw new AiFormConflict("form_closed");
  const checked = checkFormValues(found.form, target.values);
  if (!checked.ok) throw new AiFormInvalid(checked.errors);
  const kind = "query" in found.form.then ? "query" : "action";
  const name = "query" in found.form.then ? found.form.then.query : found.form.then.action;
  const entry = target.catalog.find(
    (candidate) =>
      candidate.appId === found.presentation.appId &&
      candidate.kind === kind &&
      `${candidate.appId}.${candidate.kind}.${candidate.operation.localId}` === name,
  );
  if (!entry) throw new AiFormConflict("form_unavailable");
  const provenance: AiFormProvenance = {
    appId: found.presentation.appId,
    appName: found.presentation.appName,
    turnId: target.turnId,
    toolCallId: target.toolCallId,
    blockId: target.blockId,
    values: checked.values,
    at,
  };
  const values = found.form.fields.map((field) => `${field.label}: ${answerText(field, checked.values[field.name], reader)}`).join("\n");
  const text = `${reader.locale.startsWith("de") ? "Eingegeben in" : "Entered in"} ${found.presentation.appName} · ${found.form.title}\n${values}`;
  return {
    /** The stored result that carries the form. */
    sourceId: found.stored.id,
    provenance,
    text,
    then: { entry, input: formInput(found.form, checked.values), fixedInput: Object.keys(found.form.input ?? {}).length > 0 },
  };
}

/**
 * The submission decides for its own first call, and only when the Action asks for nothing. Deleting and sending always
 * keep their single approval. Never authorizes a model call, a second call, or a call that already asked.
 */
export function createFormCapabilityConsent(form: AiFormCall | undefined, settled: boolean): AiFormCapabilityConsent {
  let pending = !settled;
  return (entry, review, callId) => {
    if (!pending || !form || form.callId !== callId || form.appId !== entry.appId || form.name !== entry.name || entry.kind !== "action")
      return false;
    pending = false;
    return (
      review !== null &&
      formAsk(capabilityActionPolicy(entry.app.manifest, entry.operation.localId), entry.operation as CapabilityActionManifest, {
        fixedInput: form.fixedInput === true,
        review,
      }) === undefined
    );
  };
}

/** A frontend tool response cannot manufacture a person's form submission or its provenance. */
export function hasAiFormProvenance(value: unknown): boolean {
  const pending = [value];
  const seen = new Set<object>();
  while (pending.length) {
    const current = pending.pop();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    if ("meta" in current && current.meta && typeof current.meta === "object" && "form" in current.meta) return true;
    if ("blockId" in current && "values" in current && ("toolCallId" in current || "appId" in current)) return true;
    for (const child of Object.values(current)) pending.push(child);
  }
  return false;
}
