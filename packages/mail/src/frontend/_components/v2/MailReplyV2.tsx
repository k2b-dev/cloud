import type { DateContext } from "@k2b/stdlib";
import { Loading, Notice, SplitButton, Tabs, useLocale } from "@k2b/ui/v2";
import { createMemo } from "solid-js";
import type { MailWorkspaceMessage } from "../../../service/workspace";
import type { MailboxController } from "../../mail-workspace";
import MailReplyBox, { type MailReplyBoxApi } from "../MailReplyBox";
import { deriveReplyRecipients } from "../mail-compose-derivation";
import type { createMailConversationNotes } from "../mail-conversation-notes";
import { quoteOriginalOf } from "../mail-quote-original";
import type { MailReplyMode } from "../mail-reply-box";
import { mailReplyBoxMessages } from "../mail-reply-box-messages";
import type { MailReplyFrame } from "../mail-reply-frame";
import { mailSenderIdentityStatusMessages, senderUnavailableDetail } from "../mail-sender-identity-status";
import { MailReplyFrameV2 } from "./MailReplyFrameV2";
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
  summaryWriter: NonNullable<MailReplyFrame["summaryWriter"]>;
  createNote: ReturnType<typeof createMailConversationNotes>["create"];
  session: MailV2Session;
  dateConfig: DateContext;
  text: () => MailV2Text;
  /** A deed that needs a sender was asked for while none can send. */
  explainSenderUnavailable: () => void;
}) {
  const locale = useLocale();
  const c = () => props.controller;
  const data = () => c().data;
  const latest = () => data().detailMessages.at(-1);
  const identities = () => data().identities;
  let box: MailReplyBoxApi | undefined;
  const respond = (mode: MailReplyMode, message?: MailWorkspaceMessage) => box?.open(mode, { message });
  const openDraft = (draftId: string) => box?.openDraft(draftId);
  // To whom the reply goes, by name where the message names them: its sender, or, after a message of one's own, its
  // recipients again.
  const recipients = createMemo(() => {
    const message = latest();
    if (!message) return [];
    const names = new Map<string, string>();
    for (const address of [...message.cc, ...message.to, ...message.replyTo, ...message.from])
      if (address.name) names.set(address.address.toLowerCase(), address.name);
    return deriveReplyRecipients(message, "reply", identities())
      .to.map((address) => names.get(address.toLowerCase()) ?? address)
      .filter((name, index, all) => all.indexOf(name) === index);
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
  const blocked = () => {
    const status = mailSenderIdentityStatusMessages.resolve([locale()]).t;
    const box = mailReplyBoxMessages.resolve([locale()]).t;
    const note = { label: box.modeNote, icon: "note", onClick: () => respond("note") };
    return (
      <Notice
        tone="warn"
        title={box.noSender}
        actions={
          c().canAdmin()
            ? [{ label: status.openSenderSettings, icon: "settings", onClick: () => void c().openSettings("identities") }, note]
            : [note]
        }
      >
        {`${senderUnavailableDetail(identities(), locale())} ${c().canAdmin() ? "" : status.askAdmin}`.trim()}
      </Notice>
    );
  };
  // the first recipient and how many more: the resting line stays one line, the open reply lists them all
  const toLabel = () => {
    const [first, ...more] = recipients();
    return more.length > 0 ? `${first} +${more.length}` : (first ?? "");
  };
  const frame: MailReplyFrame = {
    summaryWriter: props.summaryWriter,
    noteActions: (actions) => (
      <SplitButton
        variant="primary"
        label={words().saveOptions}
        action={{ label: words().noteSave, icon: "note", onClick: actions.save, disabled: actions.disabled(), busy: actions.busy() }}
        items={[
          { label: words().summarySave, icon: "sparkles", onClick: actions.summarize, disabled: actions.disabled() || actions.busy() },
        ]}
      />
    ),
    render: (parts) => <MailReplyFrameV2 parts={parts} text={props.text()} />,
    placeholder: () => props.text().writeReply({ name: toLabel() }),
    pending: () => <Loading rows={4} />,
    modes: (state) => (
      <Tabs
        label={props.text().replyAs}
        items={[
          { label: state.mailLabel(), icon: state.mailIcon(), current: !state.note(), onClick: state.write },
          { label: words().modeNote, icon: "note", current: state.note(), onClick: state.annotate },
        ]}
      />
    ),
    blocked,
  };
  const words = () => mailReplyBoxMessages.resolve([locale()]).t;
  return {
    /** The person may answer this conversation: it is open and has a message. */
    shown: () => Boolean(c().canWrite() && data().selectedConversationId && latest()),
    /** Answers in Mail's reply box: Reply, Reply all or Forward, to the latest message or to `message`. */
    respond,
    openDraft,
    /** Reply all is offered where the latest message has more people than its sender. */
    canReplyAll,
    label: () => props.text().replyTo({ name: toLabel() }),
    box: () => (
      <MailReplyBox
        mailboxId={data().mailbox.id}
        conversationId={data().selectedConversationId!}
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
          return message && message.hydrationStatus === "complete" ? quoteOriginalOf(message, props.dateConfig) : null;
        }}
        createNote={props.createNote}
        onReconcile={c().requireWorkspaceReconcile}
        onExplainSenderUnavailable={() => props.explainSenderUnavailable()}
        register={(api) => {
          box = api;
        }}
        frame={frame}
      />
    ),
  };
}

export type MailV2Reply = ReturnType<typeof createMailV2Reply>;
