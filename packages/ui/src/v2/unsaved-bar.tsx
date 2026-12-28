import { protectUnsavedInput } from "@k2b/ssr/nav";
import { type Accessor, createComputed, createEffect, createSignal, on, onCleanup, onMount, Show, useContext } from "solid-js";
import { announce } from "./announce";
import { usePopover } from "./behavior/overlays";
import { Button } from "./button";
import { Text } from "./content";
import type { Draft } from "./draft";
import { Dot } from "./marks";
import { confirm } from "./overlays";
import { PaneFloatContext } from "./pane-float";
import { usePhone } from "./phone";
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
 * The floating bar of a settings form with unsaved changes (look rule 12): "1 Änderung nicht gespeichert · Verwerfen ·
 * Speichern", light with a warning dot, at
 * the bottom of its pane, in the middle; on the phone across the pane, above the safe area. It is there while the
 * draft differs from what is stored and renders nothing otherwise (also on the server). While it shows, the pane keeps
 * a room of its own at its bottom and its column ends above it, so the bar covers no field, scrolled or not, and
 * nothing moves when it comes. Put it last in the `Pane` of the form.
 *
 * - Speichern runs `onSave`; while it runs the button is busy. A failed save keeps the bar with the reason in the room of
 *   the count (cut there, whole in the alert, and a press or tap on it shows it whole): Speichern turns Erneut versuchen
 *   around the pointer that pressed it, and Verwerfen never comes under it. The reason stays while a retry runs, so a
 *   retry moves neither button.
 * - Verwerfen and Escape go back to the stored values; Escape asks first when more than one change would go.
 * - Leaving the page with changes asks first: a page swap with `Dialog.confirm`, a document load with the browser's
 *   own question.
 */
export const UnsavedBar = <T extends object>(incoming: UnsavedBarProps<T>) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useUnsavedMessages();
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createSignal<string>();
  const failed = () => {
    const reason = failure();
    return reason ? t().failed({ reason }) : undefined;
  };
  const count = () => (props.changes ? props.changes.count() : (props.draft?.changes() ?? 0));
  const dirty = () => (props.changes ? props.changes.count() > 0 : props.draft?.dirty() === true);
  const shown = () => dirty() || saving();
  // the whole reason behind its cut words, also where no pointer can rest on them: a panel above them, on the phone a
  // sheet
  const phone = usePhone();
  const reason = usePopover(() => ({ presentation: phone() ? "sheet" : "popover" }));
  let bar: HTMLElement | undefined;
  /** Where the focus was before it reached the bar, to take it back there when the bar leaves. */
  let before: HTMLElement | undefined;

  /** Runs `change`, which may take the bar away: the focus it held goes back to where it was before. */
  const leaving = (change: () => void) => {
    const held = bar?.contains(document.activeElement) === true;
    change();
    if (held && !bar?.isConnected && before?.isConnected) before.focus();
  };
  const discard = () =>
    leaving(() => {
      if (props.changes) props.changes.discard();
      else props.draft?.discard();
      setFailure(undefined);
    });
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
      try {
        await changes.save();
        setFailure(undefined);
        leaving(() => setSaving(false));
      } catch (error) {
        fail(error);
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

  onMount(() => {
    const remember = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && !bar?.contains(event.target)) before = event.target;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !dirty() || saving()) return;
      if (event.target instanceof Element && event.target.closest(ownedEscape)) return;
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

  return (
    <Show when={shown()}>
      <section ref={bar} class="k2-unsaved" data-k2-part="UnsavedBar" aria-label={t().region} data-failed={failure() ? "" : undefined}>
        {/* a warning dot, red once a save failed */}
        <Dot status={failure() ? "bad" : "warn"} />
        {/* The count holds the bar's width also under a failure: the reason takes its room and is cut there, so
            Verwerfen never comes under the pointer that pressed Speichern (#6199, v2.css). Its cut words open the whole
            reason, by a press or a tap, as plain words without a frame in the place they stand. */}
        <span class="k2-unsaved-text">
          <b>{t().changes({ count: count() })}</b>
          {/* where it does not fit beside the count, the bar shows the count alone (v2.css) */}
          <span class="k2-unsaved-more"> {t().notSaved}</span>
          <Show when={failed()}>
            {(text) => (
              // the alert holds the button (an alert inside it would leave the button without its name), the panel
              // stands beside it, so opening it says nothing twice
              <>
                <span class="k2-unsaved-why" role="alert">
                  <reason.Trigger class="k2-unsaved-reason">{text()}</reason.Trigger>
                </span>
                <reason.Popup class="k2-pop" data-k2-part="Popover" side="top" sideOffset={8} collisionPadding={8}>
                  <div class="k2-pop-body">
                    <Text>{text()}</Text>
                  </div>
                </reason.Popup>
              </>
            )}
          </Show>
        </span>
        <Button variant="ghost" disabled={saving()} onClick={discard}>
          {t().discard}
        </Button>
        <Button variant="primary" busy={saving()} onClick={() => void save()}>
          {failure() ? t().retry : (props.saveLabel ?? t().save)}
        </Button>
      </section>
    </Show>
  );
};
