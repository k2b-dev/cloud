import { protectUnsavedInput } from "@k2b/ssr/nav";
import {
  type Accessor,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  type JSX,
  on,
  onCleanup,
  onMount,
  children as resolveChildren,
  Show,
  useContext,
} from "solid-js";
import { coveredForEscape } from "../internal/open-layers";
import { useLocale } from "../intl/locale";
import { announce } from "./announce";
import { BarsCount, BarsFailed, barsChars, barsNumber, barsRoom } from "./bars-count";
import { Button } from "./button";
import type { Draft } from "./draft";
import { Icon } from "./marks";
import { confirm } from "./overlays";
import { PaneFloatContext } from "./pane-float";
import { safeProps } from "./safe-props";
import { useUnsavedMessages } from "./unsaved-messages";

/**
 * Changes that are not fields of one form, such as a list of grants that is edited and saved as a whole: how many
 * there are, the way back and the save. A `save` that throws keeps the bar with the error's message.
 */
export type UnsavedChanges = {
  count: Accessor<number>;
  discard: () => void;
  save: () => Promise<unknown>;
  /**
   * The reason of a save that the caller made itself, such as one that runs after each change, and that failed: the bar
   * shows it as it shows the reason of its own save. Set it at every failed try and clear it once the changes are
   * stored or discarded; say it here alone, with no toast beside it.
   */
  failure?: Accessor<string | undefined>;
};

export type UnsavedBarProps<T extends object> = {
  /**
   * The words of the save button when saving takes a step first, such as "Vorschau" for a change that is checked in
   * a dialog before it is stored. `onSave` then resolves `false` when the person steps back: the draft stays as it is.
   * In a dialog the words have to fit beside the number, such as "Save", "Preview" or "Review changes": longer words
   * take a second row, and then the first change moves the dialog.
   */
  saveLabel?: string;
  /**
   * As the foot of a `Dialog`, or directly in it: what stands in the line while nothing is open, such as
   * `<Button onClick={close}>Close</Button>`. The line is as high with it as with open changes, so the first change and
   * the last discarded one move nothing in the dialog, as long as the words of `saveLabel` are short. On a page the bar
   * floats and shows nothing while nothing is open.
   */
  idle?: JSX.Element;
  /**
   * Shows what changes, such as a list of the changes above the form. The number and its words are then one button that
   * calls it. After a failed save the reason takes the place of that button.
   */
  onShow?: () => void;
} & (
  | {
      /** The form's values against what is stored (`createDraft`). */
      draft: Draft<T>;
      /**
       * Stores the values and resolves with what is stored now, or with nothing when that is what was sent. A save
       * that throws keeps the bar with the error's message and "Erneut versuchen"; `false` means the person stepped
       * back from the step before the save (`saveLabel`), and the draft stays.
       */
      onSave: (value: T) => Promise<T | undefined | void | false> | T | undefined | void | false;
      changes?: undefined;
    }
  | {
      /** In place of a form's draft: changes the caller counts, discards and saves itself. */
      changes: UnsavedChanges;
      draft?: undefined;
      onSave?: undefined;
    }
);

/** What Escape belongs to before the bar: an open dialog, menu, list or a control that holds something open. */
const ownedEscape = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-expanded="true"]';

/** What can take the focus in the line while nothing is open. */
const controls = "button:not([disabled]), a[href]";

/** What the application says in a dialog's line while nothing is open, made only while it stands there. */
const Idle = (props: { part: (element: HTMLElement) => void; children: JSX.Element }) => {
  const words = resolveChildren(() => props.children);
  return (
    <Show when={words()}>
      <div class="k2-unsaved-idle" ref={props.part}>
        {words()}
      </div>
    </Show>
  );
};

/**
 * The floating bar of a settings form with unsaved changes: the number in a blue circle, "changes open · Discard ·
 * Save", a small white pill at the bottom of its pane, in the middle; on the phone above the safe area. It is there while the
 * draft differs from what is stored and renders nothing otherwise (also on the server). It floats over the page, which
 * goes on behind it to the bottom of its column; scrolled to the end, the last field stands whole above it. The field
 * with the focus does until somebody scrolls away from it, in a long text the line with the caret (unsaved-room.ts).
 * Apart from that nothing moves when it comes or goes. Put it last in the `Pane` of the form.
 *
 * As the foot of a `Dialog`, or standing directly in it, it is the foot's own line instead: 44 px high, 52 px on a
 * phone and a touch screen, with any number of changes and with what `idle` puts there while nothing is open, as long
 * as `saveLabel` is short. After a failed save the reason stands beside the buttons, or on lines above them where it
 * has too little room; the line then grows over the content, and neither the buttons nor what the person reads moves.
 * The field that has the focus is never covered: there the dialog grows down (overlays.tsx).
 *
 * - Speichern runs `onSave`; while it runs the button is busy. A failed save keeps the bar, with a red sign in the
 *   number's place and the reason on a line above the buttons; the bar keeps its width, so Speichern turns Erneut
 *   versuchen around the pointer that pressed it and Verwerfen never comes under it. The reason stays while a retry
 *   runs, so a retry moves neither button.
 * - Verwerfen and Escape go back to the stored values; Escape asks first when more than one change would go. In a dialog
 *   the bar has no Escape: the key is the dialog's.
 * - Leaving the page with changes asks first: a page swap with `Dialog.confirm`, a document load with the browser's
 *   own question.
 */
export const UnsavedBar = <T extends object>(incoming: UnsavedBarProps<T>) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useUnsavedMessages();
  const [saving, setSaving] = createSignal(false);
  // the reason of the bar's own save; the caller's, where it reports one, is the one shown
  const [own, setFailure] = createSignal<string>();
  const failure = () => props.changes?.failure?.() || own();
  const failed = () => {
    const reason = failure();
    return reason ? t().failed({ reason }) : undefined;
  };
  const count = () => (props.changes ? props.changes.count() : (props.draft?.changes() ?? 0));
  const dirty = () => (props.changes ? props.changes.count() > 0 : props.draft?.dirty() === true);
  const shown = createMemo(() => dirty() || saving());
  const locale = useLocale();
  // the width the bar had when its save failed: it keeps it, so the reason takes more lines, never more width, and
  // "Discard" does not come under the pointer that pressed "Save" (#6199)
  const [width, setWidth] = createSignal<number>();
  let bar: HTMLElement | undefined;
  /** What stands in a dialog's line while nothing is open. */
  let quiet: HTMLElement | undefined;
  /** Where the focus was before it reached the bar, to take it back there when the bar leaves. */
  let before: HTMLElement | undefined;
  /** Keeps the room of the bar while the page is measured without it. */
  let hold: (() => void) | undefined;

  /** Whether the bar is the line of a dialog's foot, which has the dialog's width: it stands in the foot itself (v2.css). */
  const docked = () => Boolean(bar?.parentElement?.matches('.k2-dialog > [data-slot="foot"] > .k2-bar > .k2-bar-end'));
  /**
   * The focus never falls to the page when `part` leaves it, whatever took it away: the first of `places` that can take
   * the focus gets it, in a dialog the dialog itself at last.
   */
  const keepFocus = (part: HTMLElement, places: () => (HTMLElement | null | undefined)[]) =>
    onCleanup(() => {
      if (!part.contains(document.activeElement)) return;
      const surface = part.closest<HTMLElement>(".k2-dialog");
      queueMicrotask(() => {
        const now = document.activeElement;
        // somebody has moved it already
        if (now && now !== document.body && now !== surface) return;
        for (const place of [...places(), surface]) {
          if (!place?.isConnected || (surface && !surface.contains(place))) continue;
          // the page stays where the person has it
          place.focus({ preventScroll: true });
          if (document.activeElement === place) return;
        }
      });
    });
  const discard = () => {
    if (props.changes) props.changes.discard();
    else props.draft?.discard();
    setFailure(undefined);
  };
  // the width is kept for a reason the caller reports too, read before the bar is drawn with it
  createComputed(
    on(
      () => Boolean(failure()),
      (now, was) => {
        if (now && !was && bar?.isConnected && !docked()) setWidth(bar.getBoundingClientRect().width);
        else if (now && !was) setWidth(undefined);
      },
    ),
  );
  // and what the bar said itself goes when the caller takes its reason back
  createEffect(
    on(
      () => props.changes?.failure?.(),
      (now, was) => {
        if (!now && was) setFailure(undefined);
      },
    ),
  );
  // The failure stays while a retry runs, so "Erneut versuchen" keeps its words and both buttons their place (#6199).
  // A retry that fails again says so again: the alert comes anew.
  const fail = (error: unknown) => {
    setFailure(undefined);
    setFailure(error instanceof Error ? error.message : String(error));
  };
  const save = async () => {
    if (saving()) return;
    const changes = props.changes;
    if (changes) {
      setSaving(true);
      const reported = changes.failure?.();
      try {
        await changes.save();
        setFailure(undefined);
      } catch (error) {
        fail(error);
        // the caller's reason stands unchanged, so its alert says nothing new: the press is answered here
        const reason = changes.failure?.();
        if (reason && reason === reported) announce(t().failed({ reason }));
      } finally {
        setSaving(false);
      }
      return;
    }
    const draft = props.draft;
    if (!draft) return;
    const sent = draft.value();
    setSaving(true);
    try {
      const stored = await props.onSave?.(sent);
      // the reason belongs to the save before; what is still open was typed while this one ran
      setFailure(undefined);
      // the person stepped back from the step before the save: nothing was stored
      if (stored === false) return;
      draft.saved(stored ?? sent, sent);
    } catch (error) {
      fail(error);
    } finally {
      setSaving(false);
    }
  };

  // while it shows it is the pane's one floating bar: a SelectionBar gives way to the status row
  // (as it is made, also on the server, so the server's picture already shows the one bar)
  const float = useContext(PaneFloatContext);
  createComputed(() => {
    if (shown() && float) onCleanup(float.holdUnsaved());
  });

  // what was said goes with the bar: also when the change was typed back while the save that then failed ran
  createEffect(() => {
    if (!shown()) setFailure(undefined);
  });
  // the bar comes without taking the focus: a screen reader hears it once
  createEffect(
    on(shown, (now, was) => {
      if (now && !was) announce(t().unsaved({ count: count() }));
    }),
  );

  // The room around the bar follows its real height, while it is there, and the field with the focus stands above it.
  // That second part loads on its own, mostly before the first change; without it the last field can still be scrolled
  // above the bar (v2.css).
  const [room, setRoom] = createSignal<typeof import("./unsaved-room")>();
  onMount(() => {
    import("./unsaved-room").then(setRoom, () => {});
  });
  createEffect(() => {
    if (!shown() || !bar) return;
    onCleanup(barsRoom(bar));
    hold = room()?.watchRoom(bar);
  });

  onMount(() => {
    const remember = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || bar?.contains(event.target) || quiet?.contains(event.target)) return;
      before = event.target;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !dirty() || saving()) return;
      if (event.target instanceof Element && event.target.closest(ownedEscape)) return;
      // Where the bar stands decides, not who hears the key first, as the focus may have fallen to the page: in a dialog
      // Escape is the dialog's, which asks before it lets changes go, and what is open above a page closes before.
      if (!bar || bar.closest(".k2-dialog") || coveredForEscape(bar)) return;
      const many = count();
      if (many <= 1) return discard();
      void confirm({ title: t().discardQuestion({ count: many }), confirm: t().discard, danger: true }).then((yes) => {
        if (yes) discard();
      });
    };
    document.addEventListener("focusin", remember);
    document.addEventListener("keydown", escape);
    onCleanup(() => {
      document.removeEventListener("focusin", remember);
      document.removeEventListener("keydown", escape);
    });
    protectUnsavedInput({
      dirty,
      confirm: () => confirm({ title: t().leaveQuestion, description: t().lost({ count: count() }), confirm: t().leave }),
    });
  });

  // In a dialog the last number stands until the save that takes its changes away has ended, so the words keep their place.
  const open = createMemo<number>((last) => (count() === 0 && saving() && docked() ? last : count()), 0);
  // the number as the bar shows it; without one (an app that only says "changed") the words stand alone
  const number = () => (open() > 0 ? barsNumber(open(), locale()) : "");
  /** More than the circle shows: a screen reader reads the exact number. */
  const exact = () => (open() > 9999 ? new Intl.NumberFormat(locale()).format(open()) : "");
  const words = () => (
    <>
      <Show when={number()}>
        <BarsCount value={number()} hidden={exact() !== ""} />
        <Show when={exact()}>
          <span class="k2-hidden-text">{exact()}</span>
        </Show>
      </Show>{" "}
      <span class="k2-unsaved-text">
        <span>{t().open({ count: open() })}</span>
        {/* the room of the longer words, so no button moves from one change to two (v2.css) */}
        <span data-room aria-hidden="true">
          {t().open({ count: 2 })}
        </span>
      </span>
    </>
  );

  return (
    <Show
      when={shown()}
      fallback={
        <Idle
          part={(element) => {
            quiet = element;
            keepFocus(element, () => []);
          }}
        >
          {props.idle}
        </Idle>
      }
    >
      <section
        ref={(element) => {
          bar = element;
          // before it leaves the page, so nothing jumps in between
          onCleanup(() => hold?.());
          keepFocus(element, () => [before, quiet?.querySelector<HTMLElement>(controls)]);
        }}
        class="k2-unsaved"
        data-k2-part="UnsavedBar"
        aria-label={t().region}
        data-failed={failure() ? "" : undefined}
        style={{
          ...barsChars(number()),
          // a bar that comes failed has no width to keep: it takes one that leaves the reason room (on a page; in a
          // dialog the line has the room of the foot, v2.css)
          ...(failure() ? (width() ? { width: `${width()}px` } : { "min-width": "min(400px, calc(100% - 24px))" }) : {}),
        }}
      >
        <Show
          when={failed()}
          fallback={
            <Show when={props.onShow} fallback={words()}>
              <button
                type="button"
                class="k2-unsaved-show"
                aria-label={t().show({ open: `${exact() || number()} ${t().open({ count: open() })}`.trim() })}
                ref={(element) => keepFocus(element, () => [bar?.querySelector<HTMLElement>('.k2-btn[data-variant="primary"]')])}
                onClick={() => props.onShow?.()}
              >
                {words()}
                <Icon name="chevron-right" />
              </button>
            </Show>
          }
        >
          {(reason) => (
            <>
              <BarsFailed />
              <span class="k2-unsaved-why" role="alert" style={{ "--k2-unsaved-signs": `${reason().length}` }}>
                {reason()}
              </span>
            </>
          )}
        </Show>
        <span class="k2-unsaved-acts">
          <Button variant="ghost" disabled={saving()} onClick={discard}>
            {t().discard}
          </Button>
          <Button variant="primary" icon={failure() ? "refresh" : "check"} busy={saving()} onClick={() => void save()}>
            {failure() ? t().retry : (props.saveLabel ?? t().save)}
          </Button>
        </span>
      </section>
    </Show>
  );
};
