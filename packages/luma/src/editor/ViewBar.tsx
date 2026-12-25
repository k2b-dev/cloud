import { Button, Facts, Kbd, Menu, menuKeys, Popover } from "@k2b/ui/v2";
import { For, Show } from "solid-js";
import { type EditorMessages, useMessages } from "./messages";
import { useModel } from "./model";

const keys = (t: EditorMessages): { label: string; keys: string[] }[] => [
  { label: t.keysAreas, keys: ["1", "2"] },
  { label: t.keysSave, keys: ["s"] },
  { label: t.undo, keys: ["mod+z"] },
  { label: t.redo, keys: ["mod+shift+z"] },
  { label: t.compare, keys: ["shift+o"] },
  { label: t.keysBefore, keys: ["o"] },
  { label: t.keysPan, keys: ["space"] },
  { label: t.zoom, keys: ["+", "-"] },
  { label: t.fit, keys: ["shift+1"] },
  { label: t.keysFull, keys: ["shift+0"] },
  { label: t.keysRotate, keys: ["r", "shift+r"] },
  { label: t.keysAuto, keys: ["shift+a"] },
];

/** Undo and redo, compare, and how large the photo is shown. */
export const ViewBar = () => {
  const t = useMessages();
  const model = useModel();
  const { session, view } = model;
  const percent = () => `${Math.round(view.view().zoom * 100)} %`;
  return (
    <div class="k2b-overlay-surface luma-view" role="toolbar" aria-label={t().view}>
      <Button icon="arrow-back-up" variant="ghost" label={t().undo} disabled={!session.canUndo()} onClick={session.undo} />
      <Button icon="arrow-forward-up" variant="ghost" label={t().redo} disabled={!session.canRedo()} onClick={session.redo} />
      <Button
        icon="layout-columns"
        variant="ghost"
        label={t().compare}
        tip={t().compareTip}
        pressed={model.split() !== undefined}
        disabled={model.area() === "crop"}
        onClick={model.compare}
      />
      <Button icon="minus" variant="ghost" label={t().zoomOut} onClick={view.zoomOut} />
      <div class="luma-zoom">
        <Menu
          variant="ghost"
          name={t().zoom}
          items={[
            { label: t().fit, keys: menuKeys("shift+1"), onClick: view.fit },
            { label: "50 %", onClick: () => view.zoomTo(0.5) },
            { label: "100 %", keys: menuKeys("shift+0"), onClick: () => view.zoomTo(1) },
            { label: "200 %", onClick: () => view.zoomTo(2) },
          ]}
        >
          {percent()}
        </Menu>
      </div>
      <Button icon="plus" variant="ghost" label={t().zoomIn} onClick={view.zoomIn} />
      <Button icon="maximize" variant="ghost" label={t().fit} onClick={view.fit} />
      <Show when={!view.narrow()}>
        <Popover
          icon="keyboard"
          label={t().shortcuts}
          title={t().shortcuts}
          open={model.keysShown()}
          onOpenChange={model.showKeys}
          content={
            <Facts
              items={keys(t()).map(({ label, keys }) => ({
                label,
                value: (
                  <span class="luma-keys">
                    <For each={keys}>{(keys) => <Kbd keys={keys} />}</For>
                  </span>
                ),
              }))}
            />
          }
        />
      </Show>
    </div>
  );
};
