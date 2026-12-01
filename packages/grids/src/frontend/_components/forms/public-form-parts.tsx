import { type JSX, Show } from "solid-js";

/** A required question keeps the mockup's red mark beside its readable label. */
export function PublicQuestion(props: { label: string; required: boolean }) {
  return (
    <>
      {props.label}
      <Show when={props.required}>
        <span class="gp-pub-req"> *</span>
      </Show>
    </>
  );
}

/*
 * The drawing of the public form's reading column (mockup `p-pubform`, ported in `styles/public.port.css`): where its
 * head, fields, sections and foot stand. It stands in the Canvas of the public form page, inside `.gp-pub`; every
 * control inside is a v2 control.
 */

/** The form's head: an optional banner, its sign (from 768 px), title and sentence. */
export function PublicFormHead(props: { title: string; description?: string; image?: string }) {
  return (
    <>
      <Show when={props.image}>{(src) => <img src={src()} alt="" class="gp-pub-banner" />}</Show>
      <header class="gp-pub-head" data-form="">
        <span class="gp-pub-mark" style={{ "--gp-c": "#be185d" }} aria-hidden="true">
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

/** The form: its fields stand on the name's edge (after the 40 px sign and its gap) from 768 px. */
export function PublicFormFrame(props: {
  ref: (form: HTMLFormElement) => void;
  ready: boolean;
  onSubmit: (event: SubmitEvent) => void;
  children: JSX.Element;
}) {
  return (
    <form
      ref={props.ref}
      class="gp-pub-form"
      data-grids-public-form-ready={props.ready ? "true" : "false"}
      noValidate
      onSubmit={props.onSubmit}
    >
      {props.children}
    </form>
  );
}

/** Fields in reading order; two short ones share a row from 768 px, a wide one takes the row. */
export function PublicFieldGrid(props: { children: JSX.Element }) {
  return <div class="gp-pub-grid">{props.children}</div>;
}

/**
 * One field's place in the grid; `fieldId` lets a failed send focus it. A `narrow` field (a number) keeps the
 * mockup's 180 px.
 */
export function PublicFieldCell(props: { fieldId?: string; wide: boolean; narrow?: boolean; children: JSX.Element }) {
  return (
    <div
      class="gp-pub-cell"
      data-wide={props.wide ? "" : undefined}
      data-narrow={props.narrow ? "" : undefined}
      data-grids-form-field={props.fieldId}
    >
      {props.children}
    </div>
  );
}

/** Several controls of one field side by side (a date and its time). */
export function PublicFieldPair(props: { children: JSX.Element }) {
  return <div class="gp-pub-pair">{props.children}</div>;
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
 * The form's foot: what the star means and to whom the answers go, and the one filled action. From 768 px the note
 * stands at the start and the action at the end; on the phone the action takes the column's width, the note under it.
 */
export function PublicFormFoot(props: { required?: string; onlyTo: string; action: JSX.Element }) {
  return (
    <div class="gp-pub-foot">
      <span class="gp-pub-note">
        <Show when={props.required}>
          <span class="gp-pub-req">* </span>
          {props.required}
          <span data-wide-only=""> · </span>
        </Show>
        <span data-wide-only="">{props.onlyTo}</span>
      </span>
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

/** All fields of the form in one group that a running send disables at once. */
export function PublicFieldset(props: { disabled: boolean; children: JSX.Element }) {
  return (
    <fieldset class="gp-pub-fields" disabled={props.disabled}>
      {props.children}
    </fieldset>
  );
}

/** The thank-you in the form's place: a green check, that it arrived, what happens next, and a way to send again. */
export function PublicThanks(props: { title: string; text?: string; action: JSX.Element }) {
  return (
    <div class="gp-pub-thanks" role="status">
      <span class="gp-pub-mark" data-tone="ok" aria-hidden="true">
        <i class="ti ti-check" />
      </span>
      <h1>{props.title}</h1>
      <Show when={props.text}>
        <p>{props.text}</p>
      </Show>
      <div>{props.action}</div>
    </div>
  );
}
