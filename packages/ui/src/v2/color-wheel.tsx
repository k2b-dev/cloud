import { startsDrag } from "./behavior/drag";
import { besideTriangle, colorAt, type Hsv, keyValue, type Point, placeOf, RING, RING_MIDDLE, turned } from "./color-math";
import { useColorMessages } from "./color-messages";

/** How far beside the triangle or the ring a press still means it. */
const SLACK = 0.1;
/** How near the middle of a handle a press takes it, in px, with a finger and with a mouse. */
const REACH = { touch: 22, other: 12 };

const styleAt = (point: Point) => ({ left: `${50 + 50 * point.x}%`, top: `${50 + 50 * point.y}%` });

/** Follows a press from here on; `move` gets each place of the pointer, and with `now` the one of the press too. */
export type FollowPress = (element: HTMLElement, press: PointerEvent, move: (x: number, y: number) => void, now: boolean) => void;

/**
 * Hue, saturation and brightness on a wheel: a ring for the hue, and in it a triangle from the pure hue to white and black.
 * The triangle turns with the hue, as its pure corner stays at the handle of the ring. Each handle is a slider of its own
 * for the keyboard and a screen reader: the arrows turn the ring; in the triangle left and right change the saturation, up
 * and down the brightness.
 */
export const Wheel = (props: {
  hsv: Hsv;
  /** There is no colour yet: the handles only say where a change starts. */
  none: boolean;
  disabled?: boolean;
  follow: FollowPress;
  /** The colour a drag reached. */
  onMove: (hsv: Hsv) => void;
  /** The colour a key reached; `handle` names the handle it moved. */
  onStep: (handle: string, hsv: Hsv) => void;
}) => {
  const t = useColorMessages();
  let wheel!: HTMLDivElement;
  let ring!: HTMLElement;
  let area!: HTMLElement;
  const onRing = () => turned({ x: RING_MIDDLE, y: 0 }, props.hsv.hue);

  const press = (event: PointerEvent) => {
    if (props.disabled || !startsDrag(event)) return;
    // asked at every step: the page or the panel may scroll under a drag
    const at = (x: number, y: number): Point => {
      const box = wheel.getBoundingClientRect();
      return { x: (2 * (x - box.left)) / box.width - 1, y: (2 * (y - box.top)) / box.height - 1 };
    };
    const start = at(event.clientX, event.clientY);
    const reach = ((event.pointerType === "touch" ? REACH.touch : REACH.other) * 2) / wheel.getBoundingClientRect().width;
    const far = Math.hypot(start.x, start.y);
    const from = (handle: Point): Point => ({ x: handle.x - start.x, y: handle.y - start.y });
    const near = (beside: Point) => Math.hypot(beside.x, beside.y) <= reach;
    // in a corner of the triangle its handle lies over the ring: the one that was pressed is the one that moves
    const pressed = [area, ring].find((handle) => event.target instanceof Node && handle.contains(event.target));
    // a handle taken beside its middle keeps that distance, so it does not jump under the pointer
    const follow = (handle: HTMLElement, beside: Point, move: (point: Point) => void) => {
      const taken = handle === pressed || near(beside);
      const offset = taken ? beside : { x: 0, y: 0 };
      handle.focus({ preventScroll: true });
      props.follow(
        wheel,
        event,
        (x, y) => {
          const now = at(x, y);
          move({ x: now.x + offset.x, y: now.y + offset.y });
        },
        !taken || props.none,
      );
    };
    if (pressed ? pressed === ring : far >= RING - SLACK / 4 && far <= 1 + SLACK)
      follow(ring, from(onRing()), ({ x, y }) =>
        props.onMove({ ...props.hsv, hue: (Math.round((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360 }),
      );
    else if (pressed || near(from(placeOf(props.hsv))) || besideTriangle(start, props.hsv.hue) <= SLACK)
      follow(area, from(placeOf(props.hsv)), (point) => props.onMove(colorAt(point, props.hsv)));
  };

  const areaStep = (event: KeyboardEvent) => {
    const channel = /^(ArrowUp|ArrowDown|PageUp|PageDown)$/.test(event.key) ? "brightness" : "saturation";
    const next = keyValue(event, Math.round(props.hsv[channel]), { max: 100 });
    if (next === undefined) return;
    event.preventDefault();
    // a key moves in whole percents, and both values stand on one then
    const whole = { saturation: Math.round(props.hsv.saturation), brightness: Math.round(props.hsv.brightness) };
    props.onStep("area", { hue: props.hsv.hue, ...whole, [channel]: next });
  };

  return (
    <div
      ref={wheel}
      class="k2-color-wheel"
      data-none={props.none ? "" : undefined}
      data-disabled={props.disabled ? "" : undefined}
      style={{ "--k2-wheel-hue": String(props.hsv.hue) }}
      onPointerDown={press}
    >
      {/* A drag on the ring, in the triangle or at a handle is no scroll and no pull at the phone's sheet; a finger beside
          them, in the corners or between ring and triangle, scrolls on. */}
      <span class="k2-color-ring" data-drawer-no-drag="" />
      <span class="k2-color-hub">
        <span class="k2-color-triangle" />
        <span class="k2-color-grip" data-drawer-no-drag="" />
      </span>
      <span
        ref={ring}
        class="k2-color-thumb"
        data-drawer-no-drag=""
        style={styleAt(onRing())}
        role="slider"
        tabIndex={props.disabled ? undefined : 0}
        aria-label={t().hue}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={Math.round(props.hsv.hue) % 360}
        aria-valuetext={t().hueValue({ degrees: Math.round(props.hsv.hue) % 360 })}
        aria-disabled={props.disabled ? "true" : undefined}
        onKeyDown={(event) => {
          const hue = props.disabled ? undefined : keyValue(event, Math.round(props.hsv.hue), { max: 359, circle: true });
          if (hue === undefined) return;
          event.preventDefault();
          props.onStep("hue", { ...props.hsv, hue });
        }}
      />
      <span
        ref={area}
        class="k2-color-thumb"
        data-area=""
        data-drawer-no-drag=""
        style={styleAt(placeOf(props.hsv))}
        role="slider"
        tabIndex={props.disabled ? undefined : 0}
        aria-label={t().area}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(props.hsv.saturation)}
        aria-valuetext={t().areaValue({ saturation: Math.round(props.hsv.saturation), brightness: Math.round(props.hsv.brightness) })}
        aria-disabled={props.disabled ? "true" : undefined}
        onKeyDown={(event) => !props.disabled && areaStep(event)}
      />
    </div>
  );
};
