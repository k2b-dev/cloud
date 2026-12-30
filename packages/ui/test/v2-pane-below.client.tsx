import { For, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, List, Pane, Row, SelectionBar, Text, UnsavedBar, useToast, Workspace } from "../src/v2";

// A list with a row under it for what comes and goes by itself (`Pane below`), together with everything that may stand
// at the bottom of a phone's window: the foot of its form, fixed or not, an UnsavedBar, a SelectionBar and the
// floating main action.

export type BelowScene = { foot?: "fixed" | "plain"; unsaved?: boolean; chosen?: boolean; primary?: boolean };

declare global {
  interface Window {
    __belowScene: BelowScene;
    __belowMounted?: boolean;
    __belowToast: () => void;
  }
}

const scene = window.__belowScene;
const Toasts = () => {
  const toast = useToast();
  window.__belowToast = () => void toast("“Plan 1.pdf” uploaded", { status: "ok", keep: true });
  return null;
};
render(
  () => (
    <LocaleProvider locale="en">
      <Workspace
        head={<Bar start={<Text type="body">Garden files</Text>} />}
        primary={scene.primary ? { label: "New", icon: "plus", onClick: () => undefined } : undefined}
      >
        <Pane
          label="Garden files"
          foot={scene.foot ? <Button variant="primary">Save</Button> : undefined}
          footFixed={scene.foot === "fixed"}
          below={<Bar start={<Text type="row">Uploading “Plan.pdf”</Text>} end={<Button variant="text">Stop</Button>} />}
        >
          <Toasts />
          <List label="Files">
            <For each={Array.from({ length: 40 }, (_, index) => `Plan ${index + 1}`)}>{(name) => <Row lines={[name]} href="#" />}</For>
          </List>
          <Show when={scene.unsaved}>
            <UnsavedBar changes={{ count: () => 1, discard: () => undefined, save: async () => undefined }} />
          </Show>
          <Show when={scene.chosen}>
            <SelectionBar
              count={3}
              actions={[{ label: "Move", icon: "folder-symlink", onClick: () => undefined }]}
              onClear={() => undefined}
            />
          </Show>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  document.getElementById("root")!,
);
window.__belowMounted = true;
