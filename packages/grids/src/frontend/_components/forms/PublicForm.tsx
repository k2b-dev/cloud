import { type DateContext, dates } from "@k2b/stdlib";
import { mutation } from "@k2b/stdlib/solid";
import { Button, Notice, useLocale, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { PublicRenderableForm } from "../../../service/forms";
import { resolvePublicMessages } from "../../public/messages";
import { errorMessage } from "../utils/api-helpers";
import { FormComputedSummary } from "./FormComputedSummary";
import { createFormSections, focusFormField } from "./FormSections";
import { buildFormSubmitPayload, buildInitialValues, type FrontendField, type InlineCreateState, userInputEntriesOf } from "./form-fields";
import { formValidationFailures } from "./form-validation-failures";
import { createKeptAttempt, type KeptAttempt } from "./kept-attempt";
import { gridsFormMessages } from "./messages";
import { normalizeNumberInput } from "./number-input";
import { PublicFormField } from "./PublicFormField";
import { PublicFieldRows } from "./public-form-field-rows";
import {
  PublicFieldCell,
  PublicFieldset,
  PublicFormFoot,
  PublicFormFrame,
  PublicFormHead,
  PublicFormPart,
  type PublicReceiptAnswer,
  PublicThanks,
} from "./public-form-parts";
import { publicFormReceipt } from "./public-form-receipt";

export type PublicFormProps = {
  publicToken: string;
  /** Form config (fields, labels, defaults): server-trusted, without server-applied values. */
  form: PublicRenderableForm;
  /** The table's fields the form shows, so each entry knows its type and options. */
  fields: FrontendField[];
  inlineTargetFields?: Record<string, FrontendField[]>;
  /** Titles of the linked records the form starts with, by record ID: only those this visitor may see. */
  relationLabels?: Record<string, string>;
  dateConfig?: DateContext;
  /** The signed-in visitor, or null: an unconfirmed send is brought up again only for the one who made it. */
  visitor: string | null;
  /** Names everything the visitor answers to: an unconfirmed send of another form is not brought up again. */
  signature: string;
  /** Who receives the answers: the installation's name, for the foot's note. */
  recipient: string;
};

/** Field types whose control sends its text under the field's id, so autofill reaches the form before it is sent. */
const TEXT_TYPES = new Set(["text", "longtext", "json", "number", "duration"]);

/**
 * The public form on v2 (mockup Besucherseiten-Verlauf v2): its head, its fields in reading order (two short ones share a row from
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
  /** Why the last send did not arrive: the sentence, and what the server said about it. */
  const [refusal, setRefusal] = createSignal<{ title: string; text?: string } | null>(null);
  /** This exact attempt is kept for a retry, so its answers cannot change. */
  const [locked, setLocked] = createSignal(false);
  /** The send is confirmed and leads to another page: a way back starts the form over. */
  const [leaving, setLeaving] = createSignal(false);
  /** The tab could not keep the attempt. */
  const [unkept, setUnkept] = createSignal(false);
  /** Counts how often other values were put into the fields, so their controls start over with them. */
  const [filled, setFilled] = createSignal(1);
  const [done, setDone] = createSignal(false);
  const [receipt, setReceipt] = createSignal<PublicReceiptAnswer[]>([]);
  const [sentTime, setSentTime] = createSignal("");
  const [relationLabels, setRelationLabels] = createSignal<Record<string, string>>(props.relationLabels ?? {});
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
  const failureCount = () => new Set(failures().map((failure) => failure.errorFieldId)).size;
  // This changes only after the visitor sends successfully. SSR and initial hydration keep the same start frame.
  let reception: HTMLElement | null = null;
  const messageFrame = (message: boolean) => {
    reception ??= formRef?.closest<HTMLElement>("main[data-reception]") ?? null;
    if (!reception) return;
    reception.dataset.reception = message ? "share" : "document";
    reception.dataset.align = message ? "middle" : "start";
  };
  onCleanup(() => messageFrame(false));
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
  /** The attempt as it stands, for the tab to keep: its answers, its key and the titles of the records it links to. */
  const snapshot = (payload: Record<string, unknown> | null): KeptAttempt | undefined => {
    const key = payload?.idempotencyKey;
    if (!payload || typeof key !== "string") return;
    const linked = new Set(Array.from(JSON.stringify([values(), inlineCreates()]).matchAll(/"([A-Za-z0-9]{6})"/g), (id) => id[1]));
    return {
      payload: { ...payload, idempotencyKey: key },
      values: values(),
      inlineCreates: inlineCreates(),
      relationLabels: Object.fromEntries(Object.entries(relationLabels()).filter(([id]) => linked.has(id))),
    };
  };
  /** Puts other values into the fields: each control starts over with them, with what it keeps for itself. */
  const fill = (next: Record<string, unknown>, drafts: InlineCreateState) => {
    setValues(next);
    setInlineCreates(drafts);
    setFilled((count) => count + 1);
  };
  // a send nobody confirmed comes back after a reload as it stood: locked, with its retry
  const bringBack = (attempt: KeptAttempt) => {
    setRelationLabels((current) => ({ ...current, ...attempt.relationLabels }));
    fill(attempt.values, attempt.inlineCreates);
    setSubmissionAttempt(attempt.payload);
    setLocked(true);
    setRefusal({ title: p().notConfirmed });
    setDirty(true);
  };
  const attempts = createKeptAttempt({
    token: props.publicToken,
    visitor: props.visitor,
    signature: props.signature,
    restore: bringBack,
    changed: () => setRefusal({ title: p().formChanged }),
    returned: () => startOver(),
  });
  const toast = useToast();
  /** Counts the attempts: an Undo belongs to the one it was offered for. */
  let generation = 0;
  const startOver = () => {
    generation += 1;
    messageFrame(false);
    setDirty(false);
    fill(initialValues(), {});
    setAttempted(false);
    setSubmissionAttempt(null);
    setLocked(false);
    setRefusal(null);
    setDone(false);
    setReceipt([]);
    setRelationLabels(props.relationLabels ?? {});
  };
  const again = () => {
    attempts.drop();
    startOver();
  };
  /** Starts the form over. The answers may not have arrived, so the deed can be taken back. */
  const discard = () => {
    const attempt = snapshot(submissionAttempt());
    again();
    const offered = generation;
    if (attempt)
      toast(p().discarded, {
        undo: () => {
          if (generation !== offered || submissionAttempt()) return;
          setUnkept(!attempts.keep(attempt));
          bringBack(attempt);
        },
      });
    const first = entries[0];
    if (first) focusFormField(formRef, first.fieldId, sections);
  };

  onMount(() => {
    setClientReady(true);
    const warn = (event: BeforeUnloadEvent) => {
      if (!leaving() && (dirty() || send.loading())) {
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

  const send = mutation.create({
    mutation: async (_: void, { abortSignal }) => {
      let refused = false;
      try {
        const fields = entries
          .map((entry) => fieldsById.get(entry.fieldId))
          .filter((field): field is FrontendField => Boolean(field && !field.deletedAt));
        const retrying = submissionAttempt() !== null;
        if (!retrying) generation += 1;
        const idempotencyKey = crypto.randomUUID();
        const payload =
          submissionAttempt() ?? buildFormSubmitPayload(fields, values(), inlineCreates(), { omitEmpty: true, idempotencyKey });
        setSubmissionAttempt(payload);
        const attempt = retrying ? undefined : snapshot(payload);
        if (attempt) setUnkept(!attempts.keep(attempt));
        const response = await apiClient.forms.public[":token"].submit.$post(
          { param: { token: props.publicToken }, json: payload },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) {
          // a refused first send made nothing, so the person may change the answers; the server checks the answers before
          // their key, so a refused retry may follow a first send that arrived: it keeps this exact attempt and its key
          if (!retrying && [400, 401, 403, 404, 409, 422].includes(response.status)) {
            setSubmissionAttempt(null);
            attempts.drop();
          }
          setLocked(submissionAttempt() !== null);
          // a failed server may have kept the answers before it failed, and a refused retry says nothing about the first send;
          // what a broken server says is no sentence for a visitor
          const unconfirmed = retrying || response.status >= 500;
          setRefusal({
            title: unconfirmed ? p().notConfirmed : p().notSent,
            text: response.status < 500 ? (await errorMessage(response, "")) || undefined : undefined,
          });
          refused = true;
          throw new Error(unconfirmed ? p().notConfirmed : p().notSent);
        }
        // the send is confirmed: nothing is kept for a reload; while a redirect loads, the form stays as it was sent
        attempts.drop();
        setDirty(false);
        const redirect = props.form.config.redirectUrl;
        if (redirect) {
          setLeaving(true);
          window.location.href = redirect;
          return new Promise<never>(() => {});
        }
        setSubmissionAttempt(null);
        setLocked(false);
        setRefusal(null);
        const data = payload.data;
        setReceipt(
          publicFormReceipt({
            entries,
            fields: props.fields,
            data: data && typeof data === "object" && !Array.isArray(data) ? Object.fromEntries(Object.entries(data)) : {},
            relationLabels: relationLabels(),
            unnamedRecord: p().linkedRecord,
            inlineCreates: inlineCreates(),
            inlineTargetFields: props.inlineTargetFields,
            dateConfig: { ...props.dateConfig, locale: locale() },
          }),
        );
        setSentTime(dates.formatTime(new Date(), { ...props.dateConfig, locale: locale() }));
        messageFrame(true);
        setDone(true);
        window.scrollTo(0, 0);
      } catch (failure) {
        if (!refused) {
          // the answer never came, so nobody knows whether the send arrived; the retry finds out
          setLocked(submissionAttempt() !== null);
          setRefusal({ title: p().connectionLost });
        }
        throw failure;
      }
    },
  });
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (send.loading()) return;
    if (!submissionAttempt()) {
      setRefusal(null);
      setValues((current) => ({ ...current, ...filledIn() }));
      setAttempted(true);
      const invalid = entries.find((entry) => errors()[entry.fieldId]);
      if (invalid) {
        focusFormField(formRef, invalid.fieldId, sections);
        return;
      }
    }
    void send.mutate();
  };

  const fieldOf = (entryId: string) => {
    const entry = entries.find((each) => each.fieldId === entryId);
    const field = fieldsById.get(entryId);
    if (!entry || !field || field.deletedAt) return null;
    const control = (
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
        relationLabels={relationLabels()}
        onRelationLabels={(labels) => setRelationLabels((current) => ({ ...current, ...labels }))}
      />
    );
    if (["relation", "boolean", "object_list", "resource", "principal"].includes(field.type) || field.config.markdown)
      return <PublicFieldCell fieldId={field.id}>{control}</PublicFieldCell>;
    return field.type === "number" && entry.width !== "compact" ? <PublicFieldCell narrow>{control}</PublicFieldCell> : control;
  };

  const refusalText = () => [refusal()?.text, locked() && unkept() ? p().reloadLoses : undefined].filter(Boolean).join(" ") || undefined;
  const refusalNotice = () => {
    const found = refusal();
    const text = refusalText();
    return found ? (
      <Notice
        tone="bad"
        inset
        title={text ? found.title : undefined}
        actions={locked() ? [{ label: p().discard, onClick: discard, disabled: send.loading() }] : undefined}
      >
        {text ?? found.title}
      </Notice>
    ) : undefined;
  };

  return (
    <Show
      when={!done()}
      fallback={
        <PublicThanks
          title={p().thanks}
          text={
            props.form.config.successMessage ||
            p().sent({ title: props.form.config.title ?? props.form.name, time: p().sentToday({ time: sentTime() }) })
          }
          receiptTitle={p().receipt}
          receipt={receipt()}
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
        forget={submissionAttempt() !== null || leaving()}
        onSubmit={(event) => void submit(event)}
      >
        <Show when={linksNewRecords()}>
          <Notice tone="note">{t().linkedRecordsWarning}</Notice>
        </Show>
        <PublicFieldset sending={send.loading()} locked={locked()}>
          <Show when={filled()} keyed>
            <For each={sections.groups}>
              {(group) => {
                const grid = () => (
                  <PublicFieldRows
                    entries={group.entries}
                    pairable={(entry) => {
                      const field = fieldsById.get(entry.fieldId);
                      return Boolean(
                        field &&
                          !["relation", "boolean", "object_list", "resource", "principal"].includes(field.type) &&
                          !field.config.markdown,
                      );
                    }}
                  >
                    {(entry) => fieldOf(entry.fieldId)}
                  </PublicFieldRows>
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
          </Show>
        </PublicFieldset>
        <FormComputedSummary config={props.form.config} fields={props.fields} values={values()} dateConfig={props.dateConfig} />
        <PublicFormFoot
          error={failureCount() ? p().missingAnswers({ count: failureCount() }) : undefined}
          refusal={refusalNotice()}
          refusalLine={!refusalText()}
          onlyTo={p().onlyTo({ name: props.recipient })}
          action={
            <Button variant="primary" type="submit" icon={locked() ? "refresh" : "send"} mutation={send} failed={false}>
              {locked() ? p().retry : (props.form.config.submitLabel ?? p().submit)}
            </Button>
          }
        />
      </PublicFormFrame>
    </Show>
  );
}
