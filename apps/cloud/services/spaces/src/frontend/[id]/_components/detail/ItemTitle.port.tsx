import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { Notice, useToast } from "@k2b/ui/v2";
import { createEffect, createSignal, createUniqueId, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { MAX_ITEM_TITLE_LENGTH } from "@/contracts";
import { useSpaceMessages } from "../../messages";

type Save = { itemId: string; base: string; next: string };
/** Why the title is not saved: what to say, and the person's own text while it waits in the title's place. */
type Problem = { say: string; text?: string; retry?: boolean };

/**
 * The name of the open item, changed where it stands: a press on it, or Enter while it has the focus. Enter and leaving
 * it save, Escape brings the old name back. A name that could not be saved keeps its place and says why. The heading
 * itself is the target the focus steps to with J and K, so those keys never write into the name.
 */
export default function ItemTitle(props: {
  itemId: string;
  value: string;
  canEdit: boolean;
  /** Unsaved texts of the detail's items, as the description and the comments keep theirs. */
  drafts: Map<string, string>;
  /** Saves over the name the change started from; rejects with what to say when another one stands there by now. */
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
  const waiting = (): Problem | undefined => {
    const text = props.drafts.get(key(props.itemId));
    return text === undefined ? undefined : { say: t.titleNotSaved, text, retry: true };
  };
  /** The saved name shows at once; the next read of the item takes over. */
  const [shown, setShown] = createSignal(props.value);
  const [problem, setProblem] = createSignal<Problem | undefined>(waiting());
  const text = () => problem()?.text ?? shown();
  /** The name the change started from. */
  let base = props.value;

  // The browser owns the words while they are changed, so they are written into the field only from here.
  const write = () => {
    if (field && field.textContent !== text()) field.textContent = text();
  };
  createEffect(() => setShown(props.value));
  createEffect(
    on(
      () => props.itemId,
      () => {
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
    props.drafts.delete(key(props.itemId));
    settle();
    write();
  };

  const saving = mutations.create<unknown, Save, Save>({
    onBefore: (intent) => intent,
    mutation: ({ itemId, base: expected, next }) => props.save(itemId, next, expected),
    onSuccess: (_, saved) => {
      if (!saved) return;
      if (props.drafts.get(key(saved.itemId)) === saved.next) props.drafts.delete(key(saved.itemId));
      if (closed || saved.itemId !== props.itemId) return;
      setShown(saved.next);
      settle();
    },
    // When the item is no longer open, a toast names it; its text waits in the draft.
    onError: (failure, intent) => {
      if (!intent) return;
      if (closed || intent.itemId !== props.itemId)
        toast(t.textNotSaved({ title: intent.base, message: failure.message }), { status: "bad", keep: true });
      else setProblem({ say: failure.message, text: intent.next, retry: true });
    },
  });
  const store = (next: string) => {
    props.drafts.set(key(props.itemId), next);
    void saving.mutate({ itemId: props.itemId, base, next });
  };
  const retry = () => {
    if (saving.loading()) return;
    // The notice named what stands there by now, so this replaces it knowingly.
    base = shown();
    store(text());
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
    if (next === base) return discard();
    const why = refused(next);
    if (why) {
      if (!next) props.drafts.delete(key(props.itemId));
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
      props.drafts.delete(key(props.itemId));
      setProblem(undefined);
      base = shown();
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
              base = shown();
            }}
            onInput={(event) => props.drafts.set(key(props.itemId), event.currentTarget.textContent ?? "")}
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
              {kept().say}
            </Notice>
          </div>
        )}
      </Show>
    </>
  );
}
