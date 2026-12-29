import { createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import type { Edits } from "./edits";
import { createModel, ModelContext } from "./model";
import { Problems } from "./Problems";
import type { Pictures } from "./pictures";
import type { Preview } from "./preview";
import { Stage } from "./Stage";
import { StandInStage } from "./StandInStage";
import { createShortcuts } from "./shortcuts";
import type { StandIn } from "./standIn";
import type { StripRoom } from "./stripRoom";
import { ToolPane } from "./ToolPane";
import { TopBar } from "./TopBar";
import { ViewBar } from "./ViewBar";

/** Between the photo and what stands over it, so that the handles of a crop stay free. */
const air = 24;
/** Between the bar with the zoom and the strip. */
const between = 8;

/** The view of the open photo. Its parts are made anew when another photo is there, and the edits stay. */
export const Editor = (props: {
  edits: Edits;
  /** Set as long as the photo loads. Its tools are in sight then, but no press and no key reaches them. */
  standIn?: StandIn;
  pictures: Pictures;
  room: StripRoom;
  name?: string;
  /** Whether another photo is being opened. This one then stays in sight, but no press and no key reaches it. */
  waits: boolean;
  /** Whether there are other pictures to go to, or a way to add some. */
  several: boolean;
  onAdd?: () => void;
  close?: () => void;
}) => {
  let root!: HTMLDivElement;

  const createParts = (edits: Edits) => {
    const { photo, session } = edits;
    const { pictures, room, standIn, close } = props;
    const model = createModel(edits, { pictures, room, standIn, close });
    const [preview, setPreview] = createSignal<Preview>();
    createShortcuts(() => root, model);
    onCleanup(() => {
      // What is still on its way, such as a drag or words on the picture, counts as it is now.
      model.marking.finish();
      session.settle();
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
        const top = part("luma-facts").bottom - box.top + air;
        const right = !view.narrow() ? box.right - part("luma-pane").left + air : air;
        const control = root.querySelector(".luma-view button")?.getBoundingClientRect().width ?? 0;
        view.measure(size, { top, right, bottom, left: air }, control);
      };
      /** Only once everything has its place: a wrong answer in between would build the strip anew, and the focus in it would be lost. */
      const measureStrip = () => {
        const box = root.getBoundingClientRect();
        if (!box.width) return;
        const left = part("luma-view").right - box.left + between;
        // In a narrow place, the bar takes the whole width.
        const right = view.narrow() ? box.width : box.right - part("luma-pane").left + between;
        props.room.measure({ left, right, width: root.clientWidth });
      };
      // A narrow place changes where the tools stand, and that changes the room for the photo.
      measure();
      measure();
      let frame = 0;
      const watch = new ResizeObserver(() => {
        measure();
        cancelAnimationFrame(frame);
        // The first time, before anybody sees the strip. Later the strip watches its own size, and a new one within this frame
        // would come too late for it.
        if (props.room.taken().left === 0) measureStrip();
        else frame = requestAnimationFrame(measureStrip);
      });
      for (const element of [root, ...root.querySelectorAll(".luma-top, .luma-view, .luma-pane")]) watch.observe(element);
      onCleanup(() => {
        watch.disconnect();
        cancelAnimationFrame(frame);
      });
      // Who chose this photo in the strip goes on from there.
      if (!root.parentElement?.contains(document.activeElement)) root.focus({ preventScroll: true });
    });

    return {
      model,
      stage: (
        <ModelContext.Provider value={model}>
          <Show when={standIn} fallback={<Stage onPreview={setPreview} />}>
            {(standIn) => <StandInStage thumbnail={standIn().thumbnail} hasSize={standIn().hasSize} />}
          </Show>
        </ModelContext.Provider>
      ),
      tools: (
        <ModelContext.Provider value={model}>
          <Problems preview={preview()} />
          <div class="luma-dock" inert={standIn !== undefined}>
            <ViewBar />
            <ToolPane />
          </div>
        </ModelContext.Provider>
      ),
    };
  };
  // The same edits stay the same parts, whatever else changes.
  const edits = createMemo(() => props.edits);
  const parts = createMemo(on(edits, createParts));

  return (
    <div
      ref={root}
      class="luma-editor"
      data-narrow={parts().model.view.narrow() ? "" : undefined}
      data-moving={parts().model.session.moving() ? "" : undefined}
      data-loading={props.standIn && (props.standIn.isKept ? "kept" : props.standIn.hasSize ? "" : "no-size")}
      tabindex="-1"
      inert={props.waits && !props.standIn}
    >
      {parts().stage}
      <TopBar
        model={parts().model}
        pictures={props.pictures}
        room={props.room}
        name={props.name}
        several={props.several}
        onAdd={props.onAdd}
        close={props.close}
      />
      {parts().tools}
    </div>
  );
};
