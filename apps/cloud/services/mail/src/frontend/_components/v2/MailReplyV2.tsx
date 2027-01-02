import type { DateContext } from "@k2b/stdlib";
import { prompts } from "@k2b/ui";
import { Button, Inline, Loading, Menu, Notice, useLocale, usePhone } from "@k2b/ui/v2";
import { createMemo, createSignal, type JSX, Show } from "solid-js";
import type { MailWorkspaceMessage } from "../../../service/workspace";
import type { MailboxController } from "../../mail-workspace";
import MailReplyBox, { type MailReplyBoxApi } from "../MailReplyBox";
import { deriveReplyRecipients } from "../mail-compose-derivation";
import { mailComposerMessages } from "../mail-composer-messages";
import type { createMailConversationNotes } from "../mail-conversation-notes";
import { quoteOriginalOf } from "../mail-quote-original";
import type { MailReplyMode } from "../mail-reply-box";
import { mailReplyBoxMessages } from "../mail-reply-box-messages";
import type { MailReplyFrame } from "../mail-reply-frame";
import { mailSenderIdentityStatusMessages, senderUnavailableDetail } from "../mail-sender-identity-status";
import { DraftFormatting } from "./MailDraftToolsV2";
import { MailReplyFirstWords, MailReplyFrameV2, MailReplyModes } from "./MailReplyFrameV2.port";
import type { MailV2Text } from "./mail-v2-messages";

export type MailV2Session = {
  currentUserId: string;
  currentUserEmail: string | null;
  calendarIntegrationAvailable: boolean;
  liveDictation: boolean;
  now?: string;
};

/** One reply editor per conversation. A fresh seed only becomes a draft on the first edit. */
export function createMailV2Reply(props: {
  controller: MailboxController;
  chat: () => boolean;
  /** The text of the opened message of this conversation is on the screen. */
  textStands: (conversationId: string) => boolean;
  width: () => number;
  summaryWriter: NonNullable<MailReplyFrame["summaryWriter"]>;
  createNote: ReturnType<typeof createMailConversationNotes>["create"];
  session: MailV2Session;
  dateConfig: DateContext;
  text: () => MailV2Text;
  /** A deed that needs a sender was asked for while none can send. */
  explainSenderUnavailable: () => void;
}) {
  const locale = useLocale();
  const phone = usePhone();
  const c = () => props.controller;
  const data = () => c().data;
  // The reply belongs to the conversation it was made for. While it closes, the workspace already names the next one.
  const mailboxId = data().mailbox.id;
  const conversationId = data().selectedConversationId!;
  const latest = () => data().detailMessages.at(-1);
  const identities = () => data().identities;
  const senderMissing = () => !identities().some((identity) => identity.status === "verified");
  let box: MailReplyBoxApi | undefined;
  const [expanded, setExpanded] = createSignal(
    data().conversationDrafts.some((draft) => draft.intent !== "new") || Boolean(latest()?.delivery),
  );
  const [summary, setSummary] = createSignal(false);
  const respond = (mode: MailReplyMode, message?: MailWorkspaceMessage, window = mode === "forward") => {
    // Keep the initiating button and any open note in place while explaining why a reply needs a sender.
    if (mode === "note" || !senderMissing()) {
      setExpanded(true);
      setSummary(false);
    }
    box?.open(mode, { message, window });
  };
  const openDraft = (draftId: string, written?: boolean) => {
    setExpanded(true);
    box?.openDraft(draftId, written);
  };
  // What the box answers, which can be an older message. Until it says so, a reply to the latest one.
  const [answered, setAnswered] = createSignal<Parameters<NonNullable<MailReplyFrame["answers"]>>[0]>(null);
  // To whom the reply goes, by name where the message names them: its sender, or, after a message of one's own, its
  // recipients again. As the server decides it, so the names stay the same once the editor stands.
  const recipients = createMemo(() => {
    const { message, intent } = answered() ?? { message: latest(), intent: "reply" as const };
    if (!message || intent === "forward") return { to: [], copies: 0 };
    const names = new Map<string, string>();
    for (const address of [...message.cc, ...message.to, ...message.replyTo, ...message.from])
      if (address.name) names.set(address.address.toLowerCase(), address.name);
    const verified = identities().filter((identity) => identity.status === "verified");
    const { to, cc } = deriveReplyRecipients(message, intent, verified);
    return { to: to.map((address) => names.get(address.toLowerCase()) ?? address), copies: cc.length };
  });
  /** Reply all is offered where the latest message has more people than its sender. */
  const canReplyAll = () => {
    const message = latest();
    return Boolean(message && deriveReplyRecipients(message, "reply_all", identities()).cc.length > 0);
  };
  const customerName = () => {
    const own = new Set(identities().map((identity) => identity.fromAddress.trim().toLowerCase()));
    for (const message of data().detailMessages) {
      const from = message.from[0];
      if (from && !own.has(from.address.trim().toLowerCase())) return from.name || from.address;
    }
    return null;
  };
  const senderNotice = () => {
    const status = mailSenderIdentityStatusMessages.resolve([locale()]).t;
    const text = props.text();
    const configured = identities().length > 0;
    const detail = configured ? senderUnavailableDetail(identities(), locale()) : text.noteAvailable;
    return (
      <Notice
        tone="warn"
        title={text.senderRequired}
        primary={
          c().canAdmin()
            ? {
                label: configured ? status.openSenderSettings : status.setup,
                icon: "settings",
                onClick: () => void c().openSettings("identities"),
              }
            : undefined
        }
      >
        <span data-note-hint={!configured && c().canAdmin() ? "" : undefined}>
          {c().canAdmin() ? detail : `${detail} ${status.askAdmin}`}
        </span>
      </Notice>
    );
  };
  // the first recipient and how many more: the resting line stays one line, the open reply lists them all
  const toLabel = () => {
    const [first, ...more] = new Set(recipients().to);
    return more.length > 0 ? `${first} +${more.length}` : (first ?? "");
  };
  const frame: MailReplyFrame = {
    summaryWriter: props.summaryWriter,
    answers: setAnswered,
    reveal: () => setExpanded(true),
    fold: () => setExpanded(false),
    summary,
    teamOnly: () => props.text().teamOnly,
    summaryLabel: () => props.text().shortly,
    summaryPlaceholder: () => props.text().summaryPlaceholder,
    noteActions: (actions) => {
      const discard = async () => {
        if (
          await prompts.confirm(props.text().discardDescription, {
            title: props.text().discardInternal,
            confirmText: words().discardChanges,
            variant: "danger",
          })
        )
          actions.discard();
      };
      const blocked = () => actions.disabled() || actions.busy();
      return (
        <>
          <Inline>
            <DraftFormatting text={mailComposerMessages.resolve([locale()]).t} disabled={actions.busy()} run={actions.format} />
            <Show when={phone()}>
              <Menu
                variant="ghost"
                icon="dots"
                label={props.text().moreViews}
                items={[{ label: words().discardChanges, icon: "trash", danger: true, disabled: blocked(), onClick: discard }]}
              />
            </Show>
          </Inline>
          <Inline>
            <Show when={!phone()}>
              <Button variant="ghost" icon="trash" disabled={blocked()} label={words().discardChanges} onClick={discard} />
            </Show>
            <Button
              variant="primary"
              icon="device-floppy"
              disabled={actions.disabled()}
              busy={actions.busy()}
              label={summary() ? props.text().saveSummary : words().noteSave}
              onClick={() => (summary() ? actions.summarize() : actions.save())}
            >
              {props.chat() ? undefined : summary() ? props.text().saveSummary : words().noteSave}
            </Button>
          </Inline>
        </>
      );
    },
    render: (parts) => (
      <MailReplyFrameV2
        width={props.width()}
        parts={parts}
        text={props.text()}
        chat={props.chat()}
        reveal={() => setExpanded(true)}
        fold={() => setExpanded(false)}
      />
    ),
    placeholder: () => props.text().replyPlaceholder,
    pending: () => <Loading rows={props.chat() ? 1 : 4} />,
    // The chat shows the reply all the time. Only the classic view on a phone hides it behind Reply and Forward.
    afterText: {
      applies: () => phone() && !props.chat(),
      opened: expanded,
      textStands: () => props.textStands(conversationId),
      around: (field) => (
        <MailReplyFirstWords text={props.text()} to={recipients().to.join(", ")} copies={recipients().copies}>
          {field}
        </MailReplyFirstWords>
      ),
    },
    modes: (state) => (
      <>
        <MailReplyModes
          width={props.width()}
          state={state}
          chat={props.chat()}
          hasSummary={Boolean(data().conversationSummary)}
          text={props.text()}
          noteLabel={words().modeNote}
          summary={summary()}
          setSummary={setSummary}
        />
        <Show when={!props.chat() && state.note()}>
          <Button variant="ghost" icon="minus" label={props.text().foldReply} onClick={() => setExpanded(false)} />
        </Show>
      </>
    ),
  };
  const words = () => mailReplyBoxMessages.resolve([locale()]).t;
  return {
    /** The person may answer this conversation: it is open and has a message. */
    shown: () => Boolean(c().canWrite() && data().selectedConversationId && latest()),
    /** Answers in Mail's reply box: Reply, Reply all or Forward, to the latest message or to `message`. */
    respond,
    expanded,
    senderMissing,
    senderNotice,
    noteLabel: () => words().modeNote,
    inWindow: () => respond("reply", undefined, true),
    openDraft,
    /** Reply all is offered where the latest message has more people than its sender. */
    canReplyAll,
    label: () => (answered()?.intent === "forward" ? props.text().forward : props.text().replyTo({ name: toLabel() })),
    box: (start: () => JSX.Element) => (
      <MailReplyBox
        mailboxId={mailboxId}
        conversationId={conversationId}
        subject={data().selectedSubject}
        messages={data().detailMessages}
        conversationDrafts={data().conversationDrafts}
        identities={identities()}
        canReplyAll={canReplyAll()}
        customerName={customerName()}
        currentUserId={props.session.currentUserId}
        currentUserEmail={props.session.currentUserEmail}
        dateConfig={props.dateConfig}
        canAdmin={c().canAdmin()}
        canCreateMessage={!c().assignedOnly()}
        mailboxRecipientSuggestions={!c().assignedOnly()}
        calendarIntegrationAvailable={props.session.calendarIntegrationAvailable}
        liveDictation={props.session.liveDictation}
        returnHref={c().requestPath()}
        messageSource={(messageId) => {
          const message = data().detailMessages.find((candidate) => candidate.id === messageId);
          // A message whose text has not arrived yet is loaded by the composer, as in the v1 reader.
          return message && ["body", "complete"].includes(message.hydrationStatus) ? quoteOriginalOf(message, props.dateConfig) : null;
        }}
        createNote={props.createNote}
        onReconcile={c().requireWorkspaceReconcile}
        onExplainSenderUnavailable={() => props.explainSenderUnavailable()}
        register={(api) => {
          box = api;
        }}
        frame={{
          ...frame,
          // A note needs no sender. After saving or discarding it the box returns to the same actions.
          blocked: () => <Show when={expanded() || props.chat()}>{start()}</Show>,
        }}
      />
    ),
  };
}

export type MailV2Reply = ReturnType<typeof createMailV2Reply>;
