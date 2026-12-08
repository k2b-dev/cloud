import { LocaleProvider } from "@k2b/ui";
import { Canvas, Pane, Workspace } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import { ResourceShortIdSchema } from "@/contracts";

const itemId = ResourceShortIdSchema.parse("Item01");
const { default: TaskAttachmentsSection } = await import("./TaskAttachmentsSection.port");
const root = document.getElementById("root")!;
render(
  () => (
    <LocaleProvider locale="en">
      <Workspace>
        <Pane label="Task">
          <Canvas label="Task">
            <TaskAttachmentsSection spaceId="Space1" itemId={itemId} attachments={[]} canWrite onChanged={() => undefined} />
          </Canvas>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
document.body.dataset.ready = "true";
