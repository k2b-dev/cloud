import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { Notice, useToast } from "@k2b/ui/v2";
import { batch, createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { MAX_ITEM_TITLE_LENGTH } from "@/contracts";
import { ChangedMeanwhileError, changedMeanwhile } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";

type Save = { itemId: string; base: string; next: string };
/**
 * Why the title is not saved: what to say, the person's own text while it waits in the title's place, and whether the
 * server refused it because someone else changed the title.
 */
type Problem = { say: string; text?: string; retry?: boolean; refused?: boolean };

/**
 * The name of the open item, changed where it stands: a press on it, or Enter while it has the focus. Enter and leaving
 * it save, Escape brings the old name back. A name that could not be saved keeps its place and says why. The heading
 * itself is the target the focus steps to with J and K, so those keys never write into the name.
 */
export default function ItemTitle(props: {
  itemId: string;
  value: string;
  canEdit: boolean;
  /** Unsaved texts of the detail's items with the names they started from, as the description keeps its own. */
  drafts: Map<string, string>;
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
    return text === undefined ? undefined : { say: t.titleNotSaved, text, retry: true };
  };
  /** The saved name shows at once; the next read of the item takes over. */
  const [shown, setShown] = createSignal(props.value);
  const [problem, setProblem] = createSignal<Problem | undefined>(waiting());
  const text = () => problem()?.text ?? shown();
  const startedFrom = () => props.drafts.get(baseKey(props.itemId)) ?? props.value;
  /** The name the change started from, or the one the notice named when it was saved over. */
  const [base, setBase] = createSignal(startedFrom());
  const forget = () => {
    props.drafts.delete(key(props.itemId));
    props.drafts.delete(baseKey(props.itemId));
  };
  const changed = () => {
    const kept = problem();
    return kept?.retry ? changedMeanwhile(base(), shown(), kept.refused === true) : undefined;
  };
  const say = () => {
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
  // Only another item starts anew: a refresh of this one keeps the notice and what it says.
  createEffect(
    on(
      createMemo(() => props.itemId),
      () => {
        setBase(startedFrom());
        setProblem(waiting());
        write();
      },
      { defer: true },
    ),
  );
  createEffect(
    on(text, () => {
      if (document.activeElement !== field) write();
    }),
  );

  /** Ends the notice; a focus inside it goes back to the name. */
  const settle = () => {
    const held = place?.contains(document.activeElement) ?? false;
    setProblem(undefined);
    if (held) heading?.focus({ preventScroll: true });
  };
  const discard = () => {
    // A second press while the first one still saves changes nothing.
    if (saving.loading()) return;
    forget();
    settle();
    write();
  };

  const saving = mutations.create<unknown, Save, Save>({
    onBefore: (intent) => intent,
    mutation: ({ itemId, base: expected, next }) => props.save(itemId, next, expected),
    onSuccess: (_, saved) => {
      if (!saved) return;
      if (props.drafts.get(key(saved.itemId)) === saved.next) {
        props.drafts.delete(key(saved.itemId));
        props.drafts.delete(baseKey(saved.itemId));
      }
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
  const store = (next: string) => {
    props.drafts.set(key(props.itemId), next);
    void saving.mutate({ itemId: props.itemId, base: replaced(), next });
  };
  const retry = () => {
    if (!saving.loading()) store(text());
  };

  /** One line, whatever was pasted. */
  const written = () => (field?.textContent ?? "").replace(/\s+/g, " ").trim();
  const refused = (next: string) =>
    !next ? t.titleEmpty : next.length > MAX_ITEM_TITLE_LENGTH ? t.titleTooLong({ max: MAX_ITEM_TITLE_LENGTH }) : undefined;
  const leave = () => {
    // The window lost the focus, not the name.
    if (!field || document.activeElement === field) return;
    const next = written();
    field.scrollLeft = 0;
    if (next === replaced()) return discard();
    const why = refused(next);
    if (why) {
      if (!next) forget();
      setProblem({ say: why, text: next || undefined });
      return write();
    }
    field.textContent = next;
    store(next);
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
      forget();
      setProblem(undefined);
      setBase(shown());
      write();
      heading.focus({ preventScroll: true });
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
              if (props.drafts.has(key(props.itemId))) return;
              setBase(shown());
              write();
            }}
            onInput={(event) => {
              props.drafts.set(key(props.itemId), event.currentTarget.textContent ?? "");
              props.drafts.set(baseKey(props.itemId), base());
            }}
            onBlur={leave}
          />
        </Show>
      </h2>
      <Show when={props.canEdit && problem()}>
        {(kept) => (
          <div ref={place} id={note} class="it-h1-note">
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
              <Show when={changed()} fallback={say()}>
                <span class="it-changed">{say()}</span>
              </Show>
            </Notice>
          </div>
        )}
      </Show>
    </>
  );
}
