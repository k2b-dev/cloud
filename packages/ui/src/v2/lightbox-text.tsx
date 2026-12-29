import { createEffect, type JSX, on, onCleanup, onMount } from "solid-js";
import type { LightboxItem, LightboxRenderers } from "./lightbox";
import { createGround, type Grab, type LightboxGesture, type LightboxPoint } from "./lightbox-zoom";

/** The letter at a place on the screen, or the last one before it. */
const letterAt = ({ x, y }: LightboxPoint) => {
  const at = document.caretPositionFromPoint?.(x, y);
  const old = at ? undefined : document.caretRangeFromPoint?.(x, y);
  const [node, offset] = at ? [at.offsetNode, at.offset] : [old?.startContainer, old?.startOffset ?? 0];
  if (!(node instanceof Text) || !node.length) return;
  const range = new Range();
  const start = Math.min(offset, node.length - 1);
  range.setStart(node, start);
  range.setEnd(node, start + 1);
  return range;
};

/**
 * Text, Markdown or code on its sheet. It scrolls in the stage. A newer `load` is a newer state: its words take the place
 * of the shown ones, and the reading place stays, also over a failure (`reading`).
 */
export default function LightboxText(props: {
  view: LightboxRenderers["FileView"];
  load: { item: LightboxItem; stop: AbortController };
  scale: number;
  /** How far down the text was read; it outlives this view when a failure takes it away. */
  reading: { top: number };
  gesture: LightboxGesture;
  onGrab: (grab: Grab) => void;
  onReady: () => void;
  onError: () => void;
}): JSX.Element {
  const FileView = props.view;
  let sheet!: HTMLElement;
  /** The state whose words stand on the sheet. */
  let shown: { load: unknown; content: Awaited<ReturnType<NonNullable<LightboxItem["load"]>>> } | undefined;
  const stage = () => sheet.closest(".k2-lightbox-stage");
  const mark = () => {
    if (shown) props.reading.top = stage()?.scrollTop ?? 0;
  };
  /** All words change at once, right after the load; WebKit then starts at the first line. */
  const keep = () => {
    const words = new MutationObserver(() => stage()?.scrollTo(0, props.reading.top));
    words.observe(sheet, { childList: true, characterData: true, subtree: true });
    requestAnimationFrame(() => words.disconnect());
  };
  onCleanup(mark);
  onMount(() => {
    const [area, content] = [stage(), sheet.parentElement];
    if (!(area instanceof HTMLElement) || !content) return;
    const ground = createGround(area, content);
    onCleanup(ground.reset);
    createEffect(
      on(
        () => props.scale,
        () => props.gesture.running() || ground.reset(),
        { defer: true },
      ),
    );
    // the lines break anew at every scale, so what stays at its height is the line under the fingers
    props.onGrab((at) => {
      const letter = letterAt(at);
      const part = letter && sheet.contains(letter.startContainer) ? letter : sheet;
      const before = part.getBoundingClientRect();
      const down = (at.y - before.top) / before.height;
      const put = ground.measure();
      return ({ y }) => {
        const [now, box, edge] = [part.getBoundingClientRect(), sheet.getBoundingClientRect(), area.getBoundingClientRect()];
        const margin = Number.parseFloat(getComputedStyle(sheet).marginTop);
        put(
          { width: area.clientWidth, height: box.height + 2 * margin },
          { x: edge.left, y: y - down * now.height - (now.top - box.top) - margin },
        );
      };
    });
  });
  return (
    <article ref={sheet} class="k2-lightbox-text" style={{ "--k2-lightbox-scale": String(props.scale) }}>
      <FileView
        variant="plain"
        file={props.load.item.file ?? { path: props.load.item.name }}
        revision={props.load}
        load={() => {
          const load = props.load;
          const { item, stop } = load;
          // the newer state was dropped: these words already stand here, so nobody is asked for them again
          if (shown?.load === load) return Promise.resolve(shown.content);
          return item.load!(stop.signal).then(
            async (content) => {
              // two fingers hold the shown words
              if (shown) await props.gesture.still();
              if (stop.signal.aborted) return content;
              mark();
              if (props.reading.top) keep();
              shown = { load, content };
              props.onReady();
              return content;
            },
            (error: unknown) => {
              if (!stop.signal.aborted) props.onError();
              throw error;
            },
          );
        }}
      />
    </article>
  );
}
