import { For, type JSX, onCleanup, onMount, Show } from "solid-js";

/** One labelled row above the text, such as "Von", "An" or "Betreff". */
export type ComposerField = {
  /** The quiet word on the rows' common label column. */
  label: string;
  /** What the row holds: the sender, the recipients, the subject. Its controls carry their own accessible names. */
  value: JSX.Element;
  /** The end of the row, such as "Cc" and "Bcc" beside the recipients or the sender's menu. */
  end?: JSX.Element;
};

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
  /**
   * Labelled rows between the head and the text, as a new message's window has them: each row a quiet label on one
   * column shared by all rows (as wide as the longest label), its value, its end, and a line under it.
   */
  fields?: ComposerField[];
  /** The text being written. Without it the composer rests and shows `placeholder`; a click on it calls `onStart`. */
  children?: JSX.Element;
  placeholder?: string;
  onStart?: () => void;
  /**
   * The whole writing room of a band or a fill takes a click: a click anywhere in it that does not land on the text itself or on a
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
   * phone the end of the head (sender, Cc, Bcc) takes a row of its own. `fill`: the whole box it stands in, as in a
   * window, with no frame of its own; the rows and the foot keep their place and only the text scrolls between them.
   */
  variant?: "card" | "band" | "fill";
  /**
   * How the composer rests. `room` (the default) rests as it writes, without `children`: the head, the room to write
   * in, the signature and the foot, so starting moves nothing. `line` rests as one line: `head` (such as the reply's
   * symbol), the placeholder that starts writing, and `headEnd` (other ways to start, such as "Reply all" and
   * "Forward"); `children`, the fields, the signature, the tools and the actions wait. Once writing starts, the app
   * drops `rest="line"` and the composer opens in the line's place.
   */
  rest?: "room" | "line";
};

/** What takes its own click in the writing room: the text itself and every control. */
const CONTROL = [
  // any editable text: `contenteditable`, "true" or "plaintext-only", as a framework writes it
  '[contenteditable]:not([contenteditable="false"])',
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
  const line = () => props.rest === "line";
  const start = () => (
    <button type="button" class="k2-composer-start" onClick={() => props.onStart?.()}>
      {props.placeholder}
    </button>
  );
  return (
    <section
      ref={section}
      class="k2-composer"
      data-k2-part="Composer"
      data-variant={props.variant ?? "card"}
      data-rest={line() ? "line" : undefined}
      aria-label={props.label}
    >
      <Show when={!line()} fallback={<RestLine head={props.head} headEnd={props.headEnd} start={start()} />}>
        <Room {...props} start={start} />
      </Show>
    </section>
  );
}

/** The resting line: the head's parts, the placeholder that starts writing, and the head's end. */
function RestLine(props: { head: JSX.Element; headEnd: JSX.Element; start: JSX.Element }) {
  return (
    <div class="k2-composer-head k2-composer-line">
      {props.head}
      {props.start}
      <Show when={props.headEnd !== undefined}>
        <div class="k2-composer-head-end">{props.headEnd}</div>
      </Show>
    </div>
  );
}

/** The composer as it writes, or rests in the room it will write in. */
function Room(props: ComposerProps & { start: () => JSX.Element }) {
  return (
    <>
      <Show when={props.head !== undefined || props.headEnd !== undefined}>
        <div class="k2-composer-head">
          {props.head}
          <Show when={props.headEnd !== undefined}>
            <div class="k2-composer-head-end">{props.headEnd}</div>
          </Show>
        </div>
      </Show>
      <Show when={props.fields?.length}>
        <div class="k2-composer-fields">
          <For each={props.fields}>
            {(field) => (
              <div class="k2-composer-field">
                <span class="k2-composer-field-label">{field.label}</span>
                <div class="k2-composer-field-value">{field.value}</div>
                <Show when={field.end !== undefined}>
                  <div class="k2-composer-field-end">{field.end}</div>
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: for the pointer only; the keys reach the text itself with Tab */}
      <div
        class="k2-composer-write"
        onMouseDown={(event) => {
          // the text and the controls take their own clicks; the rest of the band's writing room starts writing
          const act = props.variant === "band" || props.variant === "fill" ? (props.onWrite ?? props.onStart) : undefined;
          if (!act || event.button !== 0 || !(event.target instanceof Element)) return;
          if (event.target.closest(CONTROL)) return;
          event.preventDefault();
          act();
        }}
      >
        <Show when={props.children !== undefined} fallback={props.start()}>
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
    </>
  );
}
