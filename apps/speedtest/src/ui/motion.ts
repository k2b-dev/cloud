import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";

/** What the gauge and the course head for. */
export type MotionTarget = {
  /** How much of the arc is filled, 0 to 1. */
  share: number;
  /** The number in the gauge when it is a speed; `null` for anything else, which never moves. */
  speed: number | null;
  /** The height of the course in Mbit/s. */
  ceiling: number;
  /** The second the course is measured up to. */
  seconds: number;
  /** Whether the way there is shown. Without it the target stands at once. */
  glide: boolean;
};

/** The time constant of the approach: most of the way is done after about a quarter of a second. */
const EASE_S = 0.22;
/** The fastest the end of the arc travels, in arc lengths per second (600 of the arc's 283 units). */
const ARC_PER_S = 2.1;
/** The most one frame moves the end of the arc (12 of its units), so a late frame never makes it leap. */
const ARC_PER_FRAME = 0.042;
/** A later frame than this counts as this much. */
const FRAME_S = 0.1;
/** The way back to zero between the phases and at the end. */
const RETURN_S = 0.5;
/** How often the gliding number changes: digits that change every frame cannot be read. */
const NUMBER_MS = 80;

/**
 * The one animation loop of the measurement. It runs only while something is on its way, depends on the time that
 * passed and not on the number of frames, and stops while the tab is hidden. With reduced motion nothing glides.
 */
export function createMotion(target: () => MotionTarget) {
  const [share, setShare] = createSignal(target().share);
  const [ceiling, setCeiling] = createSignal(target().ceiling);
  /** The gliding number, `null` while the target's own text stands. */
  const [speed, setSpeed] = createSignal<number | null>(null);
  /** The second the course is drawn up to, `null` while all of it is. */
  const [reveal, setReveal] = createSignal<number | null>(null);
  let goal = target();
  let at = { share: goal.share, speed: goal.speed, ceiling: goal.ceiling, seconds: goal.seconds };
  let frame = 0;
  let last = 0;
  let written = 0;
  /** Where the way back to zero started and how long it has taken, while the target is zero. */
  let back: { share: number; speed: number; passed: number } | undefined;
  let reduced: MediaQueryList | undefined;
  /** Asked anew each time: WebKit does not always bring a kept list up to date. `true` before the page is there. */
  const still = () => !reduced || matchMedia(reduced.media).matches;

  const stand = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    back = undefined;
    at = { share: goal.share, speed: goal.speed, ceiling: goal.ceiling, seconds: goal.seconds };
    setShare(at.share);
    setCeiling(at.ceiling);
    setSpeed(null);
    setReveal(null);
  };
  const arrived = () =>
    Math.abs(goal.share - at.share) < 0.001 &&
    Math.abs(goal.ceiling - at.ceiling) < goal.ceiling * 0.002 &&
    (goal.speed === null || Math.abs(goal.speed - at.speed!) <= goal.speed * 0.004) &&
    at.seconds >= goal.seconds;
  const step = (now: number) => {
    const passed = Math.max(0, Math.min(FRAME_S, (now - last) / 1_000));
    last = now;
    const part = 1 - Math.exp(-passed / EASE_S);
    at.ceiling += (goal.ceiling - at.ceiling) * part;
    if (back) {
      // zero is reached in a fixed time, slow at both ends
      back.passed += passed;
      const left = (1 + Math.cos(Math.PI * Math.min(1, back.passed / RETURN_S))) / 2;
      at.share = Math.max(back.share * left, at.share - ARC_PER_FRAME);
      // no real speed is passed through on the way, so no long tiny number such as 0.0193 appears at its end
      at.speed = back.speed * left < 0.05 ? 0 : back.speed * left;
    } else {
      const most = Math.min(ARC_PER_FRAME, ARC_PER_S * passed);
      at.share += Math.max(-most, Math.min(most, (goal.share - at.share) * part));
      if (goal.speed !== null) at.speed = at.speed! + (goal.speed - at.speed!) * part;
    }
    // the course grows by the second, and catches up when the windows came late
    at.seconds = Math.min(goal.seconds, Math.max(at.seconds + passed, goal.seconds - 0.5));
    if (arrived()) return stand();
    setShare(at.share);
    setCeiling(at.ceiling);
    setReveal(at.seconds);
    // on the way back the number is not read, and a step every 80 ms would end in a jump to zero
    if (back || now - written >= NUMBER_MS) {
      written = now;
      setSpeed(goal.speed === null ? null : at.speed);
    }
    frame = requestAnimationFrame(step);
  };
  const follow = () => {
    if (!goal.glide || still() || document.hidden) return stand();
    // a number glides only from a speed: the first speed of a phase stands at once, so zero is never read under its
    // name, and its arc grows
    if (goal.speed === null || !at.speed) {
      at.speed = goal.speed;
      setSpeed(null);
    }
    if (goal.speed !== 0) back = undefined;
    else if (!back && at.speed) back = { share: at.share, speed: at.speed, passed: 0 };
    // an empty course has no height to come from
    if (at.seconds === 0) at.ceiling = goal.ceiling;
    if (arrived()) return stand();
    setReveal(at.seconds);
    if (frame) return;
    setSpeed(at.speed);
    last = written = performance.now();
    frame = requestAnimationFrame(step);
  };

  onMount(() => {
    reduced = matchMedia("(prefers-reduced-motion: reduce)");
    // a tab that comes back shows the current values at once, as does a setting that just changed
    reduced.addEventListener("change", stand);
    document.addEventListener("visibilitychange", stand);
    onCleanup(() => {
      cancelAnimationFrame(frame);
      reduced?.removeEventListener("change", stand);
      document.removeEventListener("visibilitychange", stand);
    });
  });
  createEffect(
    on(target, (next) => {
      goal = next;
      follow();
    }),
  );
  return { share, speed, ceiling, reveal };
}
