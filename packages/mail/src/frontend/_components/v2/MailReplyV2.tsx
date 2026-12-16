import { Composer } from "@k2b/editor/composer";
import type { DateContext } from "@k2b/stdlib";
import { Button, Icon, Kbd, Notice, SplitButton, useLocale } from "@k2b/ui/v2";
import { type Accessor, createEffect, createMemo, createSignal, on, Show } from "solid-js";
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
  /** The server's clock for the first render, so the server and the first browser picture name the same day. */
  now?: string;
};

/**
 * The reply of the v2, for one open conversation. At rest it is one line of @k2b/editor's composer
 * (cloud-dev/mail-v3-study v3, V1): "Antwort an … schreiben …", Reply all, Forward and Reply with its key R. A click
 * starts Mail's own reply box with its shared draft, which then writes, saves and sends as in v1, drawn in the composer
 * frame (`MailReplyFrameV2`) with its head, sender, signature and tools; while its draft loads the resting line keeps
 * the place. The reader places the resting line as it is and the open box in a `Canvas` of its column, because the
 * recipient chips, the editor and the box's other states (note, scheduled, in a window) are still drawn by v1.
 */
export function createMailV2Reply(props: {
  controller: MailboxController;
  summaryWriter: NonNullable<MailReplyFrame["summaryWriter"]>;
  createNote: ReturnType<typeof createMailConversationNotes>["create"];
  session: MailV2Session;
  dateConfig: DateContext;
  text: () => MailV2Text;
  /** Counts the times a message's Reply asked for the reply; each one starts writing. */
  request: Accessor<number>;
  /** A deed that needs a sender was asked for while none can send. */
  explainSenderUnavailable: () => void;
}) {
  const locale = useLocale();
  const c = () => props.controller;
  const data = () => c().data;
  const latest = () => data().detailMessages.at(-1);
  const identities = () => data().identities;
  // A conversation that already has a reply draft opens with it, as in v1.
  const [writing, setWriting] = createSignal(data().conversationDrafts.some((draft) => draft.intent !== "new"));
  createEffect(on(props.request, () => setWriting(true), { defer: true }));
  const start = () => setWriting(true);
  // Reply, Reply all and Forward of the menus reach Mail's reply box as v1's reader does (`MailReplyBoxApi.open`). The
  // box mounts when writing starts and registers at once; a request made before waits for it.
  let box: MailReplyBoxApi | null = null;
  let pending: { mode: MailReplyMode; message?: MailWorkspaceMessage } | { draftId: string } | null = null;
  const respond = (mode: MailReplyMode, message?: MailWorkspaceMessage) => {
    if (box && writing()) return box.open(mode, message ? { message } : {});
    pending = { mode, message };
    setWriting(true);
  };
  /** Opens a draft of this conversation in the reply box, such as one a cancelled or failed send brought back. */
  const openDraft = (draftId: string) => {
    if (box && writing()) return box.openDraft(draftId);
    pending = { draftId };
    setWriting(true);
  };
  const register = (api: MailReplyBoxApi) => {
    box = api;
    const queued = pending;
    pending = null;
    if (!queued) return;
    queueMicrotask(() =>
      "draftId" in queued ? api.openDraft(queued.draftId) : api.open(queued.mode, queued.message ? { message: queued.message } : {}),
    );
  };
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
  // No verified sender: the reply's place says why and who can change it, at rest and in the open box (the approved
  // mockup's state). An internal note needs no sender, so it stays one press away.
  const canSend = () => identities().some((identity) => identity.status === "verified");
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
            ? [{ label: status.openSenderSettings, icon: "settings", onClick: () => void c().openSettings("delivery") }, note]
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
    pending: () => rest(),
    blocked,
  };
  // At rest the reply is one line (cloud-dev/mail-v3-study v3, V1): its symbol, "Antwort an … schreiben …" and the
  // other ways to answer; R starts it too. A click opens Mail's reply box in the line's place, where the open band
  // keeps its head, sender, signature and tools as before.
  const words = () => mailReplyBoxMessages.resolve([locale()]).t;
  const composer = () => (
    <Composer
      variant="band"
      rest="line"
      label={props.text().replyTo({ name: toLabel() })}
      head={<Icon name="arrow-back-up" tone="muted" />}
      headEnd={
        <>
          <Show when={canReplyAll()}>
            <Button variant="text" onClick={() => respond("reply_all")}>
              {words().modeReplyAll}
            </Button>
          </Show>
          <Button variant="text" onClick={() => respond("forward")}>
            {words().modeForward}
          </Button>
          <Button variant="text" onClick={() => respond("note")}>
            {words().modeNote}
          </Button>
          <Button variant="text" onClick={start}>
            {words().modeReply}
            <Kbd keys="r" />
          </Button>
        </>
      }
      placeholder={props.text().writeReply({ name: toLabel() })}
      onStart={start}
    />
  );
  const rest = () => (
    <Show when={canSend()} fallback={blocked()}>
      {composer()}
    </Show>
  );

  return {
    /** The person may answer this conversation: it is open and has a message. */
    shown: () => Boolean(c().canWrite() && data().selectedConversationId && latest()),
    writing,
    /** Answers in Mail's reply box: Reply, Reply all or Forward, to the latest message or to `message`. */
    respond,
    openDraft,
    /** Reply all is offered where the latest message has more people than its sender. */
    canReplyAll,
    label: () => props.text().replyTo({ name: toLabel() }),
    rest,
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
        register={register}
        frame={frame}
      />
    ),
  };
}

export type MailV2Reply = ReturnType<typeof createMailV2Reply>;
