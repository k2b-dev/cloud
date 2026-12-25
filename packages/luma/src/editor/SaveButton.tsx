import { Button } from "@k2b/ui/v2";
import { useMessages } from "./messages";
import { useModel } from "./model";

/** Says what saving does now. While it runs, the button keeps its place and the focus, and takes no second press. */
export const SaveButton = () => {
  const t = useMessages();
  const { saving } = useModel();
  return (
    <div class="luma-save">
      <Button variant="primary" icon={saving.done() ? "check" : "device-floppy"} busy={saving.running()} onClick={() => void saving.save()}>
        {saving.running() ? t().saving : saving.done() ? t().saved : t().save}
      </Button>
    </div>
  );
};
