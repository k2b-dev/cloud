import { TileButton } from "@k2b/ui/v2";
import { createEffect, createSignal, createUniqueId, For, on } from "solid-js";
import { type Look, lookNames } from "../state";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { Picture } from "./Picture";
import { lookName } from "./values";

/** Long edge of a small picture on the page. */
const thumbnail = 68;
/** Space at each end of the row. */
const margin = 16;

/** Each look, shown with the photo itself. The small pictures follow every finished edit, not each step of a drag. */
export const Looks = () => {
  const t = useMessages();
  const { photo, session, view } = useModel();
  const name = createUniqueId();
  const choose = (look: Look) => session.edit((state) => ({ ...state, look, lookStrength: 1 }));
  const [byKeys, setByKeys] = createSignal(false);
  let row!: HTMLDivElement;
  /** Brings the chosen look into sight as a whole. Only the row scrolls, never the page of the caller. */
  const reveal = () => {
    const chosen = row.querySelector("[data-chosen]")?.getBoundingClientRect();
    if (!chosen) return;
    const { left, right } = row.getBoundingClientRect();
    if (chosen.right + margin > right) row.scrollLeft += chosen.right + margin - right;
    else if (chosen.left - margin < left) row.scrollLeft += chosen.left - margin - left;
  };
  // Also when the row appears again.
  createEffect(on(() => session.state().look, reveal));
  return (
    <div
      ref={row}
      class="luma-looks"
      role="radiogroup"
      aria-label={t().look}
      // Safari no longer calls the focus visible after an arrow key, so the row keeps in mind that a person is there with keys.
      data-keys={byKeys() ? "" : undefined}
      onKeyDown={() => setByKeys(true)}
      onPointerDown={() => setByKeys(false)}
      // The look that is chosen already may be half out of sight, too, for a tap on it, or when the Tab key comes back to the
      // row. The row must not move before a press became a click, so the focus counts only when a key brought it.
      onClick={(event) => event.target.closest("[data-chosen]") && reveal()}
      onFocusIn={(event) => event.target.matches(":focus-visible") && reveal()}
    >
      <For each={lookNames}>
        {(look) => (
          <div class="luma-look" data-chosen={session.state().look === look ? "" : undefined}>
            <TileButton
              type="radio"
              labelHidden
              name={name}
              value={look}
              label={lookName(t(), look)}
              visual={
                <Picture
                  photo={photo}
                  state={() => ({ ...session.committed(), look, lookStrength: 1 })}
                  edge={() => Math.ceil(thumbnail * view.screen())}
                />
              }
              checked={session.state().look === look}
              onChange={choose}
            />
            <span aria-hidden="true">{lookName(t(), look, true)}</span>
          </div>
        )}
      </For>
    </div>
  );
};
