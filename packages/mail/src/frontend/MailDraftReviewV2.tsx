import { Avatar, Button, Canvas, Empty, Icon, Pane, Prose, Section, Workspace } from "@k2b/ui/v2";
import { type JSX, Show } from "solid-js";
import { type ReaderAttachment, type ReaderFact, ReaderHead, ReaderMessage } from "./_components/v2/MailboxPort";

/*
 * PORT (MOCKUP-PORT STANDARD): a draft as the approved mockup cloud-dev/m-mail-v2 v2 shows it ("05 Entwurf"): the
 * reader's tinted head with the subject, who wrote it and when, and its facts (Stand, Schreibt, Deine Rechte), then the
 * draft as one message (to whom, its text, its files). The same family as the reader and the draft's window; the parts
 * come from `MailboxPort`, styled by `styles/mailbox.port.css`.
 */

/** One fact of the draft's head: its words, with a state's dot or the face of a person before them. */
/** `wide`: only where the head has room for more than one row of facts (not on the phone, as the reader's head). */
export type MailDraftFact = { label: string; value: string; dot?: "ok" | "warn"; face?: string; icon?: string; wide?: boolean };

/** What a draft's page shows, read once on the server: the review page and the composer page of a draft that waits. */
export type MailDraftReviewData = {
  mailbox: { name: string; href: string };
  subject: string;
  /** Who wrote the draft and when it last changed ("Entwurf von Jan Kroll · zuletzt Mi., 17:20"). */
  meta: string;
  /** The head's facts: where the draft stands, who writes it, what the person may do with it. */
  facts: MailDraftFact[];
  /** The draft's message: whose face, and to whom it goes (and in copy). */
  message: { face: string; to: string; copy?: string };
  body: { format: "markdown" | "text"; text: string } | null;
  attachments: ReaderAttachment[];
  /** The one deed of the page, such as editing the draft or opening the message it became. */
  action?: { label: string; icon: string; href: string };
  /** What waits for a decision on this draft (the platform's approvals), before its text. */
  approvals?: JSX.Element;
  text: { attachments: string; noMessageBody: string; to: string; close: string; approvals?: string };
};

/** A review whose version is no longer the draft's: it says so and leads to the current draft. */
export type MailDraftReviewChanged = {
  mailbox: { name: string; href: string };
  subject: string;
  meta: string;
  title: string;
  description: string;
  current: { label: string; href: string };
  text: { close: string };
};

const facts = (items: MailDraftFact[]): ReaderFact[] =>
  items.map((fact) => ({
    label: fact.label,
    ...(fact.dot ? { dot: fact.dot } : {}),
    ...(fact.wide ? { wide: true } : {}),
    value: (
      <>
        <Show when={fact.face}>{(name) => <Avatar name={name()} decorative />}</Show>
        <Show when={fact.icon}>{(icon) => <Icon name={icon()} />}</Show>
        {fact.value}
      </>
    ),
  }));

/** The head (inside the page's Canvas): subject, who and when, facts; the page's one deed and the way back at its end. */
const head = (props: {
  subject: string;
  meta: string;
  facts: MailDraftFact[];
  mailbox: { href: string };
  action?: MailDraftReviewData["action"];
  close: string;
}) => {
  const deed = (iconOnly: boolean) => (
    <Show when={props.action}>
      {(action) =>
        iconOnly ? (
          <Button variant="ghost" icon={action().icon} label={action().label} href={action().href} />
        ) : (
          <Button icon={action().icon} href={action().href}>
            {action().label}
          </Button>
        )
      }
    </Show>
  );
  return (
    <ReaderHead
      title={props.subject}
      meta={props.meta}
      actions={deed(false)}
      phoneActions={deed(true)}
      close={<Button variant="ghost" icon="x" label={props.close} href={props.mailbox.href} />}
      facts={facts(props.facts)}
    />
  );
};

/**
 * A draft on UI v2 as its page shows it (the mockup's "Entwurf"): the head with where it stands, who writes it and what
 * the person may do, what waits for a decision on it, then the draft as a message with its recipients, text and files.
 * Rendered on the server; nothing on it changes the draft, only the approvals act.
 */
export function MailDraftReviewV2(props: MailDraftReviewData) {
  return (
    <Workspace>
      <Pane label={props.subject}>
        <Canvas label={props.subject}>{head({ ...props, close: props.text.close })}</Canvas>
        <Show when={props.approvals}>{(approvals) => <Section title={props.text.approvals ?? ""}>{approvals()}</Section>}</Show>
        <Canvas label={props.subject}>
          <div class="mail-rp thread">
            <ReaderMessage
              label={props.subject}
              name={props.text.to}
              face={<Avatar name={props.message.face} />}
              address={props.message.copy ? `${props.message.to} · ${props.message.copy}` : props.message.to}
              time=""
              end={undefined}
              body={
                <Show when={props.body} fallback={<Prose>{props.text.noMessageBody}</Prose>}>
                  {(body) => (body().format === "markdown" ? <Prose markdown={body().text} /> : <Prose>{body().text}</Prose>)}
                </Show>
              }
              attachments={props.attachments}
              attachmentsLabel={props.text.attachments}
            />
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  );
}

/** The review's version is gone: the same head, one sentence in the draft's place, and the way to the draft as it is now. */
export function MailDraftReviewChangedV2(props: MailDraftReviewChanged) {
  return (
    <Workspace>
      <Pane label={props.subject}>
        <Canvas label={props.subject}>
          {head({ subject: props.subject, meta: props.meta, facts: [], mailbox: props.mailbox, close: props.text.close })}
        </Canvas>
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
