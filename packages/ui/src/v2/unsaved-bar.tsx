import { protectUnsavedInput } from "@k2b/ssr/nav";
import { createEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { announce } from "./announce";
import { Button } from "./button";
import type { Draft } from "./draft";
import { Dot } from "./marks";
import { confirm } from "./overlays";
import { useUnsavedMessages } from "./unsaved-messages";

export type UnsavedBarProps<T extends object> = {
  /** The form's values against what is stored (`createDraft`). */
  draft: Draft<T>;
  /**
   * Stores the values and resolves with what is stored now, or with nothing when that is what was sent. A save that
   * throws keeps the bar with the error's message and "Erneut versuchen".
   */
  onSave: (value: T) => Promise<T | undefined | void | false> | T | undefined | void | false;
  /**
   * The words of the save button when saving takes a step first, such as "Vorschau" for a change that is checked in
   * a dialog before it is stored. `onSave` then resolves `false` when the person steps back: the draft stays as it is.
   */
  saveLabel?: string;
};

/** What Escape belongs to before the bar: an open dialog, menu, list or a control that holds something open. */
const ownedEscape = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-expanded="true"]';

/**
 * The floating bar of a settings form with unsaved changes (look rule 12): "1 Änderung nicht gespeichert · Verwerfen ·
 * Speichern", light with a warning dot, at
 * the bottom of its pane, in the middle; on the phone across the pane, above the safe area. It is there while the
 * draft differs from what is stored, renders nothing otherwise (also on the server), and stands at the end of the
 * pane's column, so it covers no last row and nothing moves when it comes. Put it last in the `Pane` of the form.
 *
 * - Speichern runs `onSave`; while it runs the button is busy. A failed save keeps the bar with the reason.
 * - Verwerfen and Escape go back to the stored values; Escape asks first when more than one change would go.
 * - Leaving the page with changes asks first: a page swap with `Dialog.confirm`, a document load with the browser's
 *   own question.
 */
export const UnsavedBar = <T extends object>(props: UnsavedBarProps<T>) => {
  const t = useUnsavedMessages();
  const [saving, setSaving] = createSignal(false);
  const [failure, setFailure] = createSignal<string>();
  const shown = () => props.draft.dirty() || saving();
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
      props.draft.discard();
      setFailure(undefined);
    });
  const save = async () => {
    if (saving()) return;
    const sent = props.draft.value();
    setSaving(true);
    setFailure(undefined);
    try {
      const stored = await props.onSave(sent);
      // the person stepped back from the step before the save: nothing was stored
      if (stored === false) return;
      leaving(() => {
        props.draft.saved(stored ?? sent, sent);
        setSaving(false);
      });
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
    }
  };

  // what was said goes with the changes that caused it
  createEffect(() => {
    if (!props.draft.dirty()) setFailure(undefined);
  });
  // the bar comes without taking the focus: a screen reader hears it once
  createEffect(
    on(shown, (now, was) => {
      if (now && !was) announce(t().unsaved({ count: props.draft.changes() }));
    }),
  );

  onMount(() => {
    const remember = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && !bar?.contains(event.target)) before = event.target;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !props.draft.dirty() || saving()) return;
      if (event.target instanceof Element && event.target.closest(ownedEscape)) return;
      const count = props.draft.changes();
      if (count <= 1) return discard();
      void confirm({ title: t().discardQuestion({ count }), confirm: t().discard }).then((yes) => {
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
      dirty: () => props.draft.dirty(),
      confirm: () => confirm({ title: t().leaveQuestion, description: t().lost({ count: props.draft.changes() }), confirm: t().leave }),
    });
  });

  return (
    <Show when={shown()}>
      <section ref={bar} class="k2-unsaved" data-k2-part="UnsavedBar" aria-label={t().region} data-failed={failure() ? "" : undefined}>
        {/* a warning dot, red once a save failed */}
        <Dot status={failure() ? "bad" : "warn"} />
        <span class="k2-unsaved-text" role={failure() ? "alert" : undefined}>
          <Show
            when={failure()}
            fallback={
              <>
                <b>{t().changes({ count: props.draft.changes() })}</b>
                {/* where it does not fit beside the count, the bar shows the count alone (v2.css) */}
                <span class="k2-unsaved-more"> {t().notSaved}</span>
              </>
            }
          >
            {(reason) => t().failed({ reason: reason() })}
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
