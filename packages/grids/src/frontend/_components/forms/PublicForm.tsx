import type { DateContext } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Notice, useLocale } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { PublicRenderableForm } from "../../../service/forms";
import { resolvePublicMessages } from "../../public/messages";
import { errorMessage } from "../utils/api-helpers";
import { FormComputedSummary } from "./FormComputedSummary";
import { createFormSections, focusFormField } from "./FormSections";
import { buildFormSubmitPayload, buildInitialValues, type FrontendField, type InlineCreateState, userInputEntriesOf } from "./form-fields";
import { formValidationFailures } from "./form-validation-failures";
import { gridsFormMessages } from "./messages";
import { normalizeNumberInput } from "./number-input";
import { PublicFormField } from "./PublicFormField";
import {
  PublicFieldCell,
  PublicFieldGrid,
  PublicFieldset,
  PublicFormFoot,
  PublicFormFrame,
  PublicFormHead,
  PublicFormPart,
  PublicThanks,
} from "./public-form-parts";

export type PublicFormProps = {
  publicToken: string;
  /** Form config (fields, labels, defaults): server-trusted, without server-applied values. */
  form: PublicRenderableForm;
  /** The table's fields the form shows, so each entry knows its type and options. */
  fields: FrontendField[];
  inlineTargetFields?: Record<string, FrontendField[]>;
  dateConfig?: DateContext;
  /** Who receives the answers: the installation's name, for the foot's note. */
  recipient: string;
};

/** Field types whose control sends its text under the field's id, so autofill reaches the form before it is sent. */
const TEXT_TYPES = new Set(["text", "longtext", "json", "number", "duration"]);

/**
 * The public form on v2 (mockup `p-pubform`): its head, its fields in reading order (two short ones share a row from
 * 768 px), the one filled action "Absenden" that stays pressable and jumps to the first error, and after a send a
 * thank-you in its place that says what happens next, with "Noch eine Antwort senden". It posts to the form's public
 * submit address with the payload of the shared form renderer, once per attempt (idempotency key).
 */
export default function PublicForm(props: PublicFormProps) {
  const locale = useLocale();
  const t = () => gridsFormMessages.resolve([locale()]).t;
  const p = () => resolvePublicMessages(locale()).t;
  const fieldsById = new Map(props.fields.map((field) => [field.id, field]));
  const entries = userInputEntriesOf(props.form.config.fields);
  const initialValues = () => buildInitialValues(entries, props.fields);
  let formRef: HTMLFormElement | undefined;

  const [values, setValues] = createSignal<Record<string, unknown>>(initialValues());
  const sections = createFormSections(entries, values());
  const [inlineCreates, setInlineCreates] = createSignal<InlineCreateState>({});
  const [dirty, setDirty] = createSignal(false);
  const [submissionAttempt, setSubmissionAttempt] = createSignal<Record<string, unknown> | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [done, setDone] = createSignal(false);
  const [clientReady, setClientReady] = createSignal(false);
  const [attempted, setAttempted] = createSignal(false);
  const failures = createMemo(() =>
    attempted()
      ? formValidationFailures({
          validations: props.form.config.validations,
          entries,
          fieldsById,
          values: values(),
          inlineCreates: inlineCreates(),
          inlineTargetFields: props.inlineTargetFields,
          context: { locale: locale(), dateConfig: props.dateConfig },
        })
      : [],
  );
  const errors = createMemo(() => Object.fromEntries(failures().map((failure) => [failure.errorFieldId, failure.message])));
  const anyRequired = entries.some((entry) => entry.required ?? fieldsById.get(entry.fieldId)?.required);
  const linksNewRecords = () =>
    entries.some((entry) => {
      if (!entry.inlineCreate?.enabled) return false;
      const selected = values()[entry.fieldId];
      return Array.isArray(selected) && (inlineCreates()[entry.fieldId] ?? []).some((draft) => selected.includes(draft.tempId));
    });

  const setValue = (fieldId: string, value: unknown) => {
    if (submissionAttempt()) return;
    setValues((current) => ({ ...current, [fieldId]: value }));
    setDirty(true);
  };
  const setDrafts = (fieldId: string, drafts: InlineCreateState[string]) => {
    if (submissionAttempt()) return;
    setInlineCreates((current) => ({ ...current, [fieldId]: drafts }));
    setDirty(true);
  };
  const again = () => {
    setValues(initialValues());
    setInlineCreates({});
    setAttempted(false);
    setSubmissionAttempt(null);
    setError(null);
    setDone(false);
  };

  onMount(() => {
    setClientReady(true);
    const warn = (event: BeforeUnloadEvent) => {
      // the redirect after a successful submission is the page leaving on purpose, not a loss to warn about
      if (!leaving && (dirty() || send.loading())) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    onCleanup(() => window.removeEventListener("beforeunload", warn));
  });

  /** What the browser filled in (autofill) that no input event reported, as the form keeps it. */
  const filledIn = (): Record<string, unknown> => {
    const filled: Record<string, unknown> = {};
    for (const [key, value] of formRef ? new FormData(formRef).entries() : []) {
      const type = fieldsById.get(key)?.type;
      if (typeof value === "string" && type && TEXT_TYPES.has(type))
        filled[key] = type === "number" ? normalizeNumberInput(value, locale()) : value;
    }
    return filled;
  };

  let leaving = false;
  const send = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      const fields = entries
        .map((entry) => fieldsById.get(entry.fieldId))
        .filter((field): field is FrontendField => Boolean(field && !field.deletedAt));
      const retrying = submissionAttempt() !== null;
      const payload =
        submissionAttempt() ??
        buildFormSubmitPayload(fields, values(), inlineCreates(), { omitEmpty: true, idempotencyKey: crypto.randomUUID() });
      setSubmissionAttempt(payload);
      const response = await apiClient.forms.public[":token"].submit.$post(
        { param: { token: props.publicToken }, json: payload },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) {
        // a refusal is final: the person may change the form; anything else keeps this exact attempt for a retry
        if (!retrying && [400, 401, 403, 404, 422].includes(response.status)) setSubmissionAttempt(null);
        throw new Error(await errorMessage(response, t().submitFailed));
      }
      setDirty(false);
      const redirect = props.form.config.redirectUrl;
      if (redirect) {
        leaving = true;
        window.location.href = redirect;
        return new Promise<never>(() => {});
      }
    },
    onError: (failure) => setError(failure.message),
  });

  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (send.loading()) return;
    setError(null);
    if (!submissionAttempt()) {
      setValues((current) => ({ ...current, ...filledIn() }));
      setAttempted(true);
      const invalid = entries.find((entry) => errors()[entry.fieldId]);
      if (invalid) {
        focusFormField(formRef, invalid.fieldId, sections);
        return;
      }
    }
    if ((await send.mutate()) === "success") setDone(true);
  };

  const fieldOf = (entryId: string) => {
    const entry = entries.find((each) => each.fieldId === entryId);
    const field = fieldsById.get(entryId);
    if (!entry || !field || field.deletedAt) return null;
    return (
      <PublicFieldCell fieldId={entry.fieldId} wide={entry.width !== "compact"} narrow={field.type === "number"}>
        <PublicFormField
          field={field}
          entry={entry}
          value={values()[entry.fieldId]}
          onChange={(value) => setValue(entry.fieldId, value)}
          error={errors()[entry.fieldId]}
          validate={attempted()}
          relationLookupUrl={
            entry.relationFilter ? `/api/grids/forms/public/${props.publicToken}/relations/${entry.fieldId}/lookup` : undefined
          }
          inlineCreates={inlineCreates}
          onInlineCreatesChange={setDrafts}
          inlineTargetFields={props.inlineTargetFields}
          dateConfig={props.dateConfig}
        />
      </PublicFieldCell>
    );
  };

  return (
    <Show
      when={!done()}
      fallback={
        <PublicThanks
          title={p().thanks}
          text={props.form.config.successMessage || undefined}
          action={
            <Button type="button" onClick={again}>
              {p().sendAnother}
            </Button>
          }
        />
      }
    >
      <PublicFormHead
        title={props.form.config.title ?? props.form.name}
        description={props.form.config.description ?? undefined}
        image={props.form.config.titleImage ?? undefined}
      />
      <PublicFormFrame
        ref={(element) => {
          formRef = element;
        }}
        ready={clientReady()}
        onSubmit={(event) => void submit(event)}
      >
        <Show when={linksNewRecords()}>
          <Notice tone="note">{t().linkedRecordsWarning}</Notice>
        </Show>
        <PublicFieldset disabled={send.loading() || submissionAttempt() !== null}>
          <For each={sections.groups}>
            {(group) => {
              const grid = () => (
                <PublicFieldGrid>
                  <For each={group.entries}>{(entry) => fieldOf(entry.fieldId)}</For>
                </PublicFieldGrid>
              );
              return (
                <Show when={group.config} fallback={grid()}>
                  {(part) => (
                    <PublicFormPart
                      title={part().title}
                      description={part().description}
                      foldable={part().collapsible}
                      open={sections.open()[group.firstFieldId] ?? false}
                      onToggle={() =>
                        sections.setOpen((current) => ({ ...current, [group.firstFieldId]: !(current[group.firstFieldId] ?? false) }))
                      }
                    >
                      {grid()}
                    </PublicFormPart>
                  )}
                </Show>
              );
            }}
          </For>
        </PublicFieldset>
        <FormComputedSummary config={props.form.config} fields={props.fields} values={values()} dateConfig={props.dateConfig} />
        <Show when={error()}>
          {(message) => (
            <Notice tone="bad">
              {message()}
              <Show when={submissionAttempt()}> {t().retrySubmission}</Show>
            </Notice>
          )}
        </Show>
        <PublicFormFoot
          required={anyRequired ? p().requiredNote : undefined}
          onlyTo={p().onlyTo({ name: props.recipient })}
          action={
            <Button variant="primary" type="submit" icon="send" mutation={send} failed={false}>
              {props.form.config.submitLabel ?? p().submit}
            </Button>
          }
        />
      </PublicFormFrame>
    </Show>
  );
}
