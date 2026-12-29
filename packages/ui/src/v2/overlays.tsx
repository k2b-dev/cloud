import { createEffect, createSignal, type JSX, onCleanup, onMount, children as resolveChildren, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../intl/locale";
import { useUiMessages } from "../intl/messages";
import { createQuestion, type Question, quietFocus, useDialog } from "./behavior/overlays";
import { OverPage } from "./columns-context";
import { Icon, Mark, type MarkProps } from "./marks";
import { usePhone } from "./phone";
import { safeProps } from "./safe-props";
import { SectionLevel } from "./section-level";
import { tipText } from "./tips";

// The overlays of v2: the behaviour (focus, Escape, placement, keys, the sheet on the phone) comes from the behaviour
// layer on the ui-sdk core (`./behavior/overlays`); these components give it the one shape of v2 (`v2.css`, section
// "Overlays"). No ui-sdk type crosses this module's exports.

// ── Dialog ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type DialogProps = {
  /** The heading in the head of the dialog, which also names it for assistive technology. */
  title: string;
  /**
   * The sign of the thing the dialog is about, such as the base being exported: a 32 px `Mark` before the title. Leave it
   * out for a dialog about nothing in particular.
   */
  mark?: Pick<MarkProps, "icon" | "color">;
  /** One quiet line of facts under the title, such as "werkstatt.sqlite · 24 MB". */
  meta?: string;
  /** Whether the dialog shows; the screen keeps this state, such as a signal set by the button that opens it. */
  open: boolean;
  /** Called with `false` when Escape, the close button, a press outside or a swipe closes the dialog. */
  onOpenChange: (open: boolean) => void;
  /** The buttons at the foot, the main one last. */
  foot: JSX.Element;
  /** Fields, a notice, text: the content scrolls when it is higher than the dialog. */
  children: JSX.Element;
  /**
   * `false`: a press outside, a swipe on the phone's sheet and Android's back gesture do not close it, so nothing in
   * it is lost by a stray touch (a secret shown once); Escape, the close button and the buttons of the foot still do.
   * `true` by default. `"buttons"`: Escape does not close it either, for a dialog that has work under way in it, such as
   * an event made for a mail; only its close button and the buttons of its foot do.
   */
  dismissible?: boolean | "buttons";
  /**
   * A dialog that holds a list, a table or settings in sections, such as all chats of a project: 720 px wide instead
   * of 480, within the window. On the phone it is the same sheet.
   */
  wide?: boolean;
  /**
   * A dialog that is a whole task in columns, such as choosing files: the places, a folder and the file in focus beside
   * them. 1120 × 720 px within the window, and it keeps that size while its columns change, so
   * nothing in it moves when a folder opens or a preview loads. The content lays itself out and fills the dialog; each
   * column scrolls on its own. On the phone the sheet takes the window's height.
   */
  stage?: boolean;
  /**
   * Quiet words at the start of the foot, beside its buttons: what the choice holds or why the main action waits,
   * such as "3 Dateien · 1,5 von 25 MB". Screen readers hear it when it changes. Two lines have their place from the
   * start, beside the buttons of a `wide` dialog and above those of the phone's sheet, so words that come, grow or go
   * move nothing. Pass `undefined` while there is nothing to say.
   */
  status?: JSX.Element;
  /**
   * A quiet way to another task at the start of the foot, such as a text button "Aus einer Datei" beside the buttons
   * of "Neue Base". While the status has words, they take its place; the buttons stay where they are. The phone's
   * sheet leaves it out, its foot holds only the buttons: the screen offers that task another way there.
   */
  footStart?: JSX.Element;
  /**
   * The field that takes the focus first where that is not the first one, such as the name below the cards of a
   * question that is answered already. On the phone a text field never does: the keyboard would cover the sheet.
   */
  firstFocus?: () => HTMLElement | undefined;
  /**
   * The dialog's main action runs, such as a base being made: until it answers, nothing closes the dialog (Escape,
   * the close button, a press outside, a swipe), so its result, a new page or an error, has a place to show. The
   * screen keeps its own Cancel disabled as long.
   */
  busy?: boolean;
};

/** What takes the focus first in a dialog: a field, a link or a button in its content, else an action of its foot. */
const focusable =
  'input:not([type="hidden"]):not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

/** Where the line with the caret ends in the window: read from a copy of the field that holds only the text before it. */
const caretBottom = () => {
  const field = document.activeElement;
  if (!(field instanceof HTMLTextAreaElement)) {
    // a rich text editor; a card or a list that has the focus has no caret
    const selection = window.getSelection();
    return selection?.rangeCount && field?.contains(selection.focusNode) ? selection.getRangeAt(0).getClientRects()[0]?.bottom : undefined;
  }
  const copy = field.cloneNode() as HTMLTextAreaElement;
  copy.value = field.value.slice(0, field.selectionEnd);
  copy.style.cssText = `position:absolute;width:${field.offsetWidth}px;height:0;min-height:0`;
  field.after(copy);
  const height = copy.scrollHeight;
  copy.remove();
  return field.getBoundingClientRect().top - field.scrollTop + height;
};

// the phone of v2 (`phone.ts`): Dialog and Popover are a sheet there from their first render on
export { usePhone };

/**
 * The one dialog: 480 px in the middle of the window (560 px around a `Field.Beside`, 720 px `wide`); on the phone (below 1024 px, where v2 lays out the phone) a sheet
 * from the bottom, which a swipe down closes. Head, content and foot are parts of one thing, so only spacing separates
 * them (rule 9). While the content scrolls, a hairline shows at the edge behind which more content lies. Focus stays
 * inside, Escape and the close button close it, focus returns to what opened it.
 */
const DialogRoot = (incoming: DialogProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useUiMessages();
  const phone = usePhone();
  const dialog = useDialog(() => ({
    open: props.open,
    // a busy dialog stays open whatever asks it to close (the close button too); its action's answer closes it
    onOpenChange: (open: boolean) => {
      if (open || !props.busy) props.onOpenChange(open);
    },
    presentation: phone() ? "sheet" : "dialog",
    // core's `dismissible: false` refuses Escape too; Escape still closes, everything else that is refused stays
    dismissible: (props.dismissible ?? true) === true && !props.busy,
    onDismissAttempt: (reason) => {
      if (props.dismissible === false && !props.busy && reason === "escape-key") props.onOpenChange(false);
    },
  }));
  let body: HTMLElement | undefined;
  let foot: HTMLDivElement | undefined;
  // On the phone's sheet a text field would bring up the keyboard over the sheet at once: there the first control that
  // is no text field takes the focus, else the first action of the foot. A rich text editor is a text field too, though
  // it is no input.
  const typed = (element: HTMLElement) =>
    element.matches(
      "textarea, input:not([type]), input:is([type='text'], [type='search'], [type='email'], [type='url'], [type='tel'], [type='password'], [type='number']), [role='textbox'], [contenteditable]:not([contenteditable='false'])",
    );
  const first = (part: HTMLElement | undefined) =>
    [...(part?.querySelectorAll<HTMLElement>(focusable) ?? [])].find((element) => !phone() || !typed(element));
  const firstFocus = () => {
    const wanted = props.firstFocus?.();
    const target = (wanted && !(phone() && typed(wanted)) ? wanted : first(body)) ?? first(foot) ?? null;
    // the first focus shows no ring unless a key opened the dialog; a text field keeps its own (the caret's place)
    if (target && !typed(target)) quietFocus(target);
    return target;
  };
  const [more, setMore] = createSignal<"above" | "below" | "both">();
  const measure = (body: HTMLElement) => {
    // a stage never scrolls as a whole: its columns scroll on their own, and its head and foot carry their lines anyway
    if (props.stage) return setMore(undefined);
    const above = body.scrollTop > 0;
    const below = body.scrollTop + body.clientHeight < body.scrollHeight - 1;
    setMore(above && below ? "both" : above ? "above" : below ? "below" : undefined);
  };
  // The content's box keeps its height while its parts grow inside it (it scrolls), so the parts are watched too, and
  // parts that come later as well. Nothing is watched while the dialog is closed.
  let watching: { sizes: ResizeObserver; parts: MutationObserver } | undefined;
  // the bars of the head and the foot, and what answers a change of their size or of the content's (see keepBox)
  let head: HTMLDivElement | undefined;
  let bar: HTMLElement | undefined;
  let resized: (() => void) | undefined;
  let unkeep: (() => void) | undefined;
  const stop = () => {
    watching?.sizes.disconnect();
    watching?.parts.disconnect();
    watching = undefined;
    unkeep?.();
    unkeep = undefined;
  };
  onCleanup(stop);
  createEffect(() => {
    if (!props.open) stop();
  });
  const watch = (element: HTMLElement) => {
    body = element;
    stop();
    const sizes = new ResizeObserver(() => {
      resized?.();
      measure(element);
    });
    const observeAll = () => {
      sizes.disconnect();
      for (const part of [element, ...element.children, head, bar]) if (part) sizes.observe(part);
    };
    const parts = new MutationObserver(() => {
      observeAll();
      measure(element);
    });
    observeAll();
    parts.observe(element, { childList: true });
    watching = { sizes, parts };
    queueMicrotask(() => measure(element));
  };
  // The rule: the stylesheet gives the dialog the height of its content and its foot. The one exception is a status that
  // changes while a person is in a field: the field is measured right before and right after, and keeps its place. With
  // no field in use, and with content of another size, the dialog stands as one that opens like that. Only a sheet gets
  // no higher for a status: its top and its content would jump up, so the content gives the room.
  //
  // "Right before" needs no memory: the foot's slot has the height of its bar written on it, so new words change nothing
  // around them until `settle` has measured. While a field is held, the content has its room (`max-height`) and a sheet,
  // which stands on the window's bottom, the height of its content and of the foot it was laid out with (`min-height`).
  // Lines typed or removed in that field change this height as they do at rest. A stage has one fixed size and none of
  // this.
  const keepBox = (slot: HTMLDivElement) => {
    foot = slot;
    unkeep?.();
    const content = body;
    if (!content) return;
    const line = slot.firstElementChild instanceof HTMLElement ? slot.firstElementChild : slot;
    const px = (value: string) => Number.parseFloat(value) || 0;
    const view = () => window.innerHeight;
    const barHeight = () => px(getComputedStyle(line).height);
    // the dialog itself: read when it is measured, as this ref runs before the foot stands in it
    const dialogOf = () => (props.stage || !line.offsetHeight ? null : slot.parentElement);
    // what the dialog is drawn as, not what the window is: a sheet stays one until it closes, also when the window turns
    const isSheet = () => slot.parentElement?.getAttribute("data-presentation") === "sheet";
    // The top a dialog keeps once a person works in it; unset while nobody has pressed or typed in it. From the first
    // press or key in it, it is not centred again when its content changes: what stands above the change stays where it
    // is and the dialog grows down, as far as its air under it allows, and only then up. Content that comes before that
    // (it loads) still centres it.
    let anchor: number | undefined;
    const topOf = (dialog: HTMLElement) => px(dialog.style.marginTop) || (view() - dialog.offsetHeight) / 2;
    const stand = (dialog: HTMLElement, top: number, height: number) => {
      dialog.style.margin = `${Math.max(32, Math.min(top, view() - 32 - height))}px auto auto`;
    };
    const engage = (event: Event) => {
      const dialog = dialogOf();
      if (anchor !== undefined || !dialog || isSheet()) return;
      if (!(event.target instanceof Node) || !dialog.contains(event.target)) return;
      anchor = topOf(dialog);
      stand(dialog, anchor, dialog.offsetHeight);
    };
    const focusIn = () => {
      const focused = document.activeElement;
      return focused instanceof HTMLElement && focused !== content && content.contains(focused) ? focused : undefined;
    };
    // the height the content needs (with the head's, which may grow too), the height of the sheet's buttons, which stand
    // under the status there, and the height of the field a person types in
    const look = () => {
      const focused = focusIn();
      const field = focused && typed(focused) ? focused : undefined;
      const buttons = isSheet() ? (line.querySelector<HTMLElement>(":scope > .k2-bar-end")?.offsetHeight ?? 0) : 0;
      return { content: content.offsetTop + needs(), buttons, field, typed: field?.offsetHeight ?? 0 };
    };
    let seen: ReturnType<typeof look> | undefined;
    // The height of the foot the dialog was laid out with. What `hold` adds for the field in use, and `free` takes away: the
    // height a sheet needs beyond that so that the field fits, the top of a dialog that had to move up, and the empty room
    // under the content, for a field held where the content has nothing more to scroll (it goes as the person scrolls up).
    let rest = 0;
    let extra = 0;
    let raised: number | undefined;
    let under = 0;
    const pad = () => px(getComputedStyle(content).paddingBottom) - under;
    const setUnder = (room: number) => {
      const own = pad();
      under = room > 0.5 ? room : 0;
      content.style.paddingBottom = under ? `${own + under}px` : "";
    };
    const needs = () => content.scrollHeight - under;
    // Where content that changed its size left the scroll, until it is scrolled. WebKit makes up for a part that grew above
    // the field only at a later layout, which is the one of the next words in the foot: it would move the field with them.
    let left = 0;
    let grew = 0;
    const scrolled = () => {
      grew = 0;
      if (under) setUnder(Math.min(under, content.scrollTop + content.clientHeight - needs()));
    };
    // how much the content's height changed, and whether more changed than what a person typed into the field in use
    const change = () => {
      if (!seen) return { by: 0, other: true };
      const now = look();
      const by = now.content - seen.content;
      const own = now.field === seen.field ? now.typed - seen.typed : 0;
      const more = Math.abs(by) >= 1 && (by * own <= 0 || Math.abs(by) > Math.abs(own) + 1);
      return { by, other: more || now.buttons !== seen.buttons };
    };
    // a field takes the focus: from here on its own height is what a person's typing changes
    const focus = () => {
      if (seen) seen = { ...look(), content: seen.content };
    };
    const limited = (dialog: HTMLElement) => content.style.maxHeight || dialog.style.minHeight;
    const footChanges = () => slot.style.height && Math.abs(barHeight() - px(slot.style.height)) >= 0.5;
    const free = (dialog: HTMLElement) => {
      setUnder(0);
      extra = 0;
      raised = undefined;
      content.style.maxHeight = dialog.style.minHeight = dialog.style.margin = "";
    };
    // How far the part of a field that has to be in sight reaches below what shows of the content, and above it: the whole
    // field, or the line with the caret where the field is taller than the room.
    const lineHeight = 20;
    const hidden = (field: HTMLElement, whole = field.offsetHeight <= content.clientHeight) => {
      const { top, bottom } = field.getBoundingClientRect();
      const start = content.getBoundingClientRect().top;
      const end = whole ? bottom : (caretBottom() ?? bottom);
      return [end - start - content.clientHeight, start - (whole ? top : end - lineHeight)] as const;
    };
    // The field in use keeps its place while the foot changes: the dialog keeps its top and grows down as far as its air
    // allows, a sheet keeps its box, and the content gives the rest and scrolls. The dialog moves up only where the field
    // would not stay whole in sight, a sheet only where the field alone does not fit.
    const hold = (dialog: HTMLElement, field: HTMLElement | undefined, bar: number, typedBy: number) => {
      const sheet = isSheet();
      const own = dialog.offsetHeight - slot.offsetHeight - (slot.offsetTop - content.offsetTop);
      const top = topOf(dialog);
      const needed = needs();
      // lines typed since the status went take the room it left on the sheet first
      if (rest > bar && typedBy > 0) rest = Math.max(bar, rest - typedBy);
      const height = Math.min(view() - 48, own + rest + extra + needed);
      let room = (sheet ? height : view() - 32 - top) - own - bar;
      if (field) {
        const end = hidden(field, true)[0] + content.clientHeight + pad();
        const least = sheet ? Math.min(end, field.offsetHeight + px(getComputedStyle(content).paddingTop) + pad()) : end;
        room = Math.max(room, Math.min(least, needed, view() - (sheet ? 48 : 64) - own - bar));
      }
      room = Math.max(0, room);
      const shown = Math.min(room, needed);
      const missing = content.scrollTop + shown - needed;
      setUnder(field ? missing : Math.min(typedBy < 0 ? 0 : under, missing));
      content.style.maxHeight = under || room < needed ? `${shown}px` : "";
      const total = own + bar + shown;
      if (sheet) {
        extra += Math.max(0, total - height);
        dialog.style.minHeight = `min(${Math.max(height, total)}px, 100dvh - 48px)`;
        return;
      }
      stand(dialog, top, total);
      // where it had to move up, it stays when the status goes, so the field does not move again
      raised = topOf(dialog);
    };
    // Every change of what a limit stands for asks here whether it is still needed: the foot, the content, the window. `asked`:
    // no size may have changed, as with other words of the same height, or after the person left a field.
    const settle = (asked = false) => {
      const dialog = dialogOf();
      if (!dialog) return;
      const bar = barHeight();
      const footChanged = footChanges();
      const { by, other } = change();
      if (other) {
        left = content.scrollTop;
        grew = by;
      } else if (footChanged && grew && content.scrollTop === left + grew) content.scrollTop = left;
      const field = fieldIn();
      const before = field ? hidden(field, true)[0] : 0;
      // a field the person has scrolled out of sight is not in use
      const shown = field && before < field.offsetHeight && before + content.clientHeight > 0;
      const inUse = shown && (footChanged || !other) ? field : undefined;
      if (other || footChanged || (by && limited(dialog)) || (asked && !inUse)) {
        // A sheet gets no higher for a status, also with no field in use: what a person presses in it would move. One that
        // had to grow for the field gives that height back when the status goes, as the field has moved already.
        if (!inUse) {
          extra = 0;
          setUnder(0);
        }
        if (other || ((footChanged || asked) && (!inUse || extra) && !(isSheet() && bar > rest))) {
          free(dialog);
          rest = bar;
        } else hold(dialog, footChanged ? inUse : undefined, bar, by);
        slot.style.height = `${bar}px`;
        if (inUse) {
          // the content scrolls as little as shows the field over the foot, if its caret was in sight
          const [covered] = hidden(inUse);
          const tail = hidden(inUse, true)[0] - covered;
          if (covered > 0.5 && (inUse.offsetHeight <= content.clientHeight || before - tail < lineHeight)) content.scrollTop += covered;
        }
      }
      if (anchor !== undefined && !limited(dialog)) stand(dialog, raised ?? anchor, dialog.offsetHeight);
      seen = look();
      measure(content);
    };
    // the content scrolls as little as shows what has to be in sight of the field
    const reveal = (field: HTMLElement) => {
      const [below, above] = hidden(field);
      if (below > 0) content.scrollTop += below;
      else if (above > 0) content.scrollTop -= above;
    };
    // an error under the field in use is read with it, also when it comes together with words in the foot
    const fieldIn = () => {
      const focused = focusIn();
      return focused?.closest<HTMLElement>(".k2-field:has(> .k2-field-message[data-error])") ?? focused;
    };
    // New words are met before the page is laid out and drawn again (a mutation's microtask comes first). Any other
    // change of a size, such as a font or a picture that arrives, is met by the size observer; where it changes the
    // dialog's own size, that waits for the next frame, as no size observer finds a size set inside its own round.
    const said = new MutationObserver(() => settle(true));
    const gone = new AbortController();
    let pending = 0;
    let anew = false;
    const later = () => {
      pending ||= requestAnimationFrame(() => {
        pending = 0;
        // A window that changes size (turned, a keyboard, a shorter window) lays the dialog out anew with the words it
        // has, centred again until the next press or key in it, and the field in use stays whole in sight.
        if (anew) {
          anchor = undefined;
          seen = undefined;
        }
        settle();
        const field = anew && dialogOf() ? fieldIn() : undefined;
        anew = false;
        if (field) reveal(field);
      });
    };
    // The person left a field: what held it goes with the next frame, but never under a press, so its button stays.
    const leave = () =>
      requestAnimationFrame(() => {
        if (gone.signal.aborted) return;
        if (slot.parentElement?.matches(":active")) leave();
        else settle(true);
      });
    resized = () => {
      const dialog = dialogOf();
      if (!dialog) return;
      if (seen && (footChanges() || (limited(dialog) && change().by))) later();
      else settle();
    };
    const turned = () => {
      anew = true;
      later();
    };
    bar = line;
    watching?.sizes.observe(line);

    const on = { signal: gone.signal };
    content.addEventListener("focusin", focus, on);
    content.addEventListener("focusout", leave, on);
    content.addEventListener("scroll", scrolled, on);
    said.observe(line, { childList: true, subtree: true, characterData: true });
    for (const part of [window, window.visualViewport]) part?.addEventListener("resize", turned, on);
    for (const press of ["pointerdown", "keydown"]) document.addEventListener(press, engage, { ...on, capture: true });
    unkeep = () => {
      said.disconnect();
      bar = undefined;
      resized = undefined;
      gone.abort();
      cancelAnimationFrame(pending);
    };
  };
  return (
    <dialog.Popup
      class="k2-dialog"
      data-k2-part="Dialog"
      data-wide={props.wide ? "" : undefined}
      data-stage={props.stage ? "" : undefined}
      data-more={more()}
      aria-busy={props.busy ? "true" : undefined}
      backdrop={{ class: "k2-backdrop" }}
      // the first field takes the focus, not the close button; without one the first action of the foot
      initialFocus={firstFocus}
    >
      {/* on the phone's sheet: the grip that says it can be swiped down (the swipe itself is core's) */}
      <div class="k2-dialog-grip" aria-hidden="true" />
      <div class="k2-slot" data-slot="head">
        <div class="k2-bar" ref={head}>
          <div class="k2-bar-start" data-sign={props.mark || props.meta ? "" : undefined}>
            <Show when={props.mark}>{(mark) => <Mark icon={mark().icon} color={mark().color} />}</Show>
            <Show when={props.meta} fallback={<dialog.Title class="k2-dialog-title">{props.title}</dialog.Title>}>
              <div class="k2-dialog-name">
                <dialog.Title class="k2-dialog-title">{props.title}</dialog.Title>
                <p class="k2-dialog-meta">{props.meta}</p>
              </div>
            </Show>
          </div>
          <div class="k2-bar-end">
            {/* it stays on the phone, where other buttons of a head give way: the sheet's one visible way out */}
            <dialog.Close
              class="k2-btn"
              data-variant="ghost"
              data-icon-only=""
              data-keep=""
              aria-label={t().close}
              data-k2-tip={tipText()}
              disabled={props.busy}
            >
              <Icon name="x" />
            </dialog.Close>
          </div>
        </div>
      </div>
      <div class="k2-dialog-body" ref={watch} onScroll={(event) => measure(event.currentTarget)}>
        {/* over the page: a pane or a split in it asks the workspace behind it for no room */}
        <OverPage>
          {/* the dialog's title is the h2, so its sections head themselves one level below */}
          <SectionLevel.Provider value={3}>{props.children}</SectionLevel.Provider>
        </OverPage>
      </div>
      <div class="k2-slot" data-slot="foot" ref={keepBox}>
        <div class="k2-bar">
          <DialogAside>{props.footStart}</DialogAside>
          <DialogStatus empty={"status" in props ? "placed" : ""}>{props.status}</DialogStatus>
          <DialogButtons>{props.foot}</DialogButtons>
        </div>
      </div>
    </dialog.Popup>
  );
};

/** The buttons of the foot, made once inside the open dialog as its status is; a dialog without any says so to the stylesheet. */
const DialogButtons = (props: { children: JSX.Element }) => {
  const foot = resolveChildren(() => props.children);
  return (
    <div class="k2-bar-end" data-empty={foot.toArray().some((part) => part != null && part !== false) ? undefined : ""}>
      {foot()}
    </div>
  );
};

/** The way to another task at the start of the foot, made once inside the open dialog as its status is. */
const DialogAside = (props: { children: JSX.Element }) => {
  const aside = resolveChildren(() => props.children);
  return (
    <Show when={aside()}>
      <div class="k2-bar-start k2-dialog-aside">{aside()}</div>
    </Show>
  );
};

/**
 * The dialog's status in its foot, made once and only inside the open dialog: a `Show` that read the slot again would
 * make it again, and one made beside the popup would be made on the server while the dialog is closed (without its
 * nodes, which a hydrating browser then looks for) and would outlive the dialog's closing.
 */
const DialogStatus = (props: {
  /** `placed` when the dialog has a `status`, though it may be empty: the sheet keeps the place of its words from the start. */
  empty: "placed" | "";
  children: JSX.Element;
}) => {
  const status = resolveChildren(() => props.children);
  return (
    // the live region stands from the dialog's opening on, empty and unseen without words, so a screen reader already
    // follows it when its first words come (a failed save) and announces them; only its words change
    <div class="k2-bar-start k2-dialog-status" role="status" data-empty={status() === undefined ? props.empty : undefined}>
      {status()}
    </div>
  );
};

// ── SearchDialog ─────────────────────────────────────────────────────────────────────────────────────────────────

export type SearchDialogProps = {
  /** The name of the dialog for assistive technology, such as "Suche"; the dialog has no head of its own. */
  label: string;
  /** Whether the dialog shows; the screen keeps this state. */
  open: boolean;
  /** Called with `false` when Escape or a press outside closes the dialog. */
  onOpenChange: (open: boolean) => void;
  /**
   * What the search is made of: its input, its results and their preview. The content lays itself out and takes the
   * whole frame; it keeps its own Escape (`event.preventDefault()`) for a step back before the dialog closes.
   */
  children: JSX.Element;
};

/**
 * The frame of a search over everything, such as the global search of an application: 1160 px wide and 740 px high
 * near the top of the window (less in a smaller window), with no head, foot or close button of its own; on the phone
 * (below 1024 px) it fills the screen. Focus moves to its first text field and stays inside, Escape and a press outside
 * close it, focus returns to what was focused before. An Escape that the content takes (`preventDefault`) leaves it
 * open, so a step inside it, such as a preview on the phone, can go back first.
 */
export const SearchDialog = (props: SearchDialogProps) => {
  const dialog = useDialog(() => ({ open: props.open, onOpenChange: props.onOpenChange, presentation: "dialog" }));
  let frame: HTMLElement | undefined;
  const firstField = () => frame?.querySelector<HTMLElement>("input:not([type='hidden']):not([disabled]), textarea") ?? null;
  return (
    <dialog.Popup
      ref={(element: HTMLElement) => {
        frame = element;
      }}
      class="k2-search-dialog"
      data-k2-part="SearchDialog"
      aria-label={props.label}
      backdrop={{ class: "k2-backdrop" }}
      initialFocus={firstField}
    >
      <OverPage>{props.children}</OverPage>
    </dialog.Popup>
  );
};

// ── Dialog.confirm ───────────────────────────────────────────────────────────────────────────────────────────────

export type ConfirmOptions = {
  /** The question, such as "Auftrag verwerfen?". */
  title: string;
  /** What agreeing does, if the question alone does not say it. */
  description?: string;
  /** The words of the agreeing button, such as "Verwerfen". */
  confirm: string;
  /** The words of the other button; "Abbrechen" by default. */
  cancel?: string;
  /**
   * Agreeing takes something away: it deletes, removes, revokes or disconnects, also when a trash can bring it back, or
   * it discards what the person entered. The agreeing button is red, as such an entry of a menu is (`MenuItem danger`).
   * Focus still starts on the other button. A question that only leaves, pauses, resets a view or publishes stays blue.
   * The `confirm-danger` check finds a question that takes something away without it.
   */
  danger?: boolean;
};

/**
 * Where an overlay with its own host mounts: inside the focused element's nearest open auto or hint popover, within
 * the current native modal when there is one; otherwise inside that modal, or at the end of the page. DOM nesting keeps a native
 * auto popover's draft open when the person presses the new overlay's buttons; the modal boundary keeps it interactive.
 * Temporary manual popovers (menus) are not parents: the menu closes as its action starts. Overlays render in place
 * and enter the top layer above their parent.
 */
export const overlayParent = (): Element => {
  const modal = [...document.querySelectorAll("dialog[open]")]
    .filter((dialog) => {
      try {
        return dialog.matches(":modal");
      } catch {
        // an engine without `:modal` has no inert outside either
        return false;
      }
    })
    .at(-1);
  const popover =
    typeof HTMLElement.prototype.showPopover === "function"
      ? document.activeElement?.closest('[popover]:popover-open:not([popover="manual" i])')
      : undefined;
  return popover && (!modal || modal.contains(popover)) ? popover : (modal ?? document.body);
};

/**
 * Asks before something happens that cannot be taken back, and resolves `true` when the person agrees:
 * `if (await Dialog.confirm({ title: "Auftrag verwerfen?", confirm: "Verwerfen", danger: true })) discard()`. An alert dialog in
 * the shape of `Dialog`, without a close button: Escape and the other button answer no, focus starts on the other
 * button, a press outside does nothing, and it is never a sheet. The first `Workspace` on the page answers, also for
 * code in another island; without one, the question brings its own dialog to the end of the page until it is
 * answered. A question whose dialog leaves the page while it asks is answered no.
 */
export const confirm = (options: ConfirmOptions): Promise<boolean> => {
  const parent = overlayParent();
  // A Workspace outside the invoking popover or native modal cannot preserve its nesting; ask inside that parent.
  const page = parent === document.body ? pageAnswer() : undefined;
  if (page) return page(options);
  // no Workspace answers: a dialog of its own, in a v2 scope of its own, for as long as the question is open
  const question = createQuestion<ConfirmOptions>();
  const host = document.createElement("div");
  host.className = "k2-ui";
  host.style.display = "contents";
  parent.append(host);
  const stop = render(() => <ConfirmSurface question={question} />, host);
  return question.ask(options).finally(() => {
    stop();
    host.remove();
  });
};

type Ask = (options: ConfirmOptions) => Promise<boolean>;

/**
 * The Workspace that answers is found through the page, not through a module: every island bundles its own copy of
 * `@k2b/ui`, so a list in this module would not see a Workspace another island renders. Each mounted Workspace puts
 * its `ask` on its element under this key; its element and attributes stay what the server sent.
 */
const hostKey = Symbol.for("k2b.ui.v2.confirm");

const pageAnswer = (): Ask | undefined => {
  for (const host of document.querySelectorAll("[data-k2-workspace]")) {
    const ask: unknown = Reflect.get(host, hostKey);
    if (typeof ask === "function") return (options) => Promise.resolve(Reflect.apply(ask, undefined, [options])).then(Boolean);
  }
  return undefined;
};

/**
 * The alert dialog that answers `confirm` (internal; every `Workspace` renders it with its element as the host). Only
 * the first Workspace on the page is asked, so one question opens one dialog. It shows nothing until it asks, on the
 * server too, so it never changes what the server sent.
 */
export const ConfirmDialog = (props: { host: () => HTMLElement | undefined }) => {
  const question = createQuestion<ConfirmOptions>();
  onMount(() => {
    const host = props.host();
    if (!host) return;
    Reflect.set(host, hostKey, question.ask);
    onCleanup(() => {
      Reflect.deleteProperty(host, hostKey);
    });
  });
  return <ConfirmSurface question={question} />;
};

const ConfirmSurface = (props: { question: Question<ConfirmOptions> }) => {
  const t = useUiMessages();
  const parts = props.question.useDialog();
  return (
    <parts.Popup class="k2-dialog" data-k2-part="Dialog" data-alert="" backdrop={{ class: "k2-backdrop" }}>
      <div class="k2-slot" data-slot="head">
        <div class="k2-bar">
          <div class="k2-bar-start">
            <parts.Title class="k2-dialog-title">{parts.payload()?.title}</parts.Title>
          </div>
        </div>
      </div>
      <Show when={parts.payload()?.description}>
        {(description) => (
          <div class="k2-dialog-body">
            <parts.Description class="k2-text">{description()}</parts.Description>
          </div>
        )}
      </Show>
      <div class="k2-slot" data-slot="foot">
        <div class="k2-bar">
          <div class="k2-bar-end">
            <parts.Close class="k2-btn" data-k2-part="Button">
              <span class="k2-btn-label">{parts.payload()?.cancel ?? t().cancel}</span>
            </parts.Close>
            <parts.Close
              class="k2-btn"
              data-k2-part="Button"
              data-variant="primary"
              data-danger={parts.payload()?.danger ? "" : undefined}
              value="confirm"
            >
              <span class="k2-btn-label">{parts.payload()?.confirm}</span>
            </parts.Close>
          </div>
        </div>
      </div>
    </parts.Popup>
  );
};

export const Dialog = /* @__PURE__ */ Object.assign(DialogRoot, { confirm });

/** Mount a dialog launched by an island in its own localized v2 scope. */
export const openDialog = <T,>(
  content: (close: (value: T) => void) => JSX.Element,
  locale = document.documentElement.lang || "en",
): Promise<T> =>
  new Promise((resolve) => {
    const host = document.createElement("div");
    host.className = "k2-ui";
    host.style.display = "contents";
    // inside an open modal dialog when it opens from one: outside it would take no input
    overlayParent().append(host);
    let settled = false;
    let stop = () => {};
    const close = (value: T) => {
      if (settled) return;
      settled = true;
      queueMicrotask(() => {
        stop();
        host.remove();
        // A caller can now restore or replace the page after the popup has released focus.
        resolve(value);
      });
    };
    stop = render(() => <LocaleProvider locale={locale}>{content(close)}</LocaleProvider>, host);
  });
