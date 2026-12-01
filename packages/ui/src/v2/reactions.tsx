import { createMemo, createSignal, For, Show } from "solid-js";
import { Button } from "./button";
import { EmojiPicker } from "./emoji-picker";
import { Chip } from "./marks";
import { Popover } from "./popover";
import { useReactionMessages } from "./reaction-messages";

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
 * "+" chip for a new one. The chips wrap in a narrow place; counts use tabular figures. A press toggles the
 * reader's own reaction; the app adds or removes it and passes the new list.
 */
export const Reactions = (props: ReactionsProps) => {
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
        <span class="k2-reaction-count">{reaction()?.count}</span>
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
                      <EmojiPicker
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
