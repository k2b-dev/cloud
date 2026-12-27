import { type JSX, onCleanup } from "solid-js";
import type { LightboxItem, LightboxRenderers } from "./lightbox";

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
            (content) => {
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
