import { For, type JSX, Show } from "solid-js";
import { Icon } from "./marks";

/** The quiet line under an option's words: plain words, or words that lead with what people should notice. */
export type ChoiceLine =
  | string
  | {
      /** A Tabler icon before the line. It only supports `strong`: nobody hears it. */
      icon?: string;
      /** What is different, in words and stronger than the rest, such as "Other address". */
      strong: string;
      /** The rest of the line, quiet, such as the address itself. */
      text?: string;
    };

/** What stands at the end of an option, such as an amount, for people who compare the options. */
export type ChoiceEnd = {
  /** One short text that never wraps beside the words, such as "64.90 € → 84.90 €". */
  text: string;
  /** One quiet line below it, such as "2 → 3 articles". */
  meta?: string;
};

type Details = { end?: ChoiceEnd; meta?: ChoiceLine; reserve?: ChoiceLine; unavailable?: string };

/** Whether an option shows more than its words and one plain quiet line. */
export const detailed = (option: Details) =>
  option.end !== undefined || option.unavailable !== undefined || typeof option.meta === "object" || typeof option.reserve === "object";

/** The ids of the lines an option shows, in the order they are read. */
export const lineIds = (option: Details, id: string) =>
  [
    option.end && `${id}-end`,
    option.end?.meta && `${id}-end-meta`,
    option.meta && id,
    option.unavailable !== undefined && `${id}-reason`,
  ].filter((each): each is string => !!each);

const leading = (line: ChoiceLine) => (typeof line === "object" ? line : undefined);
const wordsOf = (line: ChoiceLine) => (typeof line === "string" ? line : [line.strong, line.text].filter(Boolean).join(" "));

/** A line that only holds its room: its words come from the styles, so no search, copy or screen reader finds them. */
const Unseen = (props: { line: ChoiceLine }) => (
  <Show when={leading(props.line)} fallback={<span data-text={wordsOf(props.line)} />}>
    {(line) => (
      <>
        <Show when={line().icon}>{(icon) => <Icon name={icon()} />}</Show>
        <span>
          <span class="k2-choice-strong" data-text={line().strong} /> <span data-text={line().text} />
        </span>
      </>
    )}
  </Show>
);

/**
 * What an option of a `Choice` shows with its words, in the order it is read: its end, its quiet line and why it cannot
 * be chosen. The ids are those of `lineIds`.
 */
export const ChoiceLines = (props: { option: Details; id: string }): JSX.Element => (
  <>
    <Show when={props.option.end}>
      {(end) => (
        <span class="k2-choice-end">
          <span id={`${props.id}-end`}>{end().text}</span>
          <Show when={end().meta}>
            {(meta) => (
              <span class="k2-choice-end-meta" id={`${props.id}-end-meta`}>
                {meta()}
              </span>
            )}
          </Show>
        </span>
      )}
    </Show>
    <Show when={props.option.meta}>
      {(meta) => (
        <span class="k2-choice-meta">
          <span class="k2-choice-line" id={props.id}>
            <Show when={leading(meta())} fallback={wordsOf(meta())}>
              {(line) => (
                <>
                  <Show when={line().icon}>{(icon) => <Icon name={icon()} />}</Show>
                  <span>
                    <span class="k2-choice-strong">{line().strong}</span>
                    {/* the space belongs to the text: Chromium leaves a space of its own out of what it hands to a screen reader */}
                    {line().text && ` ${line().text}`}
                  </span>
                </>
              )}
            </Show>
          </span>
          <Show when={props.option.reserve}>
            {(reserve) => (
              <span class="k2-choice-line" data-other="" aria-hidden="true">
                <Unseen line={reserve()} />
              </span>
            )}
          </Show>
        </span>
      )}
    </Show>
    <Show when={props.option.unavailable !== undefined}>
      <span class="k2-choice-reason" id={`${props.id}-reason`}>
        {props.option.unavailable}
      </span>
    </Show>
  </>
);

/** The end of an option, unseen and as wide as it has to be. */
const NeededEnd = (props: { end?: ChoiceEnd }) => (
  <Show when={props.end}>
    {(end) => (
      <>
        <span class="k2-choice-need-end" data-text={end().text} />
        <span class="k2-choice-need-end k2-choice-need-meta" data-text={end().meta} />
      </>
    )}
  </Show>
);

/**
 * The options of a choice in which one has an `end`. The ends stand beside the words of every option, or below them in
 * every option, as soon as one has no room. The styles alone decide it, so the server's first picture is the final one:
 * `k2-choice-need` holds the words and ends of all options unseen, in one line as wide as the words and the end of an
 * option need, and `k2-choice-room` gets what that line leaves of the room of an option. A container query on it lays
 * out the options, which stand in it at their full width. Whether something fits does not depend on how the options
 * stand, so nothing goes back and forth.
 * Cards ask the same once more before that (`k2-choice-fit`): they stand beside each other only where one card has room
 * for every end on one line.
 */
export const ChoiceEnds = (props: { options: readonly (Details & { label: string })[]; cards: boolean; children: JSX.Element }) => {
  const list = (
    <div class="k2-choice-ends">
      <div class="k2-choice-room">
        <div class="k2-choice-list">{props.children}</div>
      </div>
      <div class="k2-choice-need" aria-hidden="true">
        <For each={props.options}>
          {(option) => (
            <>
              <span class="k2-choice-need-words" data-text={option.label} />
              <Show when={option.meta}>
                {(meta) => (
                  <span
                    class="k2-choice-need-meta"
                    data-icon={typeof option.meta === "object" && option.meta.icon ? "" : undefined}
                    data-text={wordsOf(meta())}
                  />
                )}
              </Show>
              <NeededEnd end={option.end} />
            </>
          )}
        </For>
      </div>
    </div>
  );
  return (
    <Show when={props.cards} fallback={list}>
      <div class="k2-choice-fit">
        <div class="k2-choice-fit-room">{list}</div>
        <div class="k2-choice-need" aria-hidden="true">
          <For each={props.options}>{(option) => <NeededEnd end={option.end} />}</For>
        </div>
      </div>
    </Show>
  );
};
