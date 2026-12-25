import { TileButton } from "@k2b/ui/v2";
import { createEffect, createUniqueId, For, on } from "solid-js";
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
  let row!: HTMLDivElement;
  // The chosen look is in sight, also when the row appears again. Only the row scrolls, never the page of the caller.
  createEffect(
    on(
      () => session.state().look,
      () => {
        const chosen = row.querySelector("[data-chosen]")?.getBoundingClientRect();
        if (!chosen) return;
        const { left, right } = row.getBoundingClientRect();
        if (chosen.right + margin > right) row.scrollLeft += chosen.right + margin - right;
        else if (chosen.left - margin < left) row.scrollLeft += chosen.left - margin - left;
      },
    ),
  );
  return (
    <div ref={row} class="luma-looks" role="radiogroup" aria-label={t().look}>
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
