import { onDemandView, ServerDrawing } from "@k2b/cloud/browser/on-demand";
import { drawingScript, takeOverDrawing } from "@k2b/cloud/browser/view-handover";
import { Failed, Loading } from "@k2b/ui/v2";
import { type ComponentProps, Show } from "solid-js";
import { ItemAccess } from "./frontend-detail-access";

type AccessProps = ComponentProps<typeof ItemAccess>;

const access = onDemandView(() => import("./frontend-detail-access"), takeOverDrawing);
export const preloadAccess = access.preload;

/** For the browser: the server's drawing stands until the code is there. */
export const AccessView = (props: AccessProps) => (
  <access.View
    name="inventory-access"
    pending={(failed, retry) => (
      <Show when={failed()} fallback={<Loading rows={4} />}>
        <Failed text="The access list could not be loaded." onRetry={retry} />
      </Show>
    )}
  >
    {(loaded) => <loaded.ItemAccess {...props} />}
  </access.View>
);

/** For the server: draws the view at once and remembers what a person presses in it. */
export const AccessDrawing = (props: AccessProps) => (
  <ServerDrawing name="inventory-access" script={drawingScript()}>
    <ItemAccess {...props} />
  </ServerDrawing>
);
