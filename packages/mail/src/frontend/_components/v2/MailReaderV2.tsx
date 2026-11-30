import { importOnDemand } from "@k2b/cloud/browser/reload";
import type { DateContext } from "@k2b/stdlib";
import { prompts, toast, useLocale } from "@k2b/ui";
import {
  Avatar,
  Band,
  Bar,
  Button,
  Canvas,
  Chip,
  Dialog,
  Inline,
  Input,
  Menu,
  Notice,
  Pane,
  Row,
  Text,
  Tiles,
  type TwoActions,
} from "@k2b/ui/v2";
import { createMemo, createSignal, For, on, Show } from "solid-js";
import type { DraftDerivationKind, SenderIdentity } from "../../../contracts";
import type { ConversationComment } from "../../../service/collaboration";
import type { MailWorkspaceMessage } from "../../../service/workspace";
import type { MailboxController } from "../../mail-workspace";
import MailMessageBody from "../MailMessageBody";
import { createMailMessageMenu } from "../MailSenderMessageActions";
import { useMailCloudUrl } from "../mail-cloud-id";
import { deriveReplyRecipients } from "../mail-compose-derivation";
import { isOutgoingMessage } from "../mail-conversation-history";
import { type MailRespondIntent, mailConversationMenuItems } from "../mail-conversation-menu";
import { createMailConversationNotes } from "../mail-conversation-notes";
import { buildMailConversationTimeline } from "../mail-conversation-timeline";
import { mailConversationUiMessages } from "../mail-conversation-ui-messages";
import { createMailMessageDerive } from "../mail-derive-message";
import { mailMessageMessages } from "../mail-message-messages";
import { normalizeContentId, referencedContentIds, resolveMessageBodyFormat, resolveMessageColors } from "../mail-message-presentation";
import { buildMailListHref, mailRouteUrl } from "../mail-navigation";
import { mailReaderMessages } from "../mail-reader-messages";
import { mailSecurityFindingPresentation } from "../mail-security-finding";
import { mailSenderIdentityStatusMessages, senderUnavailableDetail } from "../mail-sender-identity-status";
import { showsConversationSummary } from "../mail-summary-presentation";
import { MailDeliveryNoticeV2 } from "./MailDeliveryNoticeV2";
import { createMailV2Reply, type MailV2Session } from "./MailReplyV2";
import MailSummaryV2 from "./MailSummaryV2";
import { copyMailAsText } from "./mail-copy-text-action";
import { mailV2MenuEntries } from "./mail-v2-menu";
import type { MailV2Text } from "./mail-v2-messages";
import { createMailV2ReaderMenus } from "./mail-v2-reader-menus";
import { mailV2MessageTime } from "./mail-v2-time";

/**
 * The message frame's defaults on v2 (mockup mail.html): reading text in IBM Plex Sans 14/22 (the frame loads Cloud's
 * shared faces, `sharedFontsOrigin`; system-ui stands in until they arrive) in the second text colour (n800), 8 px between
 * paragraphs and none above the first or after the last, so the attachments follow at the band's own gap. The frame
 * cannot read the page's tokens, so the values stand here; each selector weighs no more than a message's own, which
 * follow and win, so an HTML mail keeps its fonts and spacing.
 */
const MAIL_V2_FRAME_STYLE =
  'body { font-family: "IBM Plex Sans", system-ui, sans-serif; font-size: 14px; line-height: 22px; color: #27272a; } ' +
  "p { margin: 0 0 8px; } p:last-child { margin-bottom: 0; }";

const attachmentIcon = (contentType: string, name: string): string => {
  if (contentType === "application/pdf" || name.toLowerCase().endsWith(".pdf")) return "file-type-pdf";
  if (contentType.startsWith("image/")) return "photo";
  if (contentType.startsWith("text/")) return "file-text";
  return "file";
};

const formatSize = (bytes: number, locale: string): string =>
  bytes < 1024 * 1024
    ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(Math.max(1, Math.round(bytes / 1024)))} KB`
    : `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(bytes / (1024 * 1024))} MB`;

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
    return !outgoing() && props.message.to.some((recipient) => own.has(recipient.address.trim().toLowerCase()))
      ? t().toMe
      : t().toRecipient({ recipients });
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
  const attachmentHref = (id: string) => `/api/mail/mailboxes/${props.mailboxId}/messages/${props.message.id}/attachments/${id}`;
  // Images the text shows in place are part of the text, not attachments of their own.
  const attachments = () => {
    const inline = new Set(referencedContentIds(props.message.sanitizedHtml ?? "").map(normalizeContentId));
    return props.message.attachments.filter((attachment) => !attachment.contentId || !inline.has(normalizeContentId(attachment.contentId)));
  };
  const downloadAll = async () => {
    const files = attachments().map((attachment) => ({
      name: attachment.filename?.trim() || props.text.attachments,
      href: attachmentHref(attachment.id),
      size: attachment.sizeBytes,
    }));
    try {
      const zip = await importOnDemand(() => import("../mail-attachments-zip"));
      if (zip)
        await zip.downloadMailAttachments(
          files,
          `${props.message.subject.trim() || props.text.attachments}.zip`,
          new AbortController().signal,
        );
    } catch {
      toast.error(props.text.retry);
    }
  };
  return (
    <Band label={`${senderName()} · ${when()}`}>
      <Row
        avatar={{ name: senderName() }}
        strong
        lines={[senderName(), `${route()} · ${when()}`]}
        meta={outgoing() ? undefined : sender()?.address}
        end={
          <>
            <Show when={props.onReply}>
              {(reply) => <Button variant="ghost" icon="arrow-back-up" label={props.text.reply} onClick={() => reply()()} />}
            </Show>
            <Menu label={menu.label()} items={mailV2MenuEntries(menu.items())} />
          </>
        }
      />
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
            actions={[{ label: t().securityHelp, href: "/app/mail/help/mail-security" }]}
          >
            {[
              ...security().findings.map((finding) => mailSecurityFindingPresentation(finding, t()).title),
              ...(security().linksDisabled ? [t().linksDisabled] : []),
            ].join(" · ")}
          </Notice>
        )}
      </Show>
      <Show when={format()} fallback={<Text muted>{props.text.bodyLoading}</Text>}>
        {(bodyFormat) => (
          <Canvas label={props.text.messageText}>
            {/* The message's own document draws in its sandboxed frame; it stands on the text edge of the band. */}
            <div style={{ "padding-inline": "var(--k2-edge)" }}>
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
            </div>
          </Canvas>
        )}
      </Show>
      <Show when={attachments().length > 0 && !linksDisabled()}>
        <Tiles
          label={props.text.attachments}
          items={attachments().map((attachment) => ({
            icon: attachmentIcon(attachment.contentType, attachment.filename ?? ""),
            title: attachment.filename?.trim() || props.text.attachments,
            meta: formatSize(attachment.sizeBytes, locale()),
            href: attachmentHref(attachment.id),
          }))}
          more={attachments().length > 1 ? { label: props.text.downloadAll, onClick: () => void downloadAll() } : undefined}
        />
      </Show>
    </Band>
  );
}

/**
 * The reader of Mail's v2 pilot: the open conversation's head with its actions, its state line, the short summary,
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
  const listHref = () => buildMailListHref(mailRouteUrl(c().requestPath()));
  const [replyRequest, setReplyRequest] = createSignal(0);
  /** Names why no verified sender can send, and lets a mailbox admin open the setting that fixes it (v1's reader). */
  const explainSenderUnavailable = async () => {
    const mailboxId = data().mailbox.id;
    const status = mailSenderIdentityStatusMessages.resolve([locale()]).t;
    const detail = senderUnavailableDetail(data().identities, locale());
    if (!c().canAdmin()) return void (await prompts.error(`${detail} ${status.askAdmin}`, { title: status.cannotSend }));
    const open = await prompts.confirm(detail, { title: status.cannotSend, confirmText: status.openSenderSettings });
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
            })
          : null,
    ),
  );
  // Newest first, each internal note at the time it was written, as v1's reader with the reply on top.
  // The internal notes as v1's reader keeps them: live updates merged, earlier pages on request, edit and delete.
  const notes = createMailConversationNotes({
    mailboxId: () => data().mailbox.id,
    conversationId: () => data().selectedConversationId,
    comments: () => data().comments,
    cursor: () => data().commentsCursor,
  });
  const timeline = createMemo(() => buildMailConversationTimeline(data().detailMessages, notes.notes()).reverse());
  // A note is edited in a dialog over the reader; the save runs after it closes, a failure offers Retry (v1's).
  const [editing, setEditing] = createSignal<ConversationComment | null>(null);
  const [noteDraft, setNoteDraft] = createSignal("");
  const editNote = (note: ConversationComment) => {
    setNoteDraft(note.body ?? "");
    setEditing(note);
  };
  const saveNote = () => {
    const note = editing();
    const body = noteDraft().trim();
    if (!note || !body) return;
    setEditing(null);
    if (body !== (note.body ?? "").trim()) void notes.save(note, body);
  };
  const noteActions = (note: ConversationComment): TwoActions | undefined => {
    const edit = note.canEdit ? [{ label: readerText().editNote, onClick: () => editNote(note) }] : [];
    const remove = note.canDelete ? [{ label: readerText().deleteNote, onClick: () => notes.remove(note) }] : [];
    const actions = [...edit, ...remove];
    return actions.length === 0 ? undefined : actions.length === 1 ? [actions[0]!] : [actions[0]!, actions[1]!];
  };
  const tags = () => data().conversationLocalTags?.tags ?? item()?.localTags ?? [];
  const assignees = () => data().collaborationState?.assignees ?? [];
  const readers = () => c().presence().participants;
  const workStatus = () => c().selectedWorkStatus();
  const menus = createMailV2ReaderMenus({
    controller: c,
    dateConfig: props.dateConfig,
    reply: () => {
      const open = reply();
      return open?.shown() ? { respond: (intent) => open.respond(intent), canReplyAll: open.canReplyAll } : null;
    },
  });
  const run = (actionId: "archive" | "trash") => {
    const open = item();
    const target = open ? c().actionTargetForItem(open, actionId) : null;
    if (target) void c().runAction(actionId, { targets: [target] });
  };
  const statusChip = () => {
    const status = workStatus();
    if (status === "waiting") return <Chip status="warn">{c().sidebarText().waitingForReply}</Chip>;
    if (status === "done") return <Chip status="ok">{props.text.done_}</Chip>;
    return null;
  };

  return (
    <Pane
      detail
      label={props.text.messageText}
      back={{ label: data().listTitle, href: listHref(), onNavigate: (nav) => c().closeConversation(nav) }}
      head={
        <Bar
          start={<Text type="lead">{data().selectedSubject || c().t().noSubject}</Text>}
          end={
            <>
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
                <Button variant="ghost" icon="archive" label={props.text.archive} onClick={() => run("archive")} />
                <Button variant="ghost" icon="trash" label={props.text.delete} onClick={() => run("trash")} />
              </Show>
              <Menu icon="clock" label={props.text.later} items={menus.later()} />
              <Show when={c().assignment()}>
                <Show
                  when={assignees()[0]}
                  fallback={
                    <Button variant="ghost" icon="user-plus" label={props.text.assign} onClick={() => void c().assignOpenConversation()} />
                  }
                >
                  {(first) => (
                    <Button
                      variant="ghost"
                      avatar={{ name: first().displayName }}
                      label={props.text.assignedTo({ name: first().displayName })}
                      onClick={() => void c().assignOpenConversation()}
                    />
                  )}
                </Show>
              </Show>
              <Menu items={menus.more()} />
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
      // The conversation's state stays under the head while the reader scrolls (Pane status).
      status={
        <Bar
          start={
            <Inline>
              <Text type="meta">{props.text.messages({ count: item()?.messageCount ?? data().detailMessages.length })}</Text>
              {statusChip()}
              <For each={tags()}>
                {(tag) => (
                  <Chip tag color={tag.color}>
                    {tag.name}
                  </Chip>
                )}
              </For>
              {/* What other apps linked to the conversation: one item opens directly, several in a menu (v1's chip). */}
              <Show when={menus.linked().length > 0}>
                <Show
                  when={menus.linked().length === 1 ? menus.linked()[0] : null}
                  fallback={
                    <Menu
                      icon="link"
                      items={menus
                        .linked()
                        .map((linked) => ({ label: linked.title, icon: linked.icon.replace(/^ti\s+ti-/, ""), href: linked.href }))}
                    >
                      {readerText().linkedCount({ count: menus.linked().length })}
                    </Menu>
                  }
                >
                  {(only) => (
                    <Chip icon="link" href={only().href}>
                      {readerText().linkedCount({ count: 1 })}
                    </Chip>
                  )}
                </Show>
              </Show>
              <Show when={c().canWrite() && item()}>
                {(open) => (
                  <Chip icon="plus" onClick={() => void c().manageConversationTags(open())}>
                    {props.text.tag}
                  </Chip>
                )}
              </Show>
            </Inline>
          }
          end={
            <Show when={readers().length > 0}>
              <For each={readers().slice(0, 3)}>{(reader) => <Avatar name={reader.displayName} />}</For>
              <Text type="meta">
                {props.text.reading({
                  names: readers()
                    .map((reader) => reader.displayName)
                    .join(", "),
                })}
              </Text>
            </Show>
          }
        />
      }
    >
      {/* the summary in v1's states: its text, being written, failed or limited, with v1's deeds */}
      <Show when={showsConversationSummary(data().conversationSummary) ? data().conversationSummary : null}>
        {(summary) => (
          <MailSummaryV2
            state={summary()}
            title={props.text.shortly}
            editLabel={props.text.edit}
            canEdit={c().canWrite()}
            editing={menus.summary.saving()}
            generating={menus.summaryGenerate.generating()}
            onEdit={() => void menus.summary.edit()}
            onGenerate={menus.summaryGenerate.generate}
            onRemind={c().canWrite() ? menus.remind : undefined}
          />
        )}
      </Show>
      <Show when={data().detailError}>{(error) => <Notice tone="bad">{error()}</Notice>}</Show>
      <Show when={reply()?.shown() ? reply() : null}>
        {(open) => (
          <Show when={open().writing()} fallback={open().rest()}>
            <Canvas label={open().label()}>
              {/* Mail's own reply box, framed by itself, keeps the place of the resting composer: 12 px above and below, 8 px from the column's edges. */}
              <div style={{ padding: "12px 8px" }}>{open().box()}</div>
            </Canvas>
          </Show>
        )}
      </Show>
      <For each={timeline()}>
        {(entry) =>
          entry.kind === "message" ? (
            <MessageV2
              message={entry.message}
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
              when={!entry.note.deletedAt && entry.note.body !== null}
              fallback={
                <Notice tone="note" icon="lock" title={readerText().noteDeletedBy({ name: entry.note.author.displayName })}>
                  {mailV2MessageTime(entry.note.deletedAt ?? entry.note.createdAt, props.dateConfig)}
                </Notice>
              }
            >
              <Notice
                tone="note"
                title={props.text.noteBy({ name: entry.note.author.displayName })}
                meta={mailV2MessageTime(entry.note.createdAt, props.dateConfig)}
                actions={noteActions(entry.note)}
              >
                {entry.note.body ?? ""}
              </Notice>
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
        <Band>
          <Button variant="text" disabled={notes.loadingEarlier()} onClick={() => void notes.loadEarlier()}>
            {readerText().earlierNotes}
          </Button>
        </Band>
      </Show>
      <Dialog
        title={props.text.editNoteTitle}
        open={editing() !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        foot={
          <>
            <Button onClick={() => setEditing(null)}>{readerText().cancel}</Button>
            <Button variant="primary" disabled={!noteDraft().trim()} busy={notes.saving()} onClick={saveNote}>
              {readerText().saveNote}
            </Button>
          </>
        }
      >
        <Input
          multiline
          rows={6}
          label={editing() ? props.text.noteBy({ name: editing()!.author.displayName }) : readerText().editNote}
          value={noteDraft()}
          onInput={setNoteDraft}
        />
      </Dialog>
    </Pane>
  );
}
