import { createMemo, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import { MotifFrame } from "../internal/motif-frame";
import { errorDrawing } from "../internal/state-drawings";
import { StateSentence } from "../internal/state-sentence";
import { useUiMessages } from "../intl/messages";

// The error fallback of every island is this state, so its module loads only what it draws: its one motif, the sentence
// and the button, without the button module, the marks and the other states. A module that every island shares is in
// the common chunk of an app, and Bun keeps there what any island uses of it (#4292): `Loading`, a mark or a chip of
// one app would land in every island.

export type FailedProps = {
  /**
   * What could not be loaded and what stays as it is, in one or two sentences. Example: "Unterhaltungen konnten nicht
   * geladen werden. Deine Ansicht und Auswahl bleiben erhalten."
   */
  text: string;
  /** Loads again; the button says "Erneut versuchen" in the language of the page. */
  onRetry: () => void;
  /** Translated words that fit the optional `{action}` in text. Defaults to the usual retry label. */
  retryLabel?: string;
  /**
   * Another `Illustration` than `error`, which stands there when not set, such as `offline` without a connection. In a
   * menu, a list of suggestions or at the end of a list the state is one quiet line without a motif.
   */
  illustration?: JSX.Element;
  /** One quiet line without a motif, where content stays in sight: a deed beside it failed, or its next page. */
  quiet?: boolean;
  /** The failure is all a page-high `Canvas` holds: it keeps the motif at full size, as `Empty fill` does. */
  fill?: boolean;
  /**
   * A heading of a few words above the sentence, only for a failure that is a whole page without a heading of its own.
   * Everywhere else the sentence alone names what could not be loaded.
   */
  title?: string;
  /**
   * The title's heading level: 2 (the default) where the state fills a page under its head, 3 where it fills a column
   * under a heading of level 2.
   */
  titleLevel?: 2 | 3 | 4;
};

/**
 * Loading failed: the shape of `Empty` with the motif `error`, the sentence, and "Erneut versuchen" in it. It
 * replaces only the data; the selection and the view around it stay. (A connection that retries on its own shows in
 * the status row instead, without a button; something a person must fix is a `Notice` that names the deed.)
 */
export const Failed = (props: FailedProps) => {
  // read here, in its own scope: the button's click reads it outside any owner, where an app's condition would make a
  // memo on every press (a memo rather than `safeProps`, so the fallback of every island stays this small)
  const onRetry = createMemo(() => props.onRetry);
  const t = useUiMessages();
  let root: HTMLDivElement | undefined;
  // the illustration is read once, in one place (it is JSX); the stylesheet sees it through `:has(> .k2-ill)`
  return (
    <div
      ref={root}
      class="k2-state"
      data-k2-part="Failed"
      data-fill={props.fill ? "" : undefined}
      data-quiet={props.quiet ? "" : undefined}
      role="alert"
    >
      {!props.quiet &&
        (props.illustration ?? (
          <MotifFrame name="error" auto>
            <g innerHTML={errorDrawing} />
          </MotifFrame>
        ))}
      {props.title && (
        <Dynamic component={`h${props.titleLevel ?? 2}`} class="k2-state-title">
          {props.title}
        </Dynamic>
      )}
      <span class="k2-state-text">
        <StateSentence text={props.text}>
          <button
            type="button"
            class="k2-state-inline"
            data-k2-part="Button"
            onClick={() => {
              // the focus is on the button, which leaves with this state: it goes on to what comes in its place
              if (root?.contains(document.activeElement)) focusWhatComes(root);
              onRetry()();
            }}
          >
            {props.retryLabel ?? t().retry}
          </button>
        </StateSentence>
      </span>
    </div>
  );
};

const focusable = "a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]";

/**
 * Gives the focus to the first visible thing that can take it among what replaces `state` in its place, such as the
 * first row of the list that loaded. It waits while placeholders stand there, and stops once it has placed the
 * focus, once the person focuses something themselves, or once the content has come without anything to focus.
 */
const focusWhatComes = (state: HTMLElement) => {
  const place = state.parentElement;
  if (!place || typeof MutationObserver === "undefined") return;
  const before = state.previousSibling;
  const after = state.nextSibling;
  const follows = (node: Node, anchor: Node | null) =>
    // A descendant follows its ancestor in document order. It still belongs to the preceding content.
    !anchor?.isConnected || (!anchor.contains(node) && !!(anchor.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING));
  const precedes = (node: Node, anchor: Node | null) =>
    !anchor?.isConnected || !!(anchor.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING);
  const inPlace = (node: Node) => follows(node, before) && precedes(node, after) && !state.contains(node);
  const stop = () => {
    observer.disconnect();
    document.removeEventListener("focusin", stop);
  };
  const settle = () => {
    const target = [...place.querySelectorAll<HTMLElement>(focusable)].find(
      (element) => inPlace(element) && element.tabIndex >= 0 && element.getClientRects().length > 0,
    );
    if (target) {
      stop();
      target.focus();
      return;
    }
    const waiting = [...place.querySelectorAll('[data-k2-part="Loading"], [aria-busy="true"]')].some(inPlace);
    if (!state.isConnected && !waiting) stop();
  };
  const observer = new MutationObserver(settle);
  observer.observe(place, { childList: true, subtree: true });
  document.addEventListener("focusin", stop);
};
