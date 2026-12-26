import { MarkdownField } from "@k2b/editor/field";
import { mutation } from "@k2b/stdlib/solid";
import { Notice, Prose, useToast } from "@k2b/ui/v2";
import { batch, createEffect, createSignal, type JSX, onCleanup, Show } from "solid-js";
import { ChangedMeanwhileError, changedMeanwhile } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import { createTypedChange, type Leaving } from "./typed-change";

type Props = {
  itemId: string;
  itemTitle: string;
  value: string | null;
  canEdit: boolean;
  choice?: JSX.Element;
  drafts: Map<string, string>;
  save: (itemId: string, description: string | null, base: string | null, signal: AbortSignal) => Promise<void>;
};

export default function ItemDescription(props: Props) {
  const t = useSpaceMessages();
  return (
    <section class="it-sec it-desc" data-port="" aria-label={t.description}>
      <Show
        when={props.canEdit}
        fallback={
          <>
            <Show when={props.value}>{(value) => <Prose markdown={value()} />}</Show>
            <Show when={props.choice}>
              <span class="it-desc-act">{props.choice}</span>
            </Show>
          </>
        }
      >
        <Show keyed when={props.itemId}>
          {(id) => <DescriptionField {...props} itemId={id} />}
        </Show>
      </Show>
    </section>
  );
}

/** Each item owns its editor history, draft and original text, even when a write finishes after navigation. */
function DescriptionField(props: Props) {
  const t = useSpaceMessages();
  const toast = useToast();
  const { itemId, drafts } = props;
  const key = `description:${itemId}`;
  const baseKey = `base:${key}`;
  const [shown, setShown] = createSignal(props.value);
  const [draft, setDraft] = createSignal(drafts.get(key));
  const [error, setError] = createSignal(drafts.has(key) ? t.descriptionNotSaved : undefined);
  /** Whether the server refused the last save because someone else changed the description. */
  const [refused, setRefused] = createSignal(false);
  /** The text the change started from, or the one the notice named when it was saved over. */
  const [base, setBaseText] = createSignal(drafts.get(baseKey) ?? null);
  const value = () => draft() ?? shown() ?? "";
  const changed = () => changedMeanwhile(base(), shown(), refused());
  const say = () => {
    const state = changed();
    return state === "named"
      ? t.descriptionChangedMeanwhile({ description: shown() ?? "" })
      : state === "unread"
        ? t.descriptionChangedUnread
        : error();
  };
  createEffect(() => setShown(props.value));
  let closed = false;
  onCleanup(() => {
    closed = true;
  });

  const setBase = (text: string | null) => {
    if (text === null) drafts.delete(baseKey);
    else drafts.set(baseKey, text);
    setBaseText(text);
  };
  const change = (text: string) => {
    if (!drafts.has(key)) setBase(shown());
    drafts.set(key, text);
    setDraft(text);
    typed.hold(props.itemTitle);
  };
  const clear = () => {
    drafts.delete(key);
    drafts.delete(baseKey);
    setDraft(undefined);
    setError(undefined);
    setRefused(false);
  };
  type Save = { title: string; next: string | null; expected: string | null };
  const saving = mutation.create<void, Save, Save>({
    onBefore: (intent) => intent,
    mutation: ({ next, expected }, { abortSignal }) => props.save(itemId, next, expected, abortSignal),
    onSuccess: (_, saved) => {
      if (!saved) return;
      setShown(saved.next);
      if ((drafts.get(key)?.trim() ? drafts.get(key) : null) === saved.next) clear();
    },
    onError: (failure, intent) => {
      if (!closed && intent)
        batch(() => {
          setBase(intent.expected);
          setRefused(failure instanceof ChangedMeanwhileError);
          setError(failure.message);
        });
      else toast(t.textNotSaved({ title: intent?.title ?? "", message: failure.message }), { status: "bad", keep: true });
    },
  });
  const typed = createTypedChange<string>((itemTitle, leaving) => save(itemTitle, leaving));
  const save = (title: string, how: Leaving | "retry") => {
    const retry = how === "retry";
    // While the notice stands, only its buttons decide.
    if (saving.loading() || draft() === undefined || (error() && !retry)) return;
    const next = value().trim() ? value() : null;
    if (next === shown() || (!retry && next === base())) return clear();
    if (how === "on" && base() !== shown()) return setError(t.descriptionNotSaved);
    // The notice names any other text than the one the change started from, so Retry replaces it knowingly.
    void saving.mutate({ title, next, expected: retry ? shown() : base() });
  };

  return (
    <>
      <MarkdownField
        quiet
        label={t.description}
        value={value()}
        placeholder={t.addDescription}
        maxLength={5000}
        disabled={saving.loading()}
        onChange={change}
        onBlur={typed.left}
        onSubmit={() => {
          if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        }}
      />
      <Show when={error()}>
        <Notice
          tone="bad"
          deeds={[
            { label: t.retry, icon: "refresh", onClick: () => save(props.itemTitle, "retry") },
            {
              label: t.discard,
              danger: true,
              onClick: () => {
                if (!saving.loading()) clear();
              },
            },
          ]}
        >
          <Show when={changed()} fallback={say()}>
            <span class="it-changed">{say()}</span>
          </Show>
        </Notice>
      </Show>
    </>
  );
}
