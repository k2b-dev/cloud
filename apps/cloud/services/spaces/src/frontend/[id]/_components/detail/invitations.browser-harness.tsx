import { LocaleProvider } from "@k2b/ui";
import { Canvas, Pane, Workspace } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import { ResourceShortIdSchema } from "@/contracts";

const itemId = ResourceShortIdSchema.parse("Item01");
const { default: EventInvitations } = await import("./EventInvitations.port");
const root = document.getElementById("root")!;
const failed = document.documentElement.dataset.state === "failed";
const deferred = document.documentElement.dataset.state === "deferred";
render(
  () => (
    <LocaleProvider locale="en">
      <Workspace>
        <Pane label="Event">
          <Canvas label="Event">
            <EventInvitations
              children={(row, invite) => (
                <>
                  <ul>{row()}</ul>
                  {invite}
                </>
              )}
              spaceId="Space1"
              itemId={itemId}
              title="Review"
              initial={
                deferred
                  ? undefined
                  : failed
                    ? null
                    : {
                        mailboxes: [],
                        attendees: [{ name: "Alex Example", address: "alex@example.test" }],
                        canCancel: false,
                        lastDelivery: {
                          method: "request",
                          state: "drafted",
                          sequence: 1,
                          draftId: "Draft1",
                          errorMessage: null,
                          updatedAt: "2026-10-14T15:20:00.000Z",
                        },
                      }
              }
            />
          </Canvas>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
document.body.dataset.ready = "true";
