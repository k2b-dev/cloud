import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Button } from "./button";
import { Failed } from "./failed";
import { Chip, digitsRoom } from "./marks";
import { Popover } from "./popover";
import { useReactionMessages } from "./reaction-messages";
import { safeProps } from "./safe-props";

// The bar never pays for the picker or its index until someone opens it.
let emojiPicker: Promise<typeof import("./emoji-picker")> | undefined;
const loadEmojiPicker = () =>
  (emojiPicker ??= import("./emoji-picker").catch((error: unknown) => {
    emojiPicker = undefined;
    throw error;
  }));

const ReactionEmojiPicker = (props: { onPick: (emoji: string) => void }) => {
  const t = useReactionMessages();
  const [Picker, setPicker] = createSignal<typeof import("./emoji-picker").EmojiPicker>();
  const [failed, setFailed] = createSignal(false);
  let placeholder: HTMLDivElement | undefined;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });
  const load = () => {
    setFailed(false);
    void loadEmojiPicker().then(
      (module) => {
        if (disposed) return;
        const panel = placeholder?.closest(".k2-pop");
        const focused = document.activeElement;
        const focusSearch = focused === document.body || (focused !== null && panel?.contains(focused));
        setPicker(() => module.EmojiPicker);
        if (focusSearch) panel?.querySelector<HTMLInputElement>("input[type=search]")?.focus({ preventScroll: true });
      },
      () => {
        if (!disposed) setFailed(true);
      },
    );
  };
  onMount(load);
  return (
    <Show
      when={Picker()}
      fallback={
        <div ref={placeholder} class="k2-emoji">
          <div class="k2-emoji-search-space" aria-hidden="true" />
          <div class="k2-emoji-state" aria-busy={!failed()}>
            <Show when={failed()} fallback={<span role="status">{t().loading}</span>}>
              <Failed text={t().failed} onRetry={load} />
            </Show>
          </div>
        </div>
      }
    >
      {(Picker) => {
        const Component = Picker();
        return <Component onPick={props.onPick} />;
      }}
    </Show>
  );
};

/** One kind of reaction to a thing: its emoji, how many reacted so, and whether the reader is one of them. */
export type Reaction = {
  /** The reaction's identity, passed to `onToggle`; usually the emoji itself. */
  key: string;
  emoji: string;
  count: number;
  /** The reader reacted this way: the chip is pressed. */
  own?: boolean;
  /** Who reacted, such as "Kim Beispiel, Sam Beispiel": the hint of the chip, and what assistive technology hears after it. */
  label?: string;
};

/** "+": the searchable emoji picker, or a few choices supplied by the application. */
export type ReactionChoices = {
  /** The name of the "+"; defaults to "Add reaction" in the inherited locale. */
  label?: string;
  /** A short list instead of the searchable picker, such as the emoji the reader used last. */
  choices?: readonly string[];
  /** Called with the emoji chosen; the panel closes. */
  onPick: (emoji: string) => void;
};

/** … or the app's own picker, opened at the "+" (a full emoji picker, such as Chat's). */
export type ReactionPicker = {
  label: string;
  onOpen: (anchor: HTMLElement) => void;
};

export type ReactionsProps = {
  /** A name for the group, such as "Reaktionen". */
  label: string;
  /** The reactions, in the order to show; a kind nobody uses any more is left out by the app. */
  reactions: readonly Reaction[];
  /** Called with a reaction's `key` when the reader presses its chip (to add or take back their own). Without it the chips are not controls. */
  onToggle?: (key: string) => void;
  /** The "+" chip at the end; without it there is none. */
  add?: ReactionChoices | ReactionPicker;
};

/**
 * Reactions to a thing (a comment, a message): a chip per emoji with its count, pressed where the reader reacted, and a
 * "+" chip for a new one. The chips wrap in a narrow place; a count keeps the room of its number of figures, so
 * a new count with as many figures keeps its chip's width. A press toggles the
 * reader's own reaction; the app adds or removes it and passes the new list.
 */
export const Reactions = (incoming: ReactionsProps) => {
  // read anywhere: a handler, an observer or a timer reads them outside any owner (safe-props.ts)
  const props = safeProps(incoming);
  const t = useReactionMessages();
  const [open, setOpen] = createSignal(false);
  // the chips follow the reactions by key, so a new count keeps the chip (and the focus on it) in place
  const byKey = createMemo(() => new Map(props.reactions.map((reaction) => [reaction.key, reaction])));
  const keys = createMemo(() => props.reactions.map((reaction) => reaction.key), undefined, {
    equals: (a, b) => a.length === b.length && a.every((key, index) => key === b[index]),
  });
  const chip = (key: string) => {
    const reaction = () => byKey().get(key);
    return (
      <Chip onClick={props.onToggle ? () => props.onToggle?.(key) : undefined} pressed={props.onToggle ? !!reaction()?.own : undefined}>
        <span class="k2-reaction-emoji">{reaction()?.emoji}</span>
        <span class="k2-reaction-count" style={digitsRoom(reaction()?.count)}>
          {reaction()?.count}
        </span>
      </Chip>
    );
  };
  return (
    <div class="k2-reactions" data-k2-part="Reactions" role="group" aria-label={props.label}>
      <For each={keys()}>
        {(key) => (
          <Show when={byKey().get(key)?.label} fallback={chip(key)}>
            {(who) => <Popover tip={who()}>{chip(key)}</Popover>}
          </Show>
        )}
      </For>
      <Show when={props.add}>
        {(add) => {
          const given = add();
          return "onOpen" in given ? (
            <Button variant="ghost" icon="mood-plus" label={given.label} onClick={(event) => given.onOpen(event.currentTarget)} />
          ) : (
            <Popover
              icon="mood-plus"
              label={given.label ?? t().add}
              title={given.choices ? undefined : t().emoji}
              open={open()}
              onOpenChange={setOpen}
              content={
                <Show
                  when={given.choices}
                  fallback={
                    <Show when={open()}>
                      <ReactionEmojiPicker
                        onPick={(emoji) => {
                          setOpen(false);
                          given.onPick(emoji);
                        }}
                      />
                    </Show>
                  }
                >
                  {(choices) => (
                    <div class="k2-reaction-choices">
                      <For each={choices()}>
                        {(emoji) => (
                          <Button
                            variant="ghost"
                            onClick={() => {
                              setOpen(false);
                              given.onPick(emoji);
                            }}
                          >
                            {emoji}
                          </Button>
                        )}
                      </For>
                    </div>
                  )}
                </Show>
              }
            />
          );
        }}
      </Show>
    </div>
  );
};
