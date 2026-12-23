import { mutation as mutations } from "@k2b/stdlib/solid";
import { Button, Prose, useToast } from "@k2b/ui/v2";
import { createEffect, createSignal, type JSX, on, onCleanup, Show } from "solid-js";
import { useSpaceMessages } from "../../messages";
import MarkdownEdit, { returnFocus } from "./MarkdownEdit.port";

/** The length the API takes for a description. */
const MAX_DESCRIPTION = 5000;

/**
 * The description, read as text and edited in the same place: a press on it, or the pencil that shows with the pointer
 * or the focus. Without one, writers get the button that starts it. An unsaved text stays with the item in `drafts`.
 */
export default function ItemDescription(props: {
  itemId: string;
  /** The item's name, for a text that fails after the person went on to another item. */
  itemTitle: string;
  value: string | null;
  canEdit: boolean;
  /** In place of the pencil, for a text that belongs to one event or to its whole series: the choice comes first. */
  choice?: JSX.Element;
  drafts: Map<string, string>;
  save: (description: string | null) => Promise<unknown>;
}) {
  const t = useSpaceMessages();
  const toast = useToast();
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  let root: HTMLElement | undefined;
  const key = () => `description:${props.itemId}`;
  /** The saved text shows at once; the next read of the item takes over. */
  const [shown, setShown] = createSignal(props.value ?? "");
  createEffect(() => setShown(props.value ?? ""));
  const [text, setText] = createSignal(props.drafts.get(key()) ?? "");
  const [editing, setEditing] = createSignal(props.drafts.has(key()));
  let started = false;
  createEffect(
    on(
      () => props.itemId,
      () => {
        started = false;
        setText(props.drafts.get(key()) ?? "");
        setEditing(props.drafts.has(key()));
      },
      { defer: true },
    ),
  );
  const [error, setError] = createSignal<string>();
  const begin = () => {
    started = true;
    setError(undefined);
    setText(shown());
    setEditing(true);
  };
  const end = () => {
    props.drafts.delete(key());
    setEditing(false);
    returnFocus(() => root, "button");
  };
  type Save = { itemId: string; title: string; next: string };
  const saving = mutations.create<unknown, Save, Save>({
    onBefore: (intent) => intent,
    mutation: ({ next }) => props.save(next || null),
    onSuccess: (_, saved) => {
      props.drafts.delete(`description:${saved?.itemId}`);
      if (closed || saved?.itemId !== props.itemId) return;
      setShown(saved.next);
      end();
    },
    // A failure stays under the text. When the item is no longer open, a toast names it; its text waits in the draft.
    onError: (failure, intent) =>
      closed
        ? toast(t.textNotSaved({ title: intent?.title ?? "", message: failure.message }), { status: "bad", keep: true })
        : setError(failure.message),
  });
  const save = () => {
    const next = text().trim();
    if (next === shown().trim()) return end();
    setError(undefined);
    void saving.mutate({ itemId: props.itemId, title: props.itemTitle, next });
  };
  /** A press on the words edits them; a link opens, and a selection stays a selection. */
  const press = (event: MouseEvent) => {
    if (!props.canEdit || !(event.target instanceof Element) || event.target.closest("a, button, input, summary, [popover]")) return;
    if (!window.getSelection()?.isCollapsed) return;
    begin();
  };
  return (
    <section ref={root} class="it-sec it-desc" data-port="" aria-label={t.description}>
      <Show
        when={editing() && props.canEdit}
        fallback={
          <Show
            when={shown()}
            fallback={
              <Show when={props.canEdit}>
                <div class="it-adds">
                  <Button variant="text" icon="align-left" onClick={begin}>
                    {t.addDescription}
                  </Button>
                </div>
              </Show>
            }
          >
            <div
              // The pencil is the same way in for the keyboard.
              ref={(element) => element.addEventListener("click", press)}
              class="it-desc-read"
              classList={{ "it-can": props.canEdit }}
            >
              <Prose markdown={shown()} />
              <Show when={props.canEdit || props.choice}>
                <span class="it-desc-act">
                  {props.choice ?? <Button variant="ghost" icon="pencil" label={t.editDescription} onClick={begin} />}
                </span>
              </Show>
            </div>
          </Show>
        }
      >
        <MarkdownEdit
          started={started}
          label={t.description}
          value={text()}
          original={shown()}
          rows={6}
          maxLength={MAX_DESCRIPTION}
          save={t.save}
          busy={saving.loading()}
          error={error()}
          onChange={(value) => {
            setText(value);
            props.drafts.set(key(), value);
          }}
          onSave={save}
          onCancel={end}
        />
      </Show>
    </section>
  );
}
