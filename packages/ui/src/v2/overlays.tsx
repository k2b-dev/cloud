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
  // the content may have another size (see keepBox)
  let resettle: (() => void) | undefined;
  // ends what keeps a status change (see keepBox)
  let unkeep: (() => void) | undefined;
  // the top a dialog keeps once a person works in it (see keepBox); unset while nobody has pressed or typed in it
  let anchor: number | undefined;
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
      measure(element);
      resettle?.();
    });
    const observeAll = () => {
      sizes.disconnect();
      sizes.observe(element);
      for (const part of element.children) sizes.observe(part);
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
  // A status that changes while the dialog is open and so needs more or fewer lines, such as what is left of a payment
  // as a person types, never moves what the person works in: the dialog keeps its top (it is not centred again), so
  // the content and its fields stay where they are, and the dialog grows down, as far as its air under it allows. Only
  // then does the content give room and scroll, and never more than keeps the field that has the focus whole in sight;
  // where even that does not fit, the dialog moves up as far as it must, and only then does the content scroll as little
  // as shows the whole field. A sheet stands on the window's bottom, so growing would move its top and the field under
  // the finger: its box stays, and its content gives the room, down to that field, then scrolls as little as shows it;
  // it grows up only where the field itself would not fit.
  // Back at its first words, the status gives everything back. A window that changes size (turned, a keyboard, a
  // shorter window) lays the dialog out anew with the words it has, as at rest. Content that is loaded does the same,
  // whether it comes after the words or with them. Anything else that changes the dialog's size (its styles arriving)
  // still does, as before. A stage has one fixed size anyway.
  // The change is met when the status's words change, before the page is laid out and drawn again (a mutation's
  // microtask comes first): nothing shows in between, and no size observer finds a size set inside its own round.
  const keepBox = (element: HTMLDivElement) => {
    foot = element;
    unkeep?.();
    // the slot draws no box of its own (`display: contents`): its bar is the foot's box
    const bar = element.firstElementChild instanceof HTMLElement ? element.firstElementChild : element;
    // the dialog itself: read when it is measured, as this ref runs before the foot stands in it
    const dialogOf = () => element.parentElement;
    const words = () =>
      [".k2-dialog-status", ".k2-unsaved-why"]
        .map((part) => bar.querySelector(part)?.textContent ?? "")
        .join("\n")
        .trim() || null;
    // the foot is the line of an UnsavedBar, and what it says while nothing is open stands there now
    const docked = () => bar.querySelector(".k2-unsaved, .k2-unsaved-idle") !== null;
    const idle = () => bar.querySelector(".k2-unsaved-idle") !== null;
    const reason = () => bar.querySelector(".k2-unsaved-why") !== null;
    // the dialog, the foot, the content and the status's words while no status change is kept, as layout heights
    // (`offsetHeight`): an opening dialog's scale does not change them
    let rest:
      | { dialog: number; foot: number; body: number; words: string | null; idle: boolean; docked: boolean; high: boolean }
      | undefined;
    let kept = false;
    // the box the reason of a failed save got: the next reason leaves it as it is
    let stood: { top: number; dialog: number } | undefined;
    // the foot's height the box was last fitted to
    let fitted = 0;
    const release = () => {
      kept = false;
      stood = undefined;
      if (body) body.style.height = "";
      if (anchor !== undefined) return hold();
      dialogOf()?.style.removeProperty("margin-top");
      dialogOf()?.style.removeProperty("margin-bottom");
    };
    // A dialog a person works in keeps its top as well when its content changes its size, such as a notice of a failed
    // save above its buttons or the part a choice shows: from the first press or key in it, it is not centred again,
    // so what stands above the change stays where it is and the dialog grows down, as far as its air under it allows,
    // and only then up. Content that comes before that (it loads) still centres it. A sheet stands on the window's
    // bottom and a stage has one size: neither keeps a top.
    const hold = () => {
      const box = dialogOf();
      if (anchor === undefined || kept || !box) return;
      box.style.marginTop = `${Math.max(32, Math.min(anchor, window.innerHeight - 32 - box.offsetHeight))}px`;
      box.style.marginBottom = "auto";
    };
    const held = new ResizeObserver(hold);
    const engage = (event: Event) => {
      const box = dialogOf();
      if (anchor !== undefined || !box || props.stage || box.getAttribute("data-presentation") === "sheet") return;
      if (!(event.target instanceof Node) || !box.contains(event.target)) return;
      // a margin the dialog was given (a kept status change) or the middle it stands in, as layout heights
      anchor = box.style.marginTop ? Number.parseFloat(box.style.marginTop) : (window.innerHeight - box.offsetHeight) / 2;
      held.observe(box);
    };
    // The line of an UnsavedBar that grows, such as for the reason of a failed save, grows up over the content: the dialog
    // keeps its top and its bottom and the content gives the room at its end, where it then scrolls. So its buttons stay
    // under the pointer that pressed them, and what the person reads stays where it is, also scrolled to the end. The
    // content gives no more than keeps the field that has the focus whole in sight (the application reports a failure
    // while the person writes): what is then missing, the dialog grows down, as for a status. Content of a row or two is
    // not covered either: there the dialog grows up, as the person is at the buttons.
    const fit = (content: HTMLElement, dialog: HTMLElement, at: NonNullable<typeof rest>, grown: number) => {
      fitted = at.foot + grown;
      const sheet = dialog.getAttribute("data-presentation") === "sheet";
      const line = docked() && (grown > 0 || reason());
      const view = window.innerHeight;
      // the head and the foot (grown); a centred dialog stood with as much air above as below it
      const frame = at.dialog - at.body + grown;
      const from = (line && reason() && stood) || { top: anchor ?? (view - at.dialog) / 2, dialog: at.dialog };
      const top = line ? Math.max(32, Math.min(from.top, view - 32 - from.dialog)) : from.top;
      // the content's room while the dialog keeps its top: a sheet and a line keep the height, a dialog grows down to its air
      const room = (sheet || line ? from.dialog : view - 32 - top) - frame;
      // the field that has the focus stays whole in sight: the content keeps room down to its end
      const used = fieldIn(content);
      const box = used?.getBoundingClientRect();
      const start = content.getBoundingClientRect().top;
      // (a line does not bring back one that was not in sight: the dialog gave it the focus below the fold)
      const field = line && !(seen && box && box.bottom > start && box.top < start + at.body) ? undefined : used;
      const style = getComputedStyle(content);
      const pads = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
      const end = field && box ? box.bottom - start + Number.parseFloat(style.paddingBottom) : 0;
      const least = line ? Math.min(at.body, 96) : 0;
      const floor = Math.min(at.body, Math.max(least, end));
      let height = line ? room : Math.min(at.body, room);
      // not even the field fits: a dialog moves up as far as it must, within its air; a sheet stays and its content
      // scrolls, and it grows up only where the field itself would not fit. What is still missing, the content scrolls.
      if (height < floor) {
        const need = sheet && field && box ? Math.min(floor, Math.max(least, box.height + pads)) : floor;
        height = Math.max(height, Math.min(need, view - (sheet ? 48 : 64) - frame));
      }
      content.style.height = `${height}px`;
      if (!sheet) {
        const low = view - 32 - frame - height;
        dialog.style.marginTop = `${Math.max(32, Math.min(line && !field ? top + from.dialog - frame - height : top, low))}px`;
        dialog.style.marginBottom = "auto";
      }
      stood = line ? { top: Number.parseFloat(dialog.style.marginTop) || 0, dialog: frame + height } : undefined;
      // (a person writes on under a line: with the room a browser leaves below a field at the next key, nothing jumps then)
      if (field) reveal(content, field, line ? Number.parseFloat(style.scrollPaddingBottom) || 0 : 0);
    };
    // the content scrolls as little as shows the whole field: its end, or its start where it is taller than the room
    const reveal = (content: HTMLElement, field: HTMLElement, clear = 0) => {
      const shown = content.getBoundingClientRect();
      const box = field.getBoundingClientRect();
      const below = box.bottom + clear - (shown.top + content.clientHeight);
      if (below > 0) content.scrollTop += Math.min(below, box.top - shown.top);
      else if (box.top < shown.top) content.scrollTop -= shown.top - box.top;
    };
    const fieldIn = (content: HTMLElement) => {
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement) || focused === content || !content.contains(focused)) return undefined;
      // an error under the field in use is read with it, also when it comes together with words in the foot
      return focused.closest<HTMLElement>(".k2-field:has(> .k2-field-message[data-error])") ?? focused;
    };
    // the dialog at rest, as its content and its styles size it: read again whenever they change its size, while no
    // status change is kept (this only reads). `foot` is the foot's height at rest where its line is grown now: what the
    // line grew by is then not the dialog's own height, or the next failed save would take the grown line for the line
    // at rest and move the dialog. `high`: the line may have been grown, with a height at rest that nobody knew.
    const read = (content: HTMLElement, box: HTMLElement, foot = bar.offsetHeight, high = reason()) => {
      const grown = bar.offsetHeight - foot;
      // content that scrolls gets the room back
      const more = Math.min(grown, content.scrollHeight - content.clientHeight);
      rest = {
        dialog: box.offsetHeight - grown + more,
        foot,
        body: content.offsetHeight + more,
        words: words(),
        idle: idle(),
        docked: docked(),
        high,
      };
    };
    /** The foot's height without the lines that the reason of a failed save takes above the buttons. */
    const low = () => {
      const line = bar.querySelector(".k2-unsaved-why")?.closest<HTMLElement>(".k2-unsaved");
      const acts = line?.querySelector<HTMLElement>(".k2-unsaved-acts");
      if (!line || !acts) return bar.offsetHeight;
      const { marginTop, marginBottom } = getComputedStyle(acts);
      const own = acts.offsetHeight + Number.parseFloat(marginTop) + Number.parseFloat(marginBottom);
      return bar.offsetHeight - Math.max(0, line.offsetHeight - own);
    };
    // the dialog takes its own height again (its content, its window or its foot changed), and a line that is grown
    // grows over the content again, as it did
    const resize = (content: HTMLElement, box: HTMLElement, foot: number) => {
      const high = docked() && kept;
      release();
      read(content, box, foot, high || reason());
      const grown = bar.offsetHeight - foot;
      if (!rest || grown < 0.5) return;
      kept = true;
      fit(content, box, rest, grown);
    };
    const sizes = new ResizeObserver(() => {
      const box = dialogOf();
      if (kept || !body || !box || props.stage) return;
      read(body, box);
    });
    const said = new MutationObserver(() => {
      const box = dialogOf();
      if (!rest || !body || !box || props.stage) return;
      // ordinary buttons and the line of an UnsavedBar take each other's place: each has a height of its own, so the
      // dialog with the new foot is the one at rest
      if (docked() !== rest.docked) return resize(body, box, low());
      const grown = bar.offsetHeight - rest.foot;
      // the line was grown when the dialog at rest was read, and now shows its height at rest
      if (rest.high && docked() && !reason() && grown < -0.5) return resize(body, box, bar.offsetHeight);
      // the status takes its first room again: the dialog and its content get their own height back
      // (a shorter reason of the next failed save leaves the box the first one got)
      if (Math.abs(grown) < 0.5 && !(stood && reason())) {
        if (kept) release();
        return;
      }
      // Other words in a foot of the same height move nothing: the first change, or a save that is pressed. The box was
      // fitted for the field in use and for how far the content was scrolled then, and both may be others now.
      if (kept && Math.abs(bar.offsetHeight - fitted) < 0.5) return;
      // (with enlarged text an UnsavedBar's line may also need more lines for open changes than for what stood there before)
      if (!kept && words() === rest.words && !rest.idle && !idle()) return;
      kept = true;
      fit(body, box, rest, grown);
    });
    // Content that is loaded: something came (the content's elements or words changed, a script filled in a text, a picture
    // got its size) and changed the height, apart from the lines under a field, and it came by itself, not while a key, a
    // press or an input of the person was handled. A height that changes where nothing came is no load: a window that is
    // turned or zoomed, a keyboard, another text size, a font that arrives.
    let known: ReturnType<typeof tall> | undefined;
    // an event of the person was handled just now, or a window changes its size
    let acting = false;
    let turning = false;
    // whether the field in use was in sight before the content came: one the person scrolled away is not brought back;
    // and how far the content was scrolled, before a status that came with it made it scroll
    let seen = true;
    let scrolled = 0;
    /** The height of the content's parts, without open lists and menus, that of the lines under fields, and what fills it. */
    const tall = (content: HTMLElement) => {
      let parts = 0;
      let lines = 0;
      let filled = "";
      for (const part of content.children)
        if (part instanceof HTMLElement && !/fixed|absolute/.test(getComputedStyle(part).position)) parts += part.offsetHeight;
      for (const line of content.querySelectorAll<HTMLElement>(".k2-field-message"))
        if (line.closest(".k2-dialog, .k2-pop") === dialogOf())
          lines += line.offsetHeight + Number.parseFloat(getComputedStyle(line).marginTop);
      for (const part of content.querySelectorAll<HTMLTextAreaElement | HTMLImageElement>("textarea, img"))
        filled += `${part instanceof HTMLImageElement ? part.naturalHeight : part.value}\n`;
      return { parts, lines, filled };
    };
    const note = () => {
      if (body) known = tall(body);
    };
    // Loaded content gives the dialog its own height, once, and with it a new rest; from there a status is met as ever.
    // Where the dialog has that height already, nothing changes. A line that is grown stays grown over the new content.
    const check = (came: boolean) => {
      const box = dialogOf();
      if (!body || !box || props.stage) return;
      const before = known;
      known = tall(body);
      if (turning || !rest || !before || !(came || (!acting && known.filled !== before.filled))) return;
      const grown = known.parts - before.parts;
      // a line under a field makes its field higher by itself at most (2 px for rounding)
      const line = known.lines - before.lines;
      if (grown <= Math.max(0, line) + 2 && grown >= Math.min(0, line) - 2) return;
      if (kept && docked() && bar.offsetHeight - rest.foot > 0.5) {
        // the top is the one it has now (below)
        if (anchor !== undefined) anchor = Number.parseFloat(box.style.marginTop);
        resize(body, box, rest.foot);
        body.scrollTop = scrolled;
      } else if (kept) {
        const { height } = body.style;
        const stood = box.offsetHeight;
        body.style.height = "";
        if (box.offsetHeight === stood) body.style.height = height;
        else {
          release();
          // the top a dialog keeps is the one it has now, or the next status would move it to the one before the content
          if (anchor !== undefined) anchor = Number.parseFloat(box.style.marginTop);
          body.scrollTop = scrolled;
        }
      }
      if (!kept) read(body, box);
      const field = fieldIn(body);
      if (field && seen && field.offsetHeight <= body.clientHeight) reveal(body, field);
    };
    // what the person's event changes, it changes while it is the window's event, also in the microtasks after its handler
    const came = new MutationObserver(() => {
      if (acting && window.event) note();
      else check(true);
    });
    // a size observer must not set a size inside its own round
    resettle = () => {
      if (kept) requestAnimationFrame(() => check(false));
      else check(false);
    };
    const look = () => {
      scrolled = body?.scrollTop ?? 0;
      const field = body && fieldIn(body);
      const shown = body?.getBoundingClientRect();
      const at = field?.getBoundingClientRect();
      seen = !shown || !at || (at.bottom > shown.top && at.top < shown.bottom);
    };
    const deed = (event: Event) => {
      if (acting || !event.isTrusted) return;
      acting = true;
      setTimeout(() => {
        note();
        look();
        acting = false;
      });
    };
    const deeds = new AbortController();
    // a window that changes size: once per frame, a kept change ends and the dialog stands as its words lay it out
    // (within the window, as at rest), its new rest; at every step the field that has the focus stays whole in sight
    let pending = 0;
    const resized = () => {
      if (pending) return;
      // the content is laid out anew in this frame, and parts that fit themselves to their width follow in the next one
      turning = true;
      pending = requestAnimationFrame(() => {
        pending = 0;
        requestAnimationFrame(() =>
          setTimeout(() => {
            note();
            turning = pending !== 0;
          }),
        );
        const box = dialogOf();
        if (!body || !box) return;
        // a new window centres the dialog again, until the next press or key in it
        const anchored = anchor !== undefined;
        anchor = undefined;
        if (anchored && !kept) {
          box.style.removeProperty("margin-top");
          box.style.removeProperty("margin-bottom");
        }
        if (kept) resize(body, box, low());
        // every step of a window that changes size, not only the first: the field that has the focus stays whole
        const field = fieldIn(body);
        if (field) reveal(body, field);
      });
    };
    if (body) {
      sizes.observe(body);
      came.observe(body, { childList: true, subtree: true, characterData: true });
      body.addEventListener("scroll", look, { signal: deeds.signal });
    }
    for (const name of ["pointerdown", "pointerup", "click", "keydown", "beforeinput", "input", "paste", "cut", "drop"])
      document.addEventListener(name, deed, { capture: true, signal: deeds.signal });
    // with its padding, which is all that differs between ordinary buttons and a low line
    sizes.observe(bar, { box: "border-box" });
    said.observe(bar, { childList: true, subtree: true, characterData: true });
    window.addEventListener("resize", resized);
    window.visualViewport?.addEventListener("resize", resized);
    document.addEventListener("pointerdown", engage, true);
    document.addEventListener("keydown", engage, true);
    unkeep = () => {
      sizes.disconnect();
      said.disconnect();
      held.disconnect();
      came.disconnect();
      deeds.abort();
      resettle = undefined;
      rest = undefined;
      stood = undefined;
      anchor = undefined;
      document.removeEventListener("pointerdown", engage, true);
      document.removeEventListener("keydown", engage, true);
      window.removeEventListener("resize", resized);
      window.visualViewport?.removeEventListener("resize", resized);
      cancelAnimationFrame(pending);
      pending = 0;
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
        <div class="k2-bar">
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
