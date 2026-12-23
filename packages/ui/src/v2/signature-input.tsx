import { isComposingKey } from "@k2b/stdlib/browser";
import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { type SignatureDrawing, type SignatureValue, signatureName, svgToDrawing, typedSignature } from "../inputs/signature";
import { useUiMessages } from "../intl/messages";
import { Button } from "./button";
import { Field, FieldContext, Input, useField } from "./controls";
import { Dialog } from "./overlays";
import { useSigningMessages } from "./signature-messages";

export type SignatureInputProps = {
  /** Only the accepted value. A drawing in progress belongs to the dialog. */
  value: SignatureValue | null;
  /** Accepting a drawing or name, or removing the accepted value. Save the enclosing form separately. */
  onChange: (value: SignatureValue | null) => void;
  /** Offer a keyboard and screen-reader alternative. Defaults to true. */
  allowTyped?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  /** The accessible name outside a Field. */
  label?: string;
};

/** A tightly cropped preview leaves the editing space and the serialized value untouched. */
function Preview(props: { drawing: SignatureDrawing; label: string }) {
  const { x, y, width, height, strokes } = props.drawing;
  const [bounds, fit] = createSignal(`${x} ${y} ${width} ${height}`);
  let svg!: SVGSVGElement;
  onMount(() => {
    const box = svg.getBBox();
    if (box.width && box.height) fit(`${box.x - 5} ${box.y - 5} ${box.width + 10} ${box.height + 10}`);
  });
  return (
    <svg ref={svg} class="k2-signature-preview" role="img" aria-label={props.label} viewBox={bounds()}>
      <For each={strokes}>{(line) => <path d={line} />}</For>
    </svg>
  );
}

function NameDialog(props: { name: string; close: () => void; apply: (value: SignatureValue) => void }) {
  const t = useSigningMessages();
  const messages = useUiMessages();
  const [name, edit] = createSignal(props.name);
  const apply = () => {
    const value = typedSignature(name());
    if (value) props.apply(value);
  };
  return (
    <Dialog
      open
      title={t().type}
      onOpenChange={props.close}
      foot={
        <>
          <Button onClick={props.close}>{messages().cancel}</Button>
          <Button variant="primary" disabled={!signatureName(name())} onClick={apply}>
            {t().apply}
          </Button>
        </>
      }
    >
      <Field label={t().name} required>
        <Input
          autocomplete="off"
          value={name()}
          onInput={edit}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !isComposingKey(e)) {
              e.preventDefault();
              apply();
            }
          }}
        />
      </Field>
    </Dialog>
  );
}

type Surface = typeof import("./signature-surface")["SignatureSurface"];

/** Draw in the whole viewport or type a name. The parent owns the accepted value and document. */
export function SignatureInput(props: SignatureInputProps) {
  const t = useSigningMessages();
  const messages = useUiMessages();
  const field = useField();
  const requiredId = createUniqueId();
  let root!: HTMLDivElement;
  const first = () => root.querySelector("button")?.focus({ preventScroll: true });
  field?.named(first);
  const [draw, openPad] = createSignal<Surface>();
  const [typing, openName] = createSignal(false);
  const [pending, wait] = createSignal(false);
  const [failed, fail] = createSignal(false);
  const drawing = createMemo(() => {
    const value = props.value;
    return value?.kind === "drawn" ? svgToDrawing(value.svg) : null;
  });
  const name = () => {
    const value = props.value;
    return value?.kind === "typed" ? value.name : "";
  };
  const editable = () => !props.disabled && !props.readOnly;
  const allowTyped = () => props.allowTyped !== false;
  let request = 0;
  const close = () => {
    request++;
    wait(false);
    fail(false);
    openName(false);
    openPad(undefined);
  };
  onCleanup(() => {
    request++;
  });
  createEffect(on(() => props.value, close, { defer: true }));
  createEffect(() => {
    if (!editable() || (typing() && !allowTyped())) close();
  });
  const apply = (value: SignatureValue | null) => {
    if (!editable()) return;
    close();
    props.onChange(value);
    if (value === null) first();
  };
  const start = async (event: MouseEvent & { currentTarget: HTMLElement }) => {
    if (pending() || !editable()) return;
    event.currentTarget.focus({ preventScroll: true });
    const id = ++request;
    fail(false);
    wait(true);
    try {
      const module = await import("./signature-surface");
      if (id === request) openPad(() => module.SignatureSurface);
    } catch {
      if (id === request) fail(true);
    } finally {
      if (id === request) wait(false);
    }
  };
  return (
    <div
      ref={root}
      id={field?.control}
      class="k2-signature"
      data-k2-part="SignatureInput"
      role="group"
      aria-labelledby={field?.label}
      aria-label={field?.label ? undefined : (props.label ?? t().title)}
      aria-invalid={field?.invalid ? "true" : undefined}
      aria-describedby={[field?.described, field?.required ? requiredId : undefined].filter(Boolean).join(" ") || undefined}
    >
      <Show when={field?.required}>
        <span id={requiredId} hidden>
          {messages().required}
        </span>
      </Show>
      <Show when={drawing()} keyed>
        {(value) => <Preview drawing={value} label={t().preview} />}
      </Show>
      <Show when={name()}>{(text) => <span class="k2-signature-name">{text()}</span>}</Show>
      <Show when={!props.readOnly}>
        <div class="k2-signature-actions">
          <Button icon="signature" onClick={start} busy={pending()} disabled={props.disabled}>
            {drawing() ? t().edit : t().sign}
          </Button>
          <Show when={allowTyped()}>
            <Button
              icon="keyboard"
              variant="ghost"
              disabled={props.disabled || pending()}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                openName(true);
              }}
            >
              {name() ? t().editName : t().type}
            </Button>
          </Show>
          <Show when={props.value}>
            <Button
              danger
              variant="ghost"
              label={t().remove}
              icon="trash"
              disabled={props.disabled || pending()}
              onClick={() => apply(null)}
            />
          </Show>
        </div>
      </Show>
      <Show when={failed()}>
        <span role="alert">{t().failed}</span>
      </Show>
      <Show when={field?.name}>
        {(key) => <input type="hidden" name={key()} disabled={props.disabled} value={props.value ? JSON.stringify(props.value) : ""} />}
      </Show>
      <FieldContext.Provider value={undefined}>
        <Show when={typing()}>
          <NameDialog name={name()} close={close} apply={apply} />
        </Show>
        <Show when={draw()}>{(pad) => <Dynamic component={pad()} value={props.value} close={close} apply={apply} />}</Show>
      </FieldContext.Provider>
    </div>
  );
}
