import { MarkdownField } from "@k2b/editor/field";
import { mutation } from "@k2b/stdlib/solid";
import { Notice, Prose, useToast } from "@k2b/ui/v2";
import { batch, createEffect, createSignal, type JSX, on, onCleanup, Show } from "solid-js";
import { ChangedMeanwhileError, changedMeanwhile } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import type { ItemDrafts } from "./item-drafts";
import { createTypedChange, type Leaving } from "./typed-change";

type Props = {
  itemId: string;
  itemTitle: string;
  value: string | null;
  canEdit: boolean;
  choice?: JSX.Element;
  drafts: ItemDrafts;
  /** The draft that an earlier page left and that came back just now. */
  restored: string | undefined;
  save: (change: DescriptionChange, signal: AbortSignal) => Promise<void>;
};
/** A new description over the one it is to replace. `itemTitle` names the item in a message once it is closed. */
export type DescriptionChange = { itemId: string; itemTitle: string; text: string | null; base: string | null };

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
  /** An earlier page left before the answer, so nobody knows whether the text was saved. */
  const [unconfirmed, setUnconfirmed] = createSignal(drafts.unconfirmed.has(key));
  /** The text the change started from, or the one the notice named when it was saved over. */
  const [base, setBaseText] = createSignal(drafts.get(baseKey) ?? null);
  const value = () => draft() ?? shown() ?? "";
  const changed = () => changedMeanwhile(base(), shown(), refused());
  const say = () => {
    if (unconfirmed()) return t.descriptionLeft({ description: shown() ?? "" });
    const state = changed();
    return state === "named"
      ? t.descriptionChangedMeanwhile({ description: shown() ?? "" })
      : state === "unread"
        ? t.descriptionChangedUnread
        : error();
  };
  createEffect(() => setShown(props.value));
  // The words are the saved text by now: the save of an earlier page arrived late, or someone else wrote the same.
  createEffect(
    on(shown, (text) => {
      if (error() && !saving.loading() && draft() === (text ?? "")) clear();
    }),
  );
  createEffect(
    on(
      () => props.restored,
      (restored) => {
        if (restored !== key) return;
        setBaseText(drafts.get(baseKey) ?? null);
        setDraft(drafts.get(key));
        setUnconfirmed(drafts.unconfirmed.has(key));
        setError(t.descriptionNotSaved);
      },
      { defer: true },
    ),
  );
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
    setUnconfirmed(false);
  };
  const save = props.save;
  const saving = mutation.create<void, DescriptionChange, DescriptionChange>({
    onBefore: (intent) => intent,
    mutation: (intent, { abortSignal }) => save(intent, abortSignal),
    onSuccess: (_, saved) => {
      if (!saved) return;
      setShown(saved.text);
      if ((drafts.get(key)?.trim() ? drafts.get(key) : null) === saved.text) clear();
    },
    onError: (failure, intent) => {
      if (!closed && intent)
        batch(() => {
          setBase(intent.base);
          setRefused(failure instanceof ChangedMeanwhileError);
          setUnconfirmed(false);
          setError(failure.message);
        });
      else toast(t.textNotSaved({ title: intent?.itemTitle ?? "", message: failure.message }), { status: "bad", keep: true });
    },
  });
  const typed = createTypedChange<string>((itemTitle, leaving) => commit(itemTitle, leaving));
  const commit = (itemTitle: string, how: Leaving | "retry") => {
    const retry = how === "retry";
    if (saving.loading() || draft() === undefined) return;
    const next = value().trim() ? value() : null;
    if (next === shown() || (!retry && next === base())) return clear();
    const intent = { itemId, itemTitle, text: next, base: base() };
    // While the notice stands, only its buttons decide. The words wait, also beyond this page.
    if (error() && !retry) return drafts.keep(key, intent);
    if (how === "on" && base() !== shown()) {
      drafts.keep(key, intent);
      return setError(t.descriptionNotSaved);
    }
    // The notice names any other text than the one the change started from, so Retry replaces it knowingly.
    void saving.mutate(retry ? { ...intent, base: shown() } : intent);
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
            { label: t.retry, icon: "refresh", onClick: () => commit(props.itemTitle, "retry") },
            {
              label: t.discard,
              danger: true,
              onClick: () => {
                if (!saving.loading()) clear();
              },
            },
          ]}
        >
          <Show when={unconfirmed() || changed()} fallback={say()}>
            <span class="it-changed">{say()}</span>
          </Show>
        </Notice>
      </Show>
    </>
  );
}
