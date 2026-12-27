import { LocaleProvider } from "@k2b/ui";
import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import type { SpaceItemTemplate } from "../contracts";
import CreateSpaceDialog from "./_components/CreateSpaceDialog";
import { TemplatesSection } from "./[id]/_components/edit/TemplatesSection";

/** "New space" behind a button, and with `data-state="templates"` the templates of a Space; invented data. */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const locale = document.documentElement.lang;
const template: SpaceItemTemplate = {
  id: "Tpl001",
  spaceId: "Space1",
  kind: "event",
  name: "Team meeting",
  icon: null,
  title: "Team meeting",
  description: null,
  priority: null,
  tags: [],
  assignees: [],
  assignCreator: false,
  checklist: [],
  estimatedDurationMinutes: null,
  location: null,
  url: null,
  allDay: false,
  durationMinutes: 60,
  timeOfDay: "09:00",
  dateRule: { type: "offset", days: 3 },
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
};
const [creating, setCreating] = createSignal(false);
render(
  () => (
    <LocaleProvider locale={locale}>
      <Show
        when={document.documentElement.dataset.state === "templates"}
        fallback={
          <button type="button" id="opener" onClick={() => setCreating(true)}>
            Open
          </button>
        }
      >
        <TemplatesSection
          spaceId="Space1"
          templates={[template]}
          tags={[]}
          dateConfig={{ locale, timeZone: "Europe/Berlin" }}
          onDirtyChange={() => {}}
        />
      </Show>
      <Show when={creating()}>
        <CreateSpaceDialog open onClose={() => setCreating(false)} />
      </Show>
    </LocaleProvider>
  ),
  host,
);
document.body.dataset.ready = "true";
