import { LocaleProvider } from "@k2b/ui";
import { Pane, Workspace } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { render } from "solid-js/web";
import { ResourceShortIdSchema, type SpaceItem } from "../src/contracts";
import type { ItemFormData } from "../src/frontend/[id]/_components/shared/item-form/types";
import { columns, people, SPACE, scenes, TIME_ZONE, tags } from "./item-form-data";

// The contracts are read before the dialog that builds on them, as in the harness for read recovery.
const space = { ...SPACE, id: ResourceShortIdSchema.parse(SPACE.id) };
const { createSpaceItem } = await import("../src/frontend/[id]/_components/shared/create-once");
const { openEditItemDialog } = await import("../src/frontend/[id]/_components/shared/editItem");
const { default: ItemForm } = await import("../src/frontend/[id]/_components/shared/ItemForm");

const locale = document.documentElement.lang;
const scene = scenes[document.documentElement.dataset.state ?? ""] ?? {};

const dateConfig = { locale, timeZone: TIME_ZONE };

/** An empty Space with the dialog for a new item; it saves through the app's own requests, which the test answers. */
function Stage() {
  const [open, setOpen] = createSignal(!scene.item);
  const requestKey = crypto.randomUUID();
  const submit = async (data: ItemFormData, signal: AbortSignal | undefined) => {
    await createSpaceItem(space.id, { ...data, requestKey }, "The item could not be created", signal);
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
              dateConfig={dateConfig}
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

// An existing item opens in the app's own dialog. The page shows it from a store, as the list does, so what the test
// sends with `item-changed` changes the very item the open form was given.
if (scene.item) {
  const [shown, setShown] = createStore({ item: structuredClone(scene.item) });
  window.addEventListener("item-changed", (event) => setShown("item", reconcile((event as CustomEvent<SpaceItem>).detail)));
  void openEditItemDialog({ space, item: shown.item, columns, tags, dateConfig, currentUserId: people[0]!.id });
}

// The page's own font, so words take the room they take in Cloud.
const fontSheet = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/onest.css" });
fontSheet.onload = () => {
  document.body.dataset.ready = "true";
};
fontSheet.onerror = () => {
  throw new Error("Could not load the font of the fixture");
};
document.head.appendChild(fontSheet);
