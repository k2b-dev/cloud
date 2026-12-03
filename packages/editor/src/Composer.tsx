import { type JSX, onCleanup, onMount, Show } from "solid-js";

export type ComposerProps = {
  /** What the composer writes, for assistive technology, such as "Reply to Holzwerk Brandt". */
  label: string;
  /**
   * The line above the text: to whom, such as a symbol, the quiet word "An" and the recipient. Its parts keep their
   * width; only the last one (the recipient) gives way and is cut with "…" where the line is short.
   */
  head?: JSX.Element;
  /** The end of that line: the sender, Cc and Bcc. */
  headEnd?: JSX.Element;
  /** The text being written. Without it the composer rests and shows `placeholder`; a click on it calls `onStart`. */
  children?: JSX.Element;
  placeholder?: string;
  onStart?: () => void;
  /**
   * The band's whole writing room takes a click: a click anywhere in it that does not land on the text itself or on a
   * control (the room under the text, its edges, the signature) calls this, so the app puts the caret at the text's
   * end and focuses it; nothing is selected and nothing moves. At rest such a click calls `onStart`.
   */
  onWrite?: () => void;
  /** Under the text, quiet: the signature that will be sent. */
  signature?: JSX.Element;
  /** The tools at the start of the foot: formatting, attachments, signature, AI. */
  tools?: JSX.Element;
  /** The deeds at the end of the foot: discard, then send. */
  actions?: JSX.Element;
  /**
   * `card` (the default): a round, framed card inside its column. `band`: the whole width of its column with no frame
   * and no round edge, the text larger and with more room, a line under it; the composer grows with its text (the
   * column scrolls, not the text) and its foot stays at the bottom of the view while the text runs below it. On a
   * phone the end of the head (sender, Cc, Bcc) takes a row of its own.
   */
  variant?: "card" | "band";
};

/** What takes its own click in the writing room: the text itself and every control. */
const CONTROL = [
  '[contenteditable="true"]',
  "a[href]",
  "button",
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  ...["button", "link", "checkbox", "menuitem", "option", "tab", "textbox", "switch", "slider"].map((role) => `[role="${role}"]`),
].join(", ");

/**
 * The frame of a message being written, as in Cloud's @k2b/ui v2 mockup: a head line, the text and a foot with tools
 * and the send action, as a card or as a band of its column (`variant`). It brings its own stylesheet
 * (`@k2b/editor/composer.css`, on the v2 tokens), so the app around it writes no CSS. The app supplies the parts; the
 * editor goes into `children`.
 */
export function Composer(props: ComposerProps) {
  let section: HTMLElement | undefined;
  // The band's foot holds at the bottom of its scroll box. A phone's keyboard (iOS) shrinks only the visual viewport,
  // so the foot is raised by what the keyboard covers of that box (`--composer-keyboard`), and Send stays in sight.
  onMount(() => {
    const viewport = window.visualViewport;
    const place = section;
    if (props.variant !== "band" || !viewport || !place) return;
    const scrollBox = () => {
      let node = place.parentElement;
      while (node && !/auto|scroll/.test(getComputedStyle(node).overflowY)) node = node.parentElement;
      return node;
    };
    const update = () => {
      // a zoomed page is no keyboard: the foot stays where it is
      const bottom = Math.min(scrollBox()?.getBoundingClientRect().bottom ?? window.innerHeight, window.innerHeight);
      const covered = Math.abs(viewport.scale - 1) < 0.01 ? Math.max(0, Math.round(bottom - (viewport.offsetTop + viewport.height))) : 0;
      place.style.setProperty("--composer-keyboard", `${covered}px`);
    };
    update();
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    onCleanup(() => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    });
  });
  return (
    <section ref={section} class="k2-composer" data-k2-part="Composer" data-variant={props.variant ?? "card"} aria-label={props.label}>
      <Show when={props.head !== undefined || props.headEnd !== undefined}>
        <div class="k2-composer-head">
          {props.head}
          <Show when={props.headEnd !== undefined}>
            <div class="k2-composer-head-end">{props.headEnd}</div>
          </Show>
        </div>
      </Show>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: for the pointer only; the keys reach the text itself with Tab */}
      <div
        class="k2-composer-write"
        onMouseDown={(event) => {
          // the text and the controls take their own clicks; the rest of the band's writing room starts writing
          const act = props.variant === "band" ? (props.onWrite ?? props.onStart) : undefined;
          if (!act || event.button !== 0 || !(event.target instanceof Element)) return;
          if (event.target.closest(CONTROL)) return;
          event.preventDefault();
          act();
        }}
      >
        <Show
          when={props.children !== undefined}
          fallback={
            <button type="button" class="k2-composer-start" onClick={() => props.onStart?.()}>
              {props.placeholder}
            </button>
          }
        >
          {props.children}
        </Show>
        <Show when={props.signature !== undefined}>
          <div class="k2-composer-signature">{props.signature}</div>
        </Show>
      </div>
      <div class="k2-composer-foot">
        <div class="k2-composer-tools">{props.tools}</div>
        <div class="k2-composer-actions">{props.actions}</div>
      </div>
    </section>
  );
}
