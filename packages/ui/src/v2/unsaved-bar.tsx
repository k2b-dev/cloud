import { protectUnsavedInput } from "@k2b/ssr/nav";
import { type Accessor, createComputed, createEffect, createSignal, on, onCleanup, onMount, Show, useContext } from "solid-js";
import { useLocale } from "../intl/locale";
import { announce } from "./announce";
import { BarsCount, BarsFailed, barsChars, barsNumber, barsRoom } from "./bars-count";
import { Button } from "./button";
import type { Draft } from "./draft";
import { confirm } from "./overlays";
import { PaneFloatContext } from "./pane-float";
import { safeProps } from "./safe-props";
import { useUnsavedMessages } from "./unsaved-messages";
import { type UnsavedRoom, watchUnsavedRoom } from "./unsaved-room";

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
   */
  saveLabel?: string;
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

/**
 * The floating bar of a settings form with unsaved changes: the number in a blue circle, "changes open · Discard ·
 * Save", a small white pill at the bottom of its pane, in the middle; on the phone above the safe area. It is there while the
 * draft differs from what is stored and renders nothing otherwise (also on the server). It floats over the page, which
 * goes on behind it to the bottom of its column; scrolled to the end, the last field stands whole above it. The field
 * with the focus always does, in a long text the line with the caret (unsaved-room.ts). Apart from that nothing moves
 * when it comes or goes. Put it last in the `Pane` of the form.
 *
 * - Speichern runs `onSave`; while it runs the button is busy. A failed save keeps the bar, with a red sign in the
 *   number's place and the reason on a line above the buttons; the bar keeps its width, so Speichern turns Erneut
 *   versuchen around the pointer that pressed it and Verwerfen never comes under it. The reason stays while a retry
 *   runs, so a retry moves neither button.
 * - Verwerfen and Escape go back to the stored values; Escape asks first when more than one change would go.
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
  const shown = () => dirty() || saving();
  const locale = useLocale();
  // the width the bar had when its save failed: it keeps it, so the reason takes more lines, never more width, and
  // "Discard" does not come under the pointer that pressed "Save" (#6199)
  const [width, setWidth] = createSignal<number>();
  let bar: HTMLElement | undefined;
  /** Where the focus was before it reached the bar, to take it back there when the bar leaves. */
  let before: HTMLElement | undefined;
  /** The field with the focus, also while a list or a calendar that opened at it has it. */
  let field: HTMLElement | undefined;
  /** Whether a pointer is down: the page never moves under it. */
  let pressed = false;
  let room: UnsavedRoom | undefined;

  /** Runs `change`, which may take the bar away: the focus it held goes back to where it was before. */
  const leaving = (change: () => void) => {
    const held = bar?.contains(document.activeElement) === true;
    change();
    // the page stays where the person has it
    if (held && !bar?.isConnected && before?.isConnected) before.focus({ preventScroll: true });
  };
  const discard = () =>
    leaving(() => {
      if (props.changes) props.changes.discard();
      else props.draft?.discard();
      setFailure(undefined);
    });
  // the width is kept for a reason the caller reports too, read before the bar is drawn with it
  createComputed(
    on(
      () => Boolean(failure()),
      (now, was) => {
        if (now && !was && bar?.isConnected) setWidth(bar.getBoundingClientRect().width);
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
        leaving(() => setSaving(false));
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
      leaving(() => {
        draft.saved(stored ?? sent, sent);
        setSaving(false);
      });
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

  // the room around the bar follows its real height, while it is there, and the field with the focus stands above it
  createEffect(() => {
    if (!shown() || !bar) return;
    onCleanup(barsRoom(bar));
    const watch = watchUnsavedRoom(
      bar,
      () => field,
      () => pressed,
    );
    room = watch;
    onCleanup(watch.stop);
  });

  onMount(() => {
    const remember = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return;
      if (!bar?.contains(event.target)) before = event.target;
      if (!event.target.closest("[popover]")) field = event.target;
    };
    if (document.activeElement instanceof HTMLElement) field = document.activeElement;
    const press = (event: PointerEvent) => {
      pressed = event.type === "pointerdown";
    };
    const presses = ["pointerdown", "pointerup", "pointercancel"] as const;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !dirty() || saving()) return;
      if (event.target instanceof Element && event.target.closest(ownedEscape)) return;
      const many = count();
      if (many <= 1) return discard();
      void confirm({ title: t().discardQuestion({ count: many }), confirm: t().discard, danger: true }).then((yes) => {
        if (yes) discard();
      });
    };
    document.addEventListener("focusin", remember, true);
    document.addEventListener("keydown", escape);
    for (const type of presses) document.addEventListener(type, press, true);
    onCleanup(() => {
      for (const type of presses) document.removeEventListener(type, press, true);
      document.removeEventListener("focusin", remember, true);
      document.removeEventListener("keydown", escape);
    });
    protectUnsavedInput({
      dirty,
      confirm: () => confirm({ title: t().leaveQuestion, description: t().lost({ count: count() }), confirm: t().leave }),
    });
  });

  // the number as the bar shows it; without one (an app that only says "changed") the words stand alone
  const number = () => (count() > 0 ? barsNumber(count(), locale()) : "");
  /** More than the circle shows: a screen reader reads the exact number. */
  const exact = () => (count() > 9999 ? new Intl.NumberFormat(locale()).format(count()) : "");

  return (
    <Show when={shown()}>
      <section
        ref={(element) => {
          bar = element;
          // before it leaves the page, so nothing jumps in between
          onCleanup(() => room?.hold());
        }}
        class="k2-unsaved"
        data-k2-part="UnsavedBar"
        aria-label={t().region}
        data-failed={failure() ? "" : undefined}
        style={{
          ...barsChars(number()),
          // a bar that comes failed has no width to keep: it takes one that leaves the reason room
          ...(failure() ? (width() ? { width: `${width()}px` } : { "min-width": "min(400px, calc(100% - 24px))" }) : {}),
        }}
      >
        <Show
          when={failed()}
          fallback={
            <>
              <Show when={number()}>
                <BarsCount value={number()} hidden={exact() !== ""} />
                <Show when={exact()}>
                  <span class="k2-hidden-text">{exact()}</span>
                </Show>
              </Show>{" "}
              <span class="k2-unsaved-text">
                <span>{t().open({ count: count() })}</span>
                {/* the room of the longer words, so no button moves from one change to two (v2.css) */}
                <span data-room aria-hidden="true">
                  {t().open({ count: 2 })}
                </span>
              </span>
            </>
          }
        >
          {(reason) => (
            <>
              <BarsFailed />
              <span class="k2-unsaved-why" role="alert">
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
