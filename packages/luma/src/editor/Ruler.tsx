import { tipText, useLocale } from "@k2b/ui/v2";
import { For } from "solid-js";
import { drag } from "./drag";
import { useMessages } from "./messages";
import { useModel } from "./model";

const widest = 45;
const step = 0.5;
const pixelsPerDegree = 6;
const clamp = (angle: number) => Math.max(-widest, Math.min(widest, angle));
const degrees = Array.from({ length: 2 * widest + 1 }, (_, index) => index - widest);
const middle = widest * pixelsPerDegree;

/**
 * Straightens the photo. It is a ruler that moves under a mark, 3 px for each step. A `Slider` has the whole range in the
 * width of the tools, which leaves 1.5 px for a step: too little to set half a degree with a mouse or a finger.
 */
export const Ruler = () => {
  const t = useMessages();
  const locale = useLocale();
  const { session } = useModel();
  const angle = () => session.state().straighten;
  const turn = (straighten: number) => (state: ReturnType<typeof session.state>) => ({ ...state, straighten: clamp(straighten) });
  const text = () => `${angle().toLocaleString(locale(), { signDisplay: "exceptZero" })}°`;
  const move = drag(() => {
    const start = angle();
    return {
      // The ruler follows the finger, so the angle grows the other way.
      move: (dx) => session.follow(turn(start - Math.round(dx / pixelsPerDegree / step) * step)),
      end: session.settle,
      cancel: session.cancel,
    };
  });
  const keys = (event: KeyboardEvent) => {
    const by = event.shiftKey ? 5 : step;
    const next = {
      ArrowLeft: angle() - by,
      ArrowDown: angle() - by,
      ArrowRight: angle() + by,
      ArrowUp: angle() + by,
      Home: -widest,
      End: widest,
    }[event.key];
    if (next === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    session.follow(turn(next));
  };
  return (
    <div class="luma-field">
      <div class="luma-field-head">
        <span>{t().straighten}</span>
        <span class="luma-value">{text()}</span>
      </div>
      <div
        class="luma-ruler"
        role="slider"
        tabindex="0"
        data-k2-tip={tipText(t().straightenTip)}
        aria-label={t().straighten}
        aria-valuemin={-widest}
        aria-valuemax={widest}
        aria-valuenow={angle()}
        aria-valuetext={text()}
        onPointerDown={move}
        onDblClick={() => session.edit(turn(0))}
        onKeyDown={keys}
        onKeyUp={session.settle}
        onBlur={session.settle}
      >
        <svg
          aria-hidden="true"
          width={2 * middle}
          height="44"
          viewBox={`${-middle} 0 ${2 * middle} 44`}
          style={{ transform: `translateX(${-middle - angle() * pixelsPerDegree}px)` }}
        >
          <For each={degrees}>
            {(degree) => (
              <>
                <line x1={degree * pixelsPerDegree} x2={degree * pixelsPerDegree} y1="6" y2={degree % 5 === 0 ? 20 : 13} />
                {degree % 15 === 0 && (
                  <text x={degree * pixelsPerDegree} y="36">
                    {degree}°
                  </text>
                )}
              </>
            )}
          </For>
        </svg>
      </div>
    </div>
  );
};
