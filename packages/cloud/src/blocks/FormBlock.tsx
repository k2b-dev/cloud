import { protectUnsavedInput } from "@k2b/ssr/nav";
import { dates } from "@k2b/stdlib";
import { Button, CheckboxCard, ChoiceList, createTypedFields, NumberInput, prompts, TextInput } from "@k2b/ui";
import { createEffect, createMemo, createSignal, createUniqueId, For, type JSX, Match, on, onCleanup, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { ViewFormReply } from "../contracts/view-forms";
import type { FormDateField } from "./FormDateField";
import { formTimeStyle } from "./form-dates";
import { formWords } from "./form-messages";
import {
  FORM_ERROR_KEY,
  type FormFieldError,
  type FormValues,
  formFieldError,
  type ViewFormApproval,
  type ViewFormHost,
  type ViewFormSubmission,
} from "./forms";
import type { ViewForm, ViewFormField } from "./schema";

type Review = Extract<ViewFormReply, { status: "review" }>;
/**
 * `editing` takes input; `sending` waits for Cloud; `review` shows Cloud's approval of the Action and `confirming` waits
 * for it to run; `done`, `expired` and `unknown` (Cloud may have used the form) are final, unless the place replaces
 * the form first.
 */
type Phase = "editing" | "sending" | "review" | "confirming" | "done" | "expired" | "unknown";
/**
 * What the foot says after an answer that leaves the form open. `corrected` says nothing: in a form with a date it keeps
 * the room of `check` until the form is sent again, because a date is corrected by the very press on the button beside
 * these words.
 */
type Feedback = "check" | "corrected" | "changed" | "failed";

/** Nothing more happens to the form; an unclear outcome still asks for the person's attention. */
const final = (status: string) => status === "done" || status === "expired" || status === "unknown";

const initialValue = (field: ViewFormField): FormValues[string] => {
  if (field.kind === "number") return field.value ?? null;
  if (field.kind === "choice")
    return field.mode === "many"
      ? Array.isArray(field.value)
        ? field.value.slice()
        : typeof field.value === "string"
          ? [field.value]
          : []
      : typeof field.value === "string"
        ? field.value
        : null;
  return field.value ?? "";
};
const initialValues = (form: ViewForm): FormValues => Object.fromEntries(form.fields.map((field) => [field.name, initialValue(field)]));
const sameValue = (a: FormValues[string], b: FormValues[string]) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Number fields are short: two that follow each other share a row where the place is wide enough. Both or neither have
 * a hint, so their inputs stay level.
 */
const paired = (fields: readonly ViewFormField[]) => {
  const names = new Set<string>();
  for (let index = 0; index + 1 < fields.length; index += 1) {
    const [first, second] = [fields[index]!, fields[index + 1]!];
    if (first.kind !== "number" || second.kind !== "number" || !first.hint !== !second.hint) continue;
    names.add(first.name).add(second.name);
    index += 1;
  }
  return names;
};

/** The number the field keeps: what the person entered, inside the field's bounds. */
const within = (field: Extract<ViewFormField, { kind: "number" }>, value: FormValues[string] | undefined) =>
  typeof value === "number" ? Math.max(field.min ?? -Infinity, Math.min(field.max ?? Infinity, value)) : 0;
/** The fraction digits of a number's shortest decimal form, at most the 20 every browser can write. */
const fractionDigits = (value: number) => {
  const [digits = "", exponent = "0"] = String(value).split("e");
  return Math.min(20, Math.max(0, (digits.split(".")[1]?.length ?? 0) - Number(exponent)));
};

/** The rows a multiline field shows: its text where it fits, from 3 to 10 lines. */
const lines = (value: string) =>
  Math.min(
    10,
    Math.max(
      3,
      value.split("\n").reduce((count, line) => count + Math.max(1, Math.ceil(line.length / 70)), 0),
    ),
  );

/**
 * The one form of a capability view, in every place a view stands: the chat, the search preview and a dashboard tile.
 * Cloud checks the values against the issued form; the browser checks them first with the same rules, so a mistake shows
 * at once. A submission that needs approval shows Cloud's approval card in place; declining returns to the fields with
 * every value kept. Fields stay as the person left them after any answer that does not close the form.
 */
export function FormBlock(props: {
  block: ViewForm;
  locale: string;
  timeZone: string;
  host?: ViewFormHost;
  readOnly?: boolean;
  /** Draws the date fields. Whoever loads the form hands it over, so a form without them never loads their code. */
  dateField: typeof FormDateField | undefined;
}) {
  const words = () => formWords(props.locale);
  const initial = initialValues(props.block);
  const pairs = paired(props.block.fields);
  const draft = props.host?.draft;
  /** A submission from before the place took the form off the page. */
  const earlier = props.host?.progress?.sent;
  const [values, setValues] = createSignal<FormValues>({ ...(earlier?.values ?? draft?.values ?? initial) });
  const [errors, setErrors] = createSignal<Record<string, FormFieldError>>({});
  const [checked, setChecked] = createSignal(false);
  const [phase, setPhase] = createSignal<Phase>("editing");
  const [feedback, setFeedback] = createSignal<Feedback>();
  /** Why the app refused the entry, in its own words. */
  const [reason, setReason] = createSignal<string>();
  const [review, setReview] = createSignal<Review>();
  const [summary, setSummary] = createSignal<string>();
  const [focused, setFocused] = createSignal(false);
  const [Approval, setApproval] = createSignal<ViewFormApproval>();
  /** A date field keeps text it cannot take, and a day without its time: such text is no value, so the field is asked. */
  const typed = createTypedFields();
  const dateFields = new Set<{ reset: () => void }>();
  let root: HTMLFormElement | undefined;
  let submitButton: HTMLButtonElement | undefined;

  const hostState = () => (props.host ? (props.host.state ?? "open") : "superseded");
  const open = () => hostState() === "open" && !props.readOnly;
  const locked = () => !open() || phase() !== "editing";
  const dirty = createMemo(
    () => typed.pending() || props.block.fields.some((field) => !sameValue(values()[field.name] ?? null, initial[field.name] ?? null)),
  );
  const busy = () => phase() === "sending" || phase() === "confirming";
  const settled = () => final(phase());
  /** The place keeps this view while the form is in use, also while a request runs, a review waits or its outcome is unclear. */
  const editing = createMemo(
    () => open() && (phase() === "unknown" || (!settled() && (focused() || dirty() || busy() || phase() === "review"))),
  );
  /** The host that keeps the view: it hears of the end too, also when the place already shows something else. */
  let holding: ViewFormHost | undefined;
  createEffect(
    on(editing, (now) => {
      holding?.onEditing?.(false);
      holding = now ? props.host : undefined;
      holding?.onEditing?.(true);
    }),
  );
  let shown = true;
  onCleanup(() => {
    shown = false;
    holding?.onEditing?.(false);
  });

  const number = (value: number) => value.toLocaleString(props.locale);
  /** A limit of a date field as the field itself writes it. A time is entered in whole minutes, so an earliest one rounds up. */
  const limit = (field: Extract<ViewFormField, { kind: "date" | "datetime" }>, value: string, earliest: boolean) => {
    if (field.kind === "date") return dates.formatDate(value, { locale: props.locale, timeZone: "UTC", style: "numeric" });
    const minutes = Date.parse(value) / 60_000;
    return new Intl.DateTimeFormat(props.locale, {
      timeZone: props.timeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      ...formTimeStyle(props.locale),
    }).format((earliest ? Math.ceil(minutes) : Math.floor(minutes)) * 60_000);
  };
  const errorText = (field: ViewFormField): string | undefined => {
    const error = errors()[field.name];
    if (!error) return undefined;
    const t = words();
    if (field.kind === "date" || field.kind === "datetime") {
      // A day without its time is not empty; the field itself says what is missing.
      if (error === "required") return typed.pending(field.name) ? undefined : t.formRequired;
      if (error === "too_small" && field.min !== undefined) return t.formTooEarly({ value: limit(field, field.min, true) });
      if (error === "too_large" && field.max !== undefined) return t.formTooLate({ value: limit(field, field.max, false) });
      return t.formDate;
    }
    const unit = field.kind === "number" && field.unit ? ` ${field.unit}` : "";
    switch (error) {
      case "required":
        return t.formRequired;
      case "pattern":
        return t.formPattern;
      case "too_short":
        return t.formTooShort({ count: field.kind === "text" ? (field.minLength ?? 0) : 0 });
      case "too_long":
        return t.formTooLong({ count: "maxLength" in field ? (field.maxLength ?? (field.kind === "text" ? 200 : 10_000)) : 0 });
      case "too_small":
        return field.kind === "number" && field.min !== undefined ? t.formTooSmall({ value: `${number(field.min)}${unit}` }) : t.formType;
      case "too_large":
        return field.kind === "number" && field.max !== undefined ? t.formTooLarge({ value: `${number(field.max)}${unit}` }) : t.formType;
      case "step":
        return field.kind === "number" && field.step !== undefined ? t.formStep({ value: `${number(field.step)}${unit}` }) : t.formType;
      case "option":
        return t.formOption;
      default:
        return t.formType;
    }
  };
  const check = (current: FormValues) => {
    const found: Record<string, FormFieldError> = {};
    for (const field of props.block.fields) {
      const error = formFieldError(field, current[field.name]);
      if (error) found[field.name] = error;
    }
    return found;
  };
  const set = (name: string, value: FormValues[string]) => {
    setValues((current) => ({ ...current, [name]: value }));
    // After the first try every field says at once whether it is right now.
    if (checked()) setErrors(check(values()));
  };
  createEffect(() => {
    if (feedback() === "check" && Object.keys(errors()).length === 0 && !typed.pending())
      setFeedback(props.block.fields.some((field) => field.kind === "date" || field.kind === "datetime") ? "corrected" : undefined);
  });
  const focusField = (name: string | undefined) => {
    const place = name
      ? [...(root?.querySelectorAll("[data-field]") ?? [])].find((element) => element.getAttribute("data-field") === name)
      : undefined;
    const control = place?.querySelector<HTMLElement>("input:not([type=hidden]), textarea, [tabindex='0'], button");
    (control ?? submitButton)?.focus();
  };
  const showErrors = (found: Record<string, FormFieldError>, focus = true) => {
    setErrors(found);
    setChecked(true);
    const first = props.block.fields.find((field) => found[field.name] || typed.pending(field.name));
    setFeedback(first ? "check" : "changed");
    // A date field that refuses its text already took the focus, at the part that is wrong or missing.
    if (focus && !(first && typed.pending(first.name))) queueMicrotask(() => focusField(first?.name));
  };

  const answer = async (reply: ViewFormReply, focus: boolean) => {
    switch (reply.status) {
      case "invalid": {
        setReview(undefined);
        setPhase("editing");
        const known = Object.fromEntries(Object.entries(reply.errors).filter(([name]) => name !== FORM_ERROR_KEY && name in initial));
        const changed = Object.keys(reply.errors).some((name) => !(name in known));
        showErrors(known, focus);
        if (changed && Object.keys(known).length === 0) setFeedback("changed");
        return;
      }
      case "review": {
        // Nothing ran yet: without the approval card the form stays open to send again.
        const card = Approval() ?? (await props.host?.approval?.().catch(() => undefined));
        if (!card) {
          setPhase("editing");
          return setFeedback("failed");
        }
        setApproval(() => card);
        setReview(reply);
        return setPhase("review");
      }
      case "done":
        setSummary(reply.summary);
        return setPhase("done");
      case "expired":
        // Also after an approval: the card gives way to the foot, which says so and offers a new form.
        setReview(undefined);
        return setPhase("expired");
      case "unknown":
        // Cloud may already have used the form: it is never sent twice. The values stay to be read.
        setReview(undefined);
        return setPhase("unknown");
      default:
        // Not run, also after an approval: back to the fields, every value kept; sending again reviews again.
        setReview(undefined);
        setPhase("editing");
        setReason(reply.message);
        setFeedback("failed");
        if (focus) queueMicrotask(() => submitButton?.focus());
    }
  };
  /** Shows a submission until Cloud answers it and then its answer; one from before the form came back takes no focus. */
  const follow = async (sent: ViewFormSubmission, progress: ViewFormHost["progress"], focus: boolean) => {
    setPhase(sent.approved ? "confirming" : "sending");
    const reply = sent.reply ?? (await sent.settled);
    sent.reply = reply;
    // What the person entered is no draft any more.
    if (draft && final(reply.status)) draft.values = draft.typed = undefined;
    // Off the page: the place keeps the answer until the person comes back.
    if (!shown) return;
    // Back to the fields, a review or its outcome stays with the place; an answer that opens the form again is over.
    if (progress && (reply.status === "invalid" || reply.status === "failed")) progress.sent = undefined;
    await answer(reply, focus);
  };
  const send = async (confirmation?: string) => {
    const host = props.host;
    if (!host) return;
    setFeedback(undefined);
    setReason(undefined);
    const current = values();
    const sent: ViewFormSubmission = {
      values: current,
      approved: confirmation !== undefined,
      settled: host.submit(current, confirmation).catch((): ViewFormReply => ({ status: "unknown" })),
    };
    if (host.progress) host.progress.sent = sent;
    await follow(sent, host.progress, true);
  };
  const trySubmit = () => {
    if (locked() || !props.host) return;
    const taken = typed.check();
    const found = check(values());
    if (!taken || Object.keys(found).length) return showErrors(found);
    setErrors({});
    void send();
  };
  const submit: JSX.EventHandler<HTMLFormElement, SubmitEvent> = (event) => {
    event.preventDefault();
    trySubmit();
  };
  const decline = () => {
    const progress = props.host?.progress;
    if (progress) progress.sent = undefined;
    setReview(undefined);
    setPhase("editing");
    queueMicrotask(() => submitButton?.focus());
  };

  /** Leaving now would lose what the person entered, or a request or approval in progress. */
  const unsaved = () => open() && !settled() && (dirty() || busy() || phase() === "review");
  const discard = () =>
    prompts.confirm(words().formDiscardDetail, { title: words().formDiscardTitle, confirmText: words().formDiscard, variant: "danger" });
  if (draft)
    createEffect(() => {
      draft.values = unsaved() ? values() : undefined;
    });
  // Reload, closing the tab and leaving the page ask first while the form holds input.
  protectUnsavedInput({ dirty: unsaved, confirm: discard });
  /**
   * The form's keys stay its own, ahead of the place around it: Mod+Enter sends this form, never a search hit's main
   * Action; Escape with unsent input asks before the place (a dialog) closes, and passes on once the input is discarded.
   */
  const keys = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      return trySubmit();
    }
    // Search owns dismissal for all cached drafts, even when focus is outside this form. An open calendar closes first.
    if (event.key !== "Escape" || !unsaved() || draft || root?.querySelector('[aria-haspopup][aria-expanded="true"]')) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy() || phase() === "review") return;
    const from = event.target instanceof Element ? event.target : root;
    void discard().then((confirmed) => {
      if (!confirmed || !root) return;
      setValues({ ...initial });
      for (const field of dateFields) field.reset();
      setErrors({});
      setFeedback(undefined);
      (from?.isConnected ? from : root).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
  };

  // Several tiles or cards can show the same form; every place needs ids of its own, the same on the server and in the browser.
  const titleId = `cloud-form-${createUniqueId()}`;
  const field = (field: ViewFormField) => {
    const value = () => values()[field.name];
    const text = () => (typeof value() === "string" ? (value() as string) : "");
    // A field keeps its focus while the form sends or asks for approval: it turns read only, never disabled.
    const common = () => ({
      label: field.label,
      description: field.hint,
      error: errorText(field),
      required: field.required,
      disabled: !open(),
    });
    const plain = () => ({ ...common(), readOnly: locked() || undefined });
    return (
      <div
        class="cloud-blocks__form-field"
        data-field={field.name}
        data-kind={field.kind}
        data-paired={pairs.has(field.name) ? "" : undefined}
      >
        <Switch>
          <Match when={field.kind === "text" && field}>
            {(input) => (
              <TextInput
                {...plain()}
                value={text()}
                placeholder={input().placeholder}
                maxLength={input().maxLength ?? 200}
                onValueChange={(next) => set(field.name, next)}
              />
            )}
          </Match>
          <Match when={field.kind === "multiline" && field}>
            {(multi) => (
              <TextInput
                {...plain()}
                multiline
                lines={lines(String(initial[field.name] ?? ""))}
                value={text()}
                maxLength={multi().maxLength ?? 10_000}
                onValueChange={(next) => set(field.name, next)}
              />
            )}
          </Match>
          <Match when={field.kind === "markdown" && field}>
            {(markdown) => (
              <TextInput
                {...common()}
                disabled={locked()}
                markdown
                lines={lines(String(initial[field.name] ?? ""))}
                value={text()}
                maxLength={markdown().maxLength ?? 10_000}
                onValueChange={(next) => set(field.name, next)}
              />
            )}
          </Match>
          <Match when={field.kind === "number" && field}>
            {(numeric) => (
              <NumberInput
                {...plain()}
                value={typeof value() === "number" ? (value() as number) : null}
                min={numeric().min}
                max={numeric().max}
                // Without a step every decimal counts as typed: no grid, and as many digits as the number has.
                step={numeric().step ?? 0}
                decimalPlaces={numeric().step === undefined ? fractionDigits(within(numeric(), value())) : undefined}
                inputmode={numeric().step === undefined ? "decimal" : undefined}
                locale={props.locale}
                showSteppers={false}
                suffix={numeric().unit}
                onValueChange={(next) => set(field.name, next)}
              />
            )}
          </Match>
          <Match when={(field.kind === "date" || field.kind === "datetime") && field}>
            {(dated) => (
              <typed.Fields name={field.name}>
                <Dynamic
                  component={props.dateField}
                  field={dated()}
                  value={text()}
                  error={errorText(field)}
                  locale={props.locale}
                  timeZone={props.timeZone}
                  disabled={!open()}
                  readOnly={locked()}
                  ref={(handle: { reset: () => void }) => dateFields.add(handle)}
                  typed={draft?.typed?.[field.name]}
                  onTyped={(texts: readonly string[], kept: boolean) => {
                    if (draft) draft.typed = { ...draft.typed, [field.name]: kept || typed.pending(field.name) ? texts : [] };
                  }}
                  onValueChange={(next: string) => set(field.name, next)}
                />
              </typed.Fields>
            )}
          </Match>
          <Match when={field.kind === "choice" && field.mode === "one" && field}>
            {(choice) => (
              <ChoiceList
                {...common()}
                disabled={locked()}
                variant="list"
                value={typeof value() === "string" ? (value() as string) : null}
                options={choice().options.map((option) => ({ value: option.value, label: option.label }))}
                onValueChange={(next) => set(field.name, next)}
              />
            )}
          </Match>
          <Match when={field.kind === "choice" && field.mode === "many" && field}>
            {(choice) => {
              const chosen = () => (Array.isArray(value()) ? (value() as string[]) : []);
              const errorId = `${titleId}-${field.name}-error`;
              const hintId = `${titleId}-${field.name}-hint`;
              return (
                <fieldset
                  class="k2b-field cloud-blocks__form-group"
                  data-invalid={errorText(field) ? "true" : undefined}
                  aria-describedby={[field.hint ? hintId : "", errorText(field) ? errorId : ""].filter(Boolean).join(" ") || undefined}
                  disabled={locked()}
                >
                  <legend class="k2b-field__label">
                    {field.label}
                    <Show when={field.required}>
                      <span class="k2b-field__required" aria-hidden="true">
                        *
                      </span>
                    </Show>
                  </legend>
                  <Show when={field.hint}>
                    <p class="k2b-field__description" id={hintId}>
                      {field.hint}
                    </p>
                  </Show>
                  <div class="cloud-blocks__checks">
                    <For each={choice().options}>
                      {(option) => (
                        <CheckboxCard
                          label={option.label}
                          value={chosen().includes(option.value)}
                          disabled={locked()}
                          onValueChange={(on) =>
                            set(
                              field.name,
                              on ? [...new Set([...chosen(), option.value])] : chosen().filter((entry) => entry !== option.value),
                            )
                          }
                        />
                      )}
                    </For>
                  </div>
                  <Show when={errorText(field)}>
                    {(message) => (
                      <p class="k2b-field__error" id={errorId} role="alert" aria-live="polite">
                        {message()}
                      </p>
                    )}
                  </Show>
                </fieldset>
              );
            }}
          </Match>
        </Switch>
      </div>
    );
  };

  /** The foot's one line: the host's state first, then this form's own; with its tone and sign. */
  const foot = (): { text?: string; tone?: "done" | "error"; icon?: string; held?: boolean } => {
    const t = words();
    if (hostState() === "answered") return { text: t.formAnswered, tone: "done", icon: "ti ti-circle-check" };
    if (hostState() === "superseded") return props.host ? { text: t.formSuperseded, icon: "ti ti-history" } : {};
    switch (phase()) {
      case "sending":
      case "confirming":
        return { text: t.formSending };
      case "done":
        return { text: summary() ?? t.formSent, tone: "done", icon: "ti ti-circle-check" };
      case "expired":
        return { text: t.formExpired, tone: "error", icon: "ti ti-clock-x" };
      case "unknown":
        return { text: t.formUnknown, tone: "error", icon: "ti ti-alert-triangle" };
    }
    const current = feedback();
    if (!current) return {};
    const text =
      current === "check" || current === "corrected" ? t.formCheck : current === "changed" ? t.formChanged : (reason() ?? t.formFailed);
    return { text, tone: "error", icon: "ti ti-alert-triangle", held: current === "corrected" };
  };

  if (earlier) void follow(earlier, props.host?.progress, false);

  return (
    <form
      ref={root}
      class="cloud-blocks__form"
      data-state={open() ? phase() : hostState()}
      aria-labelledby={titleId}
      aria-busy={busy() ? "true" : undefined}
      noValidate
      onSubmit={submit}
      on:keydown={keys}
      onFocusIn={() => setFocused(true)}
      onFocusOut={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) setFocused(false);
      }}
    >
      <p class="cloud-blocks__question" id={titleId}>
        {props.block.title}
      </p>
      <Show when={props.block.description}>{(description) => <p class="cloud-blocks__hint">{description()}</p>}</Show>
      <div class="cloud-blocks__form-fields">
        <For each={props.block.fields}>{field}</For>
      </div>
      <Show
        when={review() && Approval()}
        fallback={
          <Show when={props.host || foot().text}>
            <div class="cloud-blocks__choice-foot">
              <span
                class="cloud-blocks__choice-state"
                role={foot().tone === "error" ? "alert" : "status"}
                data-tone={foot().tone}
                data-held={foot().held ? "" : undefined}
              >
                <Show when={foot().icon}>{(icon) => <i class={icon()} aria-hidden="true" />}</Show>
                {foot().text}
              </span>
              <Show when={open() && !settled()}>
                <Button ref={submitButton} type="submit" variant="secondary" disabled={phase() !== "editing"} loading={busy()}>
                  {props.block.submit}
                  {/* A Query only leads on to its result; an Action's button carries its own words alone. */}
                  <Show when={"query" in props.block.then}>
                    <i class="ti ti-arrow-right" aria-hidden="true" />
                  </Show>
                </Button>
              </Show>
              <Show when={open() && (phase() === "expired" || phase() === "unknown")}>
                <Button variant="secondary" onClick={() => (props.host?.reload ? props.host.reload() : window.location.reload())}>
                  {words().formReload}
                </Button>
              </Show>
            </div>
          </Show>
        }
      >
        {(card) => {
          const Card = card();
          return (
            <div class="cloud-blocks__form-approval">
              <Card
                review={review()!}
                locale={props.locale}
                timeZone={props.timeZone}
                phase={phase() === "review" ? "open" : phase() === "done" ? "done" : "running"}
                onConfirm={() => {
                  const current = review();
                  if (current && phase() === "review") void send(current.confirmation);
                }}
                onDecline={decline}
              />
            </div>
          );
        }}
      </Show>
    </form>
  );
}
