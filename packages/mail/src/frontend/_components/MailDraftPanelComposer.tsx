import type { ComponentProps } from "solid-js";
import MailComposer from "./MailComposer";

/**
 * Mail's shared composer in the draft panel (`.mail-draft-panel` in Mail's stylesheet): the draft fills the panel in the
 * v2 frame, with no Mail reader around it. The composer's own parts are still v1 classes, so its wrapper lives here,
 * beside the v2 island that places it.
 */
export function MailDraftPanelComposer(props: ComponentProps<typeof MailComposer>) {
  return (
    <div class="mail-draft-panel">
      <MailComposer {...props} />
    </div>
  );
}
