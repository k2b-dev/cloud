import { TextInput } from "@k2b/ui";
import { For, Show } from "solid-js";
import type { ChatProposal as Proposal } from "../../approvals/chat-proposal";
import type { ActionCard } from "./action-card";

export const subject = (card: ActionCard) => {
  const first = card.subject[0];
  return first?.kind === "chip" && (first.chip.kind === "object" || first.chip.kind === "place") ? first.chip : undefined;
};

// Only the message shape can replace labeled fields with a subject and prose. Other drafts use their regular block.
export const messageDraft = (card: ActionCard) => {
  const first = card.view?.[0];
  if (card.contentRef || card.reason.code !== "sends" || first?.kind !== "Draft") return;
  const [title, body] = first.fields;
  if (first.fields.length === 2 && title?.name === "subject" && title.type === "text" && body?.name === "body" && body.type === "textarea")
    return first;
};

export function MessageDraft(props: {
  letter: NonNullable<ReturnType<typeof messageDraft>>;
  title?: string;
  times?: NonNullable<ActionCard["slotValues"]>["times"];
  draft?: Proposal["draft"];
  pending?: boolean;
}) {
  /** A line that holds a time of the question says it in the same words. */
  const words = (value: string) => props.times?.find((time) => time.start === value)?.text ?? value;
  return (
    <>
      <dl class="chat-proposal__context">
        <For each={props.letter.context}>
          {(row) => (
            <Show when={row.value.length}>
              <dt>{row.label}</dt>
              <dd>
                <Show when={Array.isArray(row.value) ? row.value : undefined} fallback={words(String(row.value))}>
                  {(people) => (
                    <For each={people()}>
                      {(person) => (
                        <span>
                          {person.name} <span>{person.address}</span>
                        </span>
                      )}
                    </For>
                  )}
                </Show>
              </dd>
            </Show>
          )}
        </For>
      </dl>
      <For each={props.letter.fields}>
        {(field) => (
          <Show
            when={props.draft?.editable}
            fallback={
              <Show when={field.value !== props.title || field.type !== "text"}>
                <p class="chat-proposal__field">
                  <Show when={field.type !== "textarea"}>
                    <span>{field.label} </span>
                  </Show>
                  {field.value}
                </p>
              </Show>
            }
          >
            <TextInput
              label={field.label}
              value={props.draft?.values[field.name] ?? ""}
              multiline={field.type === "textarea"}
              lines={field.type === "textarea" ? 9 : undefined}
              required={field.required}
              readOnly={props.pending}
              onValueChange={(value) => props.draft?.onChange(field.name, value)}
            />
          </Show>
        )}
      </For>
    </>
  );
}

/** Keep the reviewed message beside its receipt. Never fetch deferred content for a history entry. */
export function ReviewedMessage(props: { card: ActionCard }) {
  const title = () => subject(props.card)?.title;
  return (
    <Show when={messageDraft(props.card)}>
      {(letter) => (
        <div class="chat-proposal-container">
          <div class="chat-proposal chat-proposal--reviewed" data-send="">
            <div class="chat-proposal__head">
              <i class={subject(props.card)?.icon ?? props.card.app.icon} aria-hidden="true" />
              <h3>{title() ?? props.card.short}</h3>
            </div>
            <MessageDraft letter={letter()} title={title()} times={props.card.slotValues?.times} />
          </div>
        </div>
      )}
    </Show>
  );
}
