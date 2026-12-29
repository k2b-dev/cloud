import type { JSX } from "solid-js";
import { Icon } from "./icon";
import { useLightboxMessages } from "./lightbox-frame-messages";
import { useKeyTips } from "./lightbox-keys";
import { tipText } from "./tips";

/**
 * The way to the file before or after, at an edge of the file. At the first and the last file it stays in its place,
 * switched off: it keeps the focus and its tooltip, so the keys go on from it.
 */
export const LightboxArrow = (props: {
  direction: "previous" | "next";
  disabled: boolean;
  /** The arrow keys go to the other files too; in a video they seek. */
  keys: boolean;
  onStep: () => void;
}): JSX.Element => {
  const t = useLightboxMessages();
  const { tip } = useKeyTips();
  const back = () => props.direction === "previous";
  return (
    <button
      type="button"
      class="k2-lightbox-arrow k2b-overlay-surface"
      data-direction={props.direction}
      aria-label={t()[props.direction]}
      aria-disabled={props.disabled ? "true" : undefined}
      data-k2-tip={tipText(tip(t()[props.direction], props.keys ? (back() ? "←" : "→") : undefined))}
      onClick={() => !props.disabled && props.onStep()}
    >
      <Icon name={back() ? "chevron-left" : "chevron-right"} />
    </button>
  );
};
