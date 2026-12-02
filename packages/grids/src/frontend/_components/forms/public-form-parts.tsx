import { For, type JSX, Show } from "solid-js";

/*
 * Besucherseiten-Verlauf v2, ported in styles/public.port.css: the task on MinimalLayout reception's wash.
 */

/** The form's head: an optional banner, its sign, title and sentence. */
export function PublicFormHead(props: { title: string; description?: string; image?: string }) {
  return (
    <>
      <Show when={props.image}>{(src) => <img src={src()} alt="" class="gp-pub-banner" />}</Show>
      <header class="gp-pub-head" data-form="">
        <span class="gp-pub-mark" style={{ "--gp-c": "#c026d3" }} aria-hidden="true">
          <i class="ti ti-forms" />
        </span>
        <div>
          <h1>{props.title}</h1>
          <Show when={props.description}>
            <p>{props.description}</p>
          </Show>
        </div>
      </header>
    </>
  );
}

/** The questions span the reception column directly on the wash. */
export function PublicFormFrame(props: {
  ref: (form: HTMLFormElement) => void;
  ready: boolean;
  /** The browser keeps no typed text of its own: it would put it back before the form can ask whose it is. */
  forget: boolean;
  onSubmit: (event: SubmitEvent) => void;
  children: JSX.Element;
}) {
  return (
    <form
      ref={props.ref}
      class="gp-pub-form"
      data-grids-public-form-ready={props.ready ? "true" : "false"}
      autocomplete={props.forget ? "off" : undefined}
      noValidate
      onSubmit={props.onSubmit}
    >
      {props.children}
    </form>
  );
}

/** A question that stands before the fields, since nothing of them shows or works until it is answered. */
export function PublicFormAsk(props: { children: JSX.Element }) {
  return <div class="gp-pub-refusal">{props.children}</div>;
}

/** Fields in reading order; two short ones share a row from 768 px, a wide one takes the row. */
export function PublicFieldGrid(props: { children: JSX.Element }) {
  return <div class="gp-pub-grid">{props.children}</div>;
}

/** A focus target inside a Field; display:contents preserves the primitive's direct grid items. */
export function PublicFieldControl(props: { fieldId: string; children: JSX.Element }) {
  return (
    <span class="gp-pub-control" data-grids-form-field={props.fieldId}>
      {props.children}
    </span>
  );
}
export function PublicFieldUnit(props: { children: JSX.Element }) {
  return <span class="gp-pub-unit">{props.children}</span>;
}

/**
 * One field's place in the grid; `fieldId` lets a failed send focus it. A `narrow` field (a number) keeps the
 * mockup's 200 px.
 */
export function PublicFieldCell(props: { fieldId?: string; narrow?: boolean; children: JSX.Element }) {
  return (
    <div class="gp-pub-cell" data-narrow={props.narrow ? "" : undefined} data-grids-form-field={props.fieldId}>
      {props.children}
    </div>
  );
}

/**
 * A titled part of the form: its title and sentence, and its fields. A part that folds has its title as the button
 * that opens it; its fields stay in the form while it is folded, so a failed send can open it at its first error.
 */
export function PublicFormPart(props: {
  title: string;
  description?: string;
  foldable?: boolean;
  open: boolean;
  onToggle: () => void;
  children: JSX.Element;
}) {
  const heading = () => (
    <span class="gp-pub-part-title">
      <span>{props.title}</span>
      <Show when={props.description}>
        <span>{props.description}</span>
      </Show>
    </span>
  );
  return (
    <section class="gp-pub-part">
      <Show when={props.foldable} fallback={heading()}>
        <button type="button" class="gp-pub-fold" aria-expanded={props.open} onClick={() => props.onToggle()}>
          {heading()}
          <i class={`ti ${props.open ? "ti-chevron-up" : "ti-chevron-down"}`} aria-hidden="true" />
        </button>
      </Show>
      <div hidden={props.foldable && !props.open}>{props.children}</div>
    </section>
  );
}

/** A record made together with the form (a relation's inline create): a quiet frame with its title and deeds. */
export function PublicInlineRecord(props: { title: string; hint: string; actions: JSX.Element; children: JSX.Element }) {
  return (
    <div class="gp-pub-inline">
      <div class="gp-pub-inline-head">
        <span>
          <span>{props.title}</span>
          <span>{props.hint}</span>
        </span>
        <span>{props.actions}</span>
      </div>
      {props.children}
    </div>
  );
}

/** A deed under a field (create a record with it), at the start of the line under the control. */
export function PublicFieldDeed(props: { children: JSX.Element }) {
  return <div class="gp-pub-deed">{props.children}</div>;
}

/**
 * The form's foot: who receives the answers, or how many questions still need an answer, and the one filled action. From 768 px the note
 * stands at the start and the action at the end; on the phone the action takes the column's width, the note under it.
 */
export function PublicFormFoot(props: {
  error?: string;
  /** The notice of a send that did not arrive; it stands in the note's place, so the action keeps its own. */
  refusal?: JSX.Element;
  /** The notice is one line, so its words stand on the line of the action beside it, whatever its deed adds to its height. */
  refusalLine?: boolean;
  onlyTo: string;
  action: JSX.Element;
}) {
  return (
    <div class="gp-pub-foot">
      <Show
        when={props.refusal}
        fallback={
          <p class="gp-pub-note" data-error={props.error ? "" : undefined} role={props.error ? "alert" : undefined}>
            <Show when={props.error}>
              <i class="ti ti-alert-circle" aria-hidden="true" />
            </Show>
            <span>{props.error || props.onlyTo}</span>
          </p>
        }
      >
        {(refusal) => (
          <div class="gp-pub-refusal" data-line={props.refusalLine ? "" : undefined}>
            {refusal()}
          </div>
        )}
      </Show>
      <span>{props.action}</span>
    </div>
  );
}

/** A quiet line in the form (a relation without a target, inline fields that are missing); `bad` for a box's error. */
export function PublicFormLine(props: { tone?: "warn" | "bad"; children: JSX.Element }) {
  return (
    <p class="gp-pub-line" data-tone={props.tone} role={props.tone === "bad" ? "alert" : undefined}>
      {props.children}
    </p>
  );
}

/**
 * All fields of the form in one group. A running send takes no input but keeps the look, since it is over in a moment;
 * an attempt kept for a retry is locked, and its fields look it.
 */
export function PublicFieldset(props: { sending: boolean; locked: boolean; children: JSX.Element }) {
  return (
    <fieldset class="gp-pub-fields" disabled={props.locked} inert={props.sending || undefined}>
      {props.children}
    </fieldset>
  );
}

/** The thank-you in the form's place: a green check, that it arrived, what happens next, and a way to send again. */
export type PublicReceiptAnswer = { label: string; value: string };
export function PublicThanks(props: {
  title: string;
  text?: string;
  action: JSX.Element;
  receiptTitle: string;
  receipt: PublicReceiptAnswer[];
}) {
  return (
    <section class="gp-pub-thanks gp-pub-message" role="status">
      <span class="gp-pub-big" data-tone="ok" aria-hidden="true">
        <i class="ti ti-check" />
      </span>
      <h1>{props.title}</h1>
      <Show when={props.text}>
        <p>{props.text}</p>
      </Show>
      <div class="gp-pub-message-action">{props.action}</div>
      <Show when={props.receipt.length}>
        <div class="gp-pub-receipt">
          <h2>{props.receiptTitle}</h2>
          <dl>
            <For each={props.receipt}>
              {(answer) => (
                <>
                  <dt>{answer.label}</dt>
                  <dd>{answer.value}</dd>
                </>
              )}
            </For>
          </dl>
        </div>
      </Show>
    </section>
  );
}
