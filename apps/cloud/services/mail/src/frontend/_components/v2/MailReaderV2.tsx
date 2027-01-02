import { importOnDemand } from "@k2b/cloud/browser/reload";
import type { DateContext } from "@k2b/stdlib";
import { hotkeys, mutation } from "@k2b/stdlib/solid";
import { useLocale } from "@k2b/ui";
import {
  Avatar,
  Button,
  Canvas,
  Dialog,
  Dot,
  Empty,
  Facts,
  Failed,
  Icon,
  Inline,
  Input,
  Loading,
  Menu,
  Notice,
  Pane,
  Popover,
  Prose,
  RecordHead,
  Text,
  usePhone,
  useToast,
  VisuallyHidden,
} from "@k2b/ui/v2";
import { type ComponentProps, createEffect, createMemo, createSignal, For, lazy, on, onCleanup, onMount, Show, Suspense } from "solid-js";
import { apiClient } from "../../../api/client";
import type { DraftDerivationKind, SenderIdentity } from "../../../contracts";
import { mailTagSearch } from "../../../search-url";
import type { ConversationComment } from "../../../service/collaboration";
import type { MailWorkspaceMessage } from "../../../service/workspace";
import type { MailboxController } from "../../mail-workspace";
import { readApiError } from "../api-response";
import MailMessageBody from "../MailMessageBody";
import { createMailMessageMenu } from "../MailSenderMessageActions";
import { getMailAction } from "../mail-actions";
import { useMailCloudUrl } from "../mail-cloud-id";
import { deriveReplyRecipients } from "../mail-compose-derivation";
import { isOutgoingMessage } from "../mail-conversation-history";
import { type MailRespondIntent, mailActionLabel, mailConversationMenuItems } from "../mail-conversation-menu";
import { createMailConversationNotes } from "../mail-conversation-notes";
import { buildMailConversationTimeline } from "../mail-conversation-timeline";
import { mailConversationUiMessages } from "../mail-conversation-ui-messages";
import { createMailMessageDerive } from "../mail-derive-message";
import { describeUnavailableMailDetails } from "../mail-detail-availability";
import { mailMailboxViewMessages } from "../mail-mailbox-view-messages";
import { mailMessageMessages } from "../mail-message-messages";
import { attachmentPreviewKind, resolveMessageBodyFormat, resolveMessageColors } from "../mail-message-presentation";
import { buildMailListHref, buildMailSearchHref, mailRouteUrl } from "../mail-navigation";
import { mailReaderMessages } from "../mail-reader-messages";
import { mailSecurityFindingPresentation } from "../mail-security-finding";
import { mailSenderIdentityStatusMessages, senderUnavailableDetail } from "../mail-sender-identity-status";
import { showsConversationSummary } from "../mail-summary-presentation";
import { ReaderMessage, ReaderNote } from "./MailboxPort";
import { MailDeliveryNoticeV2 } from "./MailDeliveryNoticeV2";
import type { MailLinkItemDialogV2 as LinkDialog } from "./MailLinkItemDialogV2";
import { createMailV2Reply, type MailV2Session } from "./MailReplyV2";
import type { MailSummaryDialogV2 as SummaryDialog } from "./MailSummaryDialogV2";
import MailSummaryV2 from "./MailSummaryV2";
import { MailTag } from "./MailTag";
import { copyMailAsText } from "./mail-copy-text-action";
import { fileHref, messageFiles, replyHistory } from "./mail-thread";
import { mailV2FileIcon, mailV2FileSize } from "./mail-v2-files";
import { mailV2SectionEntries } from "./mail-v2-menu";
import type { MailV2Text } from "./mail-v2-messages";
import { createMailV2ReaderMenus } from "./mail-v2-reader-menus";
import { mailV2MessageTime, mailV2ThreadTime } from "./mail-v2-time";

// The reader's dialogs load when first opened, outside the workspace's eager budget. A load that fails says so with
// Reload (`importOnDemand`), and the dialog stays away.
const MailThreadFiles = lazy(async () => {
  const viewer = await importOnDemand(() => import("./MailThreadFiles"));
  return { default: viewer?.default ?? (() => null) };
});
const MailSummaryDialogV2 = lazy(async () => {
  const loaded = await importOnDemand(() => import("./MailSummaryDialogV2"));
  return { default: loaded?.MailSummaryDialogV2 ?? ((_: ComponentProps<typeof SummaryDialog>) => null) };
});
const MailLinkItemDialogV2 = lazy(async () => {
  const loaded = await importOnDemand(() => import("./MailLinkItemDialogV2"));
  return { default: loaded?.MailLinkItemDialogV2 ?? ((_: ComponentProps<typeof LinkDialog>) => null) };
});

/**
 * The message frame's defaults on v2: reading text in Onest 14/23.1 (the frame loads Cloud's
 * shared faces, `sharedFontsOrigin`; system-ui stands in until they arrive) in the main text colour, 8 px between
 * paragraphs and none above the first or after the last, so the attachments follow at the band's own gap. The frame
 * cannot read the page's tokens, so the values stand here; each selector weighs no more than a message's own, which
 * follow and win, so an HTML mail keeps its fonts and spacing.
 */
const MAIL_V2_FRAME_STYLE =
  'body { font-family: "Onest", "Onest Fallback", system-ui, sans-serif; font-size: 14px; line-height: 23.1px; color: #1b1e24; } ' +
  "p { margin: 0 0 8px; } p:last-child { margin-bottom: 0; }";

/** How long a missing text may take before the message says that the mailbox is slow. */
const BODY_WAIT_MS = 30_000;

/** One message of the open conversation: who wrote it, its text in its own sandboxed frame, its attachments. */
function MessageV2(props: {
  message: MailWorkspaceMessage;
  chat: boolean;
  chatTime: string;
  marked: boolean;
  source?: MailWorkspaceMessage;
  original?: MailWorkspaceMessage;
  jump: (message: MailWorkspaceMessage) => void;
  openFile: (href: string) => void;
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
  /** Its text is there to read, or it has none. */
  onShown: () => void;
  /** Opens a draft that a deed on the message's delivery brought back, in the conversation's reply. */
  onOpenDraft?: ((draftId: string, written?: boolean) => void) | undefined;
}) {
  const locale = useLocale();
  const showToast = useToast();
  const t = createMemo(() => mailMessageMessages.resolve([locale()]).t);
  const outgoing = () => isOutgoingMessage(props.message, props.identities);
  // A message the security check flags says so above its text; one whose links a policy disables shows no attachments.
  const flagged = () => {
    const security = props.message.security;
    return security && security.risk !== "none" ? security : null;
  };
  const linksDisabled = () => props.message.security?.linksDisabled ?? false;
  const sender = () => props.message.from[0];
  const senderName = () =>
    props.message.writer?.mine ? t().you : props.message.writer?.name || sender()?.name || sender()?.address || t().unknownSender;
  const route = () => {
    const own = new Set(
      props.identities.filter((identity) => identity.status === "verified").map((identity) => identity.fromAddress.trim().toLowerCase()),
    );
    const recipients = props.message.to.map((recipient) =>
      !outgoing() && own.has(recipient.address.trim().toLowerCase()) ? props.text.me : recipient.name || recipient.address,
    );
    return t().toRecipient({ recipients: recipients.join(", ") || t().undisclosedRecipients });
  };
  const envelope = () => {
    const { from, to, cc } = props.message;
    return [
      { label: props.text.fromField, people: from },
      { label: props.text.to, people: to },
      { label: "Cc", people: cc },
    ].flatMap(({ label, people }) =>
      people.map(({ name, address }) => ({ label, value: name || address, hint: name ? address : undefined, copy: address })),
    );
  };
  const when = () => (props.chat ? props.chatTime : mailV2ThreadTime(props.message.sentAt ?? props.message.internalDate, props.dateConfig));
  // Cloud's origin from the server: the frame's typeface loads from there, the same document in SSR and the browser.
  const cloudUrl = useMailCloudUrl();
  // The message's "…" is v1's message menu (MailSenderMessageActions); "Use as new" joins with the rebuilt reply.
  const c = () => props.controller;
  const attachmentHref = (id: string) => fileHref(props.mailboxId, props.message.id, id);
  const attachments = createMemo(() => messageFiles(props.message));
  const attachmentsLoaded = () => props.message.attachmentsState === "complete";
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
      showToast(props.text.downloadFailed, { status: "bad", retry: downloadAll });
    }
  };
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
      return attachmentsLoaded() && attachments().length > 1
        ? [{ label: props.text.downloadAll, icon: "ti ti-download", action: downloadAll }]
        : [];
    },
    get copyActions() {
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
      const actions = mailConversationMenuItems({
        t: mailConversationUiMessages.resolve([locale()]).t,
        respond: { replyAll, run: (intent) => respond(intent, props.message) },
      });
      const original = props.original;
      return original
        ? [...actions, { label: props.text.originalReply, icon: "ti ti-arrow-back-up", action: () => respond("reply", original) }]
        : actions;
    },
  });
  const format = () =>
    resolveMessageBodyFormat(
      props.controller.userPreferences().readingFormat,
      null,
      Boolean(props.message.sanitizedHtml),
      Boolean(props.message.plainText?.trim()),
    );
  const textMissing = () => !format() && !["complete", "body"].includes(props.message.hydrationStatus);
  const [waiting, setWaiting] = createSignal(false);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(deadline));
  // The envelope came before the text. Ask the mailbox for this text first; `retry` asks again after a failure.
  const bodyRequest = mutation.create<"unavailable" | void, boolean>({
    abortOnCleanup: true,
    mutation: async (retry, { abortSignal }) => {
      clearTimeout(deadline);
      const started = performance.now();
      const response = await apiClient.mailboxes[":mailboxId"].messages[":messageId"]["body-request"].$post(
        { param: { mailboxId: props.mailboxId, messageId: props.message.id }, json: retry ? { retry: true } : {} },
        { init: { signal: AbortSignal.any([abortSignal, AbortSignal.timeout(BODY_WAIT_MS)]) } },
      );
      if (!response.ok) throw new Error(t().bodyRequestFailed);
      const result = await response.json();
      if (abortSignal.aborted) return;
      if (result.state === "unavailable") return "unavailable";
      if (result.state === "loaded" || retry) await c().requireWorkspaceReconcile();
      if (abortSignal.aborted) return;
      setWaiting(false);
      if (result.state !== "loaded") {
        const waited = Math.max(result.waitedMs, performance.now() - started);
        deadline = setTimeout(() => setWaiting(true), Math.max(0, BODY_WAIT_MS - waited));
      }
    },
  });
  // Nothing to wait for: a message of attachments only, or one whose text could not be loaded.
  createEffect(() => {
    if (!format() && (!textMissing() || props.message.hydrationStatus === "failed")) props.onShown();
  });
  let textPlace: HTMLDivElement | undefined;
  onMount(() => {
    if (!textPlace || !textMissing() || props.message.hydrationStatus === "failed") return;
    // Only a message in view asks, so a long conversation does not request every text at once.
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.disconnect();
      if (textMissing()) void bodyRequest.mutate(false);
    });
    seen.observe(textPlace);
    onCleanup(() => seen.disconnect());
  });
  /** What stands where the text would be: nothing beside attachments, why it is missing, or that it still comes. */
  const withoutText = () => {
    const again = () => void bodyRequest.mutate(true);
    const failure = () =>
      bodyRequest.error()
        ? t().bodyRequestFailed
        : bodyRequest.data() === "unavailable"
          ? t().bodyUnavailable
          : props.message.hydrationStatus === "failed"
            ? t().bodySyncFailed
            : null;
    return (
      <Show when={textMissing()} fallback={attachments().length ? null : <Empty quiet text={t().noBody} />}>
        <Show
          // the messages around it stay in sight, so one quiet line says it; while it is asked for, the text is on its way
          when={!bodyRequest.loading() && failure()}
          fallback={
            <div ref={textPlace}>
              <Show when={waiting() && !bodyRequest.loading()} fallback={<Loading rows={1} lines={2} />}>
                <div role="status">
                  <Empty quiet text={t().bodyWaitsForMailbox} inlineAction={{ label: t().requestBodyAgain, onClick: again }} />
                </div>
              </Show>
            </div>
          }
        >
          {(reason) => <Failed quiet text={reason()} onRetry={again} />}
        </Show>
      </Show>
    );
  };
  /** Under the files of a message whose text came first: that they still load, or why they are missing. */
  const attachmentsState = () => {
    const failure = () =>
      bodyRequest.error()
        ? t().bodyRequestFailed
        : bodyRequest.data() === "unavailable"
          ? t().attachmentsUnavailable
          : t().attachmentsLoadFailed;
    return (
      <Show when={!attachmentsLoaded() && props.message.attachments.length > 0 && !linksDisabled()}>
        <div role="status" data-mail-attachments-state={props.message.attachmentsState}>
          <Show
            when={props.message.attachmentsState === "failed" && !bodyRequest.loading()}
            fallback={
              <Empty quiet text={props.message.attachmentsState === "too_large" ? t().attachmentsTooLarge : t().attachmentsLoading} />
            }
          >
            <Failed quiet text={failure()} onRetry={() => void bodyRequest.mutate(true)} />
          </Show>
        </div>
      </Show>
    );
  };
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
      label={`${senderName()} · ${when()}`}
      messageId={props.message.id}
      marked={props.marked}
      mine={props.message.writer?.mine}
      reference={
        <Show when={props.source}>
          {(source) => (
            <button type="button" class="mail-reference" onClick={() => props.jump(source())}>
              <i class="ti ti-arrow-back-up" aria-hidden="true" />
              <span>
                <VisuallyHidden>{props.text.jumpToSource} </VisuallyHidden>
                {source().writer?.mine ? t().you : source().writer?.name || source().from[0]?.name || source().from[0]?.address}
              </span>
              <span>{source().preview || source().subject}</span>
            </button>
          )}
        </Show>
      }
      name={senderName()}
      team={props.message.writer && !props.message.writer.mine ? props.text.team : undefined}
      destination={props.chat && (props.message.writer || outgoing()) ? route() : undefined}
      face={<Avatar name={props.message.writer?.name || senderName()} lines={2} soft decorative />}
      address={
        <Show when={!props.chat}>
          <Popover variant="text" title={props.text.envelope} content={<Facts items={envelope()} />}>
            {route()}
          </Popover>
        </Show>
      }
      time={when()}
      end={
        <>
          <Show when={!props.chat && props.onReply}>
            {(reply) => <Button variant="ghost" icon="arrow-back-up" label={props.text.reply} onClick={() => reply()()} />}
          </Show>
          {/* its parts keep their headings ("Schreiben", "Darstellung"), in one column */}
          <Menu label={menu.label()} items={mailV2SectionEntries(menu.items(), {})} />
        </>
      }
      notices={notices()}
      body={
        <Show when={format()} fallback={withoutText()}>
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
              attachmentsLoaded={attachmentsLoaded()}
              remoteContent={props.message.remoteContent}
              linksDisabled={linksDisabled()}
              onOpenImageSettings={() => void c().openSettings("images")}
              onShown={props.onShown}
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
              size: attachmentsLoaded()
                ? mailV2FileSize(attachment.sizeBytes, locale())
                : `${mailV2FileSize(attachment.sizeBytes, locale())} · ${props.message.attachmentsState === "loading" ? t().attachmentLoading : t().attachmentMissing}`,
              href: attachmentsLoaded() ? attachmentHref(attachment.id) : undefined,
              image: props.chat && attachmentPreviewKind(attachment.contentType, attachment.sizeBytes) === "image",
              open: () => props.openFile(attachmentHref(attachment.id)),
            }))
      }
      attachmentsLabel={props.text.attachments}
      attachmentsState={attachmentsState()}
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
  const conversationText = createMemo(() => mailConversationUiMessages.resolve([locale()]).t);
  const c = () => props.controller;
  const data = () => c().data;
  const item = () => c().selectedListItem();
  const listHref = () => buildMailListHref(mailRouteUrl(c().requestPath()));
  const showToast = useToast();
  let replyPlace: HTMLDivElement | undefined;

  let thread: HTMLDivElement | undefined;
  let stream: HTMLDivElement | undefined;
  let entries: HTMLDivElement | undefined;
  let outline: HTMLDetailsElement | undefined;
  const [chat, setChat] = createSignal(false);
  const [selectedFile, selectFile] = createSignal<string | null>(null);
  // The files that Mail has. Those that still load stand at their message.
  const files = createMemo(() =>
    data().detailMessages.flatMap((message) =>
      (message.attachmentsState === "complete" ? messageFiles(message) : []).map((file) => ({
        file,
        href: fileHref(data().mailbox.id, message.id, file.id),
        when: mailV2ThreadTime(message.internalDate, props.dateConfig),
      })),
    ),
  );
  const history = createMemo(() => replyHistory(data().detailMessages));
  const [marked, mark] = createSignal<string>();
  let highlight: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(highlight));
  const jump = (message: MailWorkspaceMessage) => {
    const node = Array.from(entries?.querySelectorAll<HTMLElement>("[data-letter]") ?? []).find(
      (element) => element.dataset.letter === message.id,
    );
    if (!node) return;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "center" });
    clearTimeout(highlight);
    mark(message.id);
    highlight = setTimeout(() => mark(undefined), 1800);
  };
  /** The older message a search hit or a link names. The newest one is in view from the start, in both views. */
  const olderMessage = () => {
    const id = data().selectedMessageId;
    return id && ordered().findLast((entry) => entry.kind === "message")?.id !== `message:${id}` ? id : undefined;
  };
  // It comes into view, and it stays there while the frames above it take their height, until the person scrolls. The
  // focus stays where it was, such as in the list.
  createEffect(
    on(
      () => data().selectedMessageId,
      () => {
        const place = entries;
        const id = olderMessage();
        if (!id || !place) return;
        const find = () =>
          Array.from(place.querySelectorAll<HTMLElement>("[data-letter]")).find((element) => element.dataset.letter === id);
        if (!find()) return;
        clearTimeout(highlight);
        mark(id);
        highlight = setTimeout(() => mark(undefined), 1800);
        let top = 0;
        let height = 0;
        const resize = new ResizeObserver(() => {
          const node = find();
          if (!node) return;
          node.scrollIntoView({ block: "start" });
          top = node.getBoundingClientRect().top;
          height = place.offsetHeight;
        });
        resize.observe(place);
        const release = new AbortController();
        const stop = () => {
          resize.disconnect();
          release.abort();
        };
        for (const event of ["wheel", "touchstart", "pointerdown", "keydown"] as const)
          window.addEventListener(event, stop, { passive: true, signal: release.signal });
        // A wheel or a finger over a mail reaches only its frame. The scroll it causes moves the message while every
        // height stayed the same.
        window.addEventListener(
          "scroll",
          () => {
            const node = find();
            if (!node || (place.offsetHeight === height && Math.abs(node.getBoundingClientRect().top - top) > 2)) stop();
          },
          { capture: true, passive: true, signal: release.signal },
        );
        onCleanup(stop);
      },
    ),
  );
  const showHistory = () => {
    if (!outline) return;
    outline.open = !outline.open;
    if (outline.open) {
      outline.scrollIntoView({ block: "center" });
      outline.querySelector("summary")?.focus({ preventScroll: true });
    }
  };
  const selection = createMemo(() => `${data().mailbox.id}:${data().selectedConversationId ?? ""}:${data().selectedMessageId ?? ""}`);
  createEffect(
    on(selection, () => {
      selectFile(null);
      if (outline) outline.open = false;
      setEditing(null);
    }),
  );
  // A chat follows its end while the reader is there. A change to a mail frame or the composer
  // must not pull someone reading an older message back down.
  createEffect(
    on([chat, selection], ([, selected], before) => {
      if (!stream || !entries || !chat()) return;
      const scroller = stream;
      // An older message that was just opened comes into view instead.
      let pinned = before?.[1] === selected || !olderMessage();
      const track = () => {
        pinned = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4;
      };
      const resize = new ResizeObserver(() => {
        if (pinned) scroller.scrollTop = scroller.scrollHeight;
      });
      resize.observe(entries);
      resize.observe(scroller);
      scroller.addEventListener("scroll", track);
      onCleanup(() => {
        resize.disconnect();
        scroller.removeEventListener("scroll", track);
      });
    }),
  );
  const respond = (intent: MailRespondIntent, message?: MailWorkspaceMessage) => {
    reply()?.respond(intent, message);
    if (!chat()) requestAnimationFrame(() => replyPlace?.scrollIntoView({ block: "nearest" }));
  };
  /** Where a draft opens that a deed at a message brings back. Without a reply place, the page of the draft opens. */
  const draftPlace = () => (reply()?.shown() ? reply()?.openDraft : undefined);
  const answer = (message?: MailWorkspaceMessage) => respond("reply", message);
  hotkeys.create({
    r: {
      label: props.text.reply,
      run: () => {
        // The editor keeps closed menus in the DOM. Only a visible overlay owns the shortcut.
        if (!reply()?.shown()) return;
        const overlays = document.querySelectorAll('dialog[open], [aria-modal="true"], [role="menu"]');
        if (![...overlays].some((overlay) => overlay.checkVisibility())) answer();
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
    const open = await Dialog.confirm(
      data().identities.length
        ? { title: status.cannotSend, description: detail, confirm: status.openSenderSettings }
        : { title: status.missing, description: status.missingFor({ name: data().mailbox.name }), confirm: status.setup },
    );
    if (open && mailboxId === data().mailbox.id) void c().openSettings("identities");
  };
  // "Use as new" of a message: one draft seed at a time, a failure says why (v1's, shared).
  const derive = createMailMessageDerive({
    mailboxId: () => data().mailbox.id,
    identities: () => data().identities,
    selection: () => data().selectedConversationId,
    shows: (messageId) => data().detailMessages.some((shown) => shown.id === messageId),
    explainSenderUnavailable,
  });
  // The internal notes as v1's reader keeps them: live updates merged, earlier pages on request, edit and delete.
  const notes = createMailConversationNotes({
    mailboxId: () => data().mailbox.id,
    conversationId: () => data().selectedConversationId,
    comments: () => data().comments,
    cursor: () => data().commentsCursor,
  });
  const [column, setColumn] = createSignal<number>();
  /** The conversation whose first text is on the screen: the newest message's, or that of the older one it opened at. */
  const [shownIn, setShownIn] = createSignal<string | null>(null);
  const shown = (messageId: string) => {
    if (messageId === (olderMessage() ?? data().detailMessages.at(-1)?.id)) setShownIn(data().selectedConversationId);
  };
  // One reply per conversation: another conversation, or another mailbox, starts at rest again.
  const reply = createMemo(
    on(
      () => `${data().mailbox.id}:${data().selectedConversationId ?? ""}`,
      () =>
        data().selectedConversationId
          ? createMailV2Reply({
              chat,
              textStands: (conversationId) => shownIn() === conversationId,
              width: () => column() ?? Infinity,
              createNote: notes.create,
              summaryWriter: () => {
                const state = data().conversationSummary;
                const conversationId = data().selectedConversationId;
                if (!state || !conversationId || !c().canWrite()) return;
                const target = { mailboxId: data().mailbox.id, conversationId, revision: state.summaryRevision, text: state.summary };
                return async (body) => {
                  const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].summary.$put({
                    param: { mailboxId: target.mailboxId, conversationId },
                    json: { expectedSummaryRevision: target.revision, summary: body },
                  });
                  if (!response.ok) throw new Error(await readApiError(response, conversationText().updateSummaryFailed));
                  await menus.summary.saved(target, await response.json());
                };
              },
              controller: c(),
              session: props.session,
              dateConfig: props.dateConfig,
              text: () => props.text,
              explainSenderUnavailable: () => void explainSenderUnavailable(),
            })
          : null,
    ),
  );
  // Change only the order of the existing entries. Frames and interactive details stay mounted: a new note or a refresh
  // wraps the same records again, so each record keeps its first entry.
  const wrapped = new WeakMap<
    object,
    ReturnType<typeof buildMailConversationTimeline<MailWorkspaceMessage, ConversationComment>>[number]
  >();
  const ordered = createMemo(() =>
    buildMailConversationTimeline(data().detailMessages, notes.notes()).map((entry) => {
      const record = entry.kind === "message" ? entry.message : entry.note;
      const known = wrapped.get(record);
      if (known) return known;
      wrapped.set(record, entry);
      return entry;
    }),
  );
  const timeline = createMemo(() => (chat() ? ordered() : ordered().toReversed()));
  // The chat groups messages and notes by the mailbox reader's local day. Keep
  // the timeline keyed by entry so changing the view leaves message frames alive.
  const day = createMemo(
    () => new Intl.DateTimeFormat(props.dateConfig.locale, { dateStyle: "medium", timeZone: props.dateConfig.timeZone }),
  );
  const time = createMemo(
    () => new Intl.DateTimeFormat(props.dateConfig.locale, { hour: "2-digit", minute: "2-digit", timeZone: props.dateConfig.timeZone }),
  );
  const chatDays = createMemo(() => {
    if (!chat()) return [];
    const today = day().format(new Date());
    let last = "";
    return timeline().map((entry) => {
      const current = day().format(new Date(entry.occurredAt));
      if (current === last) return "";
      last = current;
      return current === today ? props.text.today : current;
    });
  });
  const mine = (note: ConversationComment) => note.author.kind === "user" && note.author.id === props.session.currentUserId;
  // A note is edited in a dialog over the reader. The text stays until the server has it, also while the person
  // compares it with a version someone saved meanwhile.
  const [editing, setEditing] = createSignal<ConversationComment | null>(null);
  const [noteDraft, setNoteDraft] = createSignal("");
  const [noteError, setNoteError] = createSignal<string>();
  const changedNote = () => {
    const note = editing();
    return note ? notes.notes().find((current) => current.id === note.id && current.revision > note.revision) : undefined;
  };
  const noteGone = () => changedNote()?.canEdit === false;
  const editNote = (note: ConversationComment) => {
    setNoteError(undefined);
    setNoteDraft(note.body ?? "");
    setEditing(note);
  };
  const closeNote = () => {
    if (!notes.saving()) setEditing(null);
  };
  const saveNote = async () => {
    const original = editing();
    const note = changedNote() ?? original;
    const body = noteDraft().trim();
    if (!note || !body || !note.canEdit || notes.saving()) return;
    setNoteError(undefined);
    const saved = body === (note.body ?? "").trim() || (await notes.saveInline(note, body, () => editing() === original));
    if (editing() !== original) return;
    if (saved) setEditing(null);
    // a version saved meanwhile stands in the dialog and says why, a failure says its reason
    else if (!changedNote()) setNoteError(notes.editError()?.message ?? conversationText().updateCommentFailed);
  };
  const noteActions = (note: ConversationComment) =>
    note.canEdit || note.canDelete ? (
      <>
        <Show when={note.canEdit}>
          <Button variant="ghost" icon="pencil" label={props.text.editNoteTitle} onClick={() => editNote(note)} />
        </Show>
        <Show when={note.canDelete}>
          <Button danger variant="ghost" icon="trash" label={props.text.deleteNote} onClick={() => notes.remove(note)} />
        </Show>
      </>
    ) : undefined;
  const tags = () => data().conversationLocalTags?.tags ?? item()?.localTags ?? [];
  const assignees = () => data().collaborationState?.assignees ?? [];
  const phone = usePhone();
  // The list and the sidebar are resizable. Give the subject room in the actual reader column.
  const compact = () => phone() || (column() ?? Infinity) <= 610;
  /** Too narrow for words in the head beside a subject: its deeds stand as symbols. */
  const narrow = () => phone() || (column() ?? Infinity) <= 760;
  const wideActions = () => !phone() && (column() ?? 0) > 760;
  onMount(() => {
    const reader = thread;
    if (!reader) return;
    // The limit is a third of the entire pane, including the header. Measuring
    // the stream here would make the editor resize in response to its own height.
    const size = new ResizeObserver(([entry]) => {
      if (!entry?.contentRect.width) return;
      setColumn(entry.contentRect.width);
      reader.style.setProperty("--mail-chat-limit", `${Math.floor(entry.contentRect.height / 3)}px`);
    });
    size.observe(reader.closest('[data-k2-part="Pane"]') ?? reader);
    onCleanup(() => size.disconnect());
  });
  // The server also counts the person using this reader.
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
      return open?.shown() ? { respond: (intent) => respond(intent), canReplyAll: open.canReplyAll } : null;
    },
    // the facts the phone's head drops (Zuständig, Verknüpft) open "…" there, as the deeds they are
    compactFacts: () => {
      const first = assignees()[0];
      const linked = menus.linked();
      return [
        ...(phone() && (c().assignment() || first)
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
  const flag = () => (c().selectedFlagged() ? "unflag" : "flag");
  const readAction = () => (c().selectedUnread() ? "mark_read" : "mark_unread");
  const statusLabel = () =>
    workStatus() === "done" ? props.text.done_ : workStatus() === "waiting" ? c().sidebarText().waitingForReply : props.text.openView;
  const toggleDone = () => c().setOpenConversationCompletion(workStatus() === "done" ? "open" : "done");
  const statusFace = () => (
    <Inline>
      <Dot status={workStatus() === "done" ? "ok" : workStatus() === "waiting" ? "warn" : "open"} />
      <Text>{statusLabel()}</Text>
    </Inline>
  );
  const tagHref = (id: string) => {
    const search = mailTagSearch(id);
    return search.ok ? buildMailSearchHref(mailRouteUrl(c().requestPath()), { search: search.value }) : undefined;
  };
  const branchName = (message: MailWorkspaceMessage) =>
    message.writer?.mine
      ? mailMessageMessages.resolve([locale()]).t.you
      : message.writer?.name || message.from[0]?.name || message.from[0]?.address || c().t().noSubject;
  return (
    <Pane
      detail
      label={props.text.messageText}
      back={{ label: data().listTitle, href: listHref(), onNavigate: (nav) => c().closeConversation(nav) }}
      head={
        <RecordHead
          name={data().selectedSubject || c().t().noSubject}
          clampName
          deeds={
            <Inline flow="facts">
              <For each={tags()}>
                {(tag) => (
                  <MailTag
                    tag={tag}
                    href={tagHref(tag.id)}
                    remove={
                      c().canWrite() && item() && !c().structurePending()
                        ? () => {
                            const row = item();
                            if (row) void c().manageConversationTags(row, tag.id);
                          }
                        : undefined
                    }
                  />
                )}
              </For>
              <Show when={c().canWrite() && item()}>
                {(row) => (
                  <Button
                    variant="text"
                    icon="plus"
                    label={props.text.tag}
                    disabled={c().structurePending()}
                    onClick={() => void c().manageConversationTags(row())}
                  >
                    {props.text.tag}
                  </Button>
                )}
              </Show>
              <Show when={workStatus()}>
                <Show when={c().canWrite()} fallback={statusFace()}>
                  <Menu
                    variant="text"
                    name={props.text.factState}
                    disabled={c().completion.loading()}
                    items={[
                      {
                        label: workStatus() === "done" ? props.text.reopen : props.text.done_,
                        icon: workStatus() === "done" ? "arrow-back-up" : "check",
                        onClick: toggleDone,
                      },
                    ]}
                  >
                    {statusFace()}
                  </Menu>
                </Show>
              </Show>
              <Show when={!phone() && (c().assignment() || assignees().length)}>
                <Button
                  variant="text"
                  icon={!assignees().length ? "user-plus" : undefined}
                  avatar={assignees()[0] ? <Avatar name={assignees()[0]!.displayName} soft decorative /> : undefined}
                  disabled={!c().assignment()}
                  onClick={() => void c().assignOpenConversation()}
                >
                  {(assignees()[0]?.displayName ?? props.text.assign) + (assignees().length > 1 ? ` +${assignees().length - 1}` : "")}
                </Button>
              </Show>
              <Show when={!compact() && menus.linked().length}>
                <Show
                  when={menus.linked().length === 1 ? menus.linked()[0] : null}
                  fallback={
                    <Menu
                      variant="text"
                      icon="link"
                      items={menus
                        .linked()
                        .map((entry) => ({ label: entry.title, icon: entry.icon.replace(/^ti\s+ti-/, ""), href: entry.href }))}
                    >
                      {readerText().linkedCount({ count: menus.linked().length })}
                    </Menu>
                  }
                >
                  {(link) => (
                    <Button variant="text" icon={link().icon.replace(/^ti\s+ti-/, "")} href={link().href}>
                      {link().title}
                    </Button>
                  )}
                </Show>
              </Show>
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
            </Inline>
          }
          actions={
            <>
              <Show when={c().canWrite() && wideActions()}>
                <Button
                  variant="ghost"
                  icon={getMailAction(flag()).icon.replace(/^ti ti-/, "")}
                  label={mailActionLabel(c().conversationText(), flag())}
                  disabled={c().structureMutationLoading()}
                  onClick={() => void c().runAction(flag())}
                  wideOnly
                />
                <Button
                  variant="ghost"
                  icon={getMailAction(readAction()).icon.replace(/^ti ti-/, "")}
                  label={mailActionLabel(c().conversationText(), readAction())}
                  disabled={c().structureMutationLoading()}
                  onClick={() => void c().runAction(readAction())}
                  wideOnly
                />
                <Show when={(column() ?? 0) > 860}>
                  <Button
                    variant="ghost"
                    icon="folder-share"
                    label={mailActionLabel(c().conversationText(), "move")}
                    disabled={c().structureMutationLoading()}
                    onClick={() => void c().runAction("move")}
                    wideOnly
                  />
                </Show>
              </Show>
              {/* before the view and the history, which leave for "…" first */}
              <Show when={c().canWrite() && workStatus()}>
                <Button
                  variant={compact() ? "ghost" : "secondary"}
                  label={workStatus() === "done" ? props.text.reopen : props.text.done_}
                  icon={workStatus() === "done" ? "arrow-back-up" : "check"}
                  onClick={toggleDone}
                  disabled={c().completion.loading()}
                >
                  {narrow() ? undefined : workStatus() === "done" ? props.text.reopen : props.text.done_}
                </Button>
              </Show>
              <Button
                variant={chat() ? "secondary" : "ghost"}
                icon={chat() ? "layout-list" : "messages"}
                label={chat() ? props.text.classicView : props.text.chatView}
                onClick={() => setChat((value) => !value)}
              />
              <Show when={data().detailMessages.length > 1}>
                <Button variant="ghost" icon="git-fork" label={props.text.history} onClick={showHistory} />
              </Show>
              <Show when={!compact()}>
                <Menu
                  icon={menus.reminder() ? "alarm" : "bell"}
                  variant={menus.reminder() ? "secondary" : "ghost"}
                  label={menus.reminder() ? props.text.changeReminder : props.text.remindMe}
                  name={props.text.changeReminder}
                  items={menus.later()}
                >
                  {menus.reminder() ? mailV2ThreadTime(menus.reminder()!, props.dateConfig) : undefined}
                </Menu>
              </Show>
              <Show when={files().length}>
                <Menu
                  icon={phone() ? undefined : "paperclip"}
                  variant="ghost"
                  name={props.text.attachments}
                  label={`${props.text.attachments} (${files().length})`}
                  items={files().map(({ file, href, when }) => ({
                    icon: mailV2FileIcon(file.contentType, file.filename ?? ""),
                    label: file.filename || props.text.attachments,
                    meta: `${when} · ${mailV2FileSize(file.sizeBytes, locale())}`,
                    onClick: () => selectFile(href),
                  }))}
                >
                  <Show when={phone()}>
                    <Icon name="paperclip" />{" "}
                  </Show>
                  {files().length}
                </Menu>
              </Show>
              <Menu items={menus.more(compact())} />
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
      {/* the thread as the mockup draws it: the reply, the summary, then messages and notes, newest first */}
      <Canvas appAccent label={props.text.messageText} sticky={!chat()} height={chat() ? "fill" : undefined}>
        <div ref={thread} class="mail-rp thread" data-port="mail-thread" data-chat={chat() ? "" : undefined}>
          <Show when={reply()?.shown() && reply()?.senderMissing()}>
            <div class="mail-sender-notice">{reply()?.senderNotice()}</div>
          </Show>
          <Show when={data().detailError ?? describeUnavailableMailDetails(data().detailErrors, locale())}>
            {(error) => (
              <Notice tone="bad" actions={[{ label: props.text.retry, onClick: () => void c().reconcileWorkspace() }]}>
                {error()}
              </Notice>
            )}
          </Show>
          <Show when={reply()?.shown() ? reply() : null}>
            {(open) => {
              const start = () => (
                <div class="mail-start">
                  <Button variant="primary" icon="arrow-back-up" onClick={() => answer()}>
                    {props.text.reply}
                  </Button>
                  <Button variant="ghost" icon="arrow-forward-up" label={props.text.forward} onClick={() => respond("forward")}>
                    {phone() ? undefined : props.text.forward}
                  </Button>
                  <Button variant="ghost" icon="note" label={open().noteLabel()} onClick={() => open().respond("note")}>
                    {phone() ? undefined : open().noteLabel()}
                  </Button>
                  <Button variant="ghost" icon="arrows-diagonal" label={props.text.openWindow} onClick={() => open().inWindow()} />
                </div>
              );
              return (
                <div ref={replyPlace} class="reply" role="group" aria-label={open().label()}>
                  <Show when={!chat() && !open().expanded()}>{start()}</Show>
                  <div class="open" hidden={!open().expanded() && !chat()}>
                    {open().box(start)}
                  </div>
                </div>
              );
            }}
          </Show>
          <div class="mail-stream" ref={stream}>
            <div class="mail-entries" ref={entries}>
              <Show when={showsConversationSummary(data().conversationSummary) ? data().conversationSummary : null}>
                {(summary) => (
                  <MailSummaryV2
                    state={summary()}
                    title={props.text.shortly}
                    stamp={summary().generatedAt ? mailV2ThreadTime(summary().generatedAt!, props.dateConfig) : undefined}
                    tools={
                      <Show when={c().canWrite()}>
                        <Button variant="ghost" icon="pencil" label={conversationText().editSummary} onClick={editSummary} />
                        <Button
                          danger
                          variant="ghost"
                          icon="trash"
                          label={conversationText().removeSummary}
                          onClick={menus.summary.remove}
                        />
                      </Show>
                    }
                  >
                    <Prose compact markdown={summary().summary ?? ""} />
                  </MailSummaryV2>
                )}
              </Show>
              <Show when={data().detailMessages.length > 1}>
                <details class="mail-history" ref={outline}>
                  <summary>
                    <i class="ti ti-git-fork" aria-hidden="true" />
                    {props.text.history}
                    <span>
                      {props.text.emails({ count: data().detailMessages.length })}
                      {history().branches ? ` · ${props.text.branches({ count: history().branches })}` : ""}
                    </span>
                    <i class="ti ti-chevron-down" aria-hidden="true" />
                  </summary>
                  <For each={history().rows}>
                    {(row) => (
                      <button type="button" onClick={() => jump(row.message)} style={{ "--mail-level": Math.min(row.depth, 5) }}>
                        <i class={row.depth ? "ti ti-corner-down-right" : "ti ti-mail"} aria-hidden="true" />
                        <strong>{branchName(row.message)}</strong>
                        <span>{row.message.preview || row.message.subject}</span>
                        <time>{mailV2ThreadTime(row.message.internalDate, props.dateConfig)}</time>
                      </button>
                    )}
                  </For>
                </details>
              </Show>
              <div class="mail-letters">
                <For each={timeline()}>
                  {(entry, index) => (
                    <>
                      <Show when={chatDays()[index()]}>{(date) => <div class="mail-day">{date()}</div>}</Show>
                      {entry.kind === "message" ? (
                        <MessageV2
                          message={entry.message}
                          chat={chat()}
                          chatTime={time().format(new Date(entry.occurredAt))}
                          marked={marked() === entry.message.id}
                          source={!chat() || history().indirect.has(entry.message.id) ? history().parent.get(entry.message.id) : undefined}
                          original={history().original.get(entry.message.id)}
                          jump={jump}
                          openFile={selectFile}
                          mailboxId={data().mailbox.id}
                          identities={data().identities}
                          controller={c()}
                          dateConfig={props.dateConfig}
                          text={props.text}
                          onReply={c().canWrite() ? () => answer(entry.message) : undefined}
                          onRespond={reply()?.shown() ? (intent, message) => respond(intent, message) : undefined}
                          onShown={() => shown(entry.message.id)}
                          onDerive={c().canWrite() && !c().assignedOnly() ? derive.derive : undefined}
                          onOpenDraft={draftPlace()}
                        />
                      ) : (
                        <Show
                          when={!entry.note.deletedAt && entry.note.body !== null}
                          fallback={
                            <ReaderNote
                              gone
                              title={`${readerText().noteDeletedBy({ name: entry.note.author.displayName })} · ${mailV2ThreadTime(entry.note.deletedAt ?? entry.note.createdAt, props.dateConfig)}`}
                            />
                          }
                        >
                          <Show
                            when={entry.note.summary}
                            fallback={
                              <Show
                                when={chat()}
                                fallback={
                                  <div class="note" role="note" data-mine={mine(entry.note) ? "" : undefined}>
                                    <details open>
                                      <summary class="bh">
                                        <b>
                                          <Icon name="note" />
                                          {props.text.noteTitle}
                                        </b>
                                        <span class="bm">{mailV2MessageTime(entry.note.createdAt, props.dateConfig)}</span>
                                        <Icon name="chevron-up" />
                                      </summary>
                                      <div class="bt">
                                        <Prose compact markdown={entry.note.body ?? ""} />
                                      </div>
                                      <div class="by">
                                        <span>{entry.note.author.displayName}</span>
                                        <span class="more">{noteActions(entry.note)}</span>
                                      </div>
                                    </details>
                                  </div>
                                }
                              >
                                <ReaderNote
                                  title={props.text.noteTitle}
                                  mine={mine(entry.note)}
                                  by={mine(entry.note) ? mailMessageMessages.resolve([locale()]).t.you : entry.note.author.displayName}
                                  time={time().format(new Date(entry.occurredAt))}
                                  face={!mine(entry.note) ? <Avatar name={entry.note.author.displayName} soft decorative /> : undefined}
                                  actions={noteActions(entry.note)}
                                >
                                  <Prose compact markdown={entry.note.body ?? ""} />
                                </ReaderNote>
                              </Show>
                            }
                          >
                            {(summary) => (
                              <div class="brief" role="note" aria-label={props.text.shortly}>
                                <div class="bh">
                                  <b>
                                    <i class="ti ti-notes" aria-hidden="true" />
                                  </b>
                                  <span class="bm">
                                    {[
                                      entry.note.author.displayName,
                                      summary().generatedAt ? mailV2ThreadTime(summary().generatedAt!, props.dateConfig) : null,
                                    ]
                                      .filter(Boolean)
                                      .join(" · ")}
                                  </span>
                                  <Show when={c().canWrite() && data().conversationSummary}>
                                    <span class="more">
                                      <Button
                                        variant="ghost"
                                        icon="pencil"
                                        label={conversationText().reviseSummary}
                                        onClick={() => menus.summary.revise(entry.note.body ?? "")}
                                      />
                                    </span>
                                  </Show>
                                </div>
                                <div class="bt">
                                  <Prose compact markdown={entry.note.body ?? ""} />
                                </div>
                              </div>
                            )}
                          </Show>
                        </Show>
                      )}
                    </>
                  )}
                </For>
              </div>
              {/* earlier notes come on request, after the oldest message (the timeline is newest first) */}
              <Show when={notes.earlierError()}>
                {(error) => (
                  <Notice tone="bad" actions={[{ label: props.text.retry, onClick: () => void notes.loadEarlier() }]}>
                    {error()}
                  </Notice>
                )}
              </Show>
              <Show when={notes.hasEarlier() && !notes.earlierError()}>
                <button type="button" class="earlier" disabled={notes.loadingEarlier()} onClick={() => void notes.loadEarlier()}>
                  {readerText().earlierNotes}
                </button>
              </Show>
            </div>
          </div>
        </div>
      </Canvas>
      <Show when={selectedFile()}>
        {(href) => (
          <Suspense fallback={<Loading rows={2} />}>
            <MailThreadFiles files={files()} selected={href()} select={selectFile} />
          </Suspense>
        )}
      </Show>
      <Dialog
        title={props.text.editNoteTitle}
        open={editing() !== null}
        onOpenChange={(open) => {
          if (!open) closeNote();
        }}
        foot={
          <>
            <Button disabled={notes.saving()} onClick={closeNote}>
              {readerText().cancel}
            </Button>
            <Button variant="primary" disabled={!noteDraft().trim() || noteGone()} busy={notes.saving()} onClick={() => void saveNote()}>
              {changedNote() && !noteGone() ? props.text.useOwnNote : readerText().saveNote}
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
          multiline
          disabled={notes.saving()}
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
