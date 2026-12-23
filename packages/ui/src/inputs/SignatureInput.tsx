import { createEffect, createSignal, For, type JSX, on, Show, untrack } from "solid-js";
import { IconButton } from "../actions/Button";
import { SegmentedControl } from "../actions/SegmentedControl";
import { createFieldMeta, Field, fieldDescribedBy } from "../internal/field";
import { useUiMessages } from "../intl/messages";
import type { ValueFieldProps } from "./field-contract";
import { commitFieldValue, resolveMaybeAccessor } from "./field-contract";
import { type SignatureValue, signatureName, typedSignature } from "./signature";
import { useSignatureMessages } from "./signature-messages";
import { createSignaturePad } from "./signature-pad";

export type SignatureInputProps = ValueFieldProps<SignatureValue | null> & {
  /** Submits the value as JSON in a hidden input of this name. */
  name?: string;
  /** Shows the signature without allowing changes. */
  readOnly?: boolean;
  /**
   * Offers typing the name instead of drawing. Defaults to `true`: typing is the
   * keyboard and screen-reader path and helps people who cannot draw. Without
   * it, a typed value is still shown and can be cleared, but not edited.
   */
  allowTyped?: boolean;
};

type SignatureMode = "draw" | "type";

const sameValue = (left: SignatureValue | null, right: SignatureValue | null) =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.kind === right.kind &&
    left.svg === right.svg &&
    (left.kind === "typed" && right.kind === "typed" ? left.name === right.name : true));

/**
 * A signature field: draw with a finger, pen, or mouse, or type the name. The
 * value is an SVG document plus how it was given; `signatureToPng` turns it
 * into a bitmap. Legal evidence such as timestamps or hashes stays with the app.
 */
export function SignatureInput(props: SignatureInputProps): JSX.Element {
  const messages = useUiMessages();
  const text = useSignatureMessages();
  const meta = createFieldMeta(props.id);
  const requiredId = `${meta.controlId}-required`;
  const value = () => resolveMaybeAccessor(props.value) ?? null;
  const error = () => resolveMaybeAccessor(props.error);
  const allowTyped = () => props.allowTyped !== false;
  const editable = () => !props.disabled && !props.readOnly;

  const initial = untrack(value);
  const [mode, setMode] = createSignal<SignatureMode>(initial?.kind === "typed" ? "type" : "draw");
  const [typedName, setTypedName] = createSignal(initial?.kind === "typed" ? initial.name : "");
  let svg: SVGSVGElement | undefined;
  let nameInput: HTMLInputElement | undefined;
  let lastReported: SignatureValue | null = initial;

  const pad = createSignaturePad({
    initial,
    element: () => svg,
    editable,
    size: 3.2,
    allowDot: true,
    onStroke: () => report(pad.drawnValue(), true),
  });
  const { drawing, live, drawnValue, abortStroke, startStroke, moveStroke, endStroke, cancelStroke } = pad;
  const typedValue = () => typedSignature(typedName(), nameInput ? getComputedStyle(nameInput).fontFamily : "cursive");
  const report = (next: SignatureValue | null, commit: boolean) => {
    if (sameValue(next, lastReported)) return;
    lastReported = next;
    if (commit) commitFieldValue(props, next);
    else props.onValueChange?.(next);
  };

  /** After Clear or the last Undo, keyboard focus moves from the now disabled button to the pad instead of the page. */
  const keepFocus = (button: HTMLElement) => {
    if (button.matches(":focus-visible")) queueMicrotask(() => svg?.focus());
  };

  // A value the parent sets (a stored signature, another record, a reset to null) replaces both inputs, so nothing of an
  // earlier signer stays behind the mode switch. Our own reports echo back unchanged.
  createEffect(
    on(
      value,
      (next) => {
        if (next === lastReported || sameValue(next, lastReported)) return;
        lastReported = next;
        pad.reset(next);
        setTypedName(next?.kind === "typed" ? next.name : "");
        if (next) setMode(next.kind === "typed" ? "type" : "draw");
      },
      { defer: true },
    ),
  );
  // A field that turns disabled or read-only, or leaves drawing, ends the stroke in progress without a value.
  createEffect(() => {
    if (!editable() || mode() !== "draw") abortStroke();
  });

  const switchMode = (next: SignatureMode) => {
    if (!editable() || next === mode()) return;
    setMode(next);
    report(next === "draw" ? drawnValue() : typedValue(), true);
  };
  const undo = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    if (!editable()) return;
    pad.undo();
    if (drawing().strokes.length === 0) keepFocus(event.currentTarget);
    report(drawnValue(), true);
  };
  const clear = (event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    if (!editable()) return;
    pad.reset(null);
    // Clear starts over in both modes. Without the Type option, a typed value it removes gives way to drawing.
    setTypedName("");
    if (mode() === "type" && allowTyped()) {
      nameInput?.focus();
    } else {
      setMode("draw");
      keepFocus(event.currentTarget);
    }
    report(null, true);
  };

  const empty = () => (mode() === "draw" ? drawing().strokes.length === 0 && !live() : !signatureName(typedName()));
  const serialized = () => {
    const current = value();
    return current ? JSON.stringify(current) : "";
  };

  return (
    <Field
      class={props.class}
      label={props.label}
      description={props.description}
      error={error()}
      meta={meta}
      labelFor={false}
      required={props.required}
      disabled={props.disabled}
    >
      <div
        id={meta.controlId}
        class="k2b-signature-input"
        role="group"
        aria-label={props.label ? undefined : props["aria-label"]}
        aria-labelledby={props.label ? meta.labelId : undefined}
        aria-describedby={[props.required ? requiredId : undefined, fieldDescribedBy(meta, props)].filter(Boolean).join(" ") || undefined}
        aria-invalid={error() ? "true" : undefined}
        data-mode={mode()}
        data-empty={empty() ? "true" : undefined}
        data-invalid={error() ? "true" : undefined}
        data-disabled={props.disabled ? "true" : undefined}
        data-readonly={props.readOnly ? "true" : undefined}
      >
        {/* A group cannot be marked required, so the required state is part of its description. */}
        <Show when={props.required}>
          <span id={requiredId} hidden>
            {messages().required}
          </span>
        </Show>
        <div class="k2b-signature-input__toolbar">
          <Show when={allowTyped()}>
            <SegmentedControl
              class="k2b-signature-input__modes"
              size="sm"
              ariaLabel={text().method}
              options={[
                { value: "draw", label: text().draw, icon: "ti ti-signature" },
                { value: "type", label: text().type, icon: "ti ti-keyboard" },
              ]}
              value={mode}
              onValueChange={switchMode}
              disabled={!editable()}
            />
          </Show>
          <div class="k2b-signature-input__actions">
            <IconButton
              size="sm"
              variant="ghost"
              label={text().undo}
              data-hidden={mode() === "type" ? "true" : undefined}
              disabled={!editable() || mode() !== "draw" || drawing().strokes.length === 0}
              onClick={undo}
            >
              <i class="ti ti-arrow-back-up" aria-hidden="true" />
            </IconButton>
            <IconButton size="sm" variant="ghost" label={messages().clear} disabled={!editable() || empty()} onClick={clear}>
              <i class="ti ti-eraser" aria-hidden="true" />
            </IconButton>
          </div>
        </div>
        <div class="k2b-signature-input__pad">
          <span class="k2b-signature-input__line" aria-hidden="true" />
          <Show
            when={mode() === "draw"}
            fallback={
              <input
                ref={nameInput}
                class="k2b-signature-input__name"
                type="text"
                value={typedName()}
                placeholder={text().typeName}
                aria-label={text().typeName}
                aria-describedby={fieldDescribedBy(meta, props)}
                aria-invalid={error() ? "true" : undefined}
                aria-required={props.required || undefined}
                autocomplete="name"
                autocapitalize="words"
                spellcheck={false}
                disabled={props.disabled}
                readOnly={props.readOnly || !allowTyped()}
                onInput={(event) => {
                  setTypedName(event.currentTarget.value);
                  report(typedValue(), false);
                }}
                onChange={() => props.onValueCommit?.(typedValue())}
              />
            }
          >
            <span class="k2b-signature-input__placeholder" aria-hidden="true">
              <i class="ti ti-writing-sign" aria-hidden="true" />
              {text().signHere}
            </span>
            <svg
              ref={svg}
              class="k2b-signature-input__canvas"
              role="img"
              tabindex="-1"
              aria-label={drawing().strokes.length > 0 ? text().drawn : text().drawArea}
              viewBox={`${drawing().x} ${drawing().y} ${drawing().width} ${drawing().height}`}
              preserveAspectRatio="xMidYMid meet"
              onPointerDown={startStroke}
              onPointerMove={moveStroke}
              onPointerUp={endStroke}
              onPointerCancel={cancelStroke}
              onLostPointerCapture={(event) => {
                // A child path that held a touch's implicit capture hands it to the pad; only the pad's own loss counts.
                if (event.target === event.currentTarget) cancelStroke(event);
              }}
            >
              <g fill="currentColor">
                <For each={drawing().strokes}>{(outline) => <path d={outline} />}</For>
                <Show when={live()}>
                  <path d={live()} />
                </Show>
              </g>
            </svg>
          </Show>
        </div>
      </div>
      <Show when={props.name}>{(name) => <input type="hidden" name={name()} value={serialized()} />}</Show>
    </Field>
  );
}

export default SignatureInput;
