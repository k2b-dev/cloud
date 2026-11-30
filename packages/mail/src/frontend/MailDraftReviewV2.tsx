import { Band, Bar, Button, Empty, Facts, Icon, Inline, Pane, Prose, Section, Text, Workspace } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";

/** What a draft's page shows, read once on the server: the review page and the composer page of a draft that waits. */
export type MailDraftReviewData = {
  mailbox: { name: string; href: string };
  subject: string;
  /**
   * The words above the draft: who may only read it, which version was put up for review, that it waits for an
   * approval, or what became of it (planned, sending, sent, discarded).
   */
  note: string | null;
  /** The sign before the note; a page of something to read by default. */
  noteIcon?: string;
  facts: { label: string; value: string }[];
  body: { format: "markdown" | "text"; text: string } | null;
  attachments: string[];
  /** The one deed of the page in its head, such as editing the draft or opening the message it became. */
  action?: { label: string; icon: string; href: string };
  /** What waits for a decision on this draft (the platform's approvals), before its text. */
  approvals?: JSX.Element;
  text: { attachments: string; noMessageBody: string; text: string; approvals?: string };
};

/** A review whose version is no longer the draft's: it says so and leads to the current draft. */
export type MailDraftReviewChanged = {
  mailbox: { name: string; href: string };
  subject: string;
  title: string;
  description: string;
  current: { label: string; href: string };
};

/**
 * The head names the draft: its subject is what the page is about, with its facts under it, and the page's one deed at
 * its end (HEAD RULE: a head shows the object, not the place; the way to the mailbox is the browser's and the title's).
 */
const head = (props: { subject: string; action?: MailDraftReviewData["action"] }) => (
  <Bar
    start={<Text type="lead">{props.subject}</Text>}
    end={
      <Show when={props.action}>
        {(action) => (
          <Button icon={action().icon} href={action().href}>
            {action().label}
          </Button>
        )}
      </Show>
    }
  />
);

/**
 * A draft on UI v2 as its page shows it: its subject in the head with the page's one deed, why it is shown (read only,
 * the version under review, an approval it waits for, or what became of it), its recipients, what waits for a decision
 * on it, its text and its attachments. Rendered on the server; nothing on it changes the draft, only the approvals act.
 */
export function MailDraftReviewV2(props: MailDraftReviewData) {
  return (
    <Workspace head={head(props)}>
      <Pane label={props.subject}>
        {/* why the draft is shown, quietly above its facts: no warning, no band of its own */}
        <Band>
          <Show when={props.note}>
            {(note) => (
              <Inline>
                <Icon name={props.noteIcon ?? "file-pencil"} />
                <Text muted>{note()}</Text>
              </Inline>
            )}
          </Show>
          <Facts
            items={[
              ...props.facts,
              ...(props.attachments.length > 0 ? [{ label: props.text.attachments, value: props.attachments.join(", ") }] : []),
            ]}
          />
        </Band>
        <Show when={props.approvals}>{(approvals) => <Section title={props.text.approvals ?? ""}>{approvals()}</Section>}</Show>
        {/* the text at the reading measure, with the room a section gives what follows a block */}
        <Section title={props.text.text} measure>
          <Show when={props.body} fallback={<Prose>{props.text.noMessageBody}</Prose>}>
            {(body) => (body().format === "markdown" ? <Prose markdown={body().text} /> : <Prose>{body().text}</Prose>)}
          </Show>
        </Section>
      </Pane>
    </Workspace>
  );
}

/** The review's version is gone: one sentence in the draft's place, and the way to the draft as it is now. */
export function MailDraftReviewChangedV2(props: MailDraftReviewChanged) {
  return (
    <Workspace head={head(props)}>
      <Pane label={props.subject}>
        <Empty
          icon="file-alert"
          tone="warn"
          text={`${props.title}. ${props.description}`}
          action={{ label: props.current.label, href: props.current.href }}
        />
      </Pane>
    </Workspace>
  );
}
