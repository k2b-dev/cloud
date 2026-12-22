import { createSignal, For, onCleanup, Show } from "solid-js";
import type { SignatureValue } from "../inputs/signature";
import { useSignatureMessages } from "../inputs/signature-messages";
import { createSignaturePad } from "../inputs/signature-pad";
import { useUiMessages } from "../intl/messages";
import { Button } from "./button";
import { useControlMessages } from "./control-messages";
import { Icon } from "./icon";
import { Dialog } from "./overlays";
import { useSigningMessages } from "./signature-messages";

/** A modal draft. Only its three actions and close button sit above the drawing surface. */
export function SignatureSurface(props: { value: SignatureValue | null; close: () => void; apply: (value: SignatureValue) => void }) {
  const t = useSigningMessages();
  const names = useSignatureMessages();
  const words = useUiMessages();
  const controls = useControlMessages();
  const [status, announce] = createSignal("");
  let svg: SVGSVGElement | undefined;
  const pad = createSignaturePad({
    initial: props.value,
    element: () => svg,
    editable: () => true,
    size: 4.2,
    allowDot: false,
    onTap: () => announce(t().tap),
    onInterrupt: () => announce(t().cancelled),
  });
  const space = () => {
    const area = pad.drawing();
    return `${area.x} ${area.y} ${area.width} ${area.height}`;
  };
  const locked = () => pad.active() || pad.drawing().strokes.length === 0;
  const remove = (all: boolean) => {
    if (locked()) return;
    if (all) pad.reset(null);
    else pad.undo();
    if (locked()) svg?.focus({ preventScroll: true });
    announce(all ? t().cleared : t().undone);
  };
  const attach = (element: SVGSVGElement) => {
    svg = element;
    // iPadOS can start selection before a stylus takes over from a resting hand.
    const keep = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    element.addEventListener("touchstart", keep, { passive: false });
    onCleanup(() => element.removeEventListener("touchstart", keep));
  };
  return (
    <Dialog
      open
      stage
      title={t().title}
      dismissible={false}
      onOpenChange={props.close}
      foot={
        <>
          <Button label={t().undo} icon="arrow-back-up" disabled={locked()} onClick={() => remove(false)}>
            {names().undo}
          </Button>
          <Button label={t().clear} icon="eraser" disabled={locked()} onClick={() => remove(true)}>
            {words().clear}
          </Button>
          <Button
            variant="primary"
            icon="check"
            disabled={locked()}
            onClick={() => {
              if (locked()) return;
              const value = pad.drawnValue();
              if (value) props.apply(value);
            }}
          >
            {controls().done}
          </Button>
        </>
      }
    >
      {/* The SDK sheet otherwise takes pointer capture from the pen or mouse on a vertical stroke. */}
      <div class="k2-signature-pad" data-drawer-no-drag="">
        <Show when={!pad.drawing().strokes.length && !pad.active()}>
          <span class="k2-signature-guide" aria-hidden="true">
            <Icon name="writing-sign" />
            {t().guide}
          </span>
        </Show>
        <svg
          ref={attach}
          role="img"
          aria-label={t().area}
          tabindex="-1"
          viewBox={space()}
          onContextMenu={(event) => event.preventDefault()}
          onPointerDown={(event) => {
            announce("");
            pad.startStroke(event);
          }}
          onPointerMove={pad.moveStroke}
          onPointerUp={pad.endStroke}
          onPointerCancel={pad.cancelStroke}
          onLostPointerCapture={(event) => {
            if (event.target === event.currentTarget) pad.cancelStroke(event);
          }}
        >
          <For each={pad.drawing().strokes}>{(line) => <path d={line} />}</For>
          <Show when={pad.live()}>{(line) => <path d={line()} />}</Show>
        </svg>
        <span class="k2-signature-status" role="status">
          {status()}
        </span>
      </div>
    </Dialog>
  );
}
