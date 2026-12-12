import { importOnDemand } from "@k2b/cloud/browser/reload";
import type { DateContext } from "@k2b/stdlib";
import { hotkeys, mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Button,
  Canvas,
  Chip,
  Dialog,
  Failed,
  Input,
  Loading,
  Menu,
  Notice,
  Pane,
  type RecordFact,
  RecordHead,
  Text,
  usePhone,
  useToast,
} from "@k2b/ui/v2";
import { type ComponentProps, createMemo, createSignal, For, lazy, on, onCleanup, onMount, Show, Suspense } from "solid-js";
import { apiClient } from "../../../api/client";
import type { DraftDerivationKind, SenderIdentity } from "../../../contracts";
import type { ConversationComment } from "../../../service/collaboration";
import type { MailWorkspaceMessage } from "../../../service/workspace";
import type { MailboxController } from "../../mail-workspace";
import MailMessageBody from "../MailMessageBody";
import { createMailMessageMenu } from "../MailSenderMessageActions";
import { useMailCloudUrl } from "../mail-cloud-id";
import { deriveReplyRecipients } from "../mail-compose-derivation";
import { preloadMailComposer } from "../mail-composer-preload";
import { isOutgoingMessage } from "../mail-conversation-history";
import { type MailRespondIntent, mailConversationMenuItems } from "../mail-conversation-menu";
import { createMailConversationNotes } from "../mail-conversation-notes";
import { buildMailConversationTimeline } from "../mail-conversation-timeline";
import { mailConversationUiMessages } from "../mail-conversation-ui-messages";
import { createMailMessageDerive } from "../mail-derive-message";
import { mailMailboxViewMessages } from "../mail-mailbox-view-messages";
import { mailMessageMessages } from "../mail-message-messages";
import { normalizeContentId, referencedContentIds, resolveMessageBodyFormat, resolveMessageColors } from "../mail-message-presentation";
import { buildMailListHref, mailRouteUrl } from "../mail-navigation";
import { mailReaderMessages } from "../mail-reader-messages";
import { mailSecurityFindingPresentation } from "../mail-security-finding";
import { mailSenderIdentityStatusMessages, senderUnavailableDetail } from "../mail-sender-identity-status";
import { showsConversationSummary } from "../mail-summary-presentation";
import { ReaderFoot, ReaderMessage, ReaderNote } from "./MailboxPort";
import { MailDeliveryNoticeV2 } from "./MailDeliveryNoticeV2";
import type { MailLinkItemDialogV2 as LinkDialog } from "./MailLinkItemDialogV2";
import { createMailV2Reply, type MailV2Session } from "./MailReplyV2";
import type { MailSummaryDialogV2 as SummaryDialog } from "./MailSummaryDialogV2";
import MailSummaryV2 from "./MailSummaryV2";
import { copyMailAsText } from "./mail-copy-text-action";
import { mailV2FileIcon, mailV2FileSize } from "./mail-v2-files";
import { mailV2SectionEntries } from "./mail-v2-menu";
import type { MailV2Text } from "./mail-v2-messages";
import { createMailV2ReaderMenus } from "./mail-v2-reader-menus";
import { mailV2MessageTime } from "./mail-v2-time";

// The reader's dialogs load when first opened, outside the workspace's eager budget. A load that fails says so with
// Reload (`importOnDemand`), and the dialog stays away.
const MailSummaryDialogV2 = lazy(async () => {
  const loaded = await importOnDemand(() => import("./MailSummaryDialogV2"));
  return { default: loaded?.MailSummaryDialogV2 ?? ((_: ComponentProps<typeof SummaryDialog>) => null) };
});
const MailLinkItemDialogV2 = lazy(async () => {
  const loaded = await importOnDemand(() => import("./MailLinkItemDialogV2"));
  return { default: loaded?.MailLinkItemDialogV2 ?? ((_: ComponentProps<typeof LinkDialog>) => null) };
});

/**
 * The message frame's defaults on v2 (mockup mail.html): reading text in Onest 14/22 (the frame loads Cloud's
 * shared faces, `sharedFontsOrigin`; system-ui stands in until they arrive) in the second text colour (n800), 8 px between
 * paragraphs and none above the first or after the last, so the attachments follow at the band's own gap. The frame
 * cannot read the page's tokens, so the values stand here; each selector weighs no more than a message's own, which
 * follow and win, so an HTML mail keeps its fonts and spacing.
 */
const MAIL_V2_FRAME_STYLE =
  'body { font-family: "Onest", "Onest Fallback", system-ui, sans-serif; font-size: 14px; line-height: 22px; color: #27272a; } ' +
  "p { margin: 0 0 8px; } p:last-child { margin-bottom: 0; }";

/** One message of the open conversation: who wrote it, its text in its own sandboxed frame, its attachments. */
function MessageV2(props: {
  message: MailWorkspaceMessage;
  mailboxId: string;
  identities: SenderIdentity[];
  controller: MailboxController;
  dateConfig: DateContext;
  text: MailV2Text;
  /** Starts the reply to this conversation; absent where the person cannot write. */
  onReply?: () => void;
  /** Answers this message in the conversation's reply: Reply, Reply all or Forward from the message's "…". */
  onRespond?: (intent: MailRespondIntent, message: MailWorkspaceMessage) => void;
  /** "Use as new" of the message's "…" (absent where the person cannot write). */
  onDerive?: (kind: DraftDerivationKind, message: MailWorkspaceMessage) => unknown;
  /** Opens a draft that a deed on the message's delivery brought back, in the conversation's reply. */
  onOpenDraft?: ((draftId: string) => void) | undefined;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailMessageMessages.resolve([locale()]).t);
  const outgoing = () => isOutgoingMessage(props.message, props.identities);
  // A message the security check flags says so above its text; one whose links a policy disables shows no attachments.
  const flagged = () => {
    const security = props.message.security;
    return security && security.risk !== "none" ? security : null;
  };
  const linksDisabled = () => props.message.security?.linksDisabled ?? false;
  const sender = () => props.message.from[0];
  const senderName = () => (outgoing() ? t().you : sender()?.name || sender()?.address || t().unknownSender);
  const route = () => {
    const own = new Set(
      props.identities.filter((identity) => identity.status === "verified").map((identity) => identity.fromAddress.trim().toLowerCase()),
    );
    const recipients = props.message.to.map((address) => address.name || address.address).join(", ") || t().undisclosedRecipients;
    const all = [...props.message.to, ...props.message.cc];
    if (!outgoing() && all.some((address) => own.has(address.address.trim().toLowerCase())))
      return all.length > 1 ? props.text.toMeAndMore({ count: all.length - 1 }) : t().toMe;
    return t().toRecipient({ recipients });
  };
  const when = () => mailV2MessageTime(props.message.sentAt ?? props.message.internalDate, props.dateConfig);
  // Cloud's origin from the server: the frame's typeface loads from there, the same document in SSR and the browser.
  const cloudUrl = useMailCloudUrl();
  // The message's "…" is v1's message menu (MailSenderMessageActions); "Use as new" joins with the rebuilt reply.
  const c = () => props.controller;
  const menu = createMailMessageMenu({
    get mailboxId() {
      return props.mailboxId;
    },
    get requestUrl() {
      return c().requestPath();
    },
    get canWrite() {
      return c().canWrite();
    },
    get canAdmin() {
      return c().canAdmin();
    },
    get mailboxWide() {
      return !c().assignedOnly();
    },
    get selectionKey() {
      return c().data.selectedMessageId ?? c().data.selectedConversationId;
    },
    get selectedConversationId() {
      return c().data.selectedConversationId;
    },
    get message() {
      return props.message;
    },
    get totalMessageCount() {
      return c().selectedListItem()?.messageCount ?? c().data.detailMessages.length;
    },
    get identities() {
      return props.identities;
    },
    get conversationMessages() {
      return c().data.detailMessages;
    },
    onReassignMessage: (messageId) => c().reassignMessage(messageId),
    get onDeriveMessage() {
      return props.onDerive;
    },
    onSplitMessage: (messageId) => c().splitMessage(messageId),
    get otherActions() {
      return [
        {
          label: props.text.copyAsText,
          icon: "ti ti-clipboard-text",
          action: () => copyMailAsText({ messages: async () => [props.message], text: props.text, dateConfig: props.dateConfig }),
        },
      ];
    },
    // Reply, Reply all and Forward lead, as in v1's message menu (MailMessageCard's response actions).
    get primaryActions() {
      const respond = props.onRespond;
      if (!respond) return [];
      const replyAll = deriveReplyRecipients(props.message, "reply_all", props.identities).cc.length > 0;
      return mailConversationMenuItems({
        t: mailConversationUiMessages.resolve([locale()]).t,
        respond: { replyAll, run: (intent) => respond(intent, props.message) },
      });
    },
  });
  const format = () =>
    resolveMessageBodyFormat(
      props.controller.userPreferences().readingFormat,
      null,
      Boolean(props.message.sanitizedHtml),
      Boolean(props.message.plainText?.trim()),
    );
  const [waiting, setWaiting] = createSignal(false);
  const waitMs = 30_000;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(deadline));
  // The server already rendered the envelope. Ask the mailbox to prioritize its missing body.
  const bodyRequest = mutation.create<"unavailable" | void, boolean>({
    abortOnCleanup: true,
    mutation: async (retry, { abortSignal }) => {
      clearTimeout(deadline);
      const started = performance.now();
      const response = await apiClient.mailboxes[":mailboxId"].messages[":messageId"]["body-request"].$post(
        { param: { mailboxId: props.mailboxId, messageId: props.message.id }, json: retry ? { retry: true } : {} },
        { init: { signal: AbortSignal.any([abortSignal, AbortSignal.timeout(waitMs)]) } },
      );
      if (!response.ok) throw new Error(t().bodyRequestFailed);
      const result = await response.json();
      if (abortSignal.aborted) return;
      if (result.state === "unavailable") return "unavailable";
      if (result.state === "loaded" || retry) await c().requireWorkspaceReconcile();
      if (abortSignal.aborted) return;
      setWaiting(false);
      if (result.state !== "loaded") {
        const elapsed = Math.max(result.waitedMs, performance.now() - started);
        deadline = setTimeout(() => setWaiting(true), Math.max(0, waitMs - elapsed));
      }
    },
  });
  const missingBody = () => {
    const state = props.message.hydrationStatus;
    if (state === "complete" || state === "body") return attachments().length ? null : <Text muted>{t().noBody}</Text>;
    const failure = bodyRequest.error() ? t().bodyRequestFailed : bodyRequest.data() === "unavailable" ? t().bodyUnavailable : null;
    if (failure || state === "failed") return <Failed text={failure ?? t().bodySyncFailed} onRetry={() => void bodyRequest.mutate(true)} />;
    if (waiting())
      return (
        <Notice
          tone="warn"
          actions={[{ label: t().requestBodyAgain, busy: bodyRequest.loading(), onClick: () => void bodyRequest.mutate(true) }]}
        >
          {t().bodyWaitsForMailbox}
        </Notice>
      );
    return <Loading rows={1} lines={2} />;
  };
  onMount(() => {
    if (!format() && !["complete", "body", "failed"].includes(props.message.hydrationStatus)) void bodyRequest.mutate(false);
  });
  const attachmentHref = (id: string) => `/api/mail/mailboxes/${props.mailboxId}/messages/${props.message.id}/attachments/${id}`;
  // Images the text shows in place are part of the text, not attachments of their own.
  const attachments = () => {
    const inline = new Set(referencedContentIds(props.message.sanitizedHtml ?? "").map(normalizeContentId));
    return props.message.attachments.filter((attachment) => !attachment.contentId || !inline.has(normalizeContentId(attachment.contentId)));
  };
  const download = mutation.create<void, void>({
    abortOnCleanup: true,
    mutation: async (_, { abortSignal }) => {
      const files = attachments().map((attachment) => ({
        name: attachment.filename?.trim() || props.text.attachments,
        href: attachmentHref(attachment.id),
        size: attachment.sizeBytes,
      }));
      const zip = await importOnDemand(() => import("../mail-attachments-zip"));
      if (!zip) throw new Error(props.text.downloadFailed);
      await zip.downloadMailAttachments(files, `${props.message.subject.trim() || props.text.attachments}.zip`, abortSignal);
    },
  });
  // what its delivery or the security check says about it, above its text
  const notices = () =>
    props.message.delivery || flagged() ? (
      <>
        {/* a message the person sent whose delivery needs them: undo, its planned time, or what went wrong */}
        <Show when={props.message.delivery}>
          {(delivery) => (
            <MailDeliveryNoticeV2
              mailboxId={props.mailboxId}
              requestUrl={c().requestPath()}
              delivery={delivery()}
              canWrite={c().canWrite()}
              dateConfig={props.dateConfig}
              text={props.text}
              onReconcile={() => c().reconcileWorkspace()}
              onOpenDraft={props.onOpenDraft}
            />
          )}
        </Show>
        <Show when={flagged()}>
          {(security) => (
            <Notice
              tone={security().risk === "danger" ? "bad" : "warn"}
              icon={security().risk === "danger" ? "shield-x" : "shield-exclamation"}
              title={security().verdict === "quarantined" ? t().blockedInReader : t().checkCarefully}
            >
              {[
                ...security().findings.map((finding) => mailSecurityFindingPresentation(finding, t()).title),
                ...(security().linksDisabled ? [t().linksDisabled] : []),
              ].join(" · ")}
            </Notice>
          )}
        </Show>
      </>
    ) : undefined;
  return (
    <ReaderMessage
      selected={c().data.selectedMessageId === props.message.id}
      label={`${senderName()} · ${when()}`}
      name={senderName()}
      face={<Avatar name={senderName()} />}
      address={route()}
      addresses={[
        ...props.message.from.map((a) => a.address),
        t().toRecipient({ recipients: props.message.to.map((a) => a.address).join(", ") || t().undisclosedRecipients }),
        ...(props.message.cc.length ? [`Cc ${props.message.cc.map((a) => a.address).join(", ")}`] : []),
      ]}
      time={when()}
      end={
        <>
          <Show when={props.onReply}>
            {(reply) => <Button variant="ghost" icon="arrow-back-up" label={props.text.reply} onClick={() => reply()()} />}
          </Show>
          {/* its parts keep their headings ("Schreiben", "Darstellung"), in one column */}
          <Menu label={menu.label()} items={mailV2SectionEntries(menu.items(), {})} />
        </>
      }
      notices={notices()}
      body={
        <Show when={format()} fallback={missingBody()}>
          {(bodyFormat) => (
            // the message's own document draws in its sandboxed frame
            <MailMessageBody
              mailboxId={props.mailboxId}
              messageId={props.message.id}
              format={bodyFormat()}
              theme={props.controller.theme()}
              colors={resolveMessageColors(props.controller.userPreferences().readingFormat, null)}
              html={props.message.sanitizedHtml}
              plainText={props.message.plainText}
              attachments={props.message.attachments}
              remoteContent={props.message.remoteContent}
              linksDisabled={linksDisabled()}
              frameStyle={MAIL_V2_FRAME_STYLE}
              sharedFontsOrigin={cloudUrl ?? undefined}
              onSelectionChange={() => undefined}
            />
          )}
        </Show>
      }
      attachments={
        linksDisabled()
          ? []
          : attachments().map((attachment) => ({
              icon: mailV2FileIcon(attachment.contentType, attachment.filename ?? ""),
              name: attachment.filename?.trim() || props.text.attachments,
              size: mailV2FileSize(attachment.sizeBytes, locale()),
              href: attachmentHref(attachment.id),
            }))
      }
      attachmentsLabel={props.text.attachments}
      more={
        attachments().length > 1 && !linksDisabled() ? (
          <Button variant="text" mutation={download} failed={false} action={() => download.mutate()}>
            {props.text.downloadAll}
          </Button>
        ) : undefined
      }
      downloadError={
        download.error() ? (
          <Notice tone="bad" actions={[{ label: props.text.retry, busy: download.loading(), onClick: () => void download.mutate() }]}>
            {props.text.downloadFailed}
          </Notice>
        ) : undefined
      }
    />
  );
}

/**
 * The reader of Mail's v2: the open conversation's head with its actions, its state line, the short summary,
 * the reply and the messages, newest first, and the team's internal notes.
 */
export default function MailReaderV2(props: {
  controller: MailboxController;
  dateConfig: DateContext;
  text: MailV2Text;
  session: MailV2Session;
}) {
  const locale = useLocale();
  const readerText = createMemo(() => mailReaderMessages.resolve([locale()]).t);
  const c = () => props.controller;
  const data = () => c().data;
  const item = () => c().selectedListItem();
  const sectionFailure = (label: string) => (
    <Notice tone="bad" actions={[{ label: props.text.retry, onClick: () => void c().reconcileWorkspace() }]}>
      {label}
    </Notice>
  );
  const listHref = () => buildMailListHref(mailRouteUrl(c().requestPath()));
  const showToast = useToast();
  const [replyRequest, setReplyRequest] = createSignal(0);
  // the reply's place in the thread: on the phone the foot's "Antworten" opens it and brings it into view
  let replyPlace: HTMLDivElement | undefined;
  const answer = () => {
    setReplyRequest((count) => count + 1);
    requestAnimationFrame(() => replyPlace?.scrollIntoView({ block: "start" }));
  };
  // R answers the open conversation, as the resting reply's "Antworten R" says (cloud-dev/mail-v3-study v3, V1). Text
  // fields keep the letter (the hotkeys skip them), and a dialog or menu above the reader keeps its own keys.
  hotkeys.create({
    r: {
      label: props.text.reply,
      run: () => {
        if (reply()?.shown() && !document.querySelector('dialog[open], [aria-modal="true"], [role="menu"]')) answer();
      },
    },
  });
  /** Names why no verified sender can send, and lets a mailbox admin open the setting that fixes it (v1's reader). */
  const explainSenderUnavailable = async () => {
    const mailboxId = data().mailbox.id;
    const status = mailSenderIdentityStatusMessages.resolve([locale()]).t;
    const detail = senderUnavailableDetail(data().identities, locale());
    // one sentence, as a v2 toast takes: a confirm question always has a second button, which here would answer nothing
    if (!c().canAdmin()) return void showToast(status.cannotSendAskAdmin, { status: "bad" });
    const open = await Dialog.confirm({ title: status.cannotSend, description: detail, confirm: status.openSenderSettings });
    if (open && mailboxId === data().mailbox.id) void c().openSettings("delivery");
  };
  // "Use as new" of a message: one draft seed at a time, a failure says why (v1's, shared).
  const derive = createMailMessageDerive({
    mailboxId: () => data().mailbox.id,
    identities: () => data().identities,
    selection: () => data().selectedConversationId,
    shows: (messageId) => data().detailMessages.some((shown) => shown.id === messageId),
    explainSenderUnavailable,
  });
  // One reply per conversation: another conversation, or another mailbox, starts at rest again.
  const reply = createMemo(
    on(
      () => `${data().mailbox.id}:${data().selectedConversationId ?? ""}`,
      () =>
        data().selectedConversationId
          ? createMailV2Reply({
              controller: c(),
              session: props.session,
              dateConfig: props.dateConfig,
              text: () => props.text,
              request: replyRequest,
              explainSenderUnavailable: () => void explainSenderUnavailable(),
            })
          : null,
    ),
  );
  // The phone's foot opens the reply; while the reply is written its own foot (tools and Send) stands there instead.
  const footShown = () => c().canWrite() && Boolean(reply()?.shown()) && !reply()?.writing();
  // Newest first, each internal note at the time it was written, as v1's reader with the reply on top.
  // The internal notes as v1's reader keeps them: live updates merged, earlier pages on request, edit and delete.
  const notes = createMailConversationNotes({
    mailboxId: () => data().mailbox.id,
    conversationId: () => data().selectedConversationId,
    comments: () => data().comments,
    cursor: () => data().commentsCursor,
  });
  // Key the list by the reconciled records. The timeline wrappers are new even when only a note changed.
  // Keeping the message mounted preserves its body request, open addresses and the reader's scroll position.
  const timeline = createMemo(() =>
    buildMailConversationTimeline(data().detailMessages, notes.notes())
      .reverse()
      .map((entry) => (entry.kind === "message" ? entry.message : entry.note)),
  );
  // Keep the text until the server confirms the edit, including while comparing a concurrent change.
  const [editing, setEditing] = createSignal<ConversationComment | null>(null);
  const [noteDraft, setNoteDraft] = createSignal("");
  const [noteError, setNoteError] = createSignal<string>();
  const changedNote = () => {
    const note = editing();
    return note && notes.notes().find((item) => item.id === note.id && item.revision > note.revision);
  };
  const editNote = (note: ConversationComment) => {
    setNoteError(undefined);
    setNoteDraft(note.body ?? "");
    setEditing(note);
  };
  const saveNote = async () => {
    const original = editing();
    const note = changedNote() ?? original;
    const body = noteDraft().trim();
    if (!note || !body || !note.canEdit || notes.saving()) return;
    setNoteError(undefined);
    const saved = body === (note.body ?? "").trim() || (await notes.saveInline(note, body));
    if (editing() !== original) return;
    if (saved) setEditing(null);
    else setNoteError(notes.editError()?.message ?? mailConversationUiMessages.resolve([locale()]).t.updateCommentFailed);
  };
  const noteActions = (note: ConversationComment): { label: string; onClick: () => void }[] | undefined => {
    const edit = note.canEdit ? [{ label: readerText().editNote, onClick: () => editNote(note) }] : [];
    const remove = note.canDelete ? [{ label: readerText().deleteNote, onClick: () => notes.remove(note) }] : [];
    const actions = [...edit, ...remove];
    return actions.length === 0 ? undefined : actions;
  };
  const tags = () => data().conversationLocalTags?.tags ?? item()?.localTags ?? [];
  const assignees = () => data().collaborationState?.assignees ?? [];
  // who else reads along: the server counts this person too, so they leave out themselves, as v1's head does
  const phone = usePhone();
  const readers = () =>
    c()
      .presence()
      .participants.filter((reader) => reader.userId !== props.session.currentUserId);
  const workStatus = () => c().selectedWorkStatus();
  const menus = createMailV2ReaderMenus({
    controller: c,
    dateConfig: props.dateConfig,
    reply: () => {
      const open = reply();
      return open?.shown() ? { respond: (intent) => open.respond(intent), canReplyAll: open.canReplyAll } : null;
    },
    footDeeds: footShown,
    // the facts the phone's head drops (Zuständig, Verknüpft) open "…" there, as the deeds they are
    phoneFacts: () => {
      const first = assignees()[0];
      const linked = menus.linked();
      return [
        ...(c().assignment() || first
          ? [
              {
                title: props.text.factAssignee,
                icon: "user-check",
                items: [
                  {
                    label: first
                      ? assignees().length > 1
                        ? `${first.displayName} +${assignees().length - 1}`
                        : first.displayName
                      : props.text.assign,
                    icon: first ? "user" : "user-plus",
                    disabled: !c().assignment(),
                    onClick: () => void c().assignOpenConversation(),
                  },
                ],
              },
            ]
          : []),
        ...(linked.length > 0
          ? [
              {
                title: props.text.factLinked,
                icon: "link",
                items: linked.map((entry) => ({ label: entry.title, icon: entry.icon.replace(/^ti\s+ti-/, ""), href: entry.href })),
              },
            ]
          : []),
      ];
    },
  });
  // The dialogs' code loads once the reader stands and the browser is idle, so a press opens them at once.
  const loadSummaryDialog = () => void MailSummaryDialogV2.preload();
  onMount(() => {
    const load = () => {
      loadSummaryDialog();
      void MailLinkItemDialogV2.preload();
    };
    if (typeof requestIdleCallback === "function") {
      const idle = requestIdleCallback(load, { timeout: 2000 });
      onCleanup(() => cancelIdleCallback(idle));
    } else {
      const later = setTimeout(load, 200);
      onCleanup(() => clearTimeout(later));
    }
  });
  const editSummary = () => {
    loadSummaryDialog();
    menus.summary.edit();
  };
  const run = (actionId: "archive" | "trash") => {
    const targets = c().readerTargets(actionId);
    if (targets.length) void c().runAction(actionId, { targets });
  };
  // what the head's line says: how many messages, with whom, since when (the mockup's .ometa)
  const meta = () => {
    const messages = data().detailMessages;
    const first = messages[0];
    const other = messages.find((message) => !isOutgoingMessage(message, data().identities))?.from[0];
    return [
      props.text.messages({ count: item()?.messageCount ?? messages.length }),
      ...(other ? [other.name || other.address] : []),
      ...(first ? [props.text.since({ value: mailV2MessageTime(first.sentAt ?? first.internalDate, props.dateConfig) })] : []),
    ].join(" · ");
  };
  // the head's facts, as the mockup's: where it stands, who has it, what is linked, its tags, who reads along
  const facts = (): RecordFact[] => {
    const status = workStatus();
    const linked = menus.linked();
    const open = item();
    return [
      ...(status === "waiting" || status === "done"
        ? [
            {
              label: props.text.factState,
              status: status === "done" ? ("ok" as const) : ("warn" as const),
              value: status === "done" ? props.text.done_ : c().sidebarText().waitingForReply,
            },
          ]
        : []),
      ...(c().assignment() || assignees().length > 0
        ? [
            {
              label: props.text.factAssignee,
              // on the phone it waits in "…"; the head there holds where it stands and its tags
              wideOnly: true,
              value: (
                <Show
                  when={assignees()[0]}
                  fallback={
                    <Button variant="text" icon="user-plus" onClick={() => void c().assignOpenConversation()}>
                      {props.text.assign}
                    </Button>
                  }
                >
                  {(first) => (
                    <Button
                      variant="text"
                      avatar={<Avatar name={first().displayName} decorative />}
                      disabled={!c().assignment()}
                      onClick={() => void c().assignOpenConversation()}
                    >
                      {assignees().length > 1 ? `${first().displayName} +${assignees().length - 1}` : first().displayName}
                    </Button>
                  )}
                </Show>
              ),
            },
          ]
        : []),
      ...(linked.length > 0
        ? [
            {
              label: props.text.factLinked,
              wideOnly: true,
              value: (
                // what other apps linked to the conversation: one item opens directly, several in a menu (v1's chip)
                <Show
                  when={linked.length === 1 ? linked[0] : null}
                  fallback={
                    <Menu
                      variant="text"
                      icon="link"
                      items={linked.map((entry) => ({ label: entry.title, icon: entry.icon.replace(/^ti\s+ti-/, ""), href: entry.href }))}
                    >
                      {readerText().linkedCount({ count: linked.length })}
                    </Menu>
                  }
                >
                  {(only) => (
                    <Button variant="text" icon={only().icon.replace(/^ti\s+ti-/, "")} href={only().href}>
                      {only().title}
                    </Button>
                  )}
                </Show>
              ),
            },
          ]
        : []),
      ...(tags().length > 0 || (c().canWrite() && open)
        ? [
            {
              label: props.text.factTags,
              value: (
                <>
                  <For each={tags()}>
                    {(tag) => (
                      <Chip tag color={tag.color}>
                        {tag.name}
                      </Chip>
                    )}
                  </For>
                  <Show when={c().canWrite() && open}>
                    {(row) => (
                      <Button variant="ghost" icon="plus" label={props.text.tag} onClick={() => void c().manageConversationTags(row())} />
                    )}
                  </Show>
                </>
              ),
            },
          ]
        : []),
    ];
  };

  return (
    <Pane
      detail
      // the conversation's tall head scrolls away with the thread and leaves its line: the name, the facts that fit
      // beside it, the same deeds (cloud-dev/mail-composer-v4 v2)
      headScrolls
      label={props.text.messageText}
      back={{ label: data().listTitle, href: listHref(), onNavigate: (nav) => c().closeConversation(nav) }}
      head={
        <RecordHead
          name={data().selectedSubject || c().t().noSubject}
          meta={meta()}
          facts={facts()}
          actions={
            <>
              {/* who else reads along stands first in the deeds' row, not as a fact of its own (cloud-dev/mail-v3-study v3,
                  V4): it comes and goes live, at the row's start, so the deeds keep their place and the head its height.
                  The phone's head keeps only Erledigt and "…". */}
              <Show when={c().sharedMailbox() && !phone() && readers().length > 0}>
                <Avatar.Stack
                  people={readers().map((reader) => ({ name: reader.displayName }))}
                  label={props.text.reading({
                    names: readers()
                      .map((reader) => reader.displayName)
                      .join(", "),
                    count: readers().length,
                  })}
                />
              </Show>
              <Show when={c().canWrite() && workStatus()}>
                <Button
                  icon={workStatus() === "done" ? "arrow-back-up" : "check"}
                  onClick={() => c().setOpenConversationCompletion(workStatus() === "done" ? "open" : "done")}
                  disabled={c().completion.loading()}
                >
                  {workStatus() === "done" ? props.text.reopen : props.text.done_}
                </Button>
              </Show>
              <Show when={c().canWrite()}>
                {/* the phone keeps Erledigt and "…" at its way back: Archive and Later stand in its foot; Delete waits in
                    "…" on every width (cloud-dev/mail-v3-study v3, V4) */}
                <Button variant="ghost" icon="archive" label={props.text.archive} onClick={() => run("archive")} wideOnly />
              </Show>
              <Menu icon="clock" label={props.text.later} items={menus.later()} wideOnly />
              <Menu items={menus.more()} columns={3} />
              <Button
                variant="ghost"
                icon="x"
                label={props.text.close}
                href={listHref()}
                onNavigate={(nav) => c().closeConversation(nav)}
                closes
              />
            </>
          }
        />
      }
    >
      {/* the thread as the mockup draws it: the summary, the reply, then messages and notes, newest first */}
      <Canvas label={props.text.messageText} sticky>
        <div class={footShown() ? "mail-rp thread with-foot" : "mail-rp thread"}>
          {/* the summary in v1's states: its text, being written, failed or limited, with v1's deeds */}
          <Show when={data().detailErrors.summary}>{sectionFailure(props.text.summaryFailed)}</Show>
          <Show when={showsConversationSummary(data().conversationSummary) ? data().conversationSummary : null}>
            {(summary) => (
              <MailSummaryV2
                state={summary()}
                title={props.text.shortly}
                editLabel={props.text.edit}
                canEdit={c().canWrite()}
                generating={menus.summaryGenerate.generating()}
                onEdit={editSummary}
                onGenerate={menus.summaryGenerate.generate}
                onRemind={c().canWrite() ? menus.remind : undefined}
                action={(deed) => (
                  <Button variant="ai" disabled={deed().disabled} onClick={() => deed().onClick()}>
                    {deed().label}
                  </Button>
                )}
                menu={(items) => <Menu items={items} />}
              />
            )}
          </Show>
          <Show when={data().detailError}>{(error) => sectionFailure(error())}</Show>
          <Show when={data().detailErrors.drafts}>{sectionFailure(props.text.draftsFailed)}</Show>
          <Show
            when={
              data().collaborationError ||
              data().detailErrors.assignableUsers ||
              data().detailErrors.reminder ||
              data().detailErrors.reference ||
              data().detailErrors.activity
            }
          >
            {(error) => sectionFailure(error())}
          </Show>
          <Show when={reply()?.shown() ? reply() : null}>
            {(open) => (
              // on the phone the resting composer gives way to the foot's "Antworten"; the open reply stands here
              // pointing at or focusing the resting composer loads the composer's code at once, before the idle time does
              <div
                ref={replyPlace}
                class={open().writing() ? "reply" : "reply resting"}
                role="group"
                aria-label={open().label()}
                onPointerEnter={preloadMailComposer}
                onFocusIn={preloadMailComposer}
              >
                {/* Mail's own reply box keeps the place of the resting composer */}
                <Show when={open().writing()} fallback={open().rest()}>
                  <div class="open">{open().box()}</div>
                </Show>
              </div>
            )}
          </Show>
          <Show when={data().detailErrors.comments}>{sectionFailure(props.text.notesFailed)}</Show>
          <For each={timeline()}>
            {(entry) =>
              "hydrationStatus" in entry ? (
                <MessageV2
                  message={entry}
                  mailboxId={data().mailbox.id}
                  identities={data().identities}
                  controller={c()}
                  dateConfig={props.dateConfig}
                  text={props.text}
                  onReply={c().canWrite() ? () => setReplyRequest((count) => count + 1) : undefined}
                  onRespond={reply()?.shown() ? (intent, message) => reply()?.respond(intent, message) : undefined}
                  onDerive={c().canWrite() && !c().assignedOnly() ? derive.derive : undefined}
                  onOpenDraft={reply()?.shown() ? (draftId) => reply()?.openDraft(draftId) : undefined}
                />
              ) : (
                <Show
                  when={!entry.deletedAt && entry.body !== null}
                  fallback={
                    <ReaderNote
                      gone
                      title={`${readerText().noteDeletedBy({ name: entry.author.displayName })} · ${mailV2MessageTime(entry.deletedAt ?? entry.createdAt, props.dateConfig)}`}
                    />
                  }
                >
                  <ReaderNote
                    title={`${props.text.noteBy({ name: entry.author.displayName })} · ${mailV2MessageTime(entry.createdAt, props.dateConfig)}`}
                    deeds={noteActions(entry)}
                  >
                    {entry.body ?? ""}
                  </ReaderNote>
                </Show>
              )
            }
          </For>
          {/* earlier notes come on request, after the oldest message (the timeline is newest first) */}
          <Show when={notes.earlierError()}>
            {(error) => (
              <Notice tone="bad" actions={[{ label: props.text.retry, onClick: () => void notes.loadEarlier() }]}>
                {error()}
              </Notice>
            )}
          </Show>
          <Show when={notes.hasEarlier() && !notes.earlierError()}>
            <Button variant="text" busy={notes.loadingEarlier()} onClick={() => void notes.loadEarlier()}>
              {readerText().earlierNotes}
            </Button>
          </Show>
          {/* the phone's foot: the reply opens from here, Later and Archive beside it */}
          <Show when={footShown()}>
            <ReaderFoot label={props.text.reply}>
              <Button icon="arrow-back-up" onClick={answer}>
                {props.text.reply}
              </Button>
              <Menu icon="clock" label={props.text.later} items={menus.later()} />
              <Button variant="ghost" icon="archive" label={props.text.archive} onClick={() => run("archive")} />
            </ReaderFoot>
          </Show>
        </div>
      </Canvas>
      <Dialog
        title={props.text.editNoteTitle}
        open={editing() !== null}
        onOpenChange={(open) => {
          if (!open && !notes.saving()) setEditing(null);
        }}
        foot={
          <>
            <Button disabled={notes.saving()} onClick={() => setEditing(null)}>
              {readerText().cancel}
            </Button>
            <Button
              variant="primary"
              disabled={!noteDraft().trim() || changedNote()?.canEdit === false}
              busy={notes.saving()}
              onClick={() => void saveNote()}
            >
              {changedNote()?.canEdit ? props.text.useOwnNote : readerText().saveNote}
            </Button>
          </>
        }
      >
        <Show when={noteError()}>{(error) => <Notice tone="bad">{error()}</Notice>}</Show>
        <Show when={changedNote()}>
          {(current) => (
            <Notice tone="warn" title={props.text.currentNote}>
              {current().body ?? props.text.noteDeleted}
            </Notice>
          )}
        </Show>
        <Input
          disabled={notes.saving()}
          multiline
          rows={6}
          label={editing() ? props.text.noteBy({ name: editing()!.author.displayName }) : readerText().editNote}
          value={noteDraft()}
          onInput={setNoteDraft}
        />
      </Dialog>
      <Show when={menus.summary.target()} keyed>
        {(target) => (
          <MailSummaryDialogV2
            target={target}
            onSaved={(saved, summary) => void menus.summary.saved(saved, summary)}
            onClose={menus.summary.close}
          />
        )}
      </Show>
      <Show when={menus.linkExisting.target()} keyed>
        {(target) => (
          // A menu entry is no place to wait on: chosen while its code still loads, the dialog stands at once with its
          // title and placeholders, and Abbrechen closes it; the search takes its place when the code has come.
          <Suspense
            fallback={
              <Dialog
                title={mailMailboxViewMessages.resolve([locale()]).t.linkSpaceItem}
                open
                onOpenChange={(open) => !open && menus.linkExisting.close()}
                foot={<Button onClick={() => menus.linkExisting.close()}>{mailConversationUiMessages.resolve([locale()]).t.cancel}</Button>}
              >
                <Loading rows={3} />
              </Dialog>
            }
          >
            <MailLinkItemDialogV2
              search={async (query, signal) =>
                (await menus.linkExisting.search(target, query, signal)).map((item) => ({
                  value: item.ref.id,
                  label: item.title,
                  ...(item.metadata?.[0]?.value ? { meta: item.metadata[0].value } : {}),
                }))
              }
              link={(itemId, signal) => menus.linkExisting.link(target, itemId, signal)}
              onLinked={menus.linkExisting.linked}
              onClose={menus.linkExisting.close}
            />
          </Suspense>
        )}
      </Show>
    </Pane>
  );
}
