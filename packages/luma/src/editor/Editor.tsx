import { announce } from "@k2b/ui/v2";
import { createEffect, createSignal, on, onCleanup, onMount } from "solid-js";
import type { Photo } from "../photo";
import type { SaveFormat } from "../save";
import { useMessages } from "./messages";
import { createModel, type EditorModel, ModelContext } from "./model";
import { Problems } from "./Problems";
import type { Preview } from "./preview";
import { Stage } from "./Stage";
import type { SaveHandler } from "./saving";
import { createShortcuts } from "./shortcuts";
import { ToolPane } from "./ToolPane";
import { TopBar } from "./TopBar";
import { ViewBar } from "./ViewBar";

/** Between the photo and what stands over it, so that the handles of a crop stay free. */
const air = 24;

/** The editor of one open photo. It ends with the photo. */
export const Editor = (props: {
  photo: Photo;
  /** The format of the file as long as the person chooses no other one. */
  format: SaveFormat;
  name?: string;
  onSave: SaveHandler;
  close?: () => void;
  onModel: (model: EditorModel | undefined) => void;
}) => {
  const t = useMessages();
  const { photo } = props;
  const model = createModel(photo, { format: props.format, onSave: (...saved) => props.onSave(...saved), close: props.close });
  const [preview, setPreview] = createSignal<Preview>();
  let root!: HTMLDivElement;
  createShortcuts(() => root, model);
  onCleanup(() => {
    props.onModel(undefined);
    photo.close();
  });

  onMount(() => {
    const { view } = model;
    const part = (name: string) => root.querySelector(`.${name}`)?.getBoundingClientRect() ?? new DOMRect();
    const measure = () => {
      const size = { width: root.clientWidth, height: root.clientHeight };
      if (!size.width || !size.height) return;
      const box = root.getBoundingClientRect();
      const bottom = box.bottom - part("luma-view").top + air;
      const top = part("luma-top").bottom - box.top + air;
      const right = !view.narrow() ? box.right - part("luma-pane").left + air : air;
      const control = root.querySelector(".luma-view button")?.getBoundingClientRect().width ?? 0;
      view.measure(size, { top, right, bottom, left: air }, control);
    };
    // A narrow place changes where the tools stand, and that changes the room for the photo.
    measure();
    measure();
    const watch = new ResizeObserver(measure);
    for (const element of [root, ...root.querySelectorAll(".luma-top, .luma-view, .luma-pane")]) watch.observe(element);
    onCleanup(() => watch.disconnect());
    props.onModel(model);
    root.focus({ preventScroll: true });
  });
  createEffect(on(model.saving.running, (running) => running && announce(t().saving), { defer: true }));
  createEffect(on(model.saving.done, (done) => done && announce(model.saving.started() ? t().started : t().saved), { defer: true }));

  return (
    <ModelContext.Provider value={model}>
      <div
        ref={root}
        class="luma-editor"
        data-narrow={model.view.narrow() ? "" : undefined}
        data-moving={model.session.moving() ? "" : undefined}
        tabindex="-1"
      >
        <Stage onPreview={setPreview} />
        <TopBar name={props.name} />
        <Problems preview={preview()} />
        <div class="luma-dock">
          <ViewBar />
          <ToolPane />
        </div>
      </div>
    </ModelContext.Provider>
  );
};
