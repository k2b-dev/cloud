import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  on,
  onCleanup,
  Show,
} from "solid-js";
import { followDrag, startsDrag } from "./behavior/drag";
import { colorCode, hasOpacity, opaque } from "./behavior/pickers";
import { type ColorFill, createColorEdit } from "./color-edit";
import { ColorField } from "./color-field";
import { ColorReason, GradientPart, type GradientStop } from "./color-gradient";
import { around, type Channels, codeHsv, type Hsv, hslHsv, hsvCode, hsvHsl, keyValue, within } from "./color-math";
import { useColorMessages } from "./color-messages";
import { wholeNumber } from "./color-number";
import { type FollowPress, Wheel } from "./color-wheel";
import { hexOf, rgbOf } from "./colors";
import { useControlMessages } from "./control-messages";
import { Icon } from "./icon";
import { tipText } from "./tips";

/** The colour on the wheel. Its code is rounded to whole channels, so it cannot give the hue of a grey back: this does. */
type Held = {
  hsv: Hsv;
  /** The opacity as its code has it, 0 to 255. */
  alpha: number;
  /** Hue, saturation and lightness as they were typed, for as long as they give this colour: white keeps its saturation. */
  hsl?: Channels;
};
type Space = "rgb" | "hsl";

/** What the picker of one `ColorInput` keeps while it is closed. */
export type ColorMemory = {
  held: { from?: Held; to?: Held };
  space: Space;
  /** The gradient that one colour took the place of, which comes back with a press on "Gradient". */
  gradient?: ColorFill["gradient"];
};

const spaces = {
  rgb: [
    { name: "red", max: 255 },
    { name: "green", max: 255 },
    { name: "blue", max: 255 },
  ],
  hsl: [
    { name: "hue", max: 359 },
    { name: "saturation", max: 100 },
    { name: "lightness", max: 100 },
  ],
} as const;

/** What a colour from a code starts from: a grey has no hue of its own, and black no saturation. */
const grey: Hsv = { hue: 0, saturation: 0, brightness: 0 };
const alphaOf = (code: string) => (code.length > 7 ? Number.parseInt(code.slice(7), 16) : 255);
const percentOf = (alpha: number) => Math.round((alpha * 100) / 255);

/** The eyedropper of the browser, where it has one. */
const eyeDropper = (): (new () => { open: () => Promise<{ sRGBHex: string }> }) | undefined => Reflect.get(window, "EyeDropper");

/** A second colour beside `hsv`: a neighbour on the wheel, and for what has no hue to see a lighter or a darker one. */
const companion = (hsv: Hsv): Hsv =>
  hsv.saturation < 10 || hsv.brightness < 15
    ? { ...hsv, brightness: hsv.brightness > 50 ? hsv.brightness - 40 : hsv.brightness + 40 }
    : { ...hsv, hue: around(hsv.hue + 45) };

/** The opacity, from nothing to all of the colour: the middle of the handle goes from one end of it to the other. */
const Opacity = (props: {
  value: number;
  disabled?: boolean;
  follow: FollowPress;
  onMove: (value: number) => void;
  onStep: (value: number) => void;
}) => {
  const t = useColorMessages();
  let handle!: HTMLElement;
  const press = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    if (props.disabled || !startsDrag(event)) return;
    const track = event.currentTarget;
    const at = (x: number) => {
      const box = track.getBoundingClientRect();
      const half = handle.offsetWidth / 2;
      return ((x - box.left - half) / (box.width - 2 * half)) * 100;
    };
    const taken = handle.contains(event.target instanceof Node ? event.target : null);
    // a handle taken beside its middle keeps that distance
    const beside = taken ? props.value - at(event.clientX) : 0;
    handle.focus({ preventScroll: true });
    props.follow(track, event, (x) => props.onMove(Math.round(within(at(x) + beside, 0, 100))), !taken);
  };
  return (
    <div
      class="k2-color-alpha"
      data-drawer-no-drag=""
      data-at={props.value === 0 ? "start" : props.value === 100 ? "end" : undefined}
      style={{ "--k2-color-at": String(props.value / 100) }}
      onPointerDown={press}
    >
      <span
        ref={handle}
        class="k2-color-thumb"
        role="slider"
        tabIndex={props.disabled ? undefined : 0}
        aria-label={t().opacity}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={props.value}
        aria-valuetext={t().percent({ value: props.value })}
        aria-disabled={props.disabled ? "true" : undefined}
        onKeyDown={(event) => {
          const value = props.disabled ? undefined : keyValue(event, props.value, { max: 100 });
          if (value === undefined) return;
          event.preventDefault();
          props.onStep(value);
        }}
      />
    </div>
  );
};

/**
 * The picker of a `ColorInput`: the gradient, the wheel, and the fields to type a colour. It holds the exact colour while
 * it is open; the caller gets codes. Loaded on its own (`controls.tsx`), so a page pays for it once somebody can open it.
 */
export const ColorPanel = (props: {
  /** The colour now, written as codes; "" for no colour. */
  fill: ColorFill;
  /** `fill` came from elsewhere: it is no answer to something the caller was told. */
  elsewhere: boolean;
  /** What the caller was told last and has not taken yet. */
  coming: () => ColorFill | undefined;
  onChange: (fill: ColorFill) => void;
  onSave: (fill: ColorFill) => void;
  /** The colour the wheel starts from while there is none. */
  base: string;
  opacity?: boolean;
  gradient?: boolean;
  /** `false`: only `colors`, no colour of one's own. */
  custom: boolean;
  /** The colours of the swatches, as `#rrggbb`. */
  colors: readonly string[];
  disabled?: boolean;
  memory: ColorMemory;
  /** Takes a typed code as the field beside the swatch does, and says why not. Without this it is a change in the picker. */
  onCode?: (text: string) => string | undefined;
  /** The swatches that stand in the picker: they pick the colour the wheel sets. */
  presets?: (presets: { chosen: string; onPick: (code: string) => void; second: boolean }) => JSX.Element;
}) => {
  const t = useColorMessages();
  const words = useControlMessages();
  const memory = props.memory;
  const [chosenStop, setChosenStop] = createSignal<GradientStop>("from");
  const stop = (): GradientStop => (props.fill.gradient ? chosenStop() : "from");
  /** The code of the colour the wheel sets, "" for none. */
  const codeIn = (fill: ColorFill) => (stop() === "to" && fill.gradient ? fill.gradient.to : fill.color);
  const none = () => !codeIn(props.fill);

  const read = (code: string): Held => ({ hsv: codeHsv(code, grey), alpha: props.opacity ? alphaOf(code) : 255 });
  const write = ({ hsv, alpha }: Held) => hsvCode(hsv) + (alpha < 255 ? alpha.toString(16).padStart(2, "0") : "");
  /** What the wheel shows for the colour now: what it showed last, if that is this colour, else the colour read anew. */
  const fresh = (last: Held | undefined) => {
    const code = codeIn(props.fill);
    if (!code) return read(props.base);
    return last && write(last) === code ? last : read(code);
  };
  const [held, setHeld] = createSignal(fresh(memory.held.from));
  /** Which of the two colours the wheel shows now. */
  let shown = stop();
  const hold = (next: Held) => {
    memory.held[shown] = next;
    setHeld(next);
  };

  const edit = createColorEdit({
    value: () => props.fill,
    coming: () => props.coming(),
    change: (fill) => props.onChange(fill),
    save: (fill) => {
      props.onSave(fill);
      // an application may have kept another colour than the one it was asked for
      hold(fresh(held()));
    },
  });
  // a colour from elsewhere moves the handles, also in the middle of a change, which goes on from there
  let arrived = props.fill;
  createComputed(
    on(
      () => [props.fill, stop(), props.elsewhere] as const,
      ([fill, now, elsewhere]) => {
        const came = fill !== arrived;
        arrived = fill;
        if (came && !edit.arrived(fill, elsewhere)) return;
        const last = now === shown ? held() : memory.held[now];
        shown = now;
        hold(fresh(last));
      },
      { defer: true },
    ),
  );
  onCleanup(edit.finish);
  // a control that is locked in the middle of a drag keeps what the person had chosen
  createEffect(
    on(
      () => props.disabled,
      (locked) => locked && edit.finish(),
    ),
  );

  /** The fill with this colour in the place of the one the wheel sets. */
  const filled = (code: string): ColorFill => {
    const { color, gradient } = edit.now();
    return gradient && stop() === "to" ? { color, gradient: { ...gradient, to: code } } : { color: code, gradient };
  };
  /** Shows a colour and gives it to the caller, by one of the ways of `edit`. */
  const show = (next: Held, give: (fill: ColorFill) => void) => {
    hold(next);
    give(filled(write(next)));
  };
  const withHsv = (hsv: Hsv): Held => ({ hsv, alpha: held().alpha });

  const follow: FollowPress = (element, press, move, now) => {
    press.preventDefault();
    edit.begin("drag");
    const stood = held();
    let moved = now;
    if (now) move(press.clientX, press.clientY);
    edit.follows(
      followDrag(element, press, {
        onMove: (x, y) => {
          moved ||= x !== press.clientX || y !== press.clientY;
          if (moved) move(x, y);
        },
        onEnd: (escaped) => {
          if (!escaped) return edit.finish();
          edit.cancel();
          // the exact colour again, also where nothing but the hue of a grey moved, or the one that came meanwhile
          hold(fresh(stood));
        },
      }),
    );
  };

  // Why a field refuses its text stands right under it. The three numbers share one place: the first reason shows there,
  // and a screen reader hears of each field its own.
  const message = createUniqueId();
  const [reasons, setReasons] = createSignal<Record<string, string | undefined>>({});
  const refuse = (field: string) => (why: string | undefined) => setReasons((all) => ({ ...all, [field]: why }));
  const described = (field: string) => (reasons()[field] ? `${message}-${field}` : undefined);
  const Reasons = (place: { fields: string[] }) => (
    <For each={place.fields.filter((field) => reasons()[field])}>
      {(field, index) => <ColorReason words={reasons()[field] ?? ""} id={described(field)} unseen={index() > 0} />}
    </For>
  );

  const [space, setSpace] = createSignal<Space>(memory.space);
  const other = (): Space => (space() === "rgb" ? "hsl" : "rgb");
  /** The three numbers, not rounded: a number typed changes its own, and the other two stay exactly as they are. */
  const channels = createMemo((): Channels => {
    const { hsv, hsl } = held();
    return space() === "hsl" ? (hsl ?? hsvHsl(hsv)) : (rgbOf(hsvCode(hsv)) ?? [0, 0, 0]);
  });
  const numberAt = (index: number) => {
    const number = Math.round(channels()[index] ?? 0);
    return space() === "hsl" && index === 0 ? number % 360 : number;
  };
  const setChannel = (index: number, value: number, give: (fill: ColorFill) => void) => {
    const [a, b, c] = channels().map((old, at) => (at === index ? value : old));
    const next: Channels = [a ?? 0, b ?? 0, c ?? 0];
    const last = held();
    if (space() === "rgb") return show(withHsv(codeHsv(hexOf(next), last.hsv)), give);
    const hsv = hslHsv(next);
    // white has no saturation on the wheel, and black keeps its own
    show({ ...withHsv(hsv), hsl: next }, give);
  };

  const setOpacity = (percent: number, give: (fill: ColorFill) => void) => {
    // the same whole percent as now is no change, also where the code stands between two of them
    if (percent !== percentOf(held().alpha) || none()) show({ ...held(), alpha: Math.round((percent * 255) / 100) }, give);
  };

  const pick = (code: string) => {
    if (!code) {
      edit.once({ color: "" });
      return;
    }
    // a swatch and the screen have no opacity: the colour keeps its own
    show({ ...read(opaque(code)), alpha: held().alpha }, edit.once);
  };

  const [failed, setFailed] = createSignal(false);
  const Dropper = eyeDropper();
  let open = true;
  onCleanup(() => {
    open = false;
  });
  const pickFromScreen = (dropper: NonNullable<typeof Dropper>) => {
    setFailed(false);
    new dropper().open().then(
      ({ sRGBHex }) => {
        const code = open && !props.disabled ? colorCode(sRGBHex) : undefined;
        if (code) pick(code);
      },
      // Escape leaves it: that is no failure
      (error: unknown) => open && setFailed(!(error instanceof DOMException && error.name === "AbortError")),
    );
  };

  const setKind = (gradient: boolean) => {
    const { color, gradient: was } = edit.now();
    if (gradient === !!was) return;
    if (!gradient) {
      memory.gradient = was;
      setChosenStop("from");
      edit.once({ color });
      return;
    }
    // no colour becomes the one the wheel shows, or the first one there is to pick
    const only = props.custom ? [] : props.colors;
    const first = color || only[0] || write(held());
    const beside = only[(only.indexOf(opaque(first)) + 1) % only.length];
    const to = beside ? beside + first.slice(7) : write({ ...held(), hsv: companion(held().hsv) });
    batch(() => {
      edit.once({ color: first, gradient: memory.gradient ?? { to, angle: 135 } });
      // the second colour is what a new gradient still asks for
      setChosenStop("to");
    });
  };
  const swap = () => {
    const { color, gradient } = edit.now();
    if (!gradient) return;
    const { from, to } = memory.held;
    memory.held = { from: to, to: from };
    const last = memory.held[shown];
    if (last) setHeld(last);
    edit.once({ color: gradient.to, gradient: { ...gradient, to: color } });
  };
  const turn = (angle: number): ColorFill => {
    const { color, gradient } = edit.now();
    return { color, gradient: gradient && { ...gradient, angle } };
  };

  const Presets = () => (
    <Show when={props.presets}>
      {(presets) =>
        presets()({
          get chosen() {
            return opaque(codeIn(props.fill));
          },
          get second() {
            return stop() === "to";
          },
          onPick: pick,
        })
      }
    </Show>
  );
  return (
    <div
      class="k2-color-pick"
      data-disabled={props.disabled ? "" : undefined}
      style={{ "--k2-color-solid": hsvCode(held().hsv), "--k2-color-now": write(held()) }}
      role="group"
      // the end of a key that was held is the end of its change
      onKeyUp={(event) => edit.running() !== "drag" && /^(Arrow|Page|Home|End)/.test(event.key) && edit.finish()}
      onFocusOut={() => edit.running() !== "drag" && edit.finish()}
    >
      <Show when={props.gradient}>
        <GradientPart
          gradient={props.fill.gradient}
          colors={{ from: props.fill.color, to: props.fill.gradient?.to ?? "" }}
          stop={stop()}
          onStop={setChosenStop}
          onKind={setKind}
          onSwap={swap}
          onTurn={(angle) => edit.set(turn(angle))}
          onTurnStep={(angle) => edit.step("turn", turn(angle))}
          onTurnTyped={(angle) => edit.once(turn(angle))}
          follow={follow}
          disabled={props.disabled}
        />
      </Show>
      <Presets />
      <Show when={props.custom}>
        <div class="k2-color-grid">
          <Wheel
            hsv={held().hsv}
            none={none()}
            disabled={props.disabled}
            follow={follow}
            onMove={(hsv) => show(withHsv(hsv), edit.set)}
            onStep={(handle, hsv) => show(withHsv(hsv), (fill) => edit.step(handle, fill))}
          />
          <div class="k2-color-fields">
            <ColorField
              class="k2-color-code"
              value={none() ? "" : hsvCode(held().hsv)}
              placeholder="#rrggbb"
              label={words().colorCode}
              described={described("code")}
              disabled={props.disabled}
              start={<span class="k2-color-chip" data-none={none() ? "" : undefined} />}
              end={
                <Show when={Dropper}>
                  {(dropper) => (
                    <button
                      type="button"
                      class="k2-btn"
                      data-k2-part="Button"
                      data-variant="ghost"
                      data-icon-only=""
                      disabled={props.disabled}
                      aria-label={t().pipette}
                      data-k2-tip={tipText()}
                      onClick={() => pickFromScreen(dropper())}
                    >
                      <Icon name="color-picker" />
                    </button>
                  )}
                </Show>
              }
              take={(text) => {
                if (props.onCode) return props.onCode(text);
                const code = colorCode(text, props.opacity);
                if (!code) return words().notAColor;
                // the same colour stays exactly as it is, and a code without an opacity leaves the one beside it
                const next = opaque(code) === hsvCode(held().hsv) ? held() : read(code);
                const alpha = props.opacity && hasOpacity(text) ? alphaOf(code) : held().alpha;
                if (next !== held() || alpha !== held().alpha || none()) show({ ...next, alpha }, edit.once);
              }}
              onRefused={refuse("code")}
            />
            <Reasons fields={["code"]} />
            <Show when={failed()}>
              <ColorReason words={t().pipetteFailed} />
            </Show>
            {/* the three numbers in one frame, headed by what they are; a press shows them the other way */}
            <div class="k2-color-values" role="group" aria-label={t().values}>
              <button
                type="button"
                class="k2-color-space"
                disabled={props.disabled}
                aria-description={t().showValues({ space: other().toUpperCase() })}
                data-k2-tip={tipText(t().showValues({ space: other().toUpperCase() }))}
                onClick={() => {
                  memory.space = other();
                  setSpace(memory.space);
                }}
              >
                {space().toUpperCase()}
                <Icon name="selector" />
              </button>
              <For each={spaces[space()]}>
                {({ name, max }, index) => (
                  <ColorField
                    class="k2-color-channel"
                    value={none() ? "" : String(numberAt(index()))}
                    label={t()[name]}
                    described={described(name)}
                    disabled={props.disabled}
                    start={
                      <span class="k2-color-word" aria-hidden="true">
                        {t()[name]}
                      </span>
                    }
                    take={(text) => {
                      const number = wholeNumber(text, max);
                      if (number === undefined) return t().outOfRange({ name: t()[name], max });
                      if (number !== numberAt(index()) || none()) setChannel(index(), number, edit.once);
                    }}
                    step={(by) => {
                      const next = numberAt(index()) + by;
                      const value = name === "hue" ? around(next) : within(next, 0, max);
                      if (value !== numberAt(index()) || none()) setChannel(index(), value, (fill) => edit.step(name, fill));
                    }}
                    onRefused={refuse(name)}
                  />
                )}
              </For>
            </div>
            <Reasons fields={spaces[space()].map(({ name }) => name)} />
          </div>
          <Show when={props.opacity}>
            <div class="k2-color-opacity">
              <Opacity
                value={percentOf(held().alpha)}
                disabled={props.disabled}
                follow={follow}
                onMove={(percent) => setOpacity(percent, edit.set)}
                onStep={(percent) => setOpacity(percent, (fill) => edit.step("opacity", fill))}
              />
              <ColorField
                class="k2-color-number"
                value={none() ? "" : String(percentOf(held().alpha))}
                label={t().opacity}
                described={described("opacity")}
                disabled={props.disabled}
                end={
                  <span class="k2-color-word" aria-hidden="true">
                    %
                  </span>
                }
                take={(text) => {
                  const percent = wholeNumber(text, 100);
                  if (percent === undefined) return t().outOfRange({ name: t().opacity, max: 100 });
                  setOpacity(percent, edit.once);
                }}
                step={(by) => setOpacity(within(percentOf(held().alpha) + by, 0, 100), (fill) => edit.step("opacity", fill))}
                onRefused={refuse("opacity")}
              />
            </div>
          </Show>
          <Reasons fields={["opacity"]} />
        </div>
      </Show>
    </div>
  );
};
