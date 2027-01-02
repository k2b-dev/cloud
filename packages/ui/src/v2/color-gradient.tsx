import { createSignal, createUniqueId, type JSX, Show } from "solid-js";
import { startsDrag } from "./behavior/drag";
import { useSegmented } from "./behavior/segmented";
import type { ColorEdit, ColorGradient } from "./color-edit";
import { ColorField } from "./color-field";
import { around, keyValue, restingAngle } from "./color-math";
import { useColorMessages } from "./color-messages";
import { wholeNumber } from "./color-number";
import type { FollowPress } from "./color-wheel";
import { Icon } from "./icon";
import { tipText } from "./tips";

/** Which of the two colours the wheel and its fields set. */
export type GradientStop = "from" | "to";

/** A press this near the hand of the dial, in degrees, takes the hand as it stands. */
const HAND = 15;
/** Nearer the middle of the dial than this, in px, a pointer has no direction. */
const STILL = 4;
/** What Shift turns with the arrows, in degrees. */
const BIG_TURN = 15;

/** The direction: a dial whose hand points to the second colour. A drag rests at every 45 degrees, a key reaches each one. */
const Dial = (props: {
  angle: number;
  disabled?: boolean;
  follow: FollowPress;
  onMove: (angle: number) => void;
  onStep: (angle: number) => void;
}) => {
  const t = useColorMessages();
  const press = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    if (props.disabled || !startsDrag(event)) return;
    const dial = event.currentTarget;
    const at = (x: number, y: number) => {
      const box = dial.getBoundingClientRect();
      const [across, down] = [x - box.left - box.width / 2, y - box.top - box.height / 2];
      return Math.hypot(across, down) < STILL ? undefined : (Math.atan2(down, across) * 180) / Math.PI + 90;
    };
    const start = at(event.clientX, event.clientY);
    // a hand taken beside its middle keeps that distance, so it does not jump under the pointer
    const beside = start === undefined ? 0 : around(props.angle - start + 180) - 180;
    const taken = Math.abs(beside) <= HAND;
    dial.focus({ preventScroll: true });
    props.follow(
      dial,
      event,
      (x, y) => {
        const now = at(x, y);
        if (now !== undefined) props.onMove(restingAngle(now + (taken ? beside : 0)));
      },
      !taken,
    );
  };
  return (
    <div
      class="k2-color-dial"
      // a turn is no pull at the phone's sheet
      data-drawer-no-drag=""
      role="slider"
      tabIndex={props.disabled ? undefined : 0}
      aria-label={t().direction}
      aria-valuemin={0}
      aria-valuemax={359}
      aria-valuenow={props.angle}
      aria-valuetext={t().directionValue({ degrees: props.angle })}
      aria-disabled={props.disabled ? "true" : undefined}
      style={{ "--k2-turn": `${props.angle}deg` }}
      onPointerDown={press}
      onKeyDown={(event) => {
        const angle = props.disabled ? undefined : keyValue(event, props.angle, { max: 359, big: BIG_TURN, circle: true });
        if (angle === undefined) return;
        event.preventDefault();
        props.onStep(angle);
      }}
    />
  );
};

/**
 * What fills the thing, above the wheel: one colour or two, which of the two the wheel sets, and the direction from the first
 * to the second.
 */
export const GradientPart = (props: {
  /** The gradient now, nothing while there is one colour. */
  gradient: ColorGradient | undefined;
  /** Both colours as CSS colours, for the bar between them. */
  colors: { from: string; to: string };
  stop: GradientStop;
  onStop: (stop: GradientStop) => void;
  onKind: (gradient: boolean) => void;
  onSwap: () => void;
  onTurn: (angle: number) => void;
  onTurnStep: (angle: number) => void;
  onTurnTyped: (angle: number) => void;
  follow: FollowPress;
  edit: ColorEdit;
  disabled?: boolean;
  /** The colours to pick for the chosen one of the two. */
  children?: JSX.Element;
}) => {
  const t = useColorMessages();
  const kinds = useSegmented(() => ({
    value: props.gradient ? "gradient" : "solid",
    onValueChange: (next) => next !== null && props.onKind(next === "gradient"),
    disabled: props.disabled,
  }));
  const ends = useSegmented(() => ({
    value: props.stop,
    onValueChange: (next) => (next === "from" || next === "to") && props.onStop(next),
    disabled: props.disabled,
  }));
  const [refused, setRefused] = createSignal<string>();
  const reason = createUniqueId();
  const angle = () => props.gradient?.angle ?? 0;
  return (
    <>
      <kinds.Root class="k2-seg" data-k2-part="SegmentedControl" data-compact="" data-wide="" aria-label={t().kind}>
        <kinds.Item class="k2-seg-item" value="solid">
          <span class="k2-seg-label">{t().solid}</span>
        </kinds.Item>
        <kinds.Item class="k2-seg-item" value="gradient">
          <span class="k2-seg-label">{t().gradient}</span>
        </kinds.Item>
      </kinds.Root>
      <Show when={!!props.gradient}>
        <div class="k2-color-gradient" style={{ "--k2-color-from": props.colors.from, "--k2-color-to": props.colors.to }}>
          <ends.Root class="k2-color-ends" aria-label={t().gradientColors}>
            <ends.Item
              class="k2-color-end"
              value="from"
              aria-label={t().firstColor}
              aria-description={props.colors.from}
              data-k2-tip={tipText()}
            />
            <ends.Item
              class="k2-color-end"
              value="to"
              aria-label={t().secondColor}
              aria-description={props.colors.to}
              data-k2-tip={tipText()}
            />
          </ends.Root>
          <button
            type="button"
            class="k2-btn"
            data-k2-part="Button"
            data-variant="ghost"
            data-icon-only=""
            disabled={props.disabled}
            aria-label={t().swapColors}
            data-k2-tip={tipText()}
            onClick={() => props.onSwap()}
          >
            <Icon name="arrows-exchange" />
          </button>
          <div class="k2-color-direction">
            <span class="k2-color-word" aria-hidden="true">
              {t().direction}
            </span>
            <Dial angle={angle()} disabled={props.disabled} follow={props.follow} onMove={props.onTurn} onStep={props.onTurnStep} />
            <ColorField
              edit={props.edit}
              class="k2-color-number"
              value={String(angle())}
              label={t().directionDegrees}
              described={refused() ? reason : undefined}
              disabled={props.disabled}
              end={
                <span class="k2-color-word" aria-hidden="true">
                  °
                </span>
              }
              take={(text) => {
                const typed = wholeNumber(text, 359);
                if (typed === undefined) return t().outOfRange({ name: t().direction, max: 359 });
                props.onTurnTyped(typed);
              }}
              step={(by) => props.onTurnStep(around(angle() + Math.sign(by) * (Math.abs(by) > 1 ? BIG_TURN : 1)))}
              onRefused={setRefused}
            />
          </div>
          <Show when={refused()}>{(words) => <ColorReason words={words()} id={reason} />}</Show>
          {props.children}
        </div>
      </Show>
    </>
  );
};

/** Why a field of the picker refuses its text. */
export const ColorReason = (props: { words: string; id?: string; unseen?: boolean }) => (
  <span class={props.unseen ? "k2-hidden-text" : "k2-field-message"} id={props.id} data-error="" role="alert">
    <Icon name="alert-circle" />
    <span>{props.words}</span>
  </span>
);
