import type { ComponentProps } from "solid-js";
import MailComposer from "./MailComposer";

/**
 * Mail's shared composer in the draft panel, on the panel's own text edge (`.mail-draft-panel` in Mail's stylesheet):
 * the frame has no Mail reader around it to lend the composer its inset. The composer is still drawn by v1, so its
 * wrapper lives here, beside the v2 island that places it.
 */
export function MailDraftPanelComposer(props: ComponentProps<typeof MailComposer>) {
  return (
    <div class="mail-draft-panel">
      <MailComposer {...props} />
    </div>
  );
}
