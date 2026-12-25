import { LocaleProvider } from "@k2b/ui";
import { Pane, Workspace } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { ResourceShortIdSchema, type UpdateItem } from "../src/contracts";
import type { ItemFormData } from "../src/frontend/[id]/_components/shared/item-form/types";
import { columns, SPACE, scenes, TIME_ZONE, tags } from "./item-form-data";

// The contracts are read before the dialog that builds on them, as in the harness for read recovery.
const space = { ...SPACE, id: ResourceShortIdSchema.parse(SPACE.id) };
const { createSpaceItem, saveItemFormData } = await import("../src/frontend/[id]/_components/shared/editItem");
const { default: ItemForm } = await import("../src/frontend/[id]/_components/shared/ItemForm");

const locale = document.documentElement.lang;
const scene = scenes[document.documentElement.dataset.state ?? ""] ?? {};

/** One item dialog over an empty Space; it saves through the app's own requests, which the test answers. */
function Stage() {
  const [open, setOpen] = createSignal(true);
  const submit = async (data: ItemFormData, signal: AbortSignal | undefined, changes: UpdateItem) => {
    if (scene.item) await saveItemFormData({ spaceId: space.id, itemId: scene.item.id, changes, locale, signal });
    else await createSpaceItem(space.id, data, "The item could not be created", signal);
    setOpen(false);
  };
  return (
    <LocaleProvider locale={locale}>
      <Workspace>
        <Pane label={space.name}>
          <Show when={open()}>
            <ItemForm
              {...scene}
              space={space}
              columns={columns}
              tags={tags}
              dateConfig={{ locale, timeZone: TIME_ZONE }}
              onSubmit={submit}
              onCancel={() => setOpen(false)}
            />
          </Show>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
}

const host = document.getElementById("root");
if (host) render(() => <Stage />, host);

// The page's own font, so words take the room they take in Cloud.
const fontSheet = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/onest.css" });
fontSheet.onload = () => {
  document.body.dataset.ready = "true";
};
fontSheet.onerror = () => {
  throw new Error("Could not load the font of the fixture");
};
document.head.appendChild(fontSheet);
