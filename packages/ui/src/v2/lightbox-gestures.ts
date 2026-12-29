import { onCleanup } from "solid-js";
import { type LightboxPoint, ZOOM_STEP } from "./lightbox-zoom";

/** A wheel says nothing when it stops: after this pause its gesture is over. */
const WHEEL_END_MS = 200;

/** In this order, an event keeps the type of its name. */
type Heard = GlobalEventHandlers & Element;
type Options = {
  /** Whether this part of the page shows the file, and not a bar, a menu or the panel. */
  over: (target: EventTarget | null) => target is Heard;
  /** The file is drawn and has a scale. */
  scales: () => boolean;
  zoom: () => number;
  /** Takes the file at a place on the screen. The answer scales the file and puts that part of it at another place. */
  grab: (at: LightboxPoint) => (zoom: number, to: LightboxPoint) => void;
  /** A gesture took the file, or let go of it. */
  onRunning: (running: boolean) => void;
};

const prevent = (event: Event) => {
  if (event.cancelable) event.preventDefault();
};
const placeOf = (event: { clientX: number; clientY: number }) => ({ x: event.clientX, y: event.clientY });
/** The first two fingers: how far they are apart, and the place between them. */
const fingersOf = ({ touches }: TouchEvent) => {
  const [first, second] = [touches[0], touches[1]];
  if (!first || !second) return;
  return {
    targets: [first.target, second.target],
    size: Math.max(1, Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY)),
    at: { x: (first.clientX + second.clientX) / 2, y: (first.clientY + second.clientY) / 2 },
  };
};
/** What only Safari sends: `scale` counts from the start of the gesture. */
type SafariGesture = Event & { scale: number; clientX: number; clientY: number };
const isSafariGesture = (event: Event): event is SafariGesture => "scale" in event && "clientX" in event;

/**
 * Two fingers in the viewer: over the file they zoom it, over any other part they do nothing, and nowhere does the
 * browser zoom its page. On a touch screen they are touch events. On a trackpad they are a wheel with Ctrl, and in Safari
 * `gesture` events, which a phone also sends beside the touch events of the same movement.
 *
 * `root` is the part of the page that belongs to the viewer. The answer takes the file out of the fingers until the next
 * gesture, for a file that leaves. Ends with its owner.
 */
export const watchGestures = (root: Document | HTMLElement, options: Options): (() => void) => {
  const scope = new AbortController();
  /** The file in the fingers: where they took it, how far they were apart, and its scale then. */
  let grip: { at: LightboxPoint; size: number; zoom: number; move: ReturnType<Options["grab"]> } | undefined;
  /** Hears the fingers that began over the file, until one of them lifts. */
  let following: AbortController | undefined;
  let pause: ReturnType<typeof setTimeout> | undefined;
  /** A finger is on the screen. */
  let touching = false;

  const letGo = () => {
    clearTimeout(pause);
    following?.abort();
    following = undefined;
    if (!grip) return;
    grip = undefined;
    options.onRunning(false);
  };
  const take = (size: number, at: LightboxPoint) => {
    grip = { at, size, zoom: options.zoom(), move: options.grab(at) };
    options.onRunning(true);
  };
  const follow = (size: number, at: LightboxPoint) => {
    if (!options.scales()) return;
    // a file that was still loading is taken as soon as it is there
    if (!grip) take(size, at);
    grip?.move((grip.zoom * size) / grip.size, at);
  };
  /** The fingers belong to what they touched first, also when that leaves the page, so they are heard there. */
  const listen = () => {
    letGo();
    following = new AbortController();
    return { passive: false, signal: following.signal } as const;
  };

  const touch = (event: TouchEvent) => {
    touching = event.touches.length > 0;
    const fingers = fingersOf(event);
    if (!fingers) return letGo();
    prevent(event);
    if (!fingers.targets.every(options.over)) return letGo();
    const heard = listen();
    for (const target of new Set(fingers.targets)) {
      target.addEventListener(
        "touchmove",
        (event) => {
          const now = fingersOf(event);
          prevent(event);
          if (now) follow(now.size, now.at);
        },
        heard,
      );
      // the fingers that stay take the file anew
      target.addEventListener("touchend", touch, heard);
      target.addEventListener("touchcancel", touch, heard);
    }
    follow(fingers.size, fingers.at);
  };
  const gesture = (event: Event) => {
    prevent(event);
    if (touching || !isSafariGesture(event) || !options.over(event.target)) return;
    const heard = listen();
    event.target.addEventListener(
      "gesturechange",
      (event) => {
        prevent(event);
        if (isSafariGesture(event)) follow(event.scale, placeOf(event));
      },
      heard,
    );
    event.target.addEventListener("gestureend", letGo, heard);
    follow(event.scale, placeOf(event));
  };
  const wheel = (event: WheelEvent) => {
    // scrolling moves the file on, so the next notch takes it where it is then
    if (!event.ctrlKey && !event.metaKey && !following) return letGo();
    prevent(event);
    if (following || !options.over(event.target) || !options.scales()) return;
    const at = placeOf(event);
    // a mouse can move on between two notches; what is under it then stays
    if (grip?.at.x !== at.x || grip.at.y !== at.y) take(1, at);
    const turned = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 16 : event.deltaY;
    grip?.move(options.zoom() * ZOOM_STEP ** (-Math.max(-18, Math.min(18, turned)) / 18), at);
    clearTimeout(pause);
    pause = setTimeout(letGo, WHEEL_END_MS);
  };

  const native = { passive: false, signal: scope.signal } as const;
  const area: GlobalEventHandlers = root;
  area.addEventListener("touchstart", touch, native);
  area.addEventListener("touchmove", (event) => event.touches.length > 1 && prevent(event), native);
  for (const type of ["touchend", "touchcancel"] as const)
    area.addEventListener(type, (event) => (touching = event.touches.length > 0), native);
  area.addEventListener("wheel", wheel, native);
  root.addEventListener("gesturestart", gesture, native);
  for (const type of ["gesturechange", "gestureend"]) root.addEventListener(type, prevent, native);
  onCleanup(() => {
    scope.abort();
    letGo();
  });
  return letGo;
};
