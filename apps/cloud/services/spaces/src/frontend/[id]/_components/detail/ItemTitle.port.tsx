import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { Notice, useToast } from "@k2b/ui/v2";
import { batch, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { MAX_ITEM_TITLE_LENGTH } from "@/contracts";
import { ChangedMeanwhileError, changedMeanwhile } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import type { ItemDrafts } from "./item-drafts";
import { createTypedChange } from "./typed-change";

type Save = { itemId: string; base: string; next: string };
/**
 * Why the title is not saved: what to say, the person's own text while it waits in the title's place, and whether the
 * server refused it because someone else changed the title. `unconfirmed`: an earlier page left before the answer, so
 * nobody knows whether it was saved.
 */
type Problem = { say: string; text?: string; retry?: boolean; refused?: boolean; unconfirmed?: boolean };

/**
 * The name of the open item, changed where it stands: a press on it, or Enter while it has the focus. Enter and leaving
 * it save, Escape brings the old name back. A name that could not be saved keeps its place and says why. The buttons of
 * that notice belong to the change: going to them saves nothing, only going on from there does. The heading itself is
 * the target the focus steps to with J and K, so those keys never write into the name.
 */
export default function ItemTitle(props: {
  itemId: string;
  value: string;
  canEdit: boolean;
  /** Unsaved texts of the detail's items with the names they started from, as the description keeps its own. */
  drafts: ItemDrafts;
  /** The draft that an earlier page left and that came back just now. */
  restored: string | undefined;
  /** Saves over `expected`; rejects with a `ChangedMeanwhileError` when another name stands there by now. */
  save: (itemId: string, title: string, expected: string) => Promise<unknown>;
}) {
  const t = useSpaceMessages();
  const toast = useToast();
  const note = createUniqueId();
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  let heading: HTMLHeadingElement | undefined;
  let field: HTMLSpanElement | undefined;
  let place: HTMLDivElement | undefined;
  const key = (itemId: string) => `title:${itemId}`;
  const baseKey = (itemId: string) => `base:${key(itemId)}`;
  const waiting = (): Problem | undefined => {
    const text = props.drafts.get(key(props.itemId));
    return text === undefined
      ? undefined
      : { say: t.titleNotSaved, text, retry: true, unconfirmed: props.drafts.unconfirmed.has(key(props.itemId)) };
  };
  /** The saved name shows at once; the next read of the item takes over. */
  const [shown, setShown] = createSignal(props.value);
  const [problem, setProblem] = createSignal<Problem | undefined>(waiting());
  const text = () => problem()?.text ?? shown();
  const startedFrom = () => props.drafts.get(baseKey(props.itemId)) ?? props.value;
  /** The name the change started from, or the one the notice named when it was saved over. */
  const [base, setBase] = createSignal(startedFrom());
  const forget = (itemId = props.itemId) => {
    props.drafts.delete(key(itemId));
    props.drafts.delete(baseKey(itemId));
  };
  const changed = () => {
    const kept = problem();
    return kept?.retry ? changedMeanwhile(base(), shown(), kept.refused === true) : undefined;
  };
  const say = () => {
    if (problem()?.unconfirmed) return t.titleLeft({ title: shown() });
    const state = changed();
    return state === "named" ? t.titleChangedMeanwhile({ title: shown() }) : state === "unread" ? t.titleChangedUnread : problem()?.say;
  };
  /** The name a save may replace: another one than the change started from only when the notice names it. */
  const replaced = () => (changed() === "named" ? shown() : base());

  // The browser owns the words while they are changed, so they are written into the field only from here.
  const write = () => {
    if (field && field.textContent !== text()) field.textContent = text();
  };
  createEffect(() => setShown(props.value));
  // The words are the saved name by now: the save of an earlier page arrived late, or someone else wrote the same.
  createEffect(
    on(shown, (name) => {
      if (saving.loading() || !problem()?.retry || props.drafts.get(key(props.itemId)) !== name) return;
      forget();
      settle();
      setBase(name);
    }),
  );
  /** Takes up the draft of the item that waits. */
  const takeUp = () => {
    setBase(startedFrom());
    setProblem(waiting());
    write();
  };
  // Only another item starts anew: a refresh of this one keeps the notice and what it says.
  createEffect(
    on(
      createMemo(() => props.itemId),
      () => {
        typed.settle();
        takeUp();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      () => props.restored,
      (restored) => {
        if (restored !== key(props.itemId)) return;
        typed.drop();
        takeUp();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(text, () => {
      if (document.activeElement !== field) write();
    }),
  );

  /** The open change, while the focus is in the title or in its notice. Going on to anything else saves it. */
  const typed = createTypedChange<Save>((change, leaving) => (leaving === "gone" ? flush(change) : commit()));
  const inNotice = (target: EventTarget | null) => target instanceof Node && (place?.contains(target) ?? false);

  /** Ends the notice; a focus inside it goes back to the name. */
  const settle = () => {
    const held = inNotice(document.activeElement);
    setProblem(undefined);
    if (held) heading?.focus({ preventScroll: true });
  };
  /** Back to the saved name, also from inside the field or the notice. */
  const discard = () => {
    // A second press while the first one still saves changes nothing.
    if (saving.loading()) return;
    typed.drop();
    const writing = document.activeElement === field;
    forget();
    settle();
    setBase(shown());
    write();
    if (writing) heading?.focus({ preventScroll: true });
  };

  const saving = mutations.create<unknown, Save, Save>({
    onBefore: (intent) => intent,
    mutation: ({ itemId, base: expected, next }) => props.save(itemId, next, expected),
    onSuccess: (_, saved) => {
      if (!saved) return;
      if (props.drafts.get(key(saved.itemId)) === saved.next) forget(saved.itemId);
      if (closed || saved.itemId !== props.itemId) return;
      setShown(saved.next);
      settle();
    },
    // When the item is no longer open, a toast names it; its text waits in the draft.
    onError: (failure, intent) => {
      if (!intent) return;
      props.drafts.set(baseKey(intent.itemId), intent.base);
      if (closed || intent.itemId !== props.itemId)
        toast(t.textNotSaved({ title: intent.base, message: failure.message }), { status: "bad", keep: true });
      else
        batch(() => {
          setBase(intent.base);
          setProblem({ say: failure.message, text: intent.next, retry: true, refused: failure instanceof ChangedMeanwhileError });
        });
    },
  });
  const store = (intent: Save) => {
    props.drafts.set(key(intent.itemId), intent.next);
    void saving.mutate(intent);
  };

  /** One line, whatever was pasted. */
  const written = () => (field?.textContent ?? "").replace(/\s+/g, " ").trim();
  const refused = (next: string) =>
    !next ? t.titleEmpty : next.length > MAX_ITEM_TITLE_LENGTH ? t.titleTooLong({ max: MAX_ITEM_TITLE_LENGTH }) : undefined;
  /** Saves the words in the field, or says why they cannot be saved. */
  const commit = () => {
    typed.drop();
    if (!field) return;
    const next = written();
    if (next === replaced()) return discard();
    const why = refused(next);
    if (why) {
      const held = inNotice(document.activeElement);
      if (next) wait({ itemId: props.itemId, base: replaced(), next });
      else forget();
      setProblem({ say: why, text: next || undefined });
      write();
      if (held) heading?.focus({ preventScroll: true });
      return;
    }
    field.textContent = next;
    store({ itemId: props.itemId, base: replaced(), next });
  };
  const track = () => typed.hold({ itemId: props.itemId, base: replaced(), next: written() });
  const leave = (event: FocusEvent) => {
    // The window lost the focus, not the name; or the item closed, which saved the change already.
    if (closed || !field || document.activeElement === field) return;
    field.scrollLeft = 0;
    if (!inNotice(event.relatedTarget)) typed.left();
  };
  const retry = () => {
    if (saving.loading()) return;
    // Leaving the field saves, as Enter does.
    if (document.activeElement === field) heading?.focus({ preventScroll: true });
    else commit();
  };
  /** The words cannot be saved as they are. They wait for the person, also beyond this page. */
  const wait = (intent: Save) => {
    props.drafts.set(key(intent.itemId), intent.next);
    props.drafts.set(baseKey(intent.itemId), intent.base);
    props.drafts.keep(key(intent.itemId), { itemId: intent.itemId, itemTitle: intent.base, text: intent.next, base: intent.base });
  };
  /** The item or the page goes before the focus left the name. */
  const flush = (intent: Save) => {
    if (!intent.next || intent.next === intent.base) return forget(intent.itemId);
    const why = refused(intent.next);
    if (!why) return store(intent);
    wait(intent);
    toast(t.textNotSaved({ title: intent.base, message: why }), { status: "bad" });
  };
  const press = (event: KeyboardEvent) => {
    if (isComposingKey(event) || !field || !heading) return;
    if (event.target === heading) {
      if (event.key !== "Enter") return;
      event.preventDefault();
      field.focus();
      window.getSelection()?.selectAllChildren(field);
      window.getSelection()?.collapseToEnd();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const why = refused(written());
      if (why) setProblem({ say: why, text: problem()?.text });
      else heading.focus({ preventScroll: true });
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      discard();
    }
  };
  // Escape ends the change before the detail hears it and closes.
  onMount(() =>
    heading?.addEventListener("keydown", (event) => {
      if (props.canEdit) press(event);
    }),
  );

  return (
    <>
      {/* Its name is what it says; the field inside is called "Title". */}
      <h2
        ref={heading}
        class="it-h1"
        data-port=""
        title={props.canEdit ? text() : props.value}
        tabIndex={-1}
        aria-label={props.canEdit ? text() : undefined}
      >
        <Show when={props.canEdit} fallback={props.value}>
          <span
            ref={field}
            class="it-h1-edit"
            role="textbox"
            contenteditable={saving.loading() ? "false" : "plaintext-only"}
            aria-label={t.title}
            aria-busy={saving.loading() || undefined}
            aria-invalid={problem() ? "true" : undefined}
            aria-describedby={problem() ? note : undefined}
            enterkeyhint="done"
            textContent={untrack(text)}
            onFocus={() => {
              // Also when the window gets the focus back: words already written keep the name they started from.
              if (!props.drafts.has(key(props.itemId))) {
                setBase(shown());
                write();
              }
              track();
            }}
            onInput={(event) => {
              props.drafts.set(key(props.itemId), event.currentTarget.textContent ?? "");
              props.drafts.set(baseKey(props.itemId), base());
              track();
            }}
            onBlur={leave}
          />
        </Show>
      </h2>
      <Show when={props.canEdit && problem()}>
        {(kept) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: the buttons inside take the press and the keys; the wrapper only follows the focus.
          <div
            ref={place}
            id={note}
            class="it-h1-note"
            onMouseDown={(event) => {
              // A press on a button leaves the focus where the change is. Safari would give it to nothing at all, which
              // looks like leaving the title.
              if (typed.holds() && event.target instanceof Element && event.target.closest("button")) event.preventDefault();
            }}
            onFocusOut={(event) => {
              const stays = inNotice(document.activeElement) || inNotice(event.relatedTarget) || event.relatedTarget === field;
              if (!stays) typed.left();
            }}
          >
            <Notice
              tone="bad"
              deeds={
                kept().text === undefined
                  ? undefined
                  : kept().retry
                    ? [
                        { label: t.retry, icon: "refresh", onClick: retry },
                        { label: t.discard, danger: true, onClick: discard },
                      ]
                    : [{ label: t.discard, danger: true, onClick: discard }]
              }
            >
              <Show when={kept().unconfirmed || changed()} fallback={say()}>
                <span class="it-changed">{say()}</span>
              </Show>
            </Notice>
          </div>
        )}
      </Show>
    </>
  );
}
