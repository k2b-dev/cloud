import { createSignal, type JSX, onMount, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { LightboxProps as FileLightboxProps } from "../content/Lightbox";
import type { LightboxRenderers } from "../content/lightbox-renderer-loader";
import { Button } from "./button";
import { Failed } from "./failed";
import { useLightboxShellMessages } from "./lightbox-messages";

export type { LightboxAction, LightboxItem } from "../content/Lightbox";
export type { LightboxRenderers } from "../content/lightbox-renderer-loader";

export type LightboxProps = FileLightboxProps & {
  /**
   * Loads the text view for text, Markdown and code: `lightboxRenderers` of `@k2b/ui`, on a page with its full
   * stylesheet (as every Cloud page with the shell has). `null` on a page with `v2.css` alone; there, as without the
   * stylesheet, such a file shows its icon, facts and Download. Pictures, PDFs, video, audio and content need none. A
   * choice every caller makes, so a Lightbox moved from @k2b/ui does not lose its text view unnoticed.
   */
  renderers: (() => Promise<LightboxRenderers>) | null;
};

/*
 * The frame loads when a Lightbox opens: a page that offers one carries only this shell (a guard in
 * v2-only.bundle.test.ts holds both measures). A frame that cannot load says so in a small dialog of its own with
 * "Try again" and Close, and the next try asks the network again.
 */
let frame: Promise<typeof import("./lightbox-frame")> | undefined;
const loadFrame = () =>
  (frame ??= import("./lightbox-frame").catch((error: unknown) => {
    frame = undefined;
    throw error;
  }));

/**
 * The one large view of a file: a picture, video, audio file, PDF, text, Markdown, code, a document through its preview
 * PDF, or content the page already holds; anything else shows its icon, facts and Download. The caller mounts it to
 * open it and removes it in `onClose`; it owns `index`, so it can follow a selection behind the Lightbox.
 *
 * The file has the whole screen. The controls float above it: the name at the top left; Open (when the item has a
 * target), the caller's commands, the item's own commands, Download and Close at the top right; zoom and the page at
 * the bottom; from two files on the previous and next buttons at the sides and the film strip. ← and → step, + and −
 * zoom, Escape, Close, a press beside the file or a swipe down closes, and the focus returns to the opener. On the
 * phone a swipe steps and the item's own commands stand in a "…" menu.
 *
 * PDFs and preview PDFs draw with pages of their own that load with the first one (#6153). Text files are drawn by the
 * text view of `@k2b/ui` that `renderers` loads, which needs its full stylesheet; without them they show their icon,
 * facts and Download instead (#6121).
 */
export const Lightbox = (props: LightboxProps): JSX.Element => {
  const t = useLightboxShellMessages();
  const [loaded, setLoaded] = createSignal<typeof import("./lightbox-frame")["LightboxFrame"]>();
  const [failed, setFailed] = createSignal(false);
  let notice: HTMLDialogElement | undefined;
  // closing the notice gives the focus back to the opener before the frame takes it as its own
  const load = () => {
    notice?.close();
    setFailed(false);
    loadFrame().then(
      (module) => setLoaded(() => module.LightboxFrame),
      () => setFailed(true),
    );
  };
  onMount(load);
  return (
    <>
      <Show when={loaded()}>{(Frame) => <Dynamic component={Frame()} {...props} />}</Show>
      <Show when={failed()}>
        <dialog
          ref={(element) => {
            notice = element;
            queueMicrotask(() => element.isConnected && !element.open && element.showModal());
          }}
          class="k2-lightbox-failed"
          onCancel={(event) => {
            event.preventDefault();
            notice?.close();
            props.onClose();
          }}
        >
          <Failed text={t().failed} onRetry={load} />
          <Button
            variant="ghost"
            onClick={() => {
              notice?.close();
              props.onClose();
            }}
          >
            {t().close}
          </Button>
        </dialog>
      </Show>
    </>
  );
};
