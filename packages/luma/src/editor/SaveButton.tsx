import { Button, VisuallyHidden } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** Says what saving does now. While it runs, the button keeps its place and the focus, and takes no second press. */
export const SaveButton = () => {
  const t = useMessages();
  const { saving } = useModel();
  const icon = () => (saving.started() ? "download" : saving.done() ? "check" : "device-floppy");
  const word = () => (saving.started() ? t().started : saving.done() ? t().saved : t().save);
  return (
    <div class="luma-save" data-started={saving.started() ? "" : undefined}>
      <Button variant="primary" icon={icon()} busy={saving.running()} onClick={() => void saving.save()}>
        <Show when={saving.running()} fallback={word()}>
          {/* The turning sign covers the word, which only holds the width. A longer one would push the size beside it away. */}
          <span aria-hidden="true">{t().save}</span>
          <VisuallyHidden>{t().saving}</VisuallyHidden>
        </Show>
      </Button>
    </div>
  );
};
