import { Button, Facts, Kbd, Menu, menuKeys, Popover } from "@k2b/ui/v2";
import { createEffect, For, Show } from "solid-js";
import { markTools } from "./marks";
import { type EditorMessages, useMessages } from "./messages";
import { type EditorArea, useModel } from "./model";

type Shortcut = { label: string; keys: string[] | string };
const keys = (t: EditorMessages, area: EditorArea, saves: boolean, closes: boolean): Shortcut[] => {
  const own: Record<EditorArea, Shortcut[]> = {
    crop: [{ label: t.keysRotate, keys: ["r", "shift+r"] }],
    adjust: [
      { label: t.auto, keys: ["shift+a"] },
      { label: t.keysReset, keys: t.doubleClick },
    ],
    mark: [
      ...markTools.map(({ tool, key }) => ({ label: t[tool], keys: [key] })),
      { label: t.keysPlace, keys: ["enter"] },
      { label: t.keysSize, keys: ["[", "]"] },
      { label: t.keysOrder, keys: ["alt+arrowup", "alt+arrowdown"] },
      { label: t.keysDelete, keys: ["delete"] },
    ],
    export: [],
  };
  return [
    ...own[area],
    { label: t.keysAreas, keys: ["1", "2", "3", "4"] },
    { label: saves ? t.save : t.exportFile, keys: ["mod+s"] },
    ...(closes ? [{ label: t.close, keys: ["escape"] }] : []),
    { label: t.undo, keys: ["mod+z"] },
    { label: t.redo, keys: ["mod+shift+z"] },
    // Beside a crop there is nothing to compare with.
    ...(area === "crop"
      ? []
      : [
          { label: t.compare, keys: ["shift+o"] },
          { label: t.keysBefore, keys: ["o"] },
        ]),
    { label: t.keysPan, keys: ["space"] },
    { label: t.zoom, keys: ["+", "-"] },
    { label: t.fit, keys: ["shift+1"] },
    { label: t.keysFull, keys: ["shift+0"] },
    ...(area === "mark" ? [] : [{ label: t.keysDouble, keys: t.doubleClick }]),
  ];
};

/** Width of the menu with the zoom, with some reserve for a wide font, and the space at both ends of the bar. */
const zoomWidth = 90;
const ends = 8;
const gap = 2;

/**
 * Undo and redo, compare, and how large the photo is shown. Where the place is too small for all buttons, the list of
 * shortcuts goes first, and then the buttons that the menu of the zoom has as well.
 */
export const ViewBar = () => {
  const t = useMessages();
  const model = useModel();
  const { session, view } = model;
  /** Whether the place has room for this many buttons beside the menu of the zoom. */
  const fits = (buttons: number) => buttons * (view.control() + gap) + zoomWidth + ends <= view.barRoom();
  const hasKeys = () => !view.narrow() && fits(7);
  // Without its button, the list cannot be shown. The key "?" then does nothing, also not later when the place grows.
  createEffect(() => {
    if (model.keysShown() && !hasKeys()) model.showKeys(false);
  });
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
      <Show when={fits(6)}>
        <Button icon="minus" variant="ghost" label={t().zoomOut} onClick={view.zoomOut} />
      </Show>
      <div class="luma-zoom">
        <Menu
          variant="ghost"
          name={t().zoom}
          items={[
            { label: t().fit, keys: menuKeys("shift+1"), onClick: view.fit },
            { label: "50 %", onClick: () => view.zoomTo(0.5) },
            { label: "100 %", keys: menuKeys("shift+0"), onClick: () => view.zoomTo(1) },
            { label: "200 %", onClick: () => view.zoomTo(2) },
            { label: t().zoomIn, keys: menuKeys("+"), onClick: view.zoomIn },
            { label: t().zoomOut, keys: menuKeys("-"), onClick: view.zoomOut },
          ]}
        >
          {percent()}
        </Menu>
      </div>
      <Show when={fits(6)}>
        <Button icon="plus" variant="ghost" label={t().zoomIn} onClick={view.zoomIn} />
      </Show>
      <Show when={fits(4)}>
        <Button icon="maximize" variant="ghost" label={t().fit} onClick={view.fit} />
      </Show>
      <Show when={hasKeys()}>
        <Popover
          icon="keyboard"
          label={t().shortcuts}
          title={t().shortcuts}
          open={model.keysShown()}
          onOpenChange={model.showKeys}
          content={
            <div class="luma-shortcuts">
              <Facts
                items={keys(t(), model.area(), model.canSave(), model.close !== undefined).map(({ label, keys }) => ({
                  label,
                  value:
                    typeof keys === "string" ? (
                      keys
                    ) : (
                      <span class="luma-keys">
                        <For each={keys}>{(keys) => <Kbd keys={keys} />}</For>
                      </span>
                    ),
                }))}
              />
            </div>
          }
        />
      </Show>
    </div>
  );
};
