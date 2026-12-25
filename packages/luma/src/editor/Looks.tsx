import { TileButton } from "@k2b/ui/v2";
import { createUniqueId, For } from "solid-js";
import { type Look, lookNames } from "../state";
import { useMessages } from "./messages";
import { useModel } from "./model";
import { Picture } from "./Picture";
import { lookTexts } from "./values";

/** Long edge of a small picture on the page. */
const thumbnail = 68;

/** Each look, shown with the photo itself. The small pictures follow every finished edit, not each step of a drag. */
export const Looks = () => {
  const t = useMessages();
  const { photo, session, view } = useModel();
  const name = createUniqueId();
  const choose = (look: Look) => session.edit((state) => ({ ...state, look, lookStrength: 1 }));
  return (
    <div class="luma-looks" role="radiogroup" aria-label={t().look}>
      <For each={lookNames}>
        {(look) => (
          <div class="luma-look" data-chosen={session.state().look === look ? "" : undefined}>
            <TileButton
              type="radio"
              labelHidden
              name={name}
              value={look}
              label={t()[lookTexts[look]]}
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
            <span aria-hidden="true">{t()[lookTexts[look]]}</span>
          </div>
        )}
      </For>
    </div>
  );
};
