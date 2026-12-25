import { Button, VisuallyHidden } from "@k2b/ui/v2";
import { Show } from "solid-js";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** Says what saving does now. While it runs, the button keeps its place and the focus, and takes no second press. */
export const SaveButton = () => {
  const t = useMessages();
  const { saving } = useModel();
  return (
    <div class="luma-save">
      <Button variant="primary" icon={saving.done() ? "check" : "device-floppy"} busy={saving.running()} onClick={() => void saving.save()}>
        <Show when={saving.running()} fallback={saving.done() ? t().saved : t().save}>
          {/* The turning sign covers the word, which only holds the width. A longer one would push the size beside it away. */}
          <span aria-hidden="true">{t().save}</span>
          <VisuallyHidden>{t().saving}</VisuallyHidden>
        </Show>
      </Button>
    </div>
  );
};
