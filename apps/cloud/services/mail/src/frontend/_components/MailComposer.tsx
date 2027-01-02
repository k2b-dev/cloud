import { consumeCommandLink, registerCommandHandler } from "@k2b/cloud/browser/commands";
import { chooseFiles } from "@k2b/cloud/browser/files";
import { onPanelBeforeLeave } from "@k2b/cloud/browser/panel";
import { importOnDemand } from "@k2b/cloud/browser/reload";
import { navigate, onBeforeLeave, refreshCurrentPath, swapPage } from "@k2b/ssr/nav";
import { type DateContext, dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { mutation as mutations, query, timed } from "@k2b/stdlib/solid";
import {
  activatePanesItem,
  Button,
  ButtonLink,
  CheckboxCard,
  type Completion,
  Dropdown,
  type DropdownItem,
  EmojiPicker,
  FileDropTarget,
  formatShortcut,
  IconButton,
  Illustration,
  isPanesItemVisible,
  NoticeCard,
  type PanesLayout,
  Placeholder,
  prompts,
  ScrollArea,
  Select,
  SplitButton,
  TextInput,
  type ToastHandle,
  Tooltip,
  toast,
  useLocale,
} from "@k2b/ui";
import type { TextEditorController } from "@k2b/ui/text-editor";
import type { MenuChoiceItem, MenuItem } from "@k2b/ui/v2";
import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  type JSX,
  on,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import { Portal } from "solid-js/web";
import { apiClient } from "../../api/client";
import { MailDraftCalendarInputSchema, mailCommandMessages } from "../../commands";
import {
  type ComposePreview,
  type ComposeSafetyApproval,
  DRAFT_LEASE_ERROR_CODES,
  type DraftEditableContent,
  type DraftEditableContentInput,
  type DraftIntent,
  type DraftRecoveryCopy,
  type DraftSendReview,
  MAX_DRAFT_ATTACHMENT_BYTES,
  type MailCommand,
  type MailDraft,
  type MailDraftSeed,
  type MailPriority,
  type SenderIdentity,
} from "../../contracts";
import { mailSharedDraftMessages } from "../../lib/draft-document-client";
import { openMailUserDraftStorage } from "../../lib/mail-user-draft-storage";
import { endedBy, LOST_ANSWER_READ_MS, readApiError, readApiFailure } from "./api-response";
import MailComposerAttachments from "./MailComposerAttachments";
import { newCalendarInvitationTries, openMailComposerCalendarDialog } from "./MailComposerCalendarDialog";
import MailComposerEditor from "./MailComposerEditor";
import MailComposerHistory from "./MailComposerHistory";
import MailComposerLarge from "./MailComposerLarge";
import MailComposerLifecycleNotice from "./MailComposerLifecycleNotice";
import MailComposerSignature from "./MailComposerSignature";
import { mailDraftCollaborationCopy, openMailDraftCollaborationDialog } from "./MailDraftCollaborationDialog";
import MailDraftRecoveryNotice from "./MailDraftRecoveryNotice";
import MailInlineSignature from "./MailInlineSignature";
import { hasQuotableText, MailQuoteCard, type MailQuoteOriginal, type MailQuoteOriginalState } from "./MailQuoteCard";
import MailRecipientInput, { type MailRecipientField, type UnfinishedRecipient } from "./MailRecipientInput";
import { chooseScheduledSendTime } from "./MailScheduleDialog";
import MailSenderUnavailableNotice from "./MailSenderUnavailableNotice";
import { readMailUserPreferences, writeMailComposerPanes } from "./MailSettingsStore";
import type { MailTextEditorActions } from "./MailTextEditor";
import { createComposeFit } from "./mail-compose-fit";
import type { MailComposeFrame, MailComposeFrameSend } from "./mail-compose-frame";
import { mailConversationHref, mailDraftHref, mailDraftSeedHref } from "./mail-compose-route";
import { mailComposeWindowMessages } from "./mail-compose-window-messages";
import type { DraftTextSelection } from "./mail-compose-windows";
import { createMailComposerAttachmentManager, type UnfinishedDraftUpload } from "./mail-composer-attachment-manager";
import { focusMailComposerEditorAtStart } from "./mail-composer-editor-focus";
import { mailComposerMessages } from "./mail-composer-messages";
import { createDefaultMailComposerPanesLayout, reconcileLargeMailComposerPanes, reconcileMailComposerPanes } from "./mail-composer-panes";
import { defaultSignatureTemplateId, type MailComposerSignatures, signatureOptions } from "./mail-composer-signature";
import { createMailComposerTransition } from "./mail-composer-transition";
import { useMailContactDirectory } from "./mail-contact-directory-context";
import { type MailDelivery, showDeliveryToast } from "./mail-delivery-toast";
import { turnedSince } from "./mail-delivery-undo";
import { copySharedDraft } from "./mail-draft-document-actions";
import { confirmSharedDraftRecipients } from "./mail-draft-document-confirmation";
import { createDraftWriters } from "./mail-draft-document-presence";
import { mailDraftJournalKey, serializeMailDraftContent } from "./mail-draft-journal";
import { removeMailDraftSeed } from "./mail-draft-seed-store";
import { createMailDraftSession } from "./mail-draft-session";
import { mailMenuGroups } from "./mail-menu-groups";
import { quoteOriginalOf } from "./mail-quote-original";
import { formatMailRecipients, parseMailRecipient, parseMailRecipients } from "./mail-recipient";
import { mailSendLaterPresets } from "./mail-reply-box";
import { mailReplyBoxMessages } from "./mail-reply-box-messages";
import { frameMenuEntries, type MailReplyFrame, type MailReplyFrameChoice, type MailReplyFrameParts } from "./mail-reply-frame";
import { writeMailSenderPreference } from "./mail-sender-preference";
import type { MailReplyPosition } from "./mail-workspace-preferences";
import { DraftFormatting, DraftWriters } from "./v2/MailDraftToolsV2";

class ComposeSafetyCancelled extends Error {}
class ComposeSafetyAttachmentRequested extends Error {}
/** A recipient field holds text that is no address, or nobody is addressed; the field itself marks it and takes the focus. */
class ComposeRecipientPending extends Error {}

const intentIcon = (intent: DraftIntent): string =>
  intent === "reply"
    ? "ti-arrow-back-up"
    : intent === "reply_all"
      ? "ti-arrow-back-up-double"
      : intent === "forward"
        ? "ti-arrow-forward-up"
        : "ti-send";

/** What the host may start through the composer's own safe paths. */
export type MailInlineDraftControls = {
  collapse: (options?: { preserveDraft?: boolean }) => Promise<void>;
  /** The same Send as the draft's own button, with every review and guard. */
  send: () => void;
  /** The same scheduled Send as "Send later", for a time the host already chose. */
  sendAt: (scheduledAt: string) => void;
  /** Moves the caret back into the text, at its end. */
  focusText: () => void;
  /** Gives the text the focus with the caret where it stands. */
  resume: () => void;
  detach?: () => void;
  /** Where the caret and selection stand in the text now, to hand them along when the draft moves. */
  selection: () => DraftTextSelection | undefined;
  /** The editor is there and the draft takes input. */
  ready: Accessor<boolean>;
  /** The text, once someone changed what will be stored. Half an address alone does not count: it is no text. */
  typedText: () => string;
  /** True once someone typed or changed anything here, half an address too. Discard can be used from then on. */
  changed: () => boolean;
  /** Everything a person writes or chooses in the reply, recipients and subject too, to compare it with a later state. */
  content: () => string;
  /** The recipients that somebody has begun to type, for the editor that takes the place of this one. */
  unfinishedRecipients: () => UnfinishedRecipients;
  /** A step of the draft runs, such as a dialog or a send. */
  inUse: () => boolean;
  /** Appends text after a blank line as one undo step, through the editor, so it saves like typing. */
  appendText: (text: string) => void;
  /** Takes over what someone wrote in a plain field before the editor stood, with its selection, and the focus on request. */
  takeOver: (field: HTMLTextAreaElement, focus: boolean) => void;
  /** Appends a quoted selection as text; the whole original then stays out, so nothing goes along twice. */
  quoteText: (text: string) => void;
  /** Saves what is typed and gives the edit lease back; the draft stays mounted and takes input again later. */
  release: () => Promise<void>;
  /**
   * The same before the host changes the draft on the server. False while another step owns the draft, such as a send;
   * rejects with the reason when the draft cannot be saved.
   */
  handBack: () => Promise<boolean>;
  /** The live document behind the text has ended, such as after the server replaced it: no letter reaches it any more. */
  ended: Accessor<boolean>;
  /** What the draft's own notice says while it cannot be saved or edited, such as that it was changed elsewhere. */
  trouble: Accessor<string | null>;
  /** The uploads that an earlier visit left unfinished and that still stand here. */
  unfinishedUploads: () => UnfinishedDraftUpload[];
  /** Forgets this device's copy of a draft that was never created on the server. */
  forgetLocal: () => void;
  /**
   * Waits until a first save already on its way has a definite answer: the seed's draft exists, or it was never
   * created. Rejects while that stays open (for example offline); the seed and its text stay.
   */
  settleMaterialization: () => Promise<void>;
};

type RecipientPlace = "to" | "cc" | "bcc";
/** Text in the recipient fields of a reply that is no recipient yet. `writing` names the field that had the caret. */
export type UnfinishedRecipients = Partial<Record<RecipientPlace, UnfinishedRecipient>> & { writing?: RecipientPlace };

/**
 * The reply box under a conversation (Mail v5): always open, one reply draft. The box owns the mode menu, the internal
 * note, and the states around the draft; the composer keeps every save, lease, and send rule.
 */
export type MailReplyBoxHost = {
  /** The mode arrow at the start of the first row. */
  modeMenu: () => JSX.Element;
  /** One-time lines inside the box above the recipients, such as the consolidation notice. */
  banner?: () => JSX.Element;
  /** The box shows the internal note instead: the draft is hidden, inert, and can never send. */
  suspended: Accessor<boolean>;
  /** Another send holds the reply place: typing stays local, and Send waits. */
  holdCreate: Accessor<boolean>;
  /** Another reply draft stands in the reply place; the notice offers it, and this text stays on the device. */
  occupiedBy: Accessor<string | null>;
  /** The box changes this reply between Reply, Reply all and Forward: it takes no input until that is decided. */
  changing: Accessor<"running" | "open" | false>;
  /** Text that moves into a fresh seed, typed before the reply was changed. */
  text?: string;
  /** Recipients that somebody had begun to type before the reply was changed. */
  unfinished?: UnfinishedRecipients;
  /** Puts the caret into the text once it takes input, because the person asked for this box. */
  autofocus: boolean;
  /** A draft that started as a local seed now exists on the server. */
  materialized: (draft: MailDraft) => void;
  /** The box closes before the server has the draft of its seed: `saved` resolves with that draft, null if it failed. */
  closing: (saved: Promise<MailDraft | null>) => void;
  /**
   * "Open in a window" or "Write large": the draft is saved and released; the box hands it to a compose window. With
   * `large` that window is maximized with the conversation and preview beside it, and has all it needs to take the next
   * key where the caret stood.
   */
  detach: (
    draftId: string,
    large?: { draft: MailDraft; uploads: UnfinishedDraftUpload[]; selection: DraftTextSelection | undefined },
  ) => void;
  /** The text typed while `holdCreate` is true, for the box to keep per conversation. */
  buffer: (text: string) => void;
  /** Another presentation of the open draft (the Mail v2), with the box's mode menu; without it the box draws v1. */
  frame?: MailReplyFrame & { mode: MailReplyFrameParts["mode"] };
};

/**
 * A conversation that shows the draft in place instead of a compose page. The composer keeps every save, lease, and
 * send rule; it only asks the host where to go instead of navigating.
 */
export type MailComposerHost = {
  /** The draft left this place: saved and released, discarded, sent, or moved to its own window. */
  leave: (outcome: "closed" | "discarded" | "sent" | "moved") => void;
  /**
   * Another draft takes this place, such as a saved copy of unsaved input or the rest of a shared draft. `written`: the
   * person has turned to writing since they asked for it, so the host offers it instead.
   */
  openDraft: (draftId: string, written?: boolean) => void;
  /** True when this click created the draft: collapsing it unchanged discards it again. */
  fresh: boolean;
  fullscreen: Accessor<boolean>;
  toggleFullscreen: () => void;
  /** Where the caret and selection go once the text takes input, handed along from where the draft was before. */
  initialSelection?: DraftTextSelection;
  /** The order of the large composer's conversation, as the reader shows it (F4). */
  replyPosition?: () => MailReplyPosition;
  /** The composer hands the host its safe close, so Esc and the host's own controls take the same path. */
  register: (controls: MailInlineDraftControls) => void;
  /**
   * The message a reply quotes, when the host already has it (the reader's conversation): who wrote it when and the text
   * that goes along. Without it the composer loads the message itself.
   */
  messageSource: (messageId: string) => MailQuoteOriginal | null;
  /** A new message tells the list its subject and recipients while someone types them. */
  summary?: (value: { subject: string; to: string[] }) => void;
  /** The reply box under a conversation; without it the draft keeps the older inline layout. */
  box?: MailReplyBoxHost;
  /**
   * The draft stands in a floating window. The window's head shows the save status; on a phone sheet it also holds Send,
   * since the bottom bar can sit under the keyboard. A failed send keeps the window open with the reason in its bar.
   */
  window?: {
    status: Accessor<HTMLElement | undefined>;
    actions: Accessor<HTMLElement | undefined>;
    sheet: Accessor<boolean>;
  };
  /**
   * Another presentation of the draft in its own place (the Mail v2): rows for the sender, the recipients and the
   * subject above the text, and the bar below. Without it the draft draws v1.
   */
  frame?: MailComposeFrame;
  /** Announces a queued or scheduled send in place of the composer's own notice, such as with Undo. */
  delivered?: (delivery: MailDelivery) => void;
};

export default function MailComposer(props: {
  /** Shows the draft inside its conversation; without a host the composer is a page of its own. */
  host?: MailComposerHost;
  mailboxId: string;
  mailboxRecipientSuggestions?: boolean;
  currentActor: { kind: "user" | "service_account"; id: string };
  identities: SenderIdentity[];
  signatures: MailComposerSignatures;
  initialDraft?: MailDraft;
  initialSeed?: MailDraftSeed;
  unfinishedUploads?: UnfinishedDraftUpload[];
  initialPanes: PanesLayout;
  popout?: boolean;
  returnHref: string;
  dateConfig: DateContext;
  canShareAttachments?: boolean;
  calendarIntegrationAvailable?: boolean;
  /** Live dictation is set up and allowed for this person; the editor toolbar then shows Dictate. */
  liveDictation?: boolean;
  /** Lets the composer open the mailbox's sender settings when no verified sender can send. */
  canManageMailbox?: boolean;
  /** Mailbox-wide write access, required to open saved input as a new message. */
  canCreateMessage?: boolean;
  currentUserEmail?: string | null;
}) {
  const locale = useLocale();
  const t = () => mailComposerMessages.resolve([locale()]).t;
  const contactDirectory = useMailContactDirectory();
  const intentLabel = (intent: DraftIntent): string =>
    intent === "reply" ? t().reply : intent === "reply_all" ? t().replyAll : intent === "forward" ? t().forward : t().send;
  const initial = props.initialDraft ?? props.initialSeed;
  if (!initial) throw new Error("MailComposer requires a draft or compose seed");
  const initialContent = props.initialDraft
    ? {
        senderIdentityId: props.initialDraft.senderIdentityId,
        signatureTemplateId: props.initialDraft.signatureTemplateId,
        quoteSource: props.initialDraft.quoteSource,
        to: props.initialDraft.to,
        cc: props.initialDraft.cc,
        bcc: props.initialDraft.bcc,
        subject: props.initialDraft.subject,
        body: props.initialDraft.body,
        format: props.initialDraft.format,
        priority: props.initialDraft.priority,
        requestDeliveryReceipt: props.initialDraft.requestDeliveryReceipt,
        requestReadReceipt: props.initialDraft.requestReadReceipt,
      }
    : props.initialSeed!.content;
  let initialEditorFocusApplied = false;
  const verifiedIdentities = () => props.identities.filter((identity) => identity.status === "verified");
  const preferences = readMailUserPreferences(props.mailboxId);
  const [identityId, setIdentityId] = createSignal(initialContent.senderIdentityId);
  const [quoteSource, setQuoteSource] = createSignal(initialContent.quoteSource ?? null);
  const [signatureTemplateId, setSignatureTemplateId] = createSignal(initialContent.signatureTemplateId ?? null);
  // Once shown, the button stays, including for an unavailable shared signature, so "No signature" never moves it away.
  // A signature that arrives later (shared input, a recovered copy) shows it too, so the person can remove it.
  const [signatureChoiceSeen, setSignatureChoiceSeen] = createSignal(Boolean(initialContent.signatureTemplateId));
  createEffect(() => {
    if (signatureTemplateId()) setSignatureChoiceSeen(true);
  });
  const signatureChoiceVisible = () => props.signatures.templates.length > 0 || signatureChoiceSeen();
  const senderDefaultSignatureId = () => defaultSignatureTemplateId(props.signatures, props.identities, identityId());
  const selectedIdentity = () => verifiedIdentities().find((identity) => identity.id === identityId()) ?? null;
  const identityMenuItems = createMemo<DropdownItem[]>(() =>
    verifiedIdentities().map((identity) => ({
      icon: identity.id === identityId() ? "ti ti-check" : "ti ti-user",
      label: `${identity.label} · ${identity.fromAddress}`,
      action: () => {
        if (identity.id !== identityId()) {
          setIdentityId(identity.id);
          setSignatureTemplateId(defaultSignatureTemplateId(props.signatures, props.identities, identity.id));
        }
        writeMailSenderPreference(localStorage, props.mailboxId, identity.id);
      },
    })),
  );
  const [to, setTo] = createSignal(formatMailRecipients(initialContent.to));
  const [cc, setCc] = createSignal(formatMailRecipients(initialContent.cc));
  const [bcc, setBcc] = createSignal(formatMailRecipients(initialContent.bcc));
  const [subject, setSubject] = createSignal(initialContent.subject);
  const [body, setBody] = createSignal(props.host?.box?.text ?? initialContent.body);
  const [format, setFormat] = createSignal<"plain" | "markdown">(initialContent.format);
  const [priority, setPriority] = createSignal(initialContent.priority);
  const [requestDeliveryReceipt, setRequestDeliveryReceipt] = createSignal(initialContent.requestDeliveryReceipt);
  const [requestReadReceipt, setRequestReadReceipt] = createSignal(initialContent.requestReadReceipt);
  const deliveryOptionsSummary = createMemo(() => {
    const options: string[] = [];
    if (priority() === "high") options.push(t().highPriority);
    if (priority() === "low") options.push(t().lowPriority);
    if (requestDeliveryReceipt()) options.push(t().deliveryReceipt);
    if (requestReadReceipt()) options.push(t().readReceipt);
    return options;
  });
  const unfinishedBefore = props.host?.box?.unfinished;
  const [showCc, setShowCc] = createSignal(
    Boolean(initialContent.cc.length || initialContent.bcc.length || unfinishedBefore?.cc || unfinishedBefore?.bcc),
  );
  // Whoever opens Cc or Bcc types an address next: the field that was asked for takes the focus once it stands.
  const copyFocus: Partial<Record<"cc" | "bcc", () => void>> = {};
  const focusCopy = (field: "cc" | "bcc") => queueMicrotask(() => copyFocus[field]?.());
  // The page trims the stored arrangement to what it shows. A draft in a window keeps it whole: written large, it shows
  // the preview also for plain text, beside the draft as stored, not as a tab added to the draft.
  const [composerPanes, setComposerPanes] = createSignal(
    props.host
      ? props.initialPanes
      : reconcileMailComposerPanes(props.initialPanes, initialContent.format, Boolean(initial.conversationId)),
  );
  const composerTransition = createMailComposerTransition();
  let recoveryController: AbortController | null = null;
  let disposed = false;
  let panePersistenceTimer: ReturnType<typeof setTimeout> | null = null;
  let seedStorage: Storage | undefined;
  onMount(() => {
    if (props.currentActor.kind === "user") {
      try {
        seedStorage = openMailUserDraftStorage(localStorage, props.currentActor.id);
      } catch {
        /* Cleanup is best effort. */
      }
    }
  });
  const clearInitialSeed = () => {
    if (!props.initialSeed || !seedStorage) return;
    try {
      removeMailDraftSeed(seedStorage, props.mailboxId, props.initialSeed.id);
      seedStorage.removeItem(mailDraftJournalKey(props.mailboxId, props.initialSeed.id));
    } catch {
      // Expired local seed cleanup must never block leaving the composer.
    }
  };

  const content = (): DraftEditableContent => ({
    senderIdentityId: identityId(),
    signatureTemplateId: signatureTemplateId(),
    quoteSource: quoteSource(),
    to: parseMailRecipients(to()),
    cc: parseMailRecipients(cc()),
    bcc: parseMailRecipients(bcc()),
    subject: subject(),
    body: body(),
    format: format(),
    priority: priority(),
    requestDeliveryReceipt: requestDeliveryReceipt(),
    requestReadReceipt: requestReadReceipt(),
  });

  const applyDraftContent = (value: DraftEditableContent, source?: "shared") => {
    setIdentityId(value.senderIdentityId);
    setSignatureTemplateId(value.signatureTemplateId ?? null);
    setQuoteSource(value.quoteSource);
    const updateRecipients = (current: string[], next: string[], set: (value: string[]) => void) => {
      if (current.length !== next.length || current.some((value, index) => value !== next[index])) set(next);
    };
    updateRecipients(to(), formatMailRecipients(value.to), setTo);
    updateRecipients(cc(), formatMailRecipients(value.cc), setCc);
    updateRecipients(bcc(), formatMailRecipients(value.bcc), setBcc);
    setShowCc((current) => (source === "shared" && current) || Boolean(value.cc.length || value.bcc.length));
    setSubject(value.subject);
    setBody(value.body);
    setFormat(value.format);
    setPriority(value.priority);
    setRequestDeliveryReceipt(value.requestDeliveryReceipt);
    setRequestReadReceipt(value.requestReadReceipt);
  };
  const draftSession = createMailDraftSession({
    mailboxId: props.mailboxId,
    currentActor: props.currentActor,
    initialDraft: props.initialDraft,
    initialSeed: props.initialSeed,
    hasVerifiedIdentity: () => verifiedIdentities().length > 0,
    content,
    applyDraftContent,
    isDisposed: () => disposed,
    onRecovered: () => toast(t().unsavedChangesRestored, { title: t().draftRecovered }),
    // The draft already left the screen: the error says so, and opening the draft again brings back what is saved.
    onClosedUnsaved: () => toast.error(t().closedUnsaved, { title: t().draftNotSavedTitle }),
    onSeedClosing: (saved) => props.host?.box?.closing(saved),
    holdCreate: () => props.host?.box?.holdCreate() ?? false,
    occupiedBy: () => props.host?.box?.occupiedBy() ?? null,
    onMaterialized: (materialized) => {
      props.host?.box?.materialized(materialized);
      if (props.initialSeed && props.host?.box) clearInitialSeed();
      else if (props.initialSeed) {
        clearInitialSeed();
        navigate(
          mailDraftHref(props.mailboxId, materialized.id, props.returnHref, {
            popout: props.popout,
          }),
          { scroll: "manual", replace: true },
        );
      }
    },
    locale,
  });
  const {
    draft,
    setDraft,
    shared,
    sharedState,
    isShared,
    lease,
    authenticationRequired,
    prepareSignIn,
    leaseConflict,
    lifecycleTransition,
    status,
    saveStatus,
    setStatus,
    statusMessage,
    setStatusMessage,
    persist,
    serializeMutation: serializeDraftMutation,
    stopScheduledSave,
    stopHeartbeat,
    acquireLease,
    releaseLease,
    releaseLeaseOnExit,
    resumeCurrentLease,
    hasUnsavedChanges,
  } = draftSession;
  const leaveTo = (href: string) => {
    draftSession.allowNavigation();
    swapPage(href);
  };
  /** A popout that sent, discarded, or saved its draft closes; a browser that keeps it open shows why it stays. */
  const [popoutDone, setPopoutDone] = createSignal<Exclude<Parameters<MailComposerHost["leave"]>[0], "moved"> | null>(null);
  let popoutCloseCheck: ReturnType<typeof setTimeout> | undefined;
  const closePopout = (outcome: Exclude<Parameters<MailComposerHost["leave"]>[0], "moved">) => {
    draftSession.allowNavigation();
    window.close();
    // Only a window that a script opened may close itself; any other one stays and says so. The check ends with the
    // composer (see onCleanup), so it never runs after its page went away.
    if (popoutCloseCheck !== undefined) clearTimeout(popoutCloseCheck);
    popoutCloseCheck = setTimeout(() => {
      popoutCloseCheck = undefined;
      if (!disposed && !window.closed) setPopoutDone(outcome);
    }, 100);
  };
  /** Back where the person came from: the conversation that holds the draft, or the compose page's return place. */
  const leaveBack = (outcome: Parameters<MailComposerHost["leave"]>[0]) => {
    if (!props.host && props.popout && outcome !== "moved") return closePopout(outcome);
    if (!props.host) return leaveTo(props.returnHref);
    draftSession.allowNavigation();
    props.host.leave(outcome);
  };
  const openOtherDraft = (draftId: string, written = false) =>
    props.host
      ? props.host.openDraft(draftId, written)
      : leaveTo(mailDraftHref(props.mailboxId, draftId, props.returnHref, { popout: props.popout }));
  const savedInputDraftId = () => {
    const current = draft();
    return props.canCreateMessage && current && current.state !== "draft" ? current.id : undefined;
  };
  const SavedInputNotice = () => (
    <Show when={savedInputDraftId()} keyed>
      {(id) => (
        <MailDraftRecoveryNotice
          mailboxId={props.mailboxId}
          draftId={id}
          revision={draft()?.revision ?? 0}
          currentActor={props.currentActor}
          available={Boolean(draft()?.refusedRecoveryCopyCount)}
          onOpen={(opened) => openOtherDraft(opened.id)}
        />
      )}
    </Show>
  );
  const sharedT = () => mailSharedDraftMessages.resolve([locale()]).t;
  /** Where the device's unsent text went, as the server answered. */
  const restNoticeText = () => {
    const current = sharedState();
    if (current?.restCopied === "open") return sharedT().restCopied;
    if (current?.restCopied) return current.recoveryDraft ? sharedT().restCopiedClosedOther : sharedT().restCopiedClosed;
    return current?.recoveryDraft ? sharedT().restSaved : sharedT().restUnchanged;
  };
  /** A kept copy opens the ordinary draft that holds it; only a recovered draft is a Rest draft. */
  const restNoticeAction = () => {
    const current = sharedState();
    if (!current?.recoveryDraft) return sharedT().reopen;
    return current.restCopied ? sharedT().openDraft : sharedT().openRest;
  };
  onBeforeLeave((event) => {
    const current = sharedState();
    if (!current || (!current.rejectedEdit && !current.structuring && (!current.dirty || (current.remembering && current.locallySaved))))
      return;
    event.preventDefault();
    void event.restored.then(() =>
      prompts.error(
        current.rejectedEdit
          ? sharedT().bodyEditFailed
          : current.structuring
            ? sharedT().tablePending
            : current.remembering
              ? sharedT().storageFailed
              : sharedT().notRemembered,
      ),
    );
  });
  const [tableNeedsCheck, setTableNeedsCheck] = createSignal(false);
  const sharedCanSend = () =>
    !isShared() ||
    Boolean(
      sharedState()?.connected &&
        sharedState()?.ready &&
        !sharedState()?.terminal &&
        !sharedState()?.structuring &&
        !sharedState()?.rejectedEdit,
    );
  /** The draft is read again after an invitation whose answer got lost; input waits until the person sees what is there. */
  const [readingInvitation, setReadingInvitation] = createSignal(false);
  const saveState = () => {
    if (readingInvitation()) return t().invitationReading;
    if (status() === "error" || status() === "readonly") return "";
    // Ordinary autosave is silent. Explain connectivity and operations that block sending.
    if (!online()) return t().draftSavedOffline;
    // A shared draft says so while it connects; its hint under the text explains anything that needs a hand.
    const current = sharedState();
    if (current && !current.terminal && !current.connected) return t().draftConnecting;
    // A table change waits for its confirmation: a passing state, so it stands here and never moves the text.
    if (current?.structuring) return sharedT().tablePending;
    return "";
  };
  const conversationId = () => draft()?.conversationId ?? initial.conversationId;
  const composeWithAi = mutations.create<void, void>({
    mutation: async () => {
      const currentDraft = await persist();
      if (!currentDraft) throw new Error(statusMessage() || t().draftCouldNotBeSaved);
      // The Assistant handoff and its skill parser load only when someone uses it.
      const assistant = await importOnDemand(() => import("./mail-assistant-launch"));
      if (!assistant) return;
      const launch = await assistant.launchMailDraftAssistant({
        contactResolve: contactDirectory.resolve,
        mailboxId: props.mailboxId,
        returnHref: props.returnHref,
        draft: currentDraft,
      });
      leaveTo(launch.href);
    },
  });
  const saveLifecycleCopy = mutations.create<MailDraft, void, { written: () => boolean }>({
    onBefore: () => ({ written: turnedSince() }),
    mutation: async () => {
      if (isShared()) {
        const recovered = await shared()?.recover();
        if (recovered?.status === "recovered") return recovered.draft;
        throw new Error(sharedT().restUnchanged);
      }
      const response = await apiClient.mailboxes[":mailboxId"].drafts.$post({
        param: { mailboxId: props.mailboxId },
        json: {
          ...content(),
          conversationId: null,
          intent: "new",
          sourceMessageId: null,
          includeSourceAttachments: false,
        },
      });
      if (!response.ok) throw new Error(await readApiError(response, t().saveAsNewFailed));
      return await response.json();
    },
    onSuccess: (created, context) => {
      const current = draft();
      if (current) draftSession.forgetJournal(current.id, { closed: Boolean(lifecycleTransition()) });
      openOtherDraft(created.id, context?.written());
    },
    onError: (error) => prompts.error(error.message),
  });
  const recoverSaveError = async () => {
    if (!draftSession.revisionConflict()) return void (await persist());
    if (draft()?.conversationId) return void (await restoreRecoveryCopy());
    const reservation = composerTransition.reserve("recovery");
    if (!reservation) return;
    try {
      await saveLifecycleCopy.mutate();
    } finally {
      composerTransition.release(reservation);
    }
  };
  const copyLifecycleText = async () => {
    try {
      await navigator.clipboard.writeText(body());
      toast.success(t().unsavedTextCopied, { title: t().copiedTitle });
    } catch {
      await prompts.error(t().copyTextFailed);
    }
  };
  const openLifecycleMessage = () => {
    const current = lifecycleTransition()?.draft;
    if (!current?.conversationId) return;
    // Inline, the message already stands in the conversation below.
    if (props.host) return leaveBack("closed");
    const target = new URL(props.returnHref, window.location.origin);
    target.searchParams.set("conversation", current.conversationId);
    leaveTo(`${target.pathname}${target.search}${target.hash}`);
  };
  const currentComposerPanes = createMemo(() => reconcileMailComposerPanes(composerPanes(), format(), Boolean(conversationId())));
  // Inline, "Preview" is one visible switch in the draft's tools; the page keeps its panes.
  const [inlinePreview, setInlinePreview] = createSignal(false);
  const [inlineFormatting, setInlineFormatting] = createSignal(false);
  // The large composer shows the preview as a pane of its own, also for a plain message (as text).
  const [largePreview, setLargePreview] = createSignal(false);
  const previewVisible = () => (props.host ? inlinePreview() || largePreview() : isPanesItemVisible(currentComposerPanes(), "preview"));
  /** One gate for the preview query and its updates while typing: Markdown, or the large preview, which shows plain text too. */
  const previewWanted = () => format() === "markdown" || largePreview();
  type PreviewInput = { draft: DraftEditableContentInput; conversationId: string | null; sourceMessageId: string | null };
  const initialPreviewInput: PreviewInput = {
    draft: content(),
    conversationId: conversationId(),
    sourceMessageId: initial.sourceMessageId,
  };
  const [previewSource, setPreviewSource] = createSignal(JSON.stringify(initialPreviewInput));
  const previewQuery = query.create<string, ComposePreview>({
    source: previewSource,
    enabled: () => previewWanted() && previewVisible() && Boolean(identityId()),
    load: async (serialized, { abortSignal }) => {
      const input = JSON.parse(serialized) as PreviewInput;
      const response = await apiClient.mailboxes[":mailboxId"]["compose-preview"]
        .$post(
          {
            param: { mailboxId: props.mailboxId },
            json: input,
          },
          { init: { signal: abortSignal } },
        )
        .catch((error: unknown) => {
          // The browser's own network message is not in the reader's language.
          if (abortSignal.aborted) throw error;
          throw new Error(t().previewFailed);
        });
      if (!response.ok) throw new Error(await readApiError(response, t().previewFailed));
      return await response.json();
    },
  });
  const previewDebounce = timed.debounce((serialized: string) => setPreviewSource(serialized), 150);
  const stopPreview = () => previewDebounce.cancel();
  const preview = () => previewQuery.data() ?? null;
  // Each new request clears the query's error; keeping it until a preview succeeds stops typing from flickering
  // between the error and the last good preview.
  const [previewError, setPreviewError] = createSignal<string>();
  createEffect(() => {
    const error = previewQuery.error();
    if (error) setPreviewError(error.message);
  });
  createEffect(on(previewQuery.data, () => setPreviewError(undefined), { defer: true }));
  /**
   * The reply box changes who gets this reply, and the server has replaced its live document for that. The text here is
   * saved and the editor of the changed reply takes over from it, so this end is no news: no notice, and the caret stays.
   */
  const replacing = () => Boolean(props.host?.box?.changing() && sharedState()?.terminal);
  /** What the text hears of its live document: not that it ended while another one takes over from it. */
  const textState = () => {
    const state = sharedState();
    return state && replacing() ? { ...state, error: false } : state;
  };
  const canEditDraft = createMemo(
    () =>
      verifiedIdentities().length > 0 &&
      status() !== "preparing" &&
      (status() !== "readonly" || replacing()) &&
      (isShared() ? Boolean(shared() && (!sharedState()?.terminal || replacing())) : !leaseConflict()),
  );
  /** A step owns the draft for a moment: the composer's own, or the reply box that changes who gets the reply. */
  const stepRuns = () => composerTransition.active() !== null || Boolean(props.host?.box?.changing());
  const editable = createMemo(() => canEditDraft() && !stepRuns());
  // A page the server drew holds no input until its browser runs; the opening draft takes it from then on.
  const [mounted, setMounted] = createSignal(false);
  onMount(() => setMounted(true));
  const opening = createMemo(() => draftSession.opening() && verifiedIdentities().length > 0);
  /**
   * Text, subject, and recipients take input: also while the draft still opens, because their caret stands from the
   * first moment and every key pressed there counts. Actions wait for `editable`; they need the opened draft.
   */
  const writable = createMemo(() => (canEditDraft() || (opening() && mounted())) && !stepRuns());
  /**
   * A short pause, not a read-only draft: the draft sends, or waits for a dialog. Text and fields keep the caret, the
   * focus, a phone keyboard, and their toolbar; only input waits.
   */
  const paused = createMemo(() => !writable() && (canEditDraft() || opening()));
  /** "Write large" is on its way: the text alone takes input until the window stands, so no key gets lost before it. */
  const [writingOn, setWritingOn] = createSignal(false);
  const textWritable = () => writable() || (writingOn() && paused());
  const textPaused = () => paused() && !writingOn();
  /** The draft cannot be edited here at all: read-only, without a sender, or ended. */
  const fieldsDisabled = () => !writable() && !paused();
  let editorController: TextEditorController | undefined;
  let editorActions: MailTextEditorActions | undefined;
  /** A click into the draft's empty room below the text puts the caret at the end of the text. */
  const focusEditorAtEnd = () => {
    const view = editorController?.view;
    if (!view || !writable()) return;
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    view.focus();
  };
  const [readyEditor, setReadyEditor] = createSignal<TextEditorController>();
  const editorReady = (element: TextEditorController, actions: MailTextEditorActions) => {
    editorController = element;
    editorActions = actions;
    setReadyEditor(element);
  };
  // What had the focus when the draft appeared, usually the Reply or Compose button that opened it.
  const focusAtOpen = typeof document === "undefined" ? null : document.activeElement;
  // A new draft, and a draft someone opened inside its conversation, start with the caret in the text once the
  // editor is ready AND the draft takes input, which it does while its lock or its live document is still on the way.
  createEffect(() => {
    const element = readyEditor();
    if (!element || initialEditorFocusApplied || !writable() || (!props.initialSeed && !props.host)) return;
    // The reply box is always there: opening a conversation never moves the focus into it, only a person's request does.
    if (props.host?.box && !props.host.box.autofocus) return;
    initialEditorFocusApplied = true;
    queueMicrotask(() => {
      if (disposed || !element.view.dom.isConnected) return;
      // A place the person chose meanwhile keeps the focus. A container around the composer, such as the floating
      // window's frame that takes the focus when the editor is slower than one frame, is not such a place.
      const active = document.activeElement;
      const around = active?.contains(surface() ?? null) ?? false;
      if (active && active !== document.body && active !== focusAtOpen && active.isConnected && !around) return;
      // A draft handed over from the box or the large window keeps its caret and selection where they stood.
      const handed = props.host?.initialSelection;
      if (handed) {
        const length = element.view.state.doc.length;
        const clamp = (value: number) => Math.max(0, Math.min(length, value));
        element.view.dispatch({ selection: { anchor: clamp(handed.anchor), head: clamp(handed.head) }, scrollIntoView: true });
      }
      // Somebody who was typing a recipient goes on there.
      if (unfinishedBefore?.writing && replyRecipients.get(unfinishedBefore.writing)?.resume()) return;
      if (handed) return element.view.focus();
      // A new message inside the flow starts where it begins: with its recipients.
      const recipients =
        props.host && composerIntent() === "new" && to().length === 0
          ? surface()?.querySelector<HTMLInputElement>(".mail-inline-draft-recipients input")
          : null;
      if (recipients) recipients.focus();
      else focusMailComposerEditorAtStart(element);
    });
  });
  const attachments = createMailComposerAttachmentManager({
    mailboxId: props.mailboxId,
    draft,
    initialAttachments: () => props.initialSeed?.attachments ?? [],
    unfinishedUploads: props.unfinishedUploads ?? [],
    setDraft: draftSession.acceptMutationDraft,
    editable,
    persist,
    serializeDraftMutation,
    transition: composerTransition,
    format,
    insertText: (text) => {
      if (editorActions) editorActions.appendText(text);
      else setBody((current) => `${current}${current.endsWith("\n") || !current ? "" : "\n\n"}${text}`);
    },
    isDisposed: () => disposed,
    locale,
  });
  const uploads = attachments.uploads;
  /** Uploads this page is streaming; one an earlier session left unfinished only blocks sending. */
  /** Files of the conversation on their way into the draft ("Attach to reply"); they count as uploads in progress. */
  const [attaching, setAttaching] = createSignal(0);
  const uploadsInProgress = () => attaching() > 0 || uploads().some((upload) => upload.file !== null);
  /** From this device or from a Cloud app; either way the files take the same upload path, limits, and progress. */
  const chooseAttachments = async () => {
    const current = content();
    const recipients = [...current.to, ...current.cc, ...current.bcc].map((recipient) => ({ ...recipient }));
    const files = await chooseFiles({
      multiple: true,
      maxTotalBytes: MAX_DRAFT_ATTACHMENT_BYTES,
      context: async (signal) => {
        try {
          const module = await importOnDemand(() => import("./mail-attachment-context"));
          signal.throwIfAborted();
          if (!module) throw new Error(t().attachmentContextFailed);
          return await module.resolveAttachmentContext({ directory: contactDirectory.resolve, recipients, signal });
        } catch {
          signal.throwIfAborted();
          throw new Error(t().attachmentContextFailed);
        }
      },
      ...(recipients.length > 0 ? { noMatchingFiles: t().noMatchingAttachments } : {}),
    });
    if (files.length > 0 && editable() && !disposed) void attachments.addFiles(files);
  };
  const [surface, setSurface] = createSignal<HTMLElement>();
  const [composeHead, setComposeHead] = createSignal<HTMLElement>();
  const [composeBody, setComposeBody] = createSignal<HTMLElement>();
  const [composeContent, setComposeContent] = createSignal<HTMLElement>();
  /** Ctrl+Enter (⌘+Enter on Apple) sends from every field of the draft, with the same checks as the Send button. */
  const sendShortcutLabel = () => formatShortcut("mod+enter", { locale: locale() }).label;
  createEffect(() => {
    const element = surface();
    if (!element) return;
    const sendOnShortcut = (event: KeyboardEvent) => {
      // A composing IME owns Enter; Safari reports the key that ends a composition as keyCode 229.
      if (event.key !== "Enter" || isComposingKey(event)) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      // The reply box's internal note owns its own Mod+Enter; a suspended draft never sends from a shortcut.
      if (props.host?.box?.suspended()) return;
      event.preventDefault();
      event.stopPropagation();
      // A held key repeats; one press sends once.
      if (!event.repeat) void sendOrSayWhy({});
    };
    // Capture runs before the editor's own Mod-Enter binding and before a field's Enter handling.
    element.addEventListener("keydown", sendOnShortcut, true);
    onCleanup(() => element.removeEventListener("keydown", sendOnShortcut, true));
  });

  const calendarTries = newCalendarInvitationTries();
  /** An invitation whose answer got lost may be in the draft: reads it again, so the person sees what is attached. */
  const readCalendarInvitation = () =>
    serializeDraftMutation(async () => {
      const current = draft();
      if (!current || disposed) return;
      setReadingInvitation(true);
      // an answer that never comes must not keep the composer closed: it ends as a failed read does
      const signal = AbortSignal.timeout(LOST_ANSWER_READ_MS);
      const read = apiClient.mailboxes[":mailboxId"].drafts[":draftId"]
        .$get({ param: { mailboxId: props.mailboxId, draftId: current.id } }, { init: { signal } })
        .then(async (response) => (response.ok ? await response.json() : undefined));
      const latest = await endedBy(signal, read)
        .catch(() => undefined)
        .finally(() => setReadingInvitation(false));
      if (disposed) return;
      if (!latest) throw new Error(t().invitationDraftUnread);
      const known = new Set(current.attachments.map((attachment) => attachment.id));
      calendarTries.unread = false;
      draftSession.acceptMutationDraft(latest);
      if (latest.attachments.some((attachment) => !known.has(attachment.id) && attachment.contentType.startsWith("text/calendar")))
        toast(t().invitationAddedDescription, { title: t().invitationAdded });
    });
  const addCalendarInvitation = async () => {
    if (!editable() || !props.calendarIntegrationAvailable)
      throw new Error(statusMessage() || mailCommandMessages.resolve([locale()]).t.calendarUnavailable);
    const reservation = composerTransition.reserve("calendar");
    if (!reservation) return;
    try {
      const currentDraft = await persist();
      if (!currentDraft) throw new Error(statusMessage());
      // not read yet after the last time: nothing is attached before the person sees what is there
      if (calendarTries.unread) await readCalendarInvitation();
      if (disposed) return;
      const updated = await openMailComposerCalendarDialog({
        mailboxId: props.mailboxId,
        draftId: currentDraft.id,
        recipientCount: parseMailRecipients(to()).length + parseMailRecipients(cc()).length,
        dateConfig: props.dateConfig,
        tries: calendarTries,
      });
      if (updated && !disposed) {
        draftSession.acceptMutationDraft(updated);
        toast(t().invitationAddedDescription, { title: t().invitationAdded });
      } else if (calendarTries.unread) await readCalendarInvitation();
    } catch (error) {
      await prompts.error(error instanceof Error ? error.message : t().invitationFailed);
    } finally {
      composerTransition.release(reservation);
    }
  };

  // Existing calendar command links still resolve. Composing itself no longer offers insertion.
  onMount(() => {
    onCleanup(
      registerCommandHandler(
        "mail.draft.calendar",
        MailDraftCalendarInputSchema,
        async () => {
          await addCalendarInvitation();
        },
        (input) => input.mailboxId === props.mailboxId && input.draftId === draft()?.id,
      ),
    );
  });
  let calendarLinkConsumed = false;
  createEffect(() => {
    // Wait for the existing draft lease; never bypass a conflict or open a second draft.
    if (calendarLinkConsumed || !editable()) return;
    calendarLinkConsumed = true;
    void consumeCommandLink();
  });

  const updateComposerPanes = (value: PanesLayout) => {
    setComposerPanes(value);
    if (panePersistenceTimer) clearTimeout(panePersistenceTimer);
    panePersistenceTimer = setTimeout(() => {
      setComposerPanes(writeMailComposerPanes(value));
      panePersistenceTimer = null;
    }, 150);
  };

  createEffect(() => {
    // The draft inside a conversation has no panes; it must not overwrite the compose page's stored layout.
    if (props.host) return;
    const current = composerPanes();
    const next = currentComposerPanes();
    if (next !== current) updateComposerPanes(next);
  });

  createEffect(() => {
    // The own send's command keeps running: its answer carries the toast and Undo.
    if (!lifecycleTransition() || sendingHere()) return;
    // A failure of a send the close overtook offers nothing to retry.
    dismissSendFailure();
    setSendFailure(null);
    deliveryPreparationController?.abort();
    deliveryPreparationController = null;
    send.abort();
    discard.abort();
    saveLifecycleCopy.abort();
  });

  const restoreRecoveryCopy = async () => {
    const currentDraft = draft();
    if (!currentDraft || !editable()) return;
    const reservation = composerTransition.reserve("recovery");
    if (!reservation) return;
    recoveryController?.abort();
    const controller = new AbortController();
    recoveryController = controller;
    try {
      const response = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["recovery-copies"].$get(
        { param: { mailboxId: props.mailboxId, draftId: currentDraft.id } },
        { init: { signal: controller.signal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().recoveryCopiesFailed));
      const copies: DraftRecoveryCopy[] = await response.json();
      if (disposed || recoveryController !== controller) return;
      const unresolved = copies.filter((copy) => !copy.restoredAt);
      const localCopies = draftSession.localRecoveryCopies();
      const canKeepCurrentInput = draftSession.revisionConflict() && !isShared();
      if (unresolved.length === 0 && localCopies.length === 0 && !canKeepCurrentInput) {
        setDraft({ ...currentDraft, recoveryCopyCount: 0 });
        return void toast(t().noRecoveryCopies, { title: t().draftCurrent });
      }
      const labels = new Map(
        unresolved.map((copy, index) => {
          const preview = copy.content.body.trim().replaceAll(/\s+/g, " ").slice(0, 80) || t().emptyMessage;
          return [
            copy.id,
            t().recoveryCopyOption({
              index: index + 1,
              date: dates.formatDateTimeRelative(copy.createdAt, props.dateConfig),
              actor: copy.createdBy.kind === "user" ? t().user : t().serviceAccount,
              preview,
            }),
          ];
        }),
      );
      const values = await prompts.form({
        title: t().restoreChanges,
        fields: {
          recoveryCopyId: {
            type: "select",
            label: t().recoveryCopy,
            options: [
              ...(canKeepCurrentInput ? [{ id: "current-input", label: t().keepCurrentInput }] : []),
              ...unresolved.map((copy) => ({ id: copy.id, label: labels.get(copy.id) ?? copy.id })),
              ...localCopies.map((copy, index) => ({
                id: copy.id,
                label: t().localRecoveryCopyOption({
                  index: index + 1,
                  preview: copy.content.body.replaceAll(/\s+/g, " ").slice(0, 80) || t().emptyMessage,
                }),
              })),
            ],
            default: unresolved[0]?.id ?? (canKeepCurrentInput ? "current-input" : localCopies[0]?.id),
            required: true,
          },
        },
        confirmText: t().restoreCopy,
      });
      if (!values || disposed || recoveryController !== controller) return;
      if (values.recoveryCopyId === "current-input" && canKeepCurrentInput) {
        if (!draftSession.restoreCurrentInput()) return void (await prompts.error(t().localMessageFailed));
        if (!(await persist())) throw new Error(statusMessage() || t().draftSaveFailed);
        return void toast.success(t().changesRestored);
      }
      if (localCopies.some((copy) => copy.id === values.recoveryCopyId)) {
        if (!draftSession.restoreLocalRecoveryCopy(values.recoveryCopyId)) await prompts.error(t().recoveryCopyUnavailable);
        return;
      }
      const selected = unresolved.find((copy) => copy.id === values.recoveryCopyId);
      if (!selected) return void (await prompts.error(t().recoveryCopyUnavailable));
      if (isShared() || !draftSession.revisionConflict()) {
        const saved = await persist();
        if (!saved && !draftSession.revisionConflict()) throw new Error(statusMessage() || t().draftSaveFailed);
      }
      // A restore and an autosave must accept their returned revisions in the
      // same queue; the recovery transition already prevents new input.
      await serializeDraftMutation(async () => {
        if (disposed || recoveryController !== controller || controller.signal.aborted) return;
        const currentLease = isShared() ? null : (lease() ?? (await acquireLease(currentDraft)));
        if (!canEditDraft() || (!isShared() && !currentLease)) throw new Error(t().draftNotEditable);
        if (!isShared()) draftSession.keepCurrentRecoveryCopy();
        const restore = (leaseToken?: string) =>
          apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["recovery-copies"][":recoveryCopyId"].restore.$post(
            {
              param: {
                mailboxId: props.mailboxId,
                draftId: currentDraft.id,
                recoveryCopyId: selected.id,
              },
              json: { expectedRevision: draft()?.revision ?? currentDraft.revision, leaseToken },
            },
            { init: { signal: controller.signal } },
          );
        let restoreResponse = await restore(currentLease?.token);
        if (restoreResponse.status === 409) {
          const body: unknown = await restoreResponse
            .clone()
            .json()
            .catch(() => null);
          if (typeof body === "object" && body !== null && "code" in body && body.code === DRAFT_LEASE_ERROR_CODES.NOT_OWNED) {
            const acquired = await acquireLease(currentDraft);
            if (!acquired) return;
            restoreResponse = await restore(acquired.token);
          }
        }
        if (!restoreResponse.ok) throw new Error(await readApiError(restoreResponse, t().restoreFailed));
        const restored = await restoreResponse.json();
        if (disposed || recoveryController !== controller) return;
        setDraft(restored);
        if (isShared()) await shared()?.refresh();
        else applyDraftContent(restored);
        draftSession.acceptRestoredContent();
        draftSession.forgetJournal(restored.id);
        setStatus("saved");
        setStatusMessage("");
        toast.success(t().changesRestored);
      });
    } catch (error) {
      if (!disposed && recoveryController === controller && !(error instanceof DOMException && error.name === "AbortError")) {
        await prompts.error(error instanceof Error ? error.message : t().restoreFailed);
      }
    } finally {
      if (recoveryController === controller) recoveryController = null;
      composerTransition.release(reservation);
    }
  };

  createEffect(() => {
    if (typeof window === "undefined") return;
    const serialized = JSON.stringify({
      draft: content(),
      conversationId: conversationId(),
      sourceMessageId: initial.sourceMessageId,
    } satisfies PreviewInput);
    if (!previewWanted() || !identityId()) {
      stopPreview();
      return;
    }
    if (!previewVisible()) {
      stopPreview();
      setPreviewSource(serialized);
      return;
    }
    if (previewSource() === serialized) {
      stopPreview();
      return;
    }
    previewDebounce.debouncedFn(serialized);
  });

  onCleanup(() => {
    disposed = true;
    if (popoutCloseCheck !== undefined) clearTimeout(popoutCloseCheck);
    recoveryController?.abort();
    recoveryController = null;
    stopPreview();
    previewQuery.abort();
    if (panePersistenceTimer) {
      clearTimeout(panePersistenceTimer);
      writeMailComposerPanes(composerPanes());
    }
  });

  /** Recipient fields in screen order; Send first takes what each one still holds as typed text. */
  const [recipientFields, setRecipientFields] = createSignal<readonly MailRecipientField[]>([]);
  const registerRecipientField = (field: MailRecipientField) => {
    setRecipientFields((fields) => [...fields, field]);
    return () => void setRecipientFields((fields) => fields.filter((other) => other !== field));
  };
  /** The fields of a reply by name, because their unfinished text goes along when another editor takes its place. */
  const replyRecipients = new Map<RecipientPlace, MailRecipientField>();
  const registerReplyRecipient = (place: RecipientPlace) => (field: MailRecipientField) => {
    replyRecipients.set(place, field);
    const end = registerRecipientField(field);
    return () => {
      replyRecipients.delete(place);
      end();
    };
  };
  /** Where somebody wrote last in the reply: the text or one of its fields. */
  let writtenLast: Element | null = null;
  const notePlace = (event: FocusEvent) => {
    if (event.target instanceof Element && event.target.matches("input, textarea, [contenteditable=true]")) writtenLast = event.target;
  };
  const writingRecipient = () => [...replyRecipients].find(([, field]) => field.owns(writtenLast) && field.pending());
  const commitRecipientFields = () => {
    for (const field of recipientFields()) if (!field.commitPending()) throw new ComposeRecipientPending();
  };

  /**
   * Nobody addressed: the To field says so where the address belongs and takes the caret, instead of a toast that offers
   * to try the same send again. False when no such field is on screen, such as behind another pane: then the toast says
   * it, so Send never ends without a word.
   */
  const markMissingRecipient = () => {
    if (to().length + cc().length + bcc().length > 0) return false;
    const field = recipientFields().find((candidate) => candidate.required);
    return field ? field.requireRecipient(t().addRecipient) : false;
  };
  const validateDelivery = () => {
    commitRecipientFields();
    if (uploads().length > 0) throw new Error(t().finishUploadsBeforeSend);
    if (to().length + cc().length + bcc().length === 0) {
      if (markMissingRecipient()) throw new ComposeRecipientPending();
      throw new Error(t().addRecipient);
    }
    if (!body().trim() && !(draft()?.attachments.length ?? props.initialSeed?.attachments.length ?? 0)) {
      throw new Error(t().addContent);
    }
  };

  const reviewSafety = async (
    saved: MailDraft,
    scheduled: boolean,
    abortSignal: AbortSignal,
  ): Promise<{ expectedContentHash: string; safetyApproval?: ComposeSafetyApproval }> => {
    const response = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["safety-review"].$post(
      {
        param: { mailboxId: props.mailboxId, draftId: saved.id },
        json: { expectedRevision: saved.revision },
      },
      { init: { signal: abortSignal } },
    );
    if (!response.ok) throw new Error(await readApiError(response, t().safetyReviewFailed));
    const review: DraftSendReview = await response.json();
    if (review.warnings.length === 0) return { expectedContentHash: review.contentHash };
    const choice = await prompts.dialog<"approve" | "attachment">(
      (close) => (
        <div class="flex flex-col gap-3">
          <ScrollArea class="flex max-h-[45vh] flex-col gap-2">
            <For each={review.warnings}>
              {(warning) => (
                <div class="flex items-start gap-3 rounded-[var(--ui-radius-control)] bg-[var(--ui-surface-subtle)] p-3">
                  <i class="ti ti-alert-triangle mt-0.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
                  <div class="min-w-0">
                    <p class="text-sm font-medium text-primary">{warning.title}</p>
                    <p class="mt-1 text-xs leading-5 text-secondary">{warning.description}</p>
                  </div>
                </div>
              )}
            </For>
          </ScrollArea>
          <div class="flex flex-wrap items-center justify-end gap-2">
            <Button variant="secondary" size="sm" type="button" onClick={() => close(undefined)}>
              {t().cancel}
            </Button>
            <Show when={review.warnings.some((warning) => warning.id === "missing_attachment")}>
              <Button variant="secondary" size="sm" type="button" onClick={() => close("attachment")}>
                <i class="ti ti-paperclip" aria-hidden="true" /> {t().addAttachment}
              </Button>
            </Show>
            <Button size="sm" type="button" onClick={() => close("approve")}>
              {scheduled ? t().scheduleAnyway : t().sendAnyway}
            </Button>
          </div>
        </div>
      ),
      { title: t().reviewBeforeSending, icon: "ti ti-shield-check", size: "medium" },
    );
    if (abortSignal.aborted) throw new DOMException("Aborted", "AbortError");
    if (choice === "attachment") throw new ComposeSafetyAttachmentRequested();
    if (choice !== "approve") throw new ComposeSafetyCancelled();
    return {
      expectedContentHash: review.contentHash,
      safetyApproval: {
        revision: review.revision,
        fingerprint: review.fingerprint,
        warningIds: review.warnings.map((warning) => warning.id),
      },
    };
  };

  type PreparedDelivery = {
    scheduledAt?: string;
    contentFingerprint: string;
    draftId: string;
    request: {
      kind: "send";
      draftId: string;
      expectedDraftRevision: number;
      expectedContentHash: string;
      senderIdentityId: string;
      scheduledAt?: string;
      undoSeconds: number;
      safetyApproval?: ComposeSafetyApproval;
      idempotencyKey: string;
    };
  };
  let attachAfterDeliveryReview = false;
  /** The reason the last send failed, until the next attempt: Send then repeats that send, scheduled time included. */
  const [sendFailure, setSendFailure] = createSignal<string | null>(null);
  /**
   * A draft that closes while it is open here, with nothing unsaved, needs no notice. One that was already sent or
   * discarded when it opened, such as from an old link, keeps the notice that says so.
   */
  const openedAsDraft = !props.initialDraft || props.initialDraft.state === "draft";
  const closesOnLifecycle = (transition: { hasUnsavedChanges: boolean }) => openedAsDraft && !transition.hasUnsavedChanges;
  /** This composer sent its shared draft and waits for the server's comparison before it closes. */
  const [closingAfterSend, setClosingAfterSend] = createSignal<(() => void) | null>(null);
  /** This composer's send command is on its way; the server may close the draft live before the command answers. */
  const [sendingHere, setSendingHere] = createSignal(false);
  /** This composer's send went out; the composer is leaving. */
  const [sentHere, setSentHere] = createSignal(false);
  /**
   * This composer's own send closes the draft. Its lifecycle is no news here: no notice, no hint, and no toast that
   * someone started sending; the send's own answer closes the composer with its toast and Undo.
   */
  const ownSendCloses = () => (sendingHere() || sentHere() || closingAfterSend() !== null) && !sharedState()?.restFailed;
  createEffect(() => {
    const leave = closingAfterSend();
    if (!leave || !sharedState()?.restUnchanged) return;
    setClosingAfterSend(null);
    untrack(leave);
  });
  /**
   * Someone else sent, scheduled, or discarded this draft. With nothing unsaved here the composer closes and a toast
   * says what happened; unsaved input keeps the composer open with its way to keep that input.
   */
  let lifecycleClosed = false;
  createEffect(() => {
    const transition = lifecycleTransition();
    if (!transition || sentHere() || !closesOnLifecycle(transition) || ownSendCloses() || sharedState()?.recoveryDraft || lifecycleClosed)
      return;
    // Once: later state changes of the closed draft (its frozen text, the server's comparison) say nothing new.
    lifecycleClosed = true;
    untrack(() => {
      const current = transition.draft;
      // A send of this composer failed, then the close came: the send went out after all.
      if (leaveAsOwnSend(current)) return;
      const name = current.lastEditedByDisplayName;
      const lt = t();
      const [title, message] =
        current.state === "scheduled"
          ? [lt.lifecycleScheduledTitle, lt.lifecycleScheduled({ name })]
          : current.state === "sending"
            ? [lt.lifecycleSendingTitle, lt.lifecycleSending({ name })]
            : current.state === "sent"
              ? [lt.lifecycleSentTitle, lt.lifecycleSent({ name })]
              : [lt.lifecycleDiscardedTitle, lt.lifecycleDiscarded({ name })];
      toast(message, {
        title,
        action: current.conversationId
          ? { label: lt.openMessage, href: mailConversationHref(props.mailboxId, current.conversationId, props.returnHref) }
          : null,
      });
      if (props.host || props.popout) leaveBack(current.state === "discarded" ? "discarded" : "sent");
      else leaveTo(props.returnHref);
    });
  });
  let lastDeliveryAttempt: PreparedDelivery | null = null;
  /**
   * The draft closed after a send of this composer failed or lost its answer, and this person closed it: that send
   * went out. The composer leaves with the delivery toast, without Undo for want of its id, never with a toast that
   * the person "started sending".
   */
  const leaveAsOwnSend = (closed: MailDraft): boolean => {
    const attempt = lastDeliveryAttempt;
    const editor = closed.lastEditedBy;
    if (
      !attempt ||
      closed.state === "discarded" ||
      editor.kind !== "user" ||
      props.currentActor.kind !== "user" ||
      editor.userId !== props.currentActor.id
    )
      return false;
    lastDeliveryAttempt = null;
    lifecycleClosed = true;
    setSentHere(true);
    dismissSendFailure();
    setSendFailure(null);
    const delivery = {
      submissionId: null,
      scheduledAt: closed.state === "scheduled" ? (attempt.scheduledAt ?? null) : null,
      undoSeconds: attempt.request.undoSeconds,
      undoUntil: null,
    };
    if (props.host?.delivered) props.host.delivered(delivery);
    else showDeliveryToast(delivery, { locale: locale(), dateConfig: props.dateConfig });
    leaveBack("sent");
    return true;
  };
  /** The send that runs or failed last, so Try again repeats it, scheduled time included. */
  let currentDelivery: { scheduledAt?: string } = {};
  /**
   * A failed send keeps the composer open with its text. The toast names the reason and retries; the Send button turns
   * Send in its place repeats it, which stays reachable where the toast is not, such as behind a phone sheet.
   */
  let sendFailureToast: ToastHandle | null = null;
  const dismissSendFailure = () => {
    sendFailureToast?.dismiss();
    sendFailureToast = null;
  };
  onCleanup(dismissSendFailure);
  const reportDeliveryError = (message: string, retry: () => void) => {
    if (disposed) return;
    setSendFailure(message);
    dismissSendFailure();
    const windowT = mailComposeWindowMessages.resolve([locale()]).t;
    sendFailureToast = toast.error(windowT.sendFailed({ reason: message }), {
      title: windowT.sendFailedTitle,
      duration: 0,
      action: {
        label: windowT.tryAgain,
        onClick: () => {
          dismissSendFailure();
          retry();
        },
      },
    });
  };
  const [online, setOnline] = createSignal(typeof navigator === "undefined" ? true : navigator.onLine);
  onMount(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    onCleanup(() => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    });
  });
  /** A send that cannot start now: the reply box is a note, another send holds the reply place, or the device is offline. */
  const boxBlocksSend = () => {
    const box = props.host?.box;
    if (!box) return false;
    return box.suspended() || (!draft() && box.holdCreate()) || !online();
  };
  /**
   * Whether Send waits: one answer for every Send button, Send later and Mod+Enter, so no path sends what the disabled
   * button holds back (an attachment still arriving, a window offline).
   */
  const sendHeld = () =>
    !editable() ||
    !sharedCanSend() ||
    tableNeedsCheck() ||
    uploads().length > 0 ||
    attaching() > 0 ||
    boxBlocksSend() ||
    (Boolean(props.host?.window) && !online());
  let deliveryPreparationController: AbortController | null = null;
  const deliveryFingerprint = (delivery: { scheduledAt?: string }) =>
    JSON.stringify({
      content: content(),
      scheduledAt: delivery.scheduledAt,
      undoSeconds: delivery.scheduledAt ? 0 : preferences.undoSeconds,
    });
  const send = mutations.create<{ command: MailCommand; attempt: PreparedDelivery }, PreparedDelivery>({
    mutation: async (attempt, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"].commands.$post(
        {
          param: { mailboxId: props.mailboxId },
          json: attempt.request,
        },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) {
        const failure = await readApiFailure(response, t().queueFailed);
        if (failure.code === "SEND_CONTENT_CHANGED") lastDeliveryAttempt = null;
        throw failure;
      }
      const command = await response.json();
      return { command, attempt };
    },
    onSuccess: ({ command, attempt }) => {
      // The draft's close is this send: its live lifecycle needs no second word.
      lifecycleClosed = true;
      setSentHere(true);
      lastDeliveryAttempt = null;
      setSendFailure(null);
      draftSession.forgetJournal(attempt.draftId, { closed: true });
      const returnHref = props.returnHref;
      const scheduled = Boolean(attempt.scheduledAt);
      const submissionId = command.result.outboxSubmissionId;
      dismissSendFailure();
      const delivery = {
        submissionId: typeof submissionId === "string" ? submissionId : null,
        scheduledAt: attempt.scheduledAt ?? null,
        undoSeconds: attempt.request.undoSeconds,
        undoUntil: typeof command.result.undoUntil === "string" ? command.result.undoUntil : null,
      };
      if (props.host?.delivered) props.host.delivered(delivery);
      else showDeliveryToast(delivery, { locale: locale(), dateConfig: props.dateConfig });
      // A shared draft whose newest bytes are not confirmed yet freezes first: the server compares them with the sent
      // draft. Nothing beyond it closes the composer as usual; real later input stays here as a recovery draft.
      const pendingConversationId = command.result.conversationId;
      const leaveSent = () => {
        if (props.host || props.popout) return leaveBack("sent");
        leaveTo(
          !scheduled && attempt.request.undoSeconds > 0 && typeof pendingConversationId === "string"
            ? mailConversationHref(props.mailboxId, pendingConversationId, returnHref)
            : returnHref,
        );
      };
      if (isShared() && sharedState()?.dirty) {
        setClosingAfterSend(() => leaveSent);
        shared()?.freeze();
        return;
      }
      leaveSent();
    },
    onError: (error) => {
      if (error instanceof ComposeSafetyAttachmentRequested) {
        attachAfterDeliveryReview = true;
        return;
      }
      if (error instanceof ComposeSafetyCancelled) return;
      // The draft closed while this send ran. Its own close (the answer got lost after the server sent it) is this
      // send: the composer leaves with the delivery toast, without Undo for want of its id. Someone else's close
      // speaks for itself through the lifecycle, so no failure toast stands beside it.
      const closed = untrack(lifecycleTransition)?.draft;
      if (closed) {
        leaveAsOwnSend(closed);
        return;
      }
      const delivery = currentDelivery;
      return reportDeliveryError(error.message, () => void sendOrSayWhy(delivery));
    },
  });

  /** Send gave an untouched suggestion's quote the sender's words: no take-over, so it keeps its look while it sends. */
  const [suggestionSending, setSuggestionSending] = createSignal(false);
  createEffect(() => {
    if (composerTransition.active() !== "send") setSuggestionSending(false);
  });
  const prepareDelivery = async (delivery: { scheduledAt?: string }, abortSignal: AbortSignal): Promise<PreparedDelivery> => {
    for (;;) {
      abortSignal.throwIfAborted();
      // A quote that an automated account chose (a Code or Gustav reply) speaks the language and time zone of the person
      // who sends it, like a quote they add themselves (#3860). The save below carries it.
      const quote = quoteSource();
      if (quote && draft()?.createdBy.kind === "service_account") {
        const own = { locale: locale(), timeZone: props.dateConfig.timeZone ?? "UTC" };
        if (quote.locale !== own.locale || quote.timeZone !== own.timeZone) {
          setSuggestionSending(Boolean(draft()?.suggestion));
          setQuoteSource(own);
        }
      }
      validateDelivery();
      if (!sharedCanSend() || tableNeedsCheck()) throw new Error(sharedT().syncFirst);
      const saved = await persist();
      if (!saved) throw new Error(statusMessage());
      const reviewedFingerprint = JSON.stringify(content());
      const reviewed = await reviewSafety(saved, Boolean(delivery.scheduledAt), abortSignal);
      const confirmed = await confirmSharedDraftRecipients({
        changed: () => Boolean(sharedState()?.recipientsChanged),
        content,
        signal: abortSignal,
        confirm: (inventory) => {
          const addresses = [
            `${t().subject}: ${inventory.subject}`,
            `${props.identities.find((identity) => identity.id === inventory.senderIdentityId)?.fromAddress ?? inventory.senderIdentityId}`,
            `To: ${formatMailRecipients(inventory.to).join(", ")}`,
            `Cc: ${formatMailRecipients(inventory.cc).join(", ")}`,
            `Bcc: ${formatMailRecipients(inventory.bcc).join(", ")}`,
          ].join("\n");
          return prompts.confirm(`${sharedT().recipients}\n\n${addresses}`, {
            title: sharedT().recipientsTitle,
            confirmText: sharedT().confirm,
            signal: abortSignal,
          });
        },
        accepted: () => shared()?.recipientsConfirmed(),
      });
      if (!confirmed) throw new ComposeSafetyCancelled();
      // Remote input can arrive while either review dialog is open. Review that exact new content again.
      if (reviewedFingerprint !== JSON.stringify(content())) continue;
      const senderIdentityId = identityId();
      if (!senderIdentityId) throw new Error(t().chooseSenderBeforeSend);
      return {
        scheduledAt: delivery.scheduledAt,
        contentFingerprint: deliveryFingerprint(delivery),
        draftId: saved.id,
        request: {
          kind: "send",
          draftId: saved.id,
          expectedDraftRevision: saved.revision,
          senderIdentityId,
          scheduledAt: delivery.scheduledAt,
          undoSeconds: delivery.scheduledAt ? 0 : preferences.undoSeconds,
          ...reviewed,
          idempotencyKey: crypto.randomUUID(),
        },
      };
    }
  };

  const finishDeliveryTransition = (reservation: ReturnType<typeof composerTransition.reserve>) => {
    if (!reservation) return;
    composerTransition.release(reservation);
    if (attachAfterDeliveryReview && !disposed) {
      attachAfterDeliveryReview = false;
      void chooseAttachments();
    }
  };

  /**
   * Why a send the composer holds back did not go out, in the words of Try again (`sendOrSayWhy`). A send that ends
   * without a visible answer is a bug (#3859): only the Send buttons, disabled with their reason while Send waits,
   * call `sendDraft` directly; every other way in goes through `sendOrSayWhy` (mail-composer-send-entries.test.ts).
   */
  const heldMessage = () => {
    const windowT = mailComposeWindowMessages.resolve([locale()]).t;
    return !online() && Boolean(props.host?.window || props.host?.box) ? windowT.sendOffline : windowT.sendWaits;
  };

  const sendDraft = async (delivery: { scheduledAt?: string }) => {
    if (sendHeld()) return;
    const reservation = composerTransition.reserve("send");
    if (!reservation) return;
    setSendFailure(null);
    dismissSendFailure();
    currentDelivery = delivery;
    const preparation = new AbortController();
    deliveryPreparationController = preparation;
    try {
      // Before the retry check: a recipient typed since the failed attempt changes the message.
      commitRecipientFields();
      const previousAttempt = lastDeliveryAttempt;
      const reusable =
        Boolean(send.error()) &&
        !sharedState()?.recipientsChanged &&
        !hasUnsavedChanges() &&
        previousAttempt !== null &&
        previousAttempt.scheduledAt === delivery.scheduledAt &&
        previousAttempt.contentFingerprint === deliveryFingerprint(delivery);
      // The reviews take time; the person may have turned the box to a note or left meanwhile. Nothing goes out then;
      // their own step speaks for itself. Gone offline or with another draft in its place, the toast says why.
      const stillSendable = (draftId: string | undefined) =>
        !disposed && !boxBlocksSend() && (draftId === undefined || draft()?.id === draftId);
      const notSent = () => (disposed || props.host?.box?.suspended() ? new ComposeSafetyCancelled() : new Error(heldMessage()));
      if (reusable) {
        if (!stillSendable(previousAttempt?.draftId)) throw notSent();
        setSendingHere(true);
        await send.retry();
      } else {
        const prepared = await prepareDelivery(delivery, preparation.signal);
        if (!stillSendable(prepared.draftId)) throw notSent();
        lastDeliveryAttempt = prepared;
        setSendingHere(true);
        await send.mutate(prepared);
      }
    } catch (error) {
      if (error instanceof ComposeSafetyAttachmentRequested) attachAfterDeliveryReview = true;
      else if (!(error instanceof ComposeSafetyCancelled) && !(error instanceof ComposeRecipientPending)) {
        reportDeliveryError(error instanceof Error ? error.message : t().messageNotReadySend, () => void sendOrSayWhy(delivery));
      }
    } finally {
      setSendingHere(false);
      preparation.abort();
      if (deliveryPreparationController === preparation) deliveryPreparationController = null;
      finishDeliveryTransition(reservation);
    }
  };

  /**
   * Try again in the toast and a time picked for Send later reach Send after a while, when it may wait (offline, an
   * upload). Then the toast says why and keeps Try again: such a click never ends without a visible answer.
   */
  const sendOrSayWhy = (delivery: { scheduledAt?: string }) => {
    if (!sendHeld()) return sendDraft(delivery);
    // Send again in the bar repeats this delivery, its picked time included.
    currentDelivery = delivery;
    const windowT = mailComposeWindowMessages.resolve([locale()]).t;
    const offlineHolds = !online() && Boolean(props.host?.window || props.host?.box);
    reportDeliveryError(offlineHolds ? windowT.sendOffline : windowT.sendWaits, () => void sendOrSayWhy(delivery));
  };

  const schedule = async () => {
    if (sendHeld()) return;
    const reservation = composerTransition.reserve("send");
    if (!reservation) return;
    let scheduledAt: string | null = null;
    try {
      scheduledAt = (await chooseScheduledSendTime(props.dateConfig)) ?? null;
    } catch (error) {
      await prompts.error(error instanceof Error ? error.message : t().messageNotReadySchedule);
    } finally {
      finishDeliveryTransition(reservation);
    }
    if (!disposed && scheduledAt) await sendOrSayWhy({ scheduledAt });
  };

  const openDeliveryOptionsDialog = () =>
    prompts.dialog<boolean>(
      (close) => {
        const [nextPriority, setNextPriority] = createSignal<MailPriority>(priority());
        const [nextDeliveryReceipt, setNextDeliveryReceipt] = createSignal(requestDeliveryReceipt());
        const [nextReadReceipt, setNextReadReceipt] = createSignal(requestReadReceipt());
        const deliveryReceiptSupported = () => selectedIdentity()?.transport.capabilities.dsn === true;
        const save = () => {
          setPriority(nextPriority());
          setRequestDeliveryReceipt(nextDeliveryReceipt());
          setRequestReadReceipt(nextReadReceipt());
          close(true);
        };

        return (
          <div class="flex flex-col gap-3">
            <Select
              label={t().priority}
              description={t().priorityDescription}
              value={nextPriority}
              onValueChange={(value) => setNextPriority(value === "high" ? "high" : value === "low" ? "low" : "normal")}
              options={[
                { id: "normal", label: t().normal, icon: "ti ti-minus" },
                { id: "high", label: t().high, icon: "ti ti-arrow-up" },
                { id: "low", label: t().low, icon: "ti ti-arrow-down" },
              ]}
            />
            <CheckboxCard
              label={deliveryReceiptSupported() ? t().requestDeliveryReceipt : t().deliveryReceiptsUnavailable}
              description={deliveryReceiptSupported() ? t().deliveryReceiptDescription : t().deliveryReceiptUnsupported}
              icon="ti ti-mail-check"
              value={nextDeliveryReceipt}
              onValueChange={setNextDeliveryReceipt}
              disabled={!deliveryReceiptSupported()}
            />
            <CheckboxCard
              label={t().requestReadReceipt}
              description={t().readReceiptDescription}
              icon="ti ti-eye-check"
              value={nextReadReceipt}
              onValueChange={setNextReadReceipt}
            />
            <NoticeCard tone="neutral">{t().receiptDisclaimer}</NoticeCard>
            <div class="flex items-center justify-end gap-2">
              <Button variant="secondary" size="sm" type="button" onClick={() => close(false)}>
                {t().cancel}
              </Button>
              <Button size="sm" type="button" onClick={save}>
                <i class="ti ti-check" aria-hidden="true" />
                {t().apply}
              </Button>
            </div>
          </div>
        );
      },
      { title: t().deliveryOptions, icon: "ti ti-adjustments", size: "medium" },
    );

  const editDeliveryOptions = async () => {
    if (!editable()) return;
    const reservation = composerTransition.reserve("delivery_options");
    if (!reservation) return;
    try {
      await openDeliveryOptionsDialog();
    } finally {
      composerTransition.release(reservation);
    }
  };

  const openMessageOptionsDialog = () =>
    prompts.dialog<"delivery">(
      (close) => (
        <div class="flex flex-col gap-4">
          <Select
            label={t().messageFormat}
            description={t().messageFormatDescription}
            value={format}
            onValueChange={(value) => setFormat(value === "plain" ? "plain" : "markdown")}
            options={[
              { id: "markdown", label: "Markdown", icon: "ti ti-markdown" },
              { id: "plain", label: t().plainText, icon: "ti ti-align-left" },
            ]}
          />
          <div class="flex flex-col gap-2">
            <Button variant="secondary" type="button" align="start" class="w-full" onClick={() => close("delivery")}>
              <i class="ti ti-mail-cog" aria-hidden="true" />
              {t().deliveryOptions}
              <Show when={deliveryOptionsSummary().length > 0}>
                <span class="ml-auto text-xs font-normal text-dimmed">{deliveryOptionsSummary().join(", ")}</span>
              </Show>
            </Button>
          </div>
          <div class="flex justify-end">
            <Button variant="secondary" size="sm" type="button" onClick={() => close(undefined)}>
              {t().done}
            </Button>
          </div>
        </div>
      ),
      { title: t().messageOptions, icon: "ti ti-adjustments-horizontal", size: "medium" },
    );

  const editMessageOptions = async () => {
    if (!editable()) return;
    const reservation = composerTransition.reserve("delivery_options");
    if (!reservation) return;
    let choice: "delivery" | undefined;
    try {
      choice = await openMessageOptionsDialog();
    } finally {
      composerTransition.release(reservation);
    }
    if (disposed) return;
    if (choice === "delivery") await editDeliveryOptions();
  };

  const discard = mutations.create<boolean, { quiet: boolean }>({
    mutation: async ({ quiet }, { abortSignal }) => {
      if (uploadsInProgress()) throw new Error(t().cancelUploadsBeforeDiscard);
      let seedDiscardConfirmed = false;
      if (!draft()) {
        // A new message that never reached the server lives only on this device: typed input goes for good.
        const confirmed =
          quiet ||
          !changedHere() ||
          (await prompts.confirm(t().discardUnsavedDescription, {
            title: t().discardDraftQuestion,
            confirmText: t().discardDraft,
            variant: "danger",
          }));
        if (!confirmed || abortSignal.aborted) return false;
        // A first save already on its way may create the draft: the discard then removes that draft on the server.
        // Only a draft this session created comes back here; an occupied reply place leaves only local text to drop.
        if (!(await draftSession.settleMaterialization())) {
          draftSession.abandonSeed();
          clearInitialSeed();
          if (props.initialSeed) draftSession.forgetJournal(props.initialSeed.id, { closed: true });
          return true;
        }
        if (abortSignal.aborted) return false;
        seedDiscardConfirmed = true;
      }
      // Only a draft this click created and nobody changed goes without asking: it holds nothing to lose.
      const confirmed =
        seedDiscardConfirmed ||
        quiet ||
        (await prompts.confirm(t().discardSharedDescription, {
          title: t().discardDraftQuestion,
          confirmText: t().discardDraft,
          variant: "danger",
        }));
      if (!confirmed || abortSignal.aborted) return false;
      if (isShared() && !(await persist())) throw new Error(statusMessage());
      stopScheduledSave();
      await serializeDraftMutation(async () => {
        const currentDraft = draft();
        if (!currentDraft) return;
        const response = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"].discard.$post(
          {
            param: { mailboxId: props.mailboxId, draftId: currentDraft.id },
            json: { expectedRevision: currentDraft.revision },
          },
          { init: { signal: abortSignal } },
        );
        if (!response.ok) throw new Error(await readApiError(response, t().discardFailed));
        draftSession.forgetJournal(currentDraft.id, { closed: true });
        if (isShared()) await shared()?.discardLocal();
      });
      return true;
    },
    onSuccess: (discarded) => {
      if (!discarded) return;
      leaveBack("discarded");
    },
    onError: (error) => prompts.error(error.message),
  });
  const discardDraft = async (quiet = false) => {
    if (!editable()) return;
    const reservation = composerTransition.reserve("discard");
    if (!reservation) return;
    try {
      await discard.mutate({ quiet });
    } finally {
      composerTransition.release(reservation);
    }
  };
  onCleanup(() => {
    deliveryPreparationController?.abort();
    deliveryPreparationController = null;
    send.abort();
    discard.abort();
  });

  const draftHref = (draftId: string, popout = false) => mailDraftHref(props.mailboxId, draftId, props.returnHref, { popout });

  const leaveComposer = async (): Promise<void> => {
    if (uploadsInProgress()) {
      await prompts.error(t().finishUploadsBeforeClose);
      return;
    }
    const reservation = composerTransition.reserve("handoff");
    if (!reservation) return;
    stopScheduledSave();
    try {
      if (!draft() && !hasUnsavedChanges()) {
        clearInitialSeed();
        leaveBack("closed");
        return;
      }
      if (draft() && !lease() && !isShared() && !hasUnsavedChanges()) {
        leaveBack("closed");
        return;
      }
      const currentDraft = await persist();
      if (disposed) return;
      if (!currentDraft) {
        if (isShared() && (await shared()?.flushLocal())) {
          leaveBack("closed");
          return;
        }
        throw new Error(statusMessage());
      }
      try {
        await releaseLease(currentDraft);
      } catch {
        await releaseLeaseOnExit();
      }
      if (!disposed) leaveBack("closed");
    } catch (error) {
      if (!disposed) await prompts.error(error instanceof Error ? error.message : t().closeDraftFailed);
    } finally {
      composerTransition.release(reservation);
    }
  };

  const handoffTo = async (href: (draftId: string) => string, popup: Window): Promise<void> => {
    if (uploadsInProgress()) {
      popup.close();
      await prompts.error(t().finishUploadsBeforeMove);
      return;
    }
    const reservation = composerTransition.reserve("handoff");
    if (!reservation) return void popup.close();
    stopScheduledSave();
    let releasedDraft: MailDraft | null = null;
    try {
      const currentDraft = await persist();
      if (disposed) return void popup.close();
      if (!currentDraft) throw new Error(statusMessage());
      await releaseLease(currentDraft);
      if (disposed) return void popup.close();
      releasedDraft = currentDraft;
      popup.name = `mail-draft-${currentDraft.id}`;
      popup.location.replace(href(currentDraft.id));
      leaveBack("moved");
    } catch (error) {
      popup.close();
      if (disposed) return;
      if (releasedDraft && !disposed) {
        try {
          await acquireLease(releasedDraft);
        } catch {
          setStatus("readonly");
          setStatusMessage(t().editingRestoreFailed);
        }
      }
      await prompts.error(error instanceof Error ? error.message : t().requestedWindowFailed);
    } finally {
      composerTransition.release(reservation);
    }
  };

  const openWindow = () => {
    const popup = window.open("about:blank", "", "popup,width=1120,height=820,resizable=yes,scrollbars=yes");
    if (!popup) return void prompts.error(t().allowPopups);
    if (!draft() && !hasUnsavedChanges() && props.initialSeed) {
      popup.location.replace(mailDraftSeedHref(props.mailboxId, props.initialSeed.id, props.returnHref, { popout: true }));
      leaveBack("moved");
      return;
    }
    void handoffTo((draftId) => draftHref(draftId, true), popup);
  };

  /** Inline: Esc and "Collapse". A draft this click created and nobody changed goes away; any other draft is saved and released. */
  const initialSerializedContent = serializeMailDraftContent({ ...content(), body: initialContent.body });
  /** Something that the draft stores is not as it was when this editor opened. */
  const contentChanged = () => serializeMailDraftContent(content()) !== initialSerializedContent;
  /**
   * The one answer to "did somebody write here?". Half an address counts although no draft can store it. What keeps the
   * editor open and what lets it be discarded both ask this, so nobody is held in a reply that cannot be discarded.
   */
  const changedHere = () => contentChanged() || recipientFields().some((field) => field.pending());
  const initialRevision = props.initialDraft?.revision ?? null;
  // Unchanged means unchanged everywhere: the input, the stored draft (no other session wrote it), no conflict.
  const untouched = () =>
    Boolean(props.host?.fresh) &&
    !draftSession.revisionConflict() &&
    !isShared() &&
    draft()?.revision === initialRevision &&
    !changedHere() &&
    (draft()?.attachments.length ?? 0) === 0 &&
    uploads().length === 0;
  const collapse = async (options?: { preserveDraft?: boolean }) => {
    if (composerTransition.active() !== null) return;
    if (!options?.preserveDraft && untouched() && editable()) return void (await discardDraft(true));
    await leaveComposer();
  };
  onMount(() =>
    onCleanup(
      onPanelBeforeLeave(
        () =>
          !hasUnsavedChanges() &&
          !uploadsInProgress() &&
          composerTransition.active() === null &&
          lastDeliveryAttempt === null &&
          !sendingHere() &&
          !sharedState()?.rejectedEdit &&
          !sharedState()?.structuring,
      ),
    ),
  );
  const unfinishedUploads = () => {
    const open = new Set(uploads().map((upload) => upload.uploadId));
    return (props.unfinishedUploads ?? []).filter((upload) => open.has(upload.id));
  };
  let openReplyWindow: (() => void) | undefined;
  props.host?.register({
    detach: () => openReplyWindow?.(),
    collapse,
    send: () => void sendOrSayWhy({}),
    sendAt: (scheduledAt) => void sendOrSayWhy({ scheduledAt }),
    focusText: () => focusEditorAtEnd(),
    resume: () => {
      if (!untrack(() => writingRecipient()?.[1].resume())) editorController?.view.focus();
    },
    selection: () => {
      const main = editorController?.view.state.selection.main;
      return main ? { anchor: main.anchor, head: main.head } : undefined;
    },
    ready: () => editable() && Boolean(readyEditor()),
    typedText: () => untrack(() => (contentChanged() ? body() : "")),
    changed: () => untrack(changedHere),
    content: () => untrack(() => serializeMailDraftContent(content())),
    unfinishedRecipients: () =>
      untrack(() => {
        const unfinished: UnfinishedRecipients = { writing: writingRecipient()?.[0] };
        for (const [place, field] of replyRecipients) unfinished[place] = field.unfinished() ?? undefined;
        return unfinished;
      }),
    inUse: () => untrack(() => composerTransition.active() !== null),
    appendText: (text) => {
      if (editorActions) editorActions.appendText(text);
      else setBody((current) => `${current}${current.endsWith("\n") || !current ? "" : "\n\n"}${text}`);
    },
    takeOver: (field, focus) => editorActions?.takeOver(field, focus),
    quoteText: (text) => {
      setQuoteSource(null);
      if (editorActions) editorActions.appendText(text);
      else setBody((current) => `${current}${current.endsWith("\n") || !current ? "" : "\n\n"}${text}`);
    },
    release: async () => {
      if (!untrack(draft)) return;
      if (untrack(hasUnsavedChanges) && !(await persist())) return;
      const current = untrack(draft);
      if (current && untrack(lease)) await releaseLease(current).catch(() => releaseLeaseOnExit());
    },
    handBack: async () => {
      if (uploadsInProgress()) throw new Error(t().finishUploadsBeforeClose);
      if (composerTransition.active() !== null) return false;
      if (!lease() && !isShared() && !hasUnsavedChanges()) return true;
      const saved = await persist();
      if (disposed || composerTransition.active() !== null) return false;
      if (!saved) throw new Error(statusMessage() || t().draftCouldNotBeSaved);
      await releaseLease(saved).catch(() => releaseLeaseOnExit());
      return true;
    },
    ended: () => Boolean(sharedState()?.terminal),
    trouble: () => ((status() === "error" || status() === "readonly") && !replacing() ? collaborationStatus() : null),
    unfinishedUploads,
    forgetLocal: () => {
      if (!props.initialSeed || untrack(draft)) return;
      draftSession.abandonSeed();
      draftSession.forgetJournal(props.initialSeed.id, { closed: true });
    },
    settleMaterialization: async () => {
      await draftSession.settleMaterialization();
    },
  });

  let conflictDialogOpen = false;
  let lastPromptedConflict = leaseConflict();
  const presentLeaseConflict = async () => {
    const currentDraft = draft();
    const conflict = leaseConflict();
    if (!currentDraft || !conflict || conflictDialogOpen) return;
    conflictDialogOpen = true;
    try {
      const choice = await openMailDraftCollaborationDialog({
        conflict,
        currentActor: props.currentActor,
        dateConfig: props.dateConfig,
        locale: locale(),
      });
      if (choice !== "takeover" || disposed) return;
      stopHeartbeat();
      setStatus("preparing");
      const acquired = await acquireLease(currentDraft, true);
      if (!disposed && acquired) {
        setStatus(draftSession.revisionConflict() ? "error" : "saved");
        setStatusMessage(draftSession.revisionConflict() ? t().draftRevisionConflict : "");
        toast.success(t().editingAvailable, { title: t().editingAvailableTitle });
      }
    } catch (error) {
      if (!disposed) {
        setStatus("error");
        setStatusMessage(error instanceof Error ? error.message : t().takeoverFailed);
      }
    } finally {
      conflictDialogOpen = false;
    }
  };

  createEffect(() => {
    const conflict = leaseConflict();
    if (!conflict || conflict === lastPromptedConflict || conflictDialogOpen) return;
    lastPromptedConflict = conflict;
    queueMicrotask(() => void presentLeaseConflict());
  });

  const collaborationStatus = () => {
    const conflict = leaseConflict();
    return conflict ? mailDraftCollaborationCopy(conflict, props.currentActor, locale()).status : statusMessage();
  };
  const connectionUnavailable = () => status() === "readonly" && Boolean(lease()) && !leaseConflict();
  const readonlyActionLabel = () => {
    if (authenticationRequired()) return t().signInAgain;
    const conflict = leaseConflict();
    return conflict ? mailDraftCollaborationCopy(conflict, props.currentActor, locale()).takeoverLabel : t().retry;
  };
  const [signingIn, setSigningIn] = createSignal(false);
  const handleReadonlyAction = async () => {
    if (authenticationRequired()) {
      // The route policy takes this exact draft/seed URL through sign-in and back. The local
      // session checks that local edits can survive reloading before starting that navigation.
      try {
        setSigningIn(true);
        await prepareSignIn();
        draftSession.allowNavigation();
        window.location.reload();
      } catch {
        toast.error(t().draftSaveFailedHint, { title: t().draftNotSavedTitle });
      } finally {
        setSigningIn(false);
      }
      return;
    }
    if (leaseConflict()) void presentLeaseConflict();
    else void resumeCurrentLease();
  };

  const [senderSettingsOpening, setSenderSettingsOpening] = createSignal(false);
  const openSenderSettings = async () => {
    if (senderSettingsOpening()) return;
    setSenderSettingsOpening(true);
    try {
      const settings = await importOnDemand(() => import("./MailboxSettingsDialog"));
      if (!settings || disposed) return;
      const result = await settings.openMailboxSettingsDialog({
        mailboxId: props.mailboxId,
        currentUserEmail: props.currentUserEmail ?? null,
        contactDirectory,
        initialTab: "identities",
      });
      // The server renders the senders. Refresh them once the draft is safe to leave.
      if (result.workspaceChanged && !disposed) await refreshCurrentPath();
    } finally {
      if (!disposed) setSenderSettingsOpening(false);
    }
  };

  const composerIntent = () => draft()?.intent ?? initial.intent;
  const retryPreview = () => void previewQuery.refresh();
  /** `start`: the menu opens towards the end, for a trigger near the start edge such as in a window's head. */
  const IdentitySwitcher = (switcher: { align?: "start" }) => {
    const label = () => selectedIdentity()?.label ?? t().chooseSender;
    const address = () => selectedIdentity()?.fromAddress ?? "";
    const Content = () => (
      <>
        <span class="shrink-0 text-dimmed">{t().from}</span>
        <span class="min-w-0 truncate font-medium text-secondary" title={address()}>
          {label()}
        </span>
      </>
    );

    return (
      <Show
        when={verifiedIdentities().length > 1}
        fallback={
          <span class="flex min-w-0 items-center gap-1.5">
            <Content />
          </span>
        }
      >
        <Dropdown.Root position={switcher.align === "start" ? "bottom-left" : "bottom-right"} width="18rem" items={identityMenuItems()}>
          <Dropdown.Trigger
            appearance="plain"
            type="button"
            class="focus-ui flex max-w-[min(18rem,45vw)] min-w-0 items-center gap-1.5 rounded-[var(--ui-radius-control)] px-1.5 py-1 text-sm hover:bg-[var(--ui-hover)] disabled:cursor-default"
            aria-label={t().changeSender({ label: label(), address: address() })}
            disabled={!editable()}
          >
            <Content />
            <i class="ti ti-chevron-down shrink-0 text-xs text-dimmed" aria-hidden="true" />
          </Dropdown.Trigger>
        </Dropdown.Root>
      </Show>
    );
  };

  const slashCompletion = createMemo<Completion[]>(() => [
    {
      trigger: "/",
      dropdown: true,
      debounceMs: 180,
      suggest: async (query, context, signal) => {
        const response = await apiClient.mailboxes[":mailboxId"]["compose-suggestions"].$post(
          {
            param: { mailboxId: props.mailboxId },
            json: {
              query,
              draft: content(),
              conversationId: conversationId(),
            },
          },
          { init: { signal } },
        );
        if (!response.ok) throw new Error(await readApiError(response, t().templatesFailed));
        const suggestions = await response.json();
        return suggestions.map((suggestion) => ({
          text: `/${suggestion.shortcut}`,
          label: suggestion.name,
          hint: suggestion.kind,
          textEdit: {
            start: context.tokenStart,
            end: context.caret,
            text: suggestion.markdown,
          },
        }));
      },
    },
  ]);

  // A shared draft names who writes along, with their caret colour; the carets themselves come from the editor.
  const sharedPeers = createDraftWriters(shared, props.currentActor.id);
  /** Where a shared draft's hint stands in the current layout: right above its bar. */
  const [hintSlot, setHintSlot] = createSignal<HTMLElement>();
  /**
   * What a shared draft offers besides its text: these used to sit in a menu inside the text and now join each layout's
   * own menu, so the text area holds only what someone writes.
   */
  const sharedDraftItems = (): DropdownItem[] => {
    const client = shared();
    const current = sharedState();
    if (!client || !current) return [];
    const failed = (error: unknown, fallback: string) =>
      toast.error(error instanceof Error ? error.message : fallback, { title: t().draftNotSavedTitle });
    const retry = () => void client.retry().catch((error: unknown) => failed(error, sharedT().pending));
    return [
      {
        sectionLabel: t().sharedGroup,
        items: [
          ...(saveStatus() !== "saved" ? [{ label: sharedT().retry, icon: "ti ti-refresh", action: retry }] : []),
          {
            label: sharedT().copy,
            icon: "ti ti-copy",
            action: () => void copySharedDraft(client).catch(() => toast.error(t().copyTextFailed, { title: t().copyFailedTitle })),
          },
          {
            label: sharedT().remember,
            icon: "ti ti-device-laptop",
            choice: "checkbox" as const,
            checked: () => Boolean(sharedState()?.remembering),
            action: () =>
              void client.setRemembering(!client.state().remembering).catch((error: unknown) => failed(error, sharedT().storageFailed)),
          },
          ...(current.terminal ? [{ label: sharedT().recover, icon: "ti ti-history", action: retry }] : []),
          ...(current.terminal && !current.dirty && !current.structuring
            ? [{ label: sharedT().reopen, icon: "ti ti-external-link", action: () => void refreshCurrentPath() }]
            : []),
        ],
      },
    ];
  };
  if (props.host) {
    const host = props.host;
    const windowSlots = host.window;
    const windowT = () => mailComposeWindowMessages.resolve([locale()]).t;
    const uploadPercent = () => {
      const running = uploads().filter((upload) => !upload.error);
      return running.length === 0 ? null : Math.round(running.reduce((sum, upload) => sum + upload.progress, 0) / running.length);
    };
    const inlineIntentLabel = () => {
      const intent = composerIntent();
      return intent === "reply"
        ? t().inlineReply
        : intent === "reply_all"
          ? t().inlineReplyAll
          : intent === "forward"
            ? t().inlineForward
            : t().inlineNew;
    };
    // F4: a reply offers to attach the quoted message it answers; a forward already carries it.
    createEffect(() => {
      if (!host.summary) return;
      const recipients = parseMailRecipients(to()).map((recipient) => recipient.name || recipient.address);
      host.summary({ subject: subject(), to: recipients });
    });
    // A suggestion from Gustav stays plum until someone types or changes anything, recipients included.
    const suggestionUntouched = () =>
      (Boolean(draft()?.suggestion) && !changedHere()) || (suggestionSending() && composerTransition.active() === "send");
    /** A reply quotes the message it answers; the card under the signature shows what goes along. */
    const quotedMessageId = () => {
      const intent = composerIntent();
      const sourceMessageId = draft()?.sourceMessageId ?? initial.sourceMessageId;
      return (intent === "reply" || intent === "reply_all") && sourceMessageId ? sourceMessageId : null;
    };
    const [quoteRetry, setQuoteRetry] = createSignal(0);
    const [loadedOriginal, setLoadedOriginal] = createSignal<{ id: string; state: MailQuoteOriginalState } | null>(null);
    // A host without the conversation (a compose window) loads the quoted message once per message; the card holds the
    // collapsed height meanwhile.
    createEffect(
      on([quotedMessageId, quoteRetry], ([id]) => {
        if (!id || host.messageSource(id)) return;
        setLoadedOriginal({ id, state: { status: "loading" } });
        void apiClient.mailboxes[":mailboxId"].messages[":messageId"]
          .$get({ param: { mailboxId: props.mailboxId, messageId: id } })
          .then(async (response) => {
            // Gone or not visible here: the send renderer quotes nothing, so no card promises it.
            if (response.status === 403 || response.status === 404) {
              if (!disposed && untrack(quotedMessageId) === id) setLoadedOriginal({ id, state: { status: "missing" } });
              return;
            }
            if (!response.ok) throw new Error(String(response.status));
            const message = await response.json();
            if (disposed || untrack(quotedMessageId) !== id) return;
            setLoadedOriginal({ id, state: { status: "ready", original: quoteOriginalOf(message, props.dateConfig) } });
          })
          .catch(() => {
            if (!disposed && untrack(quotedMessageId) === id) setLoadedOriginal({ id, state: { status: "failed" } });
          });
      }),
    );
    const quoteState = (): MailQuoteOriginalState | null => {
      const id = quotedMessageId();
      if (!id) return null;
      const known = host.messageSource(id);
      if (known) return { status: "ready", original: known };
      const loaded = loadedOriginal();
      return loaded?.id === id ? loaded.state : { status: "loading" };
    };
    /** Nothing quotable (a message without text): the send renderer adds no quote, so no card stands here. */
    const showQuoteCard = () => {
      const state = quoteState();
      if (!state || state.status === "missing") return false;
      return !(state.status === "ready" && !hasQuotableText(state.original.text));
    };
    const quoteCard = () => (
      <Show when={!inlinePreview() && showQuoteCard()}>
        <MailQuoteCard
          compact={Boolean(host.box?.frame || host.frame)}
          state={quoteState()!}
          quoting={Boolean(quoteSource())}
          disabled={!editable()}
          onRemove={() => setQuoteSource(null)}
          onAdd={() => setQuoteSource({ locale: locale(), timeZone: props.dateConfig.timeZone ?? "UTC" })}
          onRetry={() => setQuoteRetry((value) => value + 1)}
        />
      </Show>
    );
    const draftMenu = (): DropdownItem[] =>
      mailMenuGroups([
        {
          items: [
            { label: t().sendLater, icon: "ti ti-clock", disabled: sendHeld(), action: () => void schedule() },
            {
              label: t().messageOptions,
              icon: "ti ti-adjustments-horizontal",
              disabled: !editable(),
              action: () => void editMessageOptions(),
            },
            ...(windowSlots ? [] : [{ label: t().inOwnWindow, icon: "ti ti-app-window", disabled: !editable(), action: openWindow }]),
            ...(editable() && ((draft()?.recoveryCopyCount ?? 0) > 0 || draftSession.localRecoveryCopies().length > 0)
              ? [{ label: t().recoverChanges, icon: "ti ti-history", action: () => void restoreRecoveryCopy() }]
              : []),
          ],
        },
        ...sharedDraftItems(),
        // A window keeps Discard as the trash at the end of its bar.
        ...(windowSlots
          ? []
          : [
              {
                items: [
                  {
                    label: t().discardDraft,
                    icon: "ti ti-trash",
                    variant: "danger" as const,
                    disabled: !editable() || discard.loading(),
                    action: () => void discardDraft(),
                  },
                ],
              },
            ]),
      ]);
    /** Why the draft cannot be edited or sent right now, each with its way out; shared by both inline layouts. */
    const DraftNotices = () => (
      <>
        <Show when={verifiedIdentities().length === 0}>
          <MailSenderUnavailableNotice
            identities={props.identities}
            onOpenSettings={props.canManageMailbox ? () => void openSenderSettings() : undefined}
            opening={senderSettingsOpening()}
          />
        </Show>
        <Show when={(status() === "error" || status() === "readonly") && !ownSendCloses() && !replacing()}>
          <div
            class="mail-inline-draft-notice"
            data-tone={status() === "error" || connectionUnavailable() ? "danger" : "neutral"}
            role="status"
          >
            <span class="min-w-0 flex-1">{collaborationStatus()}</span>
            <Show when={draftSession.occupiedReplyDraftId()}>
              {(id) =>
                props.host?.box ? (
                  <Button variant="secondary" size="sm" type="button" onClick={() => openOtherDraft(id())}>
                    {t().openExistingReplyDraft}
                  </Button>
                ) : (
                  <ButtonLink
                    variant="secondary"
                    size="sm"
                    href={mailDraftHref(props.mailboxId, id(), props.returnHref, { popout: props.popout })}
                  >
                    {t().openExistingReplyDraft}
                  </ButtonLink>
                )
              }
            </Show>
            <Show
              when={
                !draftSession.occupiedReplyDraftId() &&
                !isShared() &&
                (status() === "error" || (draftSession.revisionConflict() && !draft()?.conversationId))
              }
            >
              <Button
                variant="secondary"
                size="sm"
                type="button"
                loading={saveLifecycleCopy.loading()}
                onClick={() => void recoverSaveError()}
              >
                {draftSession.revisionConflict() ? (draft()?.conversationId ? t().recoverChanges : t().saveAsNewDraft) : t().retry}
              </Button>
            </Show>
            <Show when={status() === "readonly" && (authenticationRequired() || (draft() && (lease() || leaseConflict())))}>
              <Button
                variant="secondary"
                size="sm"
                type="button"
                disabled={signingIn()}
                aria-busy={signingIn()}
                onClick={handleReadonlyAction}
              >
                {readonlyActionLabel()}
              </Button>
            </Show>
            <Show when={draftSession.revisionConflict()}>
              <Button variant="secondary" size="sm" type="button" onClick={() => void copyLifecycleText()}>
                {t().copyText}
              </Button>
            </Show>
          </div>
        </Show>
        <Show when={draftSession.localCopyFailed()}>
          <div class="mail-inline-draft-notice" data-tone="danger" role="status">
            {t().localRecoveryUnavailable}
          </div>
        </Show>
        <Show when={draft()?.restSourceDraftId}>
          {(source) => (
            <div class="mail-inline-draft-notice" data-tone="neutral">
              <span class="min-w-0 flex-1">{sharedT().restLabel}</span>
              <Button size="sm" variant="secondary" type="button" onClick={() => openOtherDraft(source())}>
                {sharedT().restSource}
              </Button>
            </div>
          )}
        </Show>
        <Show when={isShared() && !shared() && status() === "error"}>
          <div class="mail-inline-draft-notice" data-tone="danger" role="alert">
            <span class="min-w-0 flex-1">{statusMessage()}</span>
            <Button size="sm" variant="secondary" onClick={() => void draftSession.retryShared()}>
              {sharedT().retry}
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void draftSession.retryShared(false)}>
              {sharedT().forget}
            </Button>
          </div>
        </Show>
        <Show
          when={
            lifecycleTransition() && !closesOnLifecycle(lifecycleTransition()!) && !sharedState()?.recoveryDraft && !ownSendCloses()
              ? lifecycleTransition()
              : null
          }
        >
          {(transition) => (
            <MailComposerLifecycleNotice
              transition={transition()}
              savingCopy={saveLifecycleCopy.loading()}
              onCopyText={() => void copyLifecycleText()}
              onSaveAsNew={() => void saveLifecycleCopy.mutate()}
              onOpenMessage={openLifecycleMessage}
            />
          )}
        </Show>
        <Show
          when={
            sharedState()?.recoveryDraft || sharedState()?.restCopied || (sharedState()?.restUnchanged && !ownSendCloses() && !replacing())
          }
        >
          <div class="mail-inline-draft-notice" data-tone="neutral" role="status">
            <span class="min-w-0 flex-1">{restNoticeText()}</span>
            <Show when={sharedState()?.restCopied !== "closed"}>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  const recovery = sharedState()?.recoveryDraft;
                  if (recovery) openOtherDraft(recovery.id);
                  else void refreshCurrentPath();
                }}
              >
                {restNoticeAction()}
              </Button>
            </Show>
          </div>
        </Show>
        <SavedInputNotice />
      </>
    );
    const r = () => mailReplyBoxMessages.resolve([locale()]).t;
    // Send later in a v2 frame: the same presets as v1's split button, the time as each entry's hint.
    const sendLaterChoices = (): MenuItem[] => {
      const timeZone = props.dateConfig.timeZone ?? "UTC";
      const shown = mailSendLaterPresets(new Date(), timeZone);
      // The time is taken at the click, so a menu left open across midnight still means the next morning.
      const at = (preset: "tomorrow" | "monday") => mailSendLaterPresets(new Date(), timeZone)[preset];
      return [
        {
          label: r().sendLaterTomorrow,
          icon: "sunrise",
          disabled: sendHeld(),
          meta: dates.formatDateTime(shown.tomorrow, props.dateConfig),
          onClick: () => void sendOrSayWhy({ scheduledAt: at("tomorrow") }),
        },
        {
          label: r().sendLaterMonday,
          icon: "calendar-week",
          disabled: sendHeld(),
          meta: dates.formatDateTime(shown.monday, props.dateConfig),
          onClick: () => void sendOrSayWhy({ scheduledAt: at("monday") }),
        },
        // Like v1's split button, Send later waits while Send waits (uploads, offline, a held reply).
        { label: r().sendLaterCustom, icon: "clock", disabled: sendHeld(), onClick: () => void schedule() },
      ];
    };

    /** The sender as a v2 frame's choice: another sender brings its default signature; the choice is remembered. */
    const senderChoice = (options: () => MenuChoiceItem[]): MailReplyFrameChoice | null => {
      if (verifiedIdentities().length === 0) return null;
      const identity = selectedIdentity();
      return {
        label: () => (identity ? t().changeSender({ label: identity.label, address: identity.fromAddress }) : t().chooseSender),
        value: identityId,
        options,
        choose: (id) => {
          if (id !== identityId()) {
            setIdentityId(id);
            setSignatureTemplateId(defaultSignatureTemplateId(props.signatures, props.identities, id));
          }
          writeMailSenderPreference(localStorage, props.mailboxId, id);
        },
        disabled: () => !editable(),
      };
    };
    /** The signature as a v2 frame's choice, once the draft offers one. */
    const signatureChoice = (): MailReplyFrameChoice | null => {
      if (!signatureChoiceVisible()) return null;
      const name = signatureTemplateId()
        ? (props.signatures.templates.find((template) => template.id === signatureTemplateId())?.name ?? t().unavailableSignature)
        : t().noSignatureShort;
      return {
        label: () => t().chooseSignature({ name }),
        disabled: () => !editable(),
        value: () => signatureTemplateId() ?? "",
        options: () =>
          signatureOptions(props.signatures, signatureTemplateId(), senderDefaultSignatureId(), {
            none: t().noSignature,
            default: t().defaultSignature,
            unavailable: t().unavailableSignature,
          }).map((option) => ({ label: option.label, value: option.value, meta: option.description })),
        choose: (value) => setSignatureTemplateId(value || null),
      };
    };
    /** Formatting in a v2 frame's bar, for Markdown text only. */
    const formattingTool = () => (
      <Show when={format() === "markdown"}>
        <DraftFormatting
          text={t()}
          disabled={!readyEditor() || !editable() || inlinePreview()}
          run={(command) => editorActions?.format(command)}
        />
      </Show>
    );
    if (host.box) {
      const box = host.box;
      // The box is as high as its content; only the person's own input measures it again (Höhenmodell A). A frame
      // grows with its text inside its own bounds and measures nothing.
      const composeFit = box.frame
        ? null
        : createComposeFit({
            surface,
            body: composeBody,
            content: composeContent,
            frame: () => [composeHead()].filter((part) => part !== undefined),
          });
      // An upload is always the person's own: its row may arrive long after the click that chose the file.
      createEffect(
        on(
          () => uploads().length,
          () => composeFit?.fitAfterOwnAction(),
          { defer: true },
        ),
      );
      const surfaceId = createUniqueId();
      /** A failed "Write large" keeps the box with its text and says so in place, with a way to try again. */
      const [largeFailed, setLargeFailed] = createSignal(false);
      /**
       * Resolves once no input method composes a word in the text: cut off there, the word would be written twice or not
       * at all. A phone's keyboard keeps its last word open, so a pause ends it.
       */
      const wordEnded = async () => {
        const view = editorController?.view;
        if (!view?.compositionStarted) return;
        await new Promise<void>((resolve) => {
          const text = view.contentDOM;
          const ended = () => {
            clearTimeout(pause);
            text.removeEventListener("compositionupdate", composes);
            text.removeEventListener("compositionend", ended);
            // The editor takes the finished word over a moment later.
            setTimeout(resolve, 50);
          };
          const end = () => {
            text.blur();
            view.focus();
            ended();
          };
          let pause = setTimeout(end, 1000);
          const composes = () => {
            clearTimeout(pause);
            pause = setTimeout(end, 1000);
          };
          text.addEventListener("compositionupdate", composes);
          text.addEventListener("compositionend", ended);
        });
      };
      /**
       * Saves the draft (creating it from the seed if needed), gives the lease back, and lets the box open its window;
       * `large` opens it maximized with the conversation and preview beside it, the caret where it stood. Until then the
       * person writes on in the box: each round saves what came since, and the window opens once nothing is left.
       */
      const detachDraft = async (large = false) => {
        if (uploadsInProgress()) return void (await prompts.error(t().finishUploadsBeforeMove));
        const reservation = composerTransition.reserve("handoff");
        if (!reservation) return;
        stopScheduledSave();
        if (large) {
          setInlinePreview(false);
          setWritingOn(true);
          // Right after the menu this came from closed: a phone's sheet lets nothing beside it take the focus before.
          queueMicrotask(() => editorController?.view.focus());
        }
        try {
          let saved: MailDraft | null;
          do {
            saved = await persist();
            if (!saved || disposed) throw new Error(statusMessage() || t().requestedWindowFailed);
            try {
              await releaseLease(saved);
            } catch (error) {
              // Large, the window takes the draft over at once: without a confirmed release the box keeps it.
              if (large) throw error;
              await releaseLeaseOnExit();
            }
            if (large) await wordEnded();
            if (disposed) return;
          } while (large && (hasUnsavedChanges() || editorController?.view.compositionStarted));
          draftSession.allowNavigation();
          setLargeFailed(false);
          const main = editorController?.view.state.selection.main;
          box.detach(
            saved.id,
            large
              ? {
                  // The text as it stands here: the server confirms a shared draft's keys before `saved` shows them.
                  draft: { ...saved, ...content() },
                  uploads: unfinishedUploads(),
                  selection: main && { anchor: main.anchor, head: main.head },
                }
              : undefined,
          );
        } catch (error) {
          if (disposed) return;
          if (large) setLargeFailed(true);
          else await prompts.error(error instanceof Error ? error.message : t().requestedWindowFailed);
        } finally {
          setWritingOn(false);
          composerTransition.release(reservation);
        }
      };
      const [subjectOpen, setSubjectOpen] = createSignal(Boolean(box.frame));
      const [emojiAnchor, setEmojiAnchor] = createSignal<HTMLElement | null>(null);
      let emojiButton: HTMLButtonElement | undefined;
      // Another send holds the place, or a colleague's reply draft took it: the text has no draft of its own.
      const holdActive = () => !draft() && (box.holdCreate() || Boolean(draftSession.occupiedReplyDraftId()));
      // While the place is not free, the box keeps what is typed for this conversation, also across navigation.
      // Only this seed's own typing writes the buffer, so mounting a fresh seed never wipes what an earlier one kept.
      let bufferedHere = false;
      createEffect(() => {
        const text = body();
        if (!holdActive()) return;
        if (contentChanged()) bufferedHere = true;
        if (bufferedHere) box.buffer(contentChanged() ? text : "");
      });
      const activeUploads = () => uploads().filter((upload) => !upload.error);
      const uploadPercent = () => {
        const list = activeUploads();
        return list.length ? Math.floor(list.reduce((sum, upload) => sum + upload.progress, 0) / list.length) : null;
      };
      /**
       * A shared draft still connecting or saving holds Send until it is ready. A closed draft, a refused edit, or a
       * failure does not resolve by waiting: the shared hint over the bar names it and offers the way out.
       */
      const sharedWaits = () => !sharedCanSend() && !sharedState()?.terminal && !sharedState()?.error && !sharedState()?.rejectedEdit;
      /**
       * Why Send waits, said where Send is: uploads, offline, the last reply still on its way, or a shared draft that is
       * not connected or saved yet. A draft that failed or became read-only says why through its own banner instead.
       */
      const sendBlockedReason = () =>
        uploads().length > 0
          ? r().uploadReason
          : !online()
            ? r().offlineReason
            : status() === "error" || status() === "readonly"
              ? null
              : holdActive()
                ? r().holdReason
                : tableNeedsCheck()
                  ? r().tableReason
                  : sharedWaits()
                    ? r().sharedReason
                    : null;
      /** The quiet status at its fixed place: what is happening to the text right now. */
      const boxStatus = (): { icon: string; text: string; tone?: "busy" } | null => {
        if (readingInvitation()) return { icon: "ti-loader-2", text: t().invitationReading, tone: "busy" };
        const change = box.changing();
        if (change === "open") return { icon: "ti-help-circle", text: r().modeSwitchOpen };
        if (change) return { icon: "ti-loader-2", text: r().modeSwitching, tone: "busy" };
        const percent = uploadPercent();
        if (percent !== null) return { icon: "ti-upload", text: r().uploading({ percent }), tone: "busy" };
        if (!online()) return { icon: "ti-cloud-off", text: r().offline };
        if (status() === "error" || status() === "readonly") return null;
        // A shared draft's failure or refused edit stands in its hint over the bar; no spinner promises it resolves.
        if (sharedState()?.error || sharedState()?.rejectedEdit) return null;
        // A shared draft that is not ready says why Send waits, at the status's fixed place.
        if (tableNeedsCheck()) return { icon: "ti-loader-2", text: r().tableReason, tone: "busy" };
        if (sharedWaits() && shared()) return { icon: "ti-loader-2", text: r().sharedReason, tone: "busy" };
        if (holdActive() && (draft() || contentChanged())) return { icon: "ti-device-laptop", text: r().savedHere };
        return null;
      };
      const sendLaterItems = (): DropdownItem[] => {
        const timeZone = props.dateConfig.timeZone ?? "UTC";
        const shown = mailSendLaterPresets(new Date(), timeZone);
        // The time is taken at the click, so a menu left open across midnight still means the next morning.
        const at = (preset: "tomorrow" | "monday") => mailSendLaterPresets(new Date(), timeZone)[preset];
        return [
          {
            sectionLabel: t().sendLater,
            items: [
              {
                label: r().sendLaterTomorrow,
                icon: "ti ti-sunrise",
                trailing: <span class="text-xs text-dimmed">{dates.formatDateTime(shown.tomorrow, props.dateConfig)}</span>,
                action: () => void sendOrSayWhy({ scheduledAt: at("tomorrow") }),
              },
              {
                label: r().sendLaterMonday,
                icon: "ti ti-calendar-week",
                trailing: <span class="text-xs text-dimmed">{dates.formatDateTime(shown.monday, props.dateConfig)}</span>,
                action: () => void sendOrSayWhy({ scheduledAt: at("monday") }),
              },
              { label: r().sendLaterCustom, icon: "ti ti-clock", action: () => void schedule() },
            ],
          },
        ];
      };
      const toggleQuote = () =>
        setQuoteSource((current) => (current ? null : { locale: locale(), timeZone: props.dateConfig.timeZone ?? "UTC" }));
      const insertAtCaret = (text: string) => {
        const view = editorController?.view;
        if (!view || !editable()) return;
        view.dispatch(view.state.replaceSelection(text), { userEvent: "input" });
        view.focus();
      };
      const insertLink = async () => {
        const view = editorController?.view;
        const selected = view ? view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) : "";
        const values = await prompts.form({
          title: r().insertLink,
          icon: "ti ti-link",
          fields: {
            url: { type: "text", label: r().linkAddress, required: true },
            text: { type: "text", label: r().linkText, default: selected },
          },
          confirmText: r().insertLink,
        });
        if (!values || disposed) return;
        const url = String(values.url ?? "").trim();
        if (!url) return;
        const label = String(values.text ?? "").trim();
        insertAtCaret(format() === "markdown" && label ? `[${label}](${url})` : label ? `${label} (${url})` : url);
      };
      const moreItems = (): DropdownItem[] => [
        {
          sectionLabel: t().messageOptions,
          items: [
            ...(format() === "markdown"
              ? [
                  {
                    label: r().preview,
                    icon: "ti ti-eye",
                    choice: "checkbox" as const,
                    checked: inlinePreview,
                    action: () => setInlinePreview((value) => !value),
                  },
                ]
              : []),
            ...(showQuoteCard()
              ? [
                  {
                    label: quoteSource() ? r().removeQuote : r().attachQuote,
                    icon: "ti ti-quote",
                    variant: undefined, // not red: the same entry puts the quote back
                    disabled: !editable(),
                    action: toggleQuote,
                  },
                ]
              : []),
            {
              label: r().deliveryOptions,
              icon: "ti ti-mail-cog",
              disabled: !editable(),
              ...(deliveryOptionsSummary().length > 0
                ? { trailing: <span class="text-xs text-dimmed">{deliveryOptionsSummary().join(", ")}</span> }
                : {}),
              action: () => void editDeliveryOptions(),
            },
            {
              label: r().plainText,
              icon: "ti ti-align-left",
              choice: "checkbox" as const,
              checked: () => format() === "plain",
              disabled: !editable(),
              action: () => setFormat((current) => (current === "plain" ? "markdown" : "plain")),
            },
            {
              label: r().editSubject,
              icon: "ti ti-heading",
              choice: "checkbox" as const,
              checked: subjectOpen,
              action: () => setSubjectOpen((value) => !value),
            },
          ],
        },
        // On a phone the bar keeps one row; the tools that do not fit wait here.
        {
          sectionLabel: t().insertGroup,
          items: [
            {
              label: r().insertLink,
              icon: "ti ti-link",
              class: "mail-reply-box-phone-only",
              disabled: !editable(),
              action: () => void insertLink(),
            },
            {
              label: r().image,
              icon: "ti ti-photo",
              class: "mail-reply-box-phone-only",
              disabled: !editable(),
              action: () => void chooseAttachments(),
            },
          ],
        },
        {
          sectionLabel: t().draft,
          items: [
            { label: r().detach, icon: "ti ti-app-window", disabled: !editable(), action: () => void detachDraft() },
            ...(editable() && ((draft()?.recoveryCopyCount ?? 0) > 0 || draftSession.localRecoveryCopies().length > 0)
              ? [{ label: t().recoverChanges, icon: "ti ti-history", action: () => void restoreRecoveryCopy() }]
              : []),
          ],
        },
        ...sharedDraftItems(),
      ];
      if (box.frame) {
        const frame = box.frame;
        const [copy, setCopy] = createSignal(Boolean(unfinishedBefore?.cc));
        const [blindCopy, setBlindCopy] = createSignal(Boolean(unfinishedBefore?.bcc));
        const ccShown = () => copy() || cc().length > 0;
        const bccShown = () => blindCopy() || bcc().length > 0;
        openReplyWindow = () => void detachDraft();
        return (
          <section
            ref={setSurface}
            class="mail-reply-frame"
            data-mail-inline-draft
            data-mail-reply-box="mail"
            data-intent={composerIntent()}
            data-suggestion={suggestionUntouched() ? "" : undefined}
            data-send-failed={sendFailure() ? "" : undefined}
            onFocusIn={notePlace}
            hidden={box.suspended()}
            inert={box.suspended() ? true : undefined}
            aria-busy={box.changing() ? true : undefined}
          >
            <FileDropTarget
              for={surface()}
              label={t().dropFiles}
              disabled={!editable() || box.suspended()}
              onDrop={(files) => {
                if (files.length > 0 && !disposed) void attachments.addFiles(files);
              }}
            />
            {frame.render({
              label: () => t().inlineDraftLabel({ intent: inlineIntentLabel() }),
              editable,
              mode: frame.mode,
              recipients: () =>
                to()
                  .map((value) => {
                    const parsed = parseMailRecipient(value);
                    return parsed?.name || parsed?.address || value;
                  })
                  .join(", "),
              copies: () => cc().length + bcc().length,
              unfinished: Boolean(unfinishedBefore?.to || unfinishedBefore?.cc || unfinishedBefore?.bcc),
              resume: () => editorController?.view.focus(),
              previewLabel: () => r().preview,
              preview: () => setInlinePreview((value) => !value),
              detach: openReplyWindow,
              to: (
                <div class="mail-inline-draft-recipients mail-reply-box-recipients mail-reply-frame-to">
                  <MailRecipientInput
                    register={registerReplyRecipient("to")}
                    unfinished={unfinishedBefore?.to}
                    mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                    required
                    placeholder={t().recipients}
                    value={to}
                    onChange={setTo}
                    disabled={fieldsDisabled()}
                    readOnly={paused()}
                    // As at rest: the name alone; the address is the chip's hint and opens with the chip.
                    chipText={(recipient) => {
                      const parsed = parseMailRecipient(recipient);
                      return parsed?.name || parsed?.address || recipient;
                    }}
                  />
                </div>
              ),
              sender: () => {
                const identity = selectedIdentity();
                if (!identity) return null;
                return {
                  text: identity.label,
                  address: identity.fromAddress,
                  // Always the same "from …" control as at rest; with one sender its menu names that sender.
                  choice: senderChoice(() =>
                    verifiedIdentities().map((option) => ({ label: option.label, value: option.id, meta: option.fromAddress })),
                  ),
                };
              },
              peers: <DraftWriters peers={sharedPeers()} text={t()} />,
              ccShown,
              bccShown,
              showCc: () => {
                setCopy(true);
                focusCopy("cc");
              },
              showBcc: () => {
                setBlindCopy(true);
                focusCopy("bcc");
              },
              fields: (hide) => (
                <div class="mail-reply-fields">
                  <Show when={ccShown()}>
                    <div class="mail-inline-draft-rows mail-copy">
                      <span class="mail-inline-draft-field-label">Cc</span>
                      <MailRecipientInput
                        register={registerReplyRecipient("cc")}
                        unfinished={unfinishedBefore?.cc}
                        mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                        focusRef={(focus) => {
                          copyFocus.cc = focus;
                        }}
                        placeholder={t().ccRecipients}
                        value={cc}
                        onChange={setCc}
                        disabled={fieldsDisabled()}
                        readOnly={paused()}
                      />
                      <Show when={!cc().length}>{hide("Cc", () => setCopy(false))}</Show>
                    </div>
                  </Show>
                  <Show when={bccShown()}>
                    <div class="mail-inline-draft-rows mail-copy">
                      <span class="mail-inline-draft-field-label">Bcc</span>
                      <MailRecipientInput
                        register={registerReplyRecipient("bcc")}
                        unfinished={unfinishedBefore?.bcc}
                        mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                        focusRef={(focus) => {
                          copyFocus.bcc = focus;
                        }}
                        placeholder={t().bccRecipients}
                        value={bcc}
                        onChange={setBcc}
                        disabled={fieldsDisabled()}
                        readOnly={paused()}
                      />
                      <Show when={!bcc().length}>{hide("Bcc", () => setBlindCopy(false))}</Show>
                    </div>
                  </Show>
                  <Show when={subjectOpen() || composerIntent() === "new"}>
                    <div class="mail-inline-draft-meta">
                      <span class="mail-inline-draft-meta-subject">
                        <span class="mail-inline-draft-field-label shrink-0">{t().subject}</span>
                        <TextInput
                          class="mail-inline-draft-subject"
                          aria-label={t().subject}
                          value={subject}
                          onValueChange={setSubject}
                          maxLength={998}
                          disabled={fieldsDisabled()}
                          readOnly={paused()}
                        />
                      </span>
                    </div>
                  </Show>
                </div>
              ),
              top: (
                <div class="mail-compose-head mail-reply-frame-top" ref={setComposeHead}>
                  <Show when={suggestionUntouched()}>
                    <div class="mail-reply-box-suggestion" data-mail-reply-suggestion>
                      <i class="ti ti-sparkles" aria-hidden="true" />
                      <strong>{r().suggestionLead({ name: draft()?.suggestedBy ?? draft()?.lastEditedByDisplayName ?? "" })}</strong>
                      <span class="mail-reply-box-suggestion-hint">{r().suggestionHint}</span>
                      <Button
                        variant="ghost"
                        size="xs"
                        type="button"
                        class="ml-auto"
                        disabled={!editable() || discard.loading()}
                        onClick={() => void discardDraft()}
                      >
                        {r().discardSuggestion}
                      </Button>
                    </div>
                  </Show>
                  {box.banner?.()}
                  <DraftNotices />
                  <Show when={largeFailed()}>
                    <div class="mail-inline-draft-notice" data-tone="danger" role="alert" data-mail-write-large-failed>
                      <span class="min-w-0 flex-1">{r().writeLargeFailed}</span>
                      <Button size="sm" variant="secondary" type="button" disabled={!editable()} onClick={() => void detachDraft(true)}>
                        {r().retry}
                      </Button>
                    </div>
                  </Show>
                  <Show when={inlinePreview()}>
                    <div class="mail-reply-box-previewing" role="status">
                      <i class="ti ti-eye" aria-hidden="true" />
                      <span class="min-w-0 flex-1">{r().previewing}</span>
                      <Button variant="ghost" size="xs" type="button" onClick={() => setInlinePreview(false)}>
                        {r().backToWriting}
                      </Button>
                    </div>
                  </Show>
                </div>
              ),
              body: (
                <ScrollArea
                  class="mail-compose-body mail-reply-frame-body"
                  data-mail-compose-body
                  aria-busy={readingInvitation()}
                  ref={setComposeBody}
                >
                  <div class="mail-compose-content" ref={setComposeContent}>
                    <MailComposerEditor
                      hintMount={hintSlot}
                      shared={shared}
                      sharedState={textState}
                      onTableCheck={setTableNeedsCheck}
                      format={format}
                      body={body}
                      onBodyInput={setBody}
                      editable={textWritable}
                      paused={textPaused}
                      completions={slashCompletion}
                      panes={currentComposerPanes}
                      onPanesChange={updateComposerPanes}
                      preview={preview}
                      previewError={previewError}
                      previewPending={() => previewQuery.loading() || previewQuery.refreshing()}
                      onRetryPreview={retryPreview}
                      onEditorReady={editorReady}
                      liveDictation={props.liveDictation}
                      onAttachImages={() => void chooseAttachments()}
                      onDroppedImages={(files) => {
                        if (editable()) void attachments.addFiles(files);
                      }}
                      inline={{ preview: inlinePreview, formatting: inlineFormatting, placeholder: frame.placeholder }}
                    />
                    <MailComposerAttachments
                      attachments={() => draft()?.attachments ?? props.initialSeed?.attachments ?? []}
                      uploads={uploads}
                      editable={editable}
                      canShare={Boolean(props.canShareAttachments)}
                      shareLoading={attachments.shareLoading}
                      onInsertLink={(attachmentId) => void attachments.insertAttachmentLink(attachmentId)}
                      onRemove={(attachmentId) => void attachments.removeAttachment(attachmentId)}
                      onRetryUpload={(upload) => void attachments.retryUpload(upload)}
                      onCancelUpload={(upload) => void attachments.cancelUpload(upload).catch((error) => prompts.error(error.message))}
                    />
                    <Show when={!inlinePreview()}>
                      <MailInlineSignature
                        mailboxId={props.mailboxId}
                        senderIdentityId={identityId}
                        signatureTemplateId={signatureTemplateId}
                        format={format}
                      />
                    </Show>
                    {quoteCard()}
                  </div>
                  <div class="mail-inline-draft-space" aria-hidden="true" onClick={focusEditorAtEnd} />
                </ScrollArea>
              ),
              hint: <div class="mail-draft-hint-slot" ref={setHintSlot} hidden={ownSendCloses()} />,
              tools: {
                formatting: formattingTool,
                attach: { label: () => t().attachFiles, disabled: () => !editable(), run: () => void chooseAttachments() },
                signature: signatureChoice,
                assistant: {
                  label: () => t().writeWithAi,
                  disabled: () => !editable() || uploads().length > 0 || composeWithAi.loading(),
                  run: () =>
                    void composeWithAi
                      .mutate()
                      .catch((error: unknown) => prompts.error(error instanceof Error ? error.message : t().assistantFailed)),
                },
                more: {
                  label: () => r().moreTools,
                  items: () => [
                    ...frameMenuEntries(
                      mailMenuGroups(
                        [
                          {
                            sectionLabel: t().insertGroup,
                            items: [
                              { label: r().insertLink, icon: "ti ti-link", disabled: !editable(), action: () => void insertLink() },
                              {
                                label: r().emoji,
                                icon: "ti ti-mood-smile",
                                disabled: !editable(),
                                action: () => setEmojiAnchor(composeBody() ?? null),
                              },
                              { label: r().image, icon: "ti ti-photo", disabled: !editable(), action: () => void chooseAttachments() },
                            ],
                          },
                          ...moreItems().map((section) =>
                            "items" in section
                              ? { ...section, items: section.items.filter((item) => !item.class?.includes("mail-reply-box-phone-only")) }
                              : section,
                          ),
                        ],
                        // the kind of answer stands before these
                        { follows: true },
                      ),
                    ),
                  ],
                },
              },
              status: (
                <span
                  class="mail-inline-draft-status mail-reply-box-status"
                  data-mail-save-status={box.changing() ? "changing" : readingInvitation() ? "reading" : saveStatus()}
                  role="status"
                  aria-live="polite"
                  title={boxStatus()?.text}
                >
                  <Show when={boxStatus()}>
                    {(current) => (
                      <>
                        <i class={`ti ${current().icon}${current().icon === "ti-loader-2" ? " animate-spin" : ""}`} aria-hidden="true" />
                        <span class="mail-reply-box-status-text">{current().text}</span>
                      </>
                    )}
                  </Show>
                </span>
              ),
              discard: {
                label: () => r().discardReply,
                disabled: () => !editable() || discard.loading() || (!draft() && !changedHere()),
                run: () => void discardDraft(),
              },
              // While an attachment uploads the handover would wait for it, so the control waits and says why.
              focusEnd: focusEditorAtEnd,
              writeLarge: {
                label: () => (uploadsInProgress() ? r().writeLargeWaits : r().writeLarge),
                disabled: () => !editable() || uploadsInProgress(),
                run: () => void detachDraft(true),
              },
              sendLater: { label: () => t().sendLater, items: sendLaterChoices, disabled: sendHeld },
              send: {
                label: () => t().send,
                // Disabled while Send waits; sendOrSayWhy still answers a held Send instead of ending silently.
                run: () => void sendOrSayWhy(sendFailure() ? currentDelivery : {}),
                busy: () => send.loading(),
                disabled: () => sendHeld() || send.loading(),
                blocked: sendBlockedReason,
              },
            })}
            <EmojiPicker.Popover
              anchor={emojiAnchor()}
              label={r().emoji}
              onPick={(emoji) => insertAtCaret(emoji)}
              onClose={() => setEmojiAnchor(null)}
            />
          </section>
        );
      }
      return (
        <section
          ref={setSurface}
          class="mail-inline-draft mail-reply-box"
          data-mail-inline-draft
          data-mail-reply-box="mail"
          data-intent={composerIntent()}
          data-suggestion={suggestionUntouched() ? "" : undefined}
          data-send-failed={sendFailure() ? "" : undefined}
          onFocusIn={notePlace}
          aria-label={t().inlineDraftLabel({ intent: inlineIntentLabel() })}
          hidden={box.suspended()}
          inert={box.suspended() ? true : undefined}
          aria-busy={box.changing() ? true : undefined}
        >
          <FileDropTarget
            for={surface()}
            label={t().dropFiles}
            disabled={!editable() || box.suspended()}
            onDrop={(files) => {
              if (files.length > 0 && !disposed) void attachments.addFiles(files);
            }}
          />
          <div class="mail-compose-head" ref={setComposeHead}>
            <Show when={suggestionUntouched()}>
              <div class="mail-reply-box-suggestion" data-mail-reply-suggestion>
                <i class="ti ti-sparkles" aria-hidden="true" />
                <strong>{r().suggestionLead({ name: draft()?.suggestedBy ?? draft()?.lastEditedByDisplayName ?? "" })}</strong>
                <span class="mail-reply-box-suggestion-hint">{r().suggestionHint}</span>
                <Button
                  variant="ghost"
                  size="xs"
                  type="button"
                  class="ml-auto"
                  disabled={!editable() || discard.loading()}
                  onClick={() => void discardDraft()}
                >
                  {r().discardSuggestion}
                </Button>
              </div>
            </Show>
            {box.banner?.()}
            <header class="mail-inline-draft-head mail-reply-box-head">
              {box.modeMenu()}
              <div class="mail-inline-draft-recipients mail-reply-box-recipients">
                <MailRecipientInput
                  register={registerReplyRecipient("to")}
                  unfinished={unfinishedBefore?.to}
                  mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                  required
                  placeholder={t().recipients}
                  value={to}
                  onChange={setTo}
                  disabled={fieldsDisabled()}
                  readOnly={paused()}
                />
              </div>
              <Show when={verifiedIdentities().length > 1}>
                <span class="mail-reply-box-sender">
                  <IdentitySwitcher />
                </span>
              </Show>
              <Show when={sharedPeers().length > 0}>
                <span class="mail-inline-draft-peers" data-mail-draft-peers role="status">
                  <For each={sharedPeers().slice(0, 3)}>
                    {(peer) => (
                      <span class="mail-inline-draft-peer" style={{ "--mail-peer-color": peer.color }} aria-hidden="true">
                        {peer.name
                          .split(/\s+/)
                          .filter(Boolean)
                          .slice(0, 2)
                          .map((part) => part[0]!.toUpperCase())
                          .join("")}
                      </span>
                    )}
                  </For>
                  {t().writingAlong({
                    names: sharedPeers()
                      .map((peer) => peer.name)
                      .join(", "),
                    count: sharedPeers().length,
                  })}
                </span>
              </Show>
              <Show when={!showCc()}>
                <span class="mail-reply-box-cc">
                  <Button variant="ghost" size="xs" type="button" disabled={!editable()} onClick={() => setShowCc(true)}>
                    Cc
                  </Button>
                  <Button variant="ghost" size="xs" type="button" disabled={!editable()} onClick={() => setShowCc(true)}>
                    Bcc
                  </Button>
                </span>
              </Show>
              {/* While an attachment uploads the handover would wait for it, so the control waits and says why. */}
              <Tooltip.Anchor
                content={
                  uploadsInProgress() ? (
                    r().writeLargeWaits
                  ) : (
                    <span class="mail-reply-box-large-tip">
                      <span>{r().writeLarge}</span>
                      <span>{r().writeLargeHint}</span>
                    </span>
                  )
                }
              >
                <IconButton
                  type="button"
                  size="sm"
                  class="mail-reply-box-large"
                  label={r().writeLarge}
                  data-mail-write-large
                  disabled={!editable() || uploadsInProgress()}
                  onClick={() => void detachDraft(true)}
                >
                  <i class="ti ti-arrows-maximize" aria-hidden="true" />
                </IconButton>
              </Tooltip.Anchor>
            </header>
            <Show when={showCc()}>
              <div class="mail-inline-draft-rows">
                <span class="mail-inline-draft-field-label">Cc</span>
                <MailRecipientInput
                  register={registerReplyRecipient("cc")}
                  unfinished={unfinishedBefore?.cc}
                  mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                  placeholder={t().ccRecipients}
                  value={cc}
                  onChange={setCc}
                  disabled={fieldsDisabled()}
                  readOnly={paused()}
                />
                <span class="mail-inline-draft-field-label">Bcc</span>
                <MailRecipientInput
                  register={registerReplyRecipient("bcc")}
                  unfinished={unfinishedBefore?.bcc}
                  mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                  placeholder={t().bccRecipients}
                  value={bcc}
                  onChange={setBcc}
                  disabled={fieldsDisabled()}
                  readOnly={paused()}
                />
              </div>
            </Show>
            <Show when={subjectOpen() || composerIntent() === "new"}>
              <div class="mail-inline-draft-meta">
                <span class="mail-inline-draft-meta-subject">
                  <span class="mail-inline-draft-field-label shrink-0">{t().subject}</span>
                  <TextInput
                    class="mail-inline-draft-subject"
                    aria-label={t().subject}
                    value={subject}
                    onValueChange={setSubject}
                    maxLength={998}
                    disabled={fieldsDisabled()}
                    readOnly={paused()}
                  />
                </span>
              </div>
            </Show>
            <DraftNotices />
            <Show when={largeFailed()}>
              <div class="mail-inline-draft-notice" data-tone="danger" role="alert" data-mail-write-large-failed>
                <span class="min-w-0 flex-1">{r().writeLargeFailed}</span>
                <Button size="sm" variant="secondary" type="button" disabled={!editable()} onClick={() => void detachDraft(true)}>
                  {r().retry}
                </Button>
              </div>
            </Show>
            <Show when={inlinePreview()}>
              <div class="mail-reply-box-previewing" role="status">
                <i class="ti ti-eye" aria-hidden="true" />
                <span class="min-w-0 flex-1">{r().previewing}</span>
                <Button variant="ghost" size="xs" type="button" onClick={() => setInlinePreview(false)}>
                  {r().backToWriting}
                </Button>
              </div>
            </Show>
          </div>
          {/* The one scrolling surface: text, attachments, signature, and the quote card scroll together; nothing in it
              scrolls, shrinks, or fades on its own. */}
          <ScrollArea class="mail-compose-body" data-mail-compose-body aria-busy={readingInvitation()} ref={setComposeBody}>
            <div class="mail-compose-content" ref={setComposeContent}>
              <MailComposerEditor
                hintMount={hintSlot}
                shared={shared}
                sharedState={textState}
                onTableCheck={setTableNeedsCheck}
                format={format}
                body={body}
                onBodyInput={setBody}
                editable={textWritable}
                paused={textPaused}
                completions={slashCompletion}
                panes={currentComposerPanes}
                onPanesChange={updateComposerPanes}
                preview={preview}
                previewError={previewError}
                previewPending={() => previewQuery.loading() || previewQuery.refreshing()}
                onRetryPreview={retryPreview}
                onEditorReady={editorReady}
                liveDictation={props.liveDictation}
                onAttachImages={() => void chooseAttachments()}
                onDroppedImages={(files) => {
                  if (editable()) void attachments.addFiles(files);
                }}
                inline={{ preview: inlinePreview, formatting: inlineFormatting, placeholder: () => r().placeholder }}
              />
              <MailComposerAttachments
                attachments={() => draft()?.attachments ?? props.initialSeed?.attachments ?? []}
                uploads={uploads}
                editable={editable}
                canShare={Boolean(props.canShareAttachments)}
                shareLoading={attachments.shareLoading}
                onInsertLink={(attachmentId) => void attachments.insertAttachmentLink(attachmentId)}
                onRemove={(attachmentId) => void attachments.removeAttachment(attachmentId)}
                onRetryUpload={(upload) => void attachments.retryUpload(upload)}
                onCancelUpload={(upload) => void attachments.cancelUpload(upload).catch((error) => prompts.error(error.message))}
              />
              <Show when={!inlinePreview()}>
                <MailInlineSignature
                  mailboxId={props.mailboxId}
                  senderIdentityId={identityId}
                  signatureTemplateId={signatureTemplateId}
                  format={format}
                />
              </Show>
              {/* The original stands where the sent mail puts it: under the signature. */}
              {quoteCard()}
            </div>
            <div class="mail-inline-draft-space" aria-hidden="true" onClick={focusEditorAtEnd} />
          </ScrollArea>
          {/* One bar at a fixed place. After a failed send, Send stays and repeats it; the toast names the reason. */}
          {/* A shared draft's hint stands here, over the bar and below the signature, never in the text. */}
          <div class="mail-draft-hint-slot" ref={setHintSlot} hidden={ownSendCloses()} />
          <footer class="mail-inline-draft-foot mail-reply-box-foot">
            <SplitButton
              class="mail-compose-action"
              size="sm"
              type="button"
              loading={send.loading()}
              disabled={sendHeld()}
              menuLabel={t().moreSendOptions}
              menuPosition="top-left"
              tooltip={sendBlockedReason() ?? `${t().send} (${sendShortcutLabel()})`}
              aria-describedby={sendBlockedReason() ? `${surfaceId}-blocked` : undefined}
              data-mail-reply-send
              data-mail-send-again={sendFailure() ? "" : undefined}
              items={sendLaterItems()}
              onClick={() => void sendDraft(sendFailure() ? currentDelivery : {})}
            >
              {t().send}
            </SplitButton>
            <span class="mail-inline-draft-tools mail-reply-box-tools">
              <Show when={format() === "markdown"}>
                <Tooltip.Anchor content={t().formatting}>
                  <IconButton
                    type="button"
                    size="sm"
                    label={t().formatting}
                    aria-pressed={inlineFormatting()}
                    disabled={!editable() || inlinePreview()}
                    onClick={() => setInlineFormatting((value) => !value)}
                  >
                    <i class="ti ti-typography" aria-hidden="true" />
                  </IconButton>
                </Tooltip.Anchor>
              </Show>
              <Tooltip.Anchor content={t().attachFiles}>
                <IconButton type="button" size="sm" label={t().attachFiles} disabled={!editable()} onClick={() => void chooseAttachments()}>
                  <i class="ti ti-paperclip" aria-hidden="true" />
                </IconButton>
              </Tooltip.Anchor>
              <span class="mail-reply-box-wide-tools">
                <Tooltip.Anchor content={r().insertLink}>
                  <IconButton type="button" size="sm" label={r().insertLink} disabled={!editable()} onClick={() => void insertLink()}>
                    <i class="ti ti-link" aria-hidden="true" />
                  </IconButton>
                </Tooltip.Anchor>
                <Tooltip.Anchor content={r().emoji}>
                  <IconButton
                    ref={emojiButton}
                    type="button"
                    size="sm"
                    label={r().emoji}
                    disabled={!editable()}
                    onClick={() => setEmojiAnchor((current) => (current ? null : (emojiButton ?? null)))}
                  >
                    <i class="ti ti-mood-smile" aria-hidden="true" />
                  </IconButton>
                </Tooltip.Anchor>
                <Tooltip.Anchor content={r().image}>
                  <IconButton type="button" size="sm" label={r().image} disabled={!editable()} onClick={() => void chooseAttachments()}>
                    <i class="ti ti-photo" aria-hidden="true" />
                  </IconButton>
                </Tooltip.Anchor>
                <Show when={signatureChoiceVisible()}>
                  <MailComposerSignature
                    quiet
                    signatures={props.signatures}
                    value={signatureTemplateId()}
                    senderDefaultId={senderDefaultSignatureId()}
                    disabled={!editable()}
                    onChange={setSignatureTemplateId}
                  />
                </Show>
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                class="mail-inline-draft-ai mail-reply-box-assistant"
                title={t().writeWithAi}
                aria-label={t().writeWithAi}
                disabled={!editable() || uploads().length > 0 || composeWithAi.loading()}
                onClick={() =>
                  void composeWithAi
                    .mutate()
                    .catch((error: unknown) => prompts.error(error instanceof Error ? error.message : t().assistantFailed))
                }
              >
                <i class="ti ti-sparkles" aria-hidden="true" />
                <span class="mail-reply-box-assistant-label">{r().assistant}</span>
              </Button>
              <Dropdown.Root position="top-left" width="19rem" items={mailMenuGroups(moreItems())}>
                <Dropdown.Trigger iconOnly type="button" variant="ghost" size="sm" label={r().moreTools}>
                  <i class="ti ti-dots" aria-hidden="true" />
                </Dropdown.Trigger>
              </Dropdown.Root>
            </span>
            <span
              class="mail-inline-draft-status mail-reply-box-status"
              data-mail-save-status={readingInvitation() || box.changing() ? "reading" : saveStatus()}
              role="status"
              aria-live="polite"
              title={boxStatus()?.text}
            >
              <Show when={boxStatus()}>
                {(current) => (
                  <>
                    <i class={`ti ${current().icon}${current().icon === "ti-loader-2" ? " animate-spin" : ""}`} aria-hidden="true" />
                    <span class="mail-reply-box-status-text">{current().text}</span>
                  </>
                )}
              </Show>
            </span>
            <span id={`${surfaceId}-blocked`} class="sr-only">
              {sendBlockedReason() ?? ""}
            </span>
            <Tooltip.Anchor content={r().discardReply}>
              <IconButton
                type="button"
                size="sm"
                label={r().discardReply}
                data-mail-reply-discard
                disabled={!editable() || discard.loading() || (!draft() && !changedHere())}
                onClick={() => void discardDraft()}
              >
                <i class="ti ti-trash" aria-hidden="true" />
              </IconButton>
            </Tooltip.Anchor>
          </footer>
          <EmojiPicker.Popover
            anchor={emojiAnchor()}
            label={r().emoji}
            onPick={(emoji) => insertAtCaret(emoji)}
            onClose={() => setEmojiAnchor(null)}
          />
        </section>
      );
    }
    const sendButton = () => (
      <SplitButton
        class="mail-compose-action"
        size="sm"
        type="button"
        loading={send.loading()}
        disabled={sendHeld()}
        menuLabel={t().moreSendOptions}
        tooltip={`${t().send} (${sendShortcutLabel()})`}
        items={[
          { label: t().saveAsDraft, icon: "ti ti-device-floppy", action: () => void leaveComposer() },
          { label: t().sendLater, icon: "ti ti-clock", action: () => void schedule() },
        ]}
        data-mail-send-again={sendFailure() ? "" : undefined}
        onClick={() => void sendDraft(sendFailure() ? currentDelivery : {})}
      >
        <i class="ti ti-send" aria-hidden="true" />
        {t().send}
      </SplitButton>
    );
    // Esc leaves full screen first, then collapses the draft. A menu, a completion list, or a dialog takes Esc first.
    const onKeyDown = (event: KeyboardEvent) => {
      // Safari ends an IME composition with Escape and reports that key as keyCode 229, not as composing.
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (host.fullscreen()) host.toggleFullscreen();
      else void collapse();
    };
    // "Write large": the maximized window shows the draft beside its conversation and preview. The draft block is one
    // element that moves between both places, so its text keeps caret, selection, undo history, and uploads.
    const large = () => Boolean(windowSlots) && host.fullscreen();
    const [shownLarge, setShownLarge] = createSignal(untrack(large));
    let draftBlock!: HTMLDivElement;
    createEffect(
      on(
        large,
        (next) => {
          // Moving an element drops its focus; what had it gets it back in the new place.
          const focused = draftBlock.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
          if (next) {
            setInlinePreview(false);
            showDraftPane();
          }
          setShownLarge(next);
          if (focused) queueMicrotask(() => focused.isConnected && focused.focus({ preventScroll: true }));
        },
        { defer: true },
      ),
    );
    const largeLayout = createMemo(() => reconcileLargeMailComposerPanes(composerPanes(), Boolean(conversationId())));
    // Written large, the draft opens in front, also in a tab layout where another pane was chosen last time; the stored
    // arrangement stays as it is.
    const showDraftPane = () => {
      const current = untrack(largeLayout);
      const next = activatePanesItem(current, "editor");
      if (next !== current) setComposerPanes(next);
    };
    if (untrack(large)) showDraftPane();
    createEffect(() => setLargePreview(shownLarge() && isPanesItemVisible(largeLayout(), "preview")));
    /** "Attach to reply": the file of a message joins the draft through the same upload as a dropped file. */
    const attachFromConversation = async (attachment: { id: string; filename: string | null; contentType: string }, messageId: string) => {
      const name = attachment.filename ?? t().attachment;
      setAttaching((count) => count + 1);
      try {
        const response = await fetch(`/api/mail/mailboxes/${props.mailboxId}/messages/${messageId}/attachments/${attachment.id}`);
        if (!response.ok) throw new Error(await readApiError(response, t().attachToReplyFailed({ name })));
        const file = new File([await response.blob()], name, { type: attachment.contentType });
        if (!disposed) await attachments.addFiles([file]);
      } catch {
        if (disposed) return;
        const notice = toast.error(t().attachToReplyFailed({ name }), {
          title: t().notAttachedTitle,
          action: {
            label: t().retry,
            onClick: () => {
              notice.dismiss();
              void attachFromConversation(attachment, messageId);
            },
          },
        });
      } finally {
        setAttaching((count) => count - 1);
      }
    };
    const largeDefault = createMemo(() =>
      reconcileLargeMailComposerPanes(createDefaultMailComposerPanesLayout(), Boolean(conversationId())),
    );
    /** The save state of a window: offline, an upload running, or what happened to the text last. */
    const windowStatus = () => (
      <span
        class="mail-compose-window-status"
        data-mail-save-status={
          !online() ? "offline" : uploadPercent() !== null ? "uploading" : readingInvitation() ? "reading" : saveStatus()
        }
        role="status"
        aria-live="polite"
      >
        <Show
          when={online()}
          fallback={
            <>
              <i class="ti ti-cloud-off" aria-hidden="true" />
              <span class="mail-compose-window-status-text" title={windowT().offlineSaved}>
                {windowT().offlineSaved}
              </span>
            </>
          }
        >
          <Show
            when={uploadPercent()}
            keyed
            fallback={
              <Show when={saveState()}>
                <i
                  class={`ti ${saveStatus() === "saved" ? "ti-cloud-check" : saveStatus() === "local" ? "ti-device-laptop" : "ti-clock"}`}
                  aria-hidden="true"
                />
                <span class="mail-compose-window-status-text" title={saveState()}>
                  {saveState()}
                </span>
              </Show>
            }
          >
            {(percent) => (
              <>
                <i class="ti ti-upload" aria-hidden="true" />
                <span class="mail-compose-window-status-text" title={windowT().uploading({ percent })}>
                  {windowT().uploading({ percent })}
                </span>
              </>
            )}
          </Show>
        </Show>
      </span>
    );
    /** A recipient field of a v2 frame's row: the chips stand on the row's own line, with no box of their own. */
    const frameRecipients = (field: {
      copy?: "cc" | "bcc";
      value: Accessor<string[]>;
      onChange: (value: string[]) => void;
      placeholder: string;
      required?: boolean;
    }) => (
      <div class="mail-inline-draft-recipients mail-compose-frame-recipients">
        <MailRecipientInput
          register={registerRecipientField}
          mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
          focusRef={(focus) => {
            if (field.copy) copyFocus[field.copy] = focus;
          }}
          required={field.required}
          placeholder={field.placeholder}
          value={field.value}
          onChange={field.onChange}
          disabled={fieldsDisabled()}
          readOnly={paused()}
        />
      </div>
    );
    const frameSend: MailComposeFrameSend = {
      label: () => t().send,
      run: () => void sendOrSayWhy(sendFailure() ? currentDelivery : {}),
      busy: () => send.loading(),
      disabled: () => sendHeld() || send.loading(),
      // What waiting resolves, in the reply box's words. A closed or failed draft says why through its own notice.
      blocked: () => {
        const reasons = mailReplyBoxMessages.resolve([locale()]).t;
        if (uploads().length > 0 || attaching() > 0) return reasons.uploadReason;
        if (props.host?.window && !online()) return reasons.offlineReason;
        if (tableNeedsCheck()) return reasons.tableReason;
        const state = sharedState();
        return sharedCanSend() || state?.terminal || state?.error || state?.rejectedEdit ? null : reasons.sharedReason;
      },
      inBar: () => !windowSlots?.sheet(),
    };
    const frameBlock = (frame: MailComposeFrame) => (
      // In a window the v2 scope travels with the block: a window lies outside the page's v2 root, and the block moves
      // into the large layout's pane. A page that is v2 itself (the Assistant's draft panel) lends its own scope.
      <div
        ref={draftBlock}
        class={windowSlots ? "mail-draft-block mail-compose-frame k2-ui" : "mail-draft-block mail-compose-frame"}
        data-mail-draft-block
      >
        {frame.render({
          label: () => t().inlineDraftLabel({ intent: inlineIntentLabel() }),
          editable,
          // No sender chosen yet: the row offers the choice; none verified: a notice above the text says why.
          sender: () => {
            if (verifiedIdentities().length === 0) return null;
            const identity = selectedIdentity();
            return {
              name: identity?.label ?? t().chooseSender,
              address: identity?.fromAddress ?? "",
              // Every sender of the mailbox; one that is not verified yet shows, and cannot be chosen.
              choice: senderChoice(() =>
                props.identities.map((option) => ({
                  label: option.label,
                  value: option.id,
                  meta: option.fromAddress,
                  disabled: option.status !== "verified",
                })),
              ),
            };
          },
          to: frameRecipients({ value: to, onChange: setTo, placeholder: t().recipients, required: true }),
          cc: frameRecipients({ copy: "cc", value: cc, onChange: setCc, placeholder: t().ccRecipients }),
          bcc: frameRecipients({ copy: "bcc", value: bcc, onChange: setBcc, placeholder: t().bccRecipients }),
          ccShown: showCc,
          showCc: (field) => {
            setShowCc(true);
            focusCopy(field);
          },
          subject: (
            <TextInput
              class="mail-inline-draft-subject mail-compose-frame-subject"
              aria-label={t().subject}
              value={subject}
              onValueChange={setSubject}
              maxLength={998}
              disabled={fieldsDisabled()}
              readOnly={paused()}
            />
          ),
          peers: <DraftWriters peers={sharedPeers()} text={t()} />,
          top: (
            <div class="mail-compose-head mail-compose-frame-top">
              <Show when={suggestionUntouched()}>
                <div class="mail-reply-box-suggestion" data-mail-reply-suggestion>
                  <i class="ti ti-sparkles" aria-hidden="true" />
                  <strong>{t().suggestionFrom({ name: draft()?.suggestedBy ?? draft()?.lastEditedByDisplayName ?? "" })}</strong>
                  <span class="mail-reply-box-suggestion-hint">{r().suggestionHint}</span>
                </div>
              </Show>
              <DraftNotices />
            </div>
          ),
          // The frame's writing surface scrolls; the text, attachments, signature and quote are its one content.
          body: (
            <div class="mail-compose-body mail-compose-frame-body" data-mail-compose-body aria-busy={readingInvitation()}>
              <div class="mail-compose-content">
                <MailComposerEditor
                  hintMount={hintSlot}
                  shared={shared}
                  sharedState={textState}
                  onTableCheck={setTableNeedsCheck}
                  format={format}
                  body={body}
                  onBodyInput={setBody}
                  editable={writable}
                  paused={paused}
                  completions={slashCompletion}
                  panes={currentComposerPanes}
                  onPanesChange={updateComposerPanes}
                  preview={preview}
                  previewError={previewError}
                  previewPending={() => previewQuery.loading() || previewQuery.refreshing()}
                  onRetryPreview={retryPreview}
                  onEditorReady={editorReady}
                  liveDictation={props.liveDictation}
                  onAttachImages={() => void chooseAttachments()}
                  onDroppedImages={(files) => {
                    if (editable()) void attachments.addFiles(files);
                  }}
                  inline={{ preview: inlinePreview, formatting: inlineFormatting }}
                />
                <MailComposerAttachments
                  attachments={() => draft()?.attachments ?? props.initialSeed?.attachments ?? []}
                  uploads={uploads}
                  editable={editable}
                  canShare={Boolean(props.canShareAttachments)}
                  shareLoading={attachments.shareLoading}
                  onInsertLink={(attachmentId) => void attachments.insertAttachmentLink(attachmentId)}
                  onRemove={(attachmentId) => void attachments.removeAttachment(attachmentId)}
                  onRetryUpload={(upload) => void attachments.retryUpload(upload)}
                  onCancelUpload={(upload) => void attachments.cancelUpload(upload).catch((error) => prompts.error(error.message))}
                />
                <Show when={!inlinePreview()}>
                  <MailInlineSignature
                    mailboxId={props.mailboxId}
                    senderIdentityId={identityId}
                    signatureTemplateId={signatureTemplateId}
                    format={format}
                  />
                </Show>
                {quoteCard()}
              </div>
            </div>
          ),
          focusEnd: focusEditorAtEnd,
          hint: <div class="mail-draft-hint-slot" ref={setHintSlot} hidden={ownSendCloses()} />,
          tools: {
            formatting: formattingTool,
            attach: { label: () => t().attachFiles, disabled: () => !editable(), run: () => void chooseAttachments() },
            signature: signatureChoice,
            more: {
              label: () => r().moreTools,
              // v1's window tools beyond the mockup's bar wait here: the assistant, the preview, the message options.
              items: () =>
                frameMenuEntries(
                  mailMenuGroups([
                    {
                      items: [
                        {
                          label: t().writeWithAi,
                          icon: "ti ti-sparkles",
                          disabled: !editable() || uploads().length > 0 || composeWithAi.loading(),
                          action: () =>
                            void composeWithAi
                              .mutate()
                              .catch((error: unknown) => prompts.error(error instanceof Error ? error.message : t().assistantFailed)),
                        },
                        ...(format() === "markdown" && !shownLarge()
                          ? [
                              {
                                label: r().preview,
                                icon: "ti ti-eye",
                                choice: "checkbox" as const,
                                checked: inlinePreview,
                                action: () => setInlinePreview((value) => !value),
                              },
                            ]
                          : []),
                        {
                          label: t().messageOptions,
                          icon: "ti ti-adjustments-horizontal",
                          disabled: !editable(),
                          action: () => void editMessageOptions(),
                        },
                        // a draft outside a window (the Assistant's draft panel) still moves into its own window
                        ...(windowSlots
                          ? []
                          : [{ label: t().inOwnWindow, icon: "ti ti-app-window", disabled: !editable(), action: openWindow }]),
                        ...(editable() && ((draft()?.recoveryCopyCount ?? 0) > 0 || draftSession.localRecoveryCopies().length > 0)
                          ? [{ label: t().recoverChanges, icon: "ti ti-history", action: () => void restoreRecoveryCopy() }]
                          : []),
                      ],
                    },
                    ...sharedDraftItems(),
                  ]),
                ),
            },
          },
          status: windowStatus(),
          discard: { label: () => t().discardDraft, disabled: () => !editable() || discard.loading(), run: () => void discardDraft() },
          sendLater: { label: () => t().sendLater, items: sendLaterChoices, disabled: sendHeld },
          send: frameSend,
        })}
        {/* On a phone sheet Send stands in the window's head, within reach above the keyboard, in the frame's look: the
            head lies outside the block, so the frame's scope goes along. */}
        <Show when={windowSlots?.sheet() ? windowSlots.actions() : undefined}>
          {(mount) => (
            <Portal mount={mount()}>
              <div class="mail-compose-sheet-send k2-ui">{frame.send(frameSend)}</div>
            </Portal>
          )}
        </Show>
      </div>
    );
    const draftBlockElement = host.frame ? (
      frameBlock(host.frame)
    ) : (
      <div ref={draftBlock} class="mail-draft-block" data-mail-draft-block>
        {/* Recipients and subject stay in view while the text scrolls below them, as one block. */}
        <div class="mail-compose-head">
          <div class="mail-draft-fields" data-mail-draft-fields>
            <header class="mail-inline-draft-head">
              <Show
                when={suggestionUntouched()}
                fallback={
                  // A new message in a window has its name in the window's title.
                  <Show when={!windowSlots || composerIntent() !== "new"}>
                    <span class="mail-inline-draft-intent">
                      <i class={`ti ${composerIntent() === "new" ? "ti-pencil" : intentIcon(composerIntent())}`} aria-hidden="true" />
                      {inlineIntentLabel()}
                    </span>
                  </Show>
                }
              >
                <span class="mail-inline-draft-intent">
                  <i class="ti ti-sparkles" aria-hidden="true" />
                  {/* The account that suggested it; a pod from before `suggestedBy` still names the last (automated) editor. */}
                  {t().suggestionFrom({ name: draft()?.suggestedBy ?? draft()?.lastEditedByDisplayName ?? "" })}
                </span>
              </Show>
              <span class="mail-inline-draft-field-label">{t().to}</span>
              <div class="mail-inline-draft-recipients">
                <MailRecipientInput
                  register={registerRecipientField}
                  mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                  required
                  placeholder={t().recipients}
                  value={to}
                  onChange={setTo}
                  disabled={fieldsDisabled()}
                  readOnly={paused()}
                />
              </div>
              <Show when={!showCc()}>
                <Button variant="ghost" size="sm" type="button" disabled={!editable()} onClick={() => setShowCc(true)}>
                  {t().ccBcc}
                </Button>
              </Show>
              <Show when={sharedPeers().length > 0}>
                <span class="mail-inline-draft-peers" data-mail-draft-peers>
                  <For each={sharedPeers().slice(0, 3)}>
                    {(peer) => (
                      <span class="mail-inline-draft-peer" style={{ "--mail-peer-color": peer.color }} aria-hidden="true">
                        {peer.name
                          .split(/\s+/)
                          .filter(Boolean)
                          .slice(0, 2)
                          .map((part) => part[0]!.toUpperCase())
                          .join("")}
                      </span>
                    )}
                  </For>
                  {t().writingAlong({
                    names: sharedPeers()
                      .map((peer) => peer.name)
                      .join(", "),
                    count: sharedPeers().length,
                  })}
                </span>
              </Show>
              {/* A window has its own Minimize, Maximize, and Close; the draft's actions sit in its bottom bar. */}
              <Show when={!windowSlots}>
                <span class="mail-inline-draft-head-tools">
                  <Dropdown.Root position="bottom-right" width="16rem" items={draftMenu()}>
                    <Dropdown.Trigger iconOnly type="button" variant="ghost" size="sm" label={t().draftActions}>
                      <i class="ti ti-dots" aria-hidden="true" />
                    </Dropdown.Trigger>
                  </Dropdown.Root>
                  <Tooltip.Anchor content={host.fullscreen() ? t().exitFullscreen : t().enterFullscreen}>
                    <IconButton
                      type="button"
                      size="sm"
                      label={host.fullscreen() ? t().exitFullscreen : t().enterFullscreen}
                      aria-pressed={host.fullscreen()}
                      data-mail-draft-fullscreen
                      onClick={host.toggleFullscreen}
                    >
                      <i class={`ti ${host.fullscreen() ? "ti-arrows-minimize" : "ti-arrows-maximize"}`} aria-hidden="true" />
                    </IconButton>
                  </Tooltip.Anchor>
                  <Tooltip.Anchor content={t().collapseDraft}>
                    <IconButton
                      type="button"
                      size="sm"
                      label={t().collapseDraft}
                      data-mail-draft-collapse
                      disabled={composerTransition.active() !== null}
                      onClick={() => void collapse()}
                    >
                      <i class="ti ti-chevron-up" aria-hidden="true" />
                    </IconButton>
                  </Tooltip.Anchor>
                </span>
              </Show>
            </header>
            {/* The row starts with the subject; the sender stands in the head (in a window, the window's own head). */}
            <div class="mail-inline-draft-meta">
              <span class="mail-inline-draft-meta-subject">
                <span class="mail-inline-draft-field-label shrink-0">{t().subject}</span>
                <TextInput
                  class="mail-inline-draft-subject"
                  aria-label={t().subject}
                  value={subject}
                  onValueChange={setSubject}
                  maxLength={998}
                  disabled={fieldsDisabled()}
                  readOnly={paused()}
                />
              </span>
            </div>
            <Show when={showCc()}>
              <div class="mail-inline-draft-rows">
                <span class="mail-inline-draft-field-label">Cc</span>
                <MailRecipientInput
                  register={registerRecipientField}
                  mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                  placeholder={t().ccRecipients}
                  value={cc}
                  onChange={setCc}
                  disabled={fieldsDisabled()}
                  readOnly={paused()}
                />
                <span class="mail-inline-draft-field-label">Bcc</span>
                <MailRecipientInput
                  register={registerRecipientField}
                  mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                  placeholder={t().bccRecipients}
                  value={bcc}
                  onChange={setBcc}
                  disabled={fieldsDisabled()}
                  readOnly={paused()}
                />
              </div>
            </Show>
          </div>

          <DraftNotices />
        </div>

        {/* The one scrolling surface, as in the reply box. */}
        <ScrollArea class="mail-compose-body" data-mail-compose-body aria-busy={readingInvitation()}>
          <div class="mail-compose-content">
            <MailComposerEditor
              hintMount={hintSlot}
              shared={shared}
              sharedState={textState}
              onTableCheck={setTableNeedsCheck}
              format={format}
              body={body}
              onBodyInput={setBody}
              editable={writable}
              paused={paused}
              completions={slashCompletion}
              panes={currentComposerPanes}
              onPanesChange={updateComposerPanes}
              preview={preview}
              previewError={previewError}
              previewPending={() => previewQuery.loading() || previewQuery.refreshing()}
              onRetryPreview={retryPreview}
              onEditorReady={editorReady}
              liveDictation={props.liveDictation}
              onAttachImages={() => void chooseAttachments()}
              onDroppedImages={(files) => {
                if (editable()) void attachments.addFiles(files);
              }}
              inline={{ preview: inlinePreview, formatting: inlineFormatting }}
            />

            <MailComposerAttachments
              attachments={() => draft()?.attachments ?? props.initialSeed?.attachments ?? []}
              uploads={uploads}
              editable={editable}
              canShare={Boolean(props.canShareAttachments)}
              shareLoading={attachments.shareLoading}
              onInsertLink={(attachmentId) => void attachments.insertAttachmentLink(attachmentId)}
              onRemove={(attachmentId) => void attachments.removeAttachment(attachmentId)}
              onRetryUpload={(upload) => void attachments.retryUpload(upload)}
              onCancelUpload={(upload) => void attachments.cancelUpload(upload).catch((error) => prompts.error(error.message))}
            />

            {/* The preview already shows the signature and the quote as the mail arrives. */}
            <Show when={!inlinePreview()}>
              <MailInlineSignature
                mailboxId={props.mailboxId}
                senderIdentityId={identityId}
                signatureTemplateId={signatureTemplateId}
                format={format}
              />
            </Show>
            {/* The original stands where the sent mail puts it: under the signature. */}
            {quoteCard()}
          </div>
          {/* The empty room below the text belongs to the text: a click there continues writing at its end. */}
          <div class="mail-inline-draft-space" aria-hidden="true" onClick={focusEditorAtEnd} />
        </ScrollArea>

        {/* A shared draft's hint stands here, over the bar and below the signature, never in the text. */}
        <div class="mail-draft-hint-slot" ref={setHintSlot} hidden={ownSendCloses()} />
        <Show
          when={windowSlots}
          fallback={
            <footer class="mail-inline-draft-foot">
              <span class="mail-inline-draft-tools">
                <Show when={format() === "markdown"}>
                  <Tooltip.Anchor content={t().formatting}>
                    <IconButton
                      type="button"
                      size="sm"
                      label={t().formatting}
                      aria-pressed={inlineFormatting()}
                      disabled={!editable() || inlinePreview()}
                      onClick={() => setInlineFormatting((value) => !value)}
                    >
                      <i class="ti ti-typography" aria-hidden="true" />
                    </IconButton>
                  </Tooltip.Anchor>
                </Show>
                <Tooltip.Anchor content={t().attachFiles}>
                  <IconButton
                    type="button"
                    size="sm"
                    label={t().attachFiles}
                    disabled={!editable()}
                    onClick={() => void chooseAttachments()}
                  >
                    <i class="ti ti-paperclip" aria-hidden="true" />
                  </IconButton>
                </Tooltip.Anchor>
                <Show when={signatureChoiceVisible()}>
                  <MailComposerSignature
                    quiet
                    signatures={props.signatures}
                    value={signatureTemplateId()}
                    senderDefaultId={senderDefaultSignatureId()}
                    disabled={!editable()}
                    onChange={setSignatureTemplateId}
                  />
                </Show>
                <Tooltip.Anchor content={t().writeWithAi}>
                  <IconButton
                    type="button"
                    size="sm"
                    class="mail-inline-draft-ai"
                    label={t().writeWithAi}
                    disabled={!editable() || uploads().length > 0 || composeWithAi.loading()}
                    onClick={() =>
                      void composeWithAi
                        .mutate()
                        .catch((error: unknown) => prompts.error(error instanceof Error ? error.message : t().assistantFailed))
                    }
                  >
                    <i class="ti ti-sparkles" aria-hidden="true" />
                  </IconButton>
                </Tooltip.Anchor>
                <Show when={format() === "markdown"}>
                  {/* A visible switch, not a menu entry: the person checks exactly how the mail arrives. */}
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    class="mail-inline-draft-preview-toggle"
                    aria-pressed={inlinePreview()}
                    title={inlinePreview() ? t().hidePreview : t().showPreview}
                    data-mail-draft-preview
                    onClick={() => setInlinePreview((value) => !value)}
                  >
                    <i class={`ti ${inlinePreview() ? "ti-pencil" : "ti-eye"}`} aria-hidden="true" />
                    <span class="mail-inline-draft-preview-label">{inlinePreview() ? t().write : t().preview}</span>
                  </Button>
                </Show>
              </span>
              <span
                class="mail-inline-draft-status"
                data-mail-save-status={saveStatus()}
                role="status"
                aria-live="polite"
                title={saveState()}
              >
                <Show
                  when={!suggestionUntouched() || readingInvitation()}
                  fallback={<span class="mail-inline-draft-suggestion-hint">{t().suggestionHint}</span>}
                >
                  <Show when={saveState()}>
                    <i
                      class={`ti ${saveStatus() === "saved" ? "ti-cloud-check" : saveStatus() === "local" ? "ti-device-laptop" : "ti-clock"}`}
                      aria-hidden="true"
                    />
                    {saveState()}
                  </Show>
                </Show>
              </span>
              {sendButton()}
            </footer>
          }
        >
          {(slots) => (
            <>
              <footer class="mail-inline-draft-foot mail-compose-window-foot">
                {/* On a phone sheet Send stands in the window's head, within reach above the keyboard. */}
                <Show when={!slots().sheet()}>{sendButton()}</Show>
                <span class="mail-inline-draft-tools">
                  <Show when={format() === "markdown"}>
                    <Tooltip.Anchor content={t().formatting}>
                      <IconButton
                        type="button"
                        size="sm"
                        label={t().formatting}
                        aria-pressed={inlineFormatting()}
                        disabled={!editable() || inlinePreview()}
                        onClick={() => setInlineFormatting((value) => !value)}
                      >
                        <i class="ti ti-typography" aria-hidden="true" />
                      </IconButton>
                    </Tooltip.Anchor>
                  </Show>
                  <Tooltip.Anchor content={t().attachFiles}>
                    <IconButton
                      type="button"
                      size="sm"
                      label={t().attachFiles}
                      disabled={!editable()}
                      onClick={() => void chooseAttachments()}
                    >
                      <i class="ti ti-paperclip" aria-hidden="true" />
                    </IconButton>
                  </Tooltip.Anchor>
                  <Show when={signatureChoiceVisible()}>
                    <MailComposerSignature
                      quiet
                      signatures={props.signatures}
                      value={signatureTemplateId()}
                      senderDefaultId={senderDefaultSignatureId()}
                      disabled={!editable()}
                      onChange={setSignatureTemplateId}
                    />
                  </Show>
                  <Tooltip.Anchor content={t().writeWithAi}>
                    <IconButton
                      type="button"
                      size="sm"
                      class="mail-inline-draft-ai"
                      label={t().writeWithAi}
                      disabled={!editable() || uploads().length > 0 || composeWithAi.loading()}
                      onClick={() =>
                        void composeWithAi
                          .mutate()
                          .catch((error: unknown) => prompts.error(error instanceof Error ? error.message : t().assistantFailed))
                      }
                    >
                      <i class="ti ti-sparkles" aria-hidden="true" />
                    </IconButton>
                  </Tooltip.Anchor>
                  <Show when={format() === "markdown" && !shownLarge()}>
                    {/* A visible switch, not a menu entry: the person checks exactly how the mail arrives. */}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      class="mail-inline-draft-preview-toggle"
                      aria-pressed={inlinePreview()}
                      title={inlinePreview() ? t().hidePreview : t().showPreview}
                      data-mail-draft-preview
                      onClick={() => setInlinePreview((value) => !value)}
                    >
                      <i class={`ti ${inlinePreview() ? "ti-pencil" : "ti-eye"}`} aria-hidden="true" />
                      <span class="mail-inline-draft-preview-label">{inlinePreview() ? t().write : t().preview}</span>
                    </Button>
                  </Show>
                </span>
                <Dropdown.Root position="top-left" width="16rem" items={draftMenu()}>
                  <Dropdown.Trigger iconOnly type="button" variant="ghost" size="sm" label={t().draftActions}>
                    <i class="ti ti-dots" aria-hidden="true" />
                  </Dropdown.Trigger>
                </Dropdown.Root>
                <Tooltip.Anchor content={t().discardDraft}>
                  <IconButton
                    type="button"
                    size="sm"
                    label={t().discardDraft}
                    disabled={!editable() || discard.loading()}
                    onClick={() => void discardDraft()}
                  >
                    <i class="ti ti-trash" aria-hidden="true" />
                  </IconButton>
                </Tooltip.Anchor>
              </footer>
              <Show when={slots().status()}>
                {(mount) => (
                  <Portal mount={mount()}>
                    {/* The sender leads the window's head, before the save state, so the subject row starts with it. */}
                    <span class="mail-compose-window-sender" data-mail-compose-sender>
                      <IdentitySwitcher align="start" />
                    </span>
                    {windowStatus()}
                  </Portal>
                )}
              </Show>
              <Show when={slots().sheet() ? slots().actions() : undefined}>
                {(mount) => <Portal mount={mount()}>{sendButton()}</Portal>}
              </Show>
            </>
          )}
        </Show>
      </div>
    );
    return (
      <section
        ref={setSurface}
        class="mail-inline-draft"
        data-mail-inline-draft
        data-frame={host.frame ? "" : undefined}
        data-intent={composerIntent()}
        data-fullscreen={host.fullscreen() ? "" : undefined}
        data-large={shownLarge() ? "" : undefined}
        data-history-label={t().historyBelow}
        data-suggestion={suggestionUntouched() ? "" : undefined}
        aria-label={t().inlineDraftLabel({ intent: inlineIntentLabel() })}
        onKeyDown={onKeyDown}
      >
        <FileDropTarget
          for={surface()}
          label={t().dropFiles}
          disabled={!editable()}
          onDrop={(files) => {
            if (files.length > 0 && !disposed) void attachments.addFiles(files);
          }}
        />
        {/* The draft block is one element that moves between this place and the large layout's pane. Its fallback place
            is a wrapper of its own, so turning large replaces the wrapper, never the block that already moved. */}
        <Show when={shownLarge()} fallback={<div class="mail-draft-block-place">{draftBlockElement}</div>}>
          <MailComposerLarge
            sheet={() => Boolean(windowSlots?.sheet())}
            layout={largeLayout}
            defaultLayout={largeDefault}
            onLayoutChange={updateComposerPanes}
            draft={draftBlockElement}
            history={
              conversationId()
                ? () => (
                    <MailComposerHistory
                      mailboxId={props.mailboxId}
                      conversationId={conversationId()!}
                      identities={props.identities}
                      dateConfig={props.dateConfig}
                      active={() => isPanesItemVisible(largeLayout(), "history")}
                      order={host.replyPosition}
                      onAttach={attachFromConversation}
                    />
                  )
                : undefined
            }
            preview={preview}
            previewError={previewError}
            previewPending={() => previewQuery.loading() || previewQuery.refreshing()}
            onRetryPreview={retryPreview}
          />
        </Show>
      </section>
    );
  }

  return (
    <div ref={setSurface} class="mail-composer-surface relative h-full min-w-0 overflow-hidden">
      {/* The composer is a page or a popout window of its own; either way, all of it takes attachments. */}
      <FileDropTarget
        for={surface()}
        label={t().dropFiles}
        disabled={!editable()}
        onDrop={(files) => {
          if (files.length > 0 && !disposed) void attachments.addFiles(files);
        }}
      />
      <Show when={!props.popout}>
        <header
          class="flex shrink-0 items-center gap-2 bg-[var(--ui-surface-subtle)] px-3 py-2"
          classList={{ "flex-wrap": status() === "error" }}
        >
          <Tooltip.Anchor content={t().backToMailbox}>
            <IconButton
              type="button"
              label={t().backToMailbox}
              disabled={composerTransition.active() !== null}
              onClick={() => void leaveComposer()}
            >
              <i class="ti ti-arrow-left" aria-hidden="true" />
            </IconButton>
          </Tooltip.Anchor>
          <span class="shrink-0 text-sm font-semibold text-primary">{intentLabel(composerIntent())}</span>
          <IdentitySwitcher />
          <span class="min-w-0 flex-1" />
          <Show when={(status() === "error" || status() === "readonly") && !ownSendCloses()}>
            <span
              class="min-w-0 text-xs"
              classList={{
                truncate: status() !== "error",
                "text-red-600 dark:text-red-300": status() === "error" || connectionUnavailable(),
                "basis-full whitespace-normal": status() === "error",
                "text-dimmed": status() === "readonly" && !connectionUnavailable(),
              }}
              role="status"
            >
              {collaborationStatus()}
            </span>
          </Show>
          <Show when={status() === "readonly" && (authenticationRequired() || (draft() && (lease() || leaseConflict())))}>
            <Button
              variant="secondary"
              size="sm"
              type="button"
              disabled={signingIn()}
              aria-busy={signingIn()}
              onClick={handleReadonlyAction}
            >
              {readonlyActionLabel()}
            </Button>
          </Show>
          <Show when={draftSession.occupiedReplyDraftId()}>
            {(id) => (
              <ButtonLink
                variant="secondary"
                size="sm"
                href={mailDraftHref(props.mailboxId, id(), props.returnHref, { popout: props.popout })}
              >
                {t().openExistingReplyDraft}
              </ButtonLink>
            )}
          </Show>
          <Show
            when={
              !draftSession.occupiedReplyDraftId() &&
              !isShared() &&
              (status() === "error" || (draftSession.revisionConflict() && !draft()?.conversationId))
            }
          >
            <Button
              variant="secondary"
              size="sm"
              type="button"
              loading={saveLifecycleCopy.loading()}
              onClick={() => void recoverSaveError()}
            >
              {draftSession.revisionConflict() ? (draft()?.conversationId ? t().recoverChanges : t().saveAsNewDraft) : t().retry}
            </Button>
          </Show>
          <Show when={editable() && ((draft()?.recoveryCopyCount ?? 0) > 0 || draftSession.localRecoveryCopies().length > 0)}>
            <Button variant="secondary" size="sm" type="button" onClick={() => void restoreRecoveryCopy()}>
              <i class="ti ti-history" aria-hidden="true" /> {t().recoverChanges}
            </Button>
          </Show>
          <Tooltip.Anchor content={t().openInNewWindow}>
            <IconButton type="button" label={t().openInNewWindow} disabled={!editable()} onClick={openWindow}>
              <i class="ti ti-app-window" aria-hidden="true" />
            </IconButton>
          </Tooltip.Anchor>
        </header>
      </Show>

      <div
        class="shrink-0 px-3 py-1 text-xs text-secondary"
        hidden={!saveState() && !sharedPeers().length}
        data-mail-save-status={saveStatus()}
        role="status"
        aria-live="polite"
      >
        {[
          saveState(),
          sharedPeers()
            .map((peer) => peer.name)
            .join(", "),
        ]
          .filter(Boolean)
          .join(" · ")}
      </div>
      <Show when={draftSession.localCopyFailed()}>
        <div class="px-3 py-2 text-xs text-red-600 dark:text-red-300" role="status">
          {t().localRecoveryUnavailable}
        </div>
      </Show>
      <Show when={draftSession.revisionConflict()}>
        <div class="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2">
          <Button variant="secondary" size="sm" type="button" onClick={() => void copyLifecycleText()}>
            {t().copyText}
          </Button>
        </div>
      </Show>

      <Show when={props.popout && (status() === "error" || status() === "readonly") && !ownSendCloses()}>
        <div
          class="flex shrink-0 flex-wrap items-center gap-2 px-3 py-2 text-xs"
          classList={{
            "bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300": status() === "error" || connectionUnavailable(),
            "border-b border-[var(--ui-border)] bg-[var(--ui-surface-subtle)] text-secondary":
              status() === "readonly" && !connectionUnavailable(),
          }}
          role="status"
        >
          <span class="min-w-0 flex-1" classList={{ "basis-full": status() === "error" }}>
            {collaborationStatus()}
          </span>
          <Show when={draftSession.occupiedReplyDraftId()}>
            {(id) => (
              <ButtonLink
                variant="secondary"
                size="sm"
                href={mailDraftHref(props.mailboxId, id(), props.returnHref, { popout: props.popout })}
              >
                {t().openExistingReplyDraft}
              </ButtonLink>
            )}
          </Show>
          <Show
            when={
              !draftSession.occupiedReplyDraftId() &&
              !isShared() &&
              (status() === "error" || (draftSession.revisionConflict() && !draft()?.conversationId))
            }
          >
            <Button
              variant="secondary"
              size="sm"
              type="button"
              loading={saveLifecycleCopy.loading()}
              onClick={() => void recoverSaveError()}
            >
              {draftSession.revisionConflict() ? (draft()?.conversationId ? t().recoverChanges : t().saveAsNewDraft) : t().retry}
            </Button>
          </Show>

          <Show when={status() === "readonly" && (authenticationRequired() || (draft() && (lease() || leaseConflict())))}>
            <Button
              variant="secondary"
              size="sm"
              type="button"
              disabled={signingIn()}
              aria-busy={signingIn()}
              onClick={handleReadonlyAction}
            >
              {readonlyActionLabel()}
            </Button>
          </Show>
        </div>
      </Show>

      <Show when={draft()?.restSourceDraftId}>
        {(source) => (
          <div class="flex shrink-0 items-center gap-2 px-3 py-1 text-xs text-secondary">
            <span>{sharedT().restLabel}</span>
            <ButtonLink size="sm" variant="secondary" href={mailDraftHref(props.mailboxId, source(), props.returnHref)}>
              {sharedT().restSource}
            </ButtonLink>
          </div>
        )}
      </Show>

      <Show when={isShared() && !shared() && status() === "error"}>
        <div
          class="absolute inset-x-3 bottom-14 z-30 flex max-h-[45%] flex-wrap items-center gap-2 overflow-y-auto rounded-[var(--ui-radius-control)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-3 text-sm shadow-[var(--k2b-shadow-toolbar)]"
          role="alert"
        >
          <span class="min-w-0 flex-1">{statusMessage()}</span>
          <Button size="sm" variant="secondary" onClick={() => void draftSession.retryShared()}>
            {sharedT().retry}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => void draftSession.retryShared(false)}>
            {sharedT().forget}
          </Button>
        </div>
      </Show>
      <Show when={props.popout && editable() && (draft()?.recoveryCopyCount ?? 0) > 0}>
        <div class="flex shrink-0 items-center gap-2 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          <span class="min-w-0 flex-1">{t().conflictCopiesAvailable}</span>
          <Button variant="secondary" size="sm" type="button" onClick={() => void restoreRecoveryCopy()}>
            <i class="ti ti-history" aria-hidden="true" /> {t().recover}
          </Button>
        </div>
      </Show>
      <SavedInputNotice />

      <Show when={props.popout}>
        <div class="flex shrink-0 items-center bg-[var(--ui-surface-subtle)] px-3 py-1.5">
          <IdentitySwitcher />
        </div>
      </Show>

      <Show
        when={
          lifecycleTransition() && !closesOnLifecycle(lifecycleTransition()!) && !sharedState()?.recoveryDraft && !ownSendCloses()
            ? lifecycleTransition()
            : null
        }
      >
        {(transition) => (
          <div class={isShared() ? "absolute inset-x-0 bottom-14 z-30 max-h-[45%] overflow-y-auto" : undefined}>
            <MailComposerLifecycleNotice
              transition={transition()}
              savingCopy={saveLifecycleCopy.loading()}
              onCopyText={() => void copyLifecycleText()}
              onSaveAsNew={() => void saveLifecycleCopy.mutate()}
              onOpenMessage={openLifecycleMessage}
            />
          </div>
        )}
      </Show>

      <Show when={verifiedIdentities().length === 0}>
        <MailSenderUnavailableNotice
          class="mx-3 mt-3"
          identities={props.identities}
          onOpenSettings={props.canManageMailbox ? () => void openSenderSettings() : undefined}
          opening={senderSettingsOpening()}
        />
      </Show>

      <div class="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-3" aria-busy={readingInvitation()}>
        <div class="grid shrink-0 gap-1.5 py-1.5 text-sm lg:grid-cols-2">
          <div class="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] items-center gap-2 lg:col-span-2">
            <span class="text-dimmed">{t().to}</span>
            <div class="flex min-w-0 items-center gap-2">
              <div class="min-w-0 flex-1">
                <MailRecipientInput
                  register={registerRecipientField}
                  mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                  required
                  placeholder={t().recipients}
                  value={to}
                  onChange={setTo}
                  disabled={fieldsDisabled()}
                  readOnly={paused()}
                />
              </div>
              <Show when={!showCc()}>
                <Button variant="ghost" size="sm" type="button" disabled={!editable()} onClick={() => setShowCc(true)}>
                  Cc/Bcc
                </Button>
              </Show>
            </div>
          </div>
          <Show when={showCc()}>
            <div class="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] items-center gap-2">
              <span class="text-dimmed">Cc</span>
              <MailRecipientInput
                register={registerRecipientField}
                mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                placeholder={t().ccRecipients}
                value={cc}
                onChange={setCc}
                disabled={fieldsDisabled()}
                readOnly={paused()}
              />
            </div>
            <div class="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] items-center gap-2">
              <span class="text-dimmed">Bcc</span>
              <MailRecipientInput
                register={registerRecipientField}
                mailboxId={props.mailboxRecipientSuggestions ? props.mailboxId : undefined}
                placeholder={t().bccRecipients}
                value={bcc}
                onChange={setBcc}
                disabled={fieldsDisabled()}
                readOnly={paused()}
              />
            </div>
          </Show>
          <div class="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] items-center gap-2 lg:col-span-2">
            <span class="text-dimmed">{t().subject}</span>
            <TextInput
              aria-label={t().subject}
              value={subject}
              onValueChange={setSubject}
              maxLength={998}
              disabled={fieldsDisabled()}
              readOnly={paused()}
            />
          </div>
        </div>

        <MailComposerEditor
          hintMount={hintSlot}
          shared={shared}
          sharedState={textState}
          onTableCheck={setTableNeedsCheck}
          format={format}
          body={body}
          onBodyInput={setBody}
          editable={writable}
          paused={paused}
          completions={slashCompletion}
          panes={currentComposerPanes}
          onPanesChange={updateComposerPanes}
          preview={preview}
          previewError={previewError}
          previewPending={() => previewQuery.loading() || previewQuery.refreshing()}
          onRetryPreview={retryPreview}
          onEditorReady={editorReady}
          liveDictation={props.liveDictation}
          onAttachImages={() => void chooseAttachments()}
          onDroppedImages={(files) => {
            if (editable()) void attachments.addFiles(files);
          }}
          history={
            conversationId()
              ? () => (
                  <MailComposerHistory
                    mailboxId={props.mailboxId}
                    conversationId={conversationId()!}
                    identities={props.identities}
                    dateConfig={props.dateConfig}
                    active={() => isPanesItemVisible(currentComposerPanes(), "history")}
                  />
                )
              : undefined
          }
        />

        <MailComposerAttachments
          attachments={() => draft()?.attachments ?? props.initialSeed?.attachments ?? []}
          uploads={uploads}
          editable={editable}
          canShare={Boolean(props.canShareAttachments)}
          shareLoading={attachments.shareLoading}
          onInsertLink={(attachmentId) => void attachments.insertAttachmentLink(attachmentId)}
          onRemove={(attachmentId) => void attachments.removeAttachment(attachmentId)}
          onRetryUpload={(upload) => void attachments.retryUpload(upload)}
          onCancelUpload={(upload) => void attachments.cancelUpload(upload).catch((error) => prompts.error(error.message))}
        />
      </div>

      <Show when={sharedState()?.recoveryDraft || sharedState()?.restCopied || (sharedState()?.restUnchanged && !ownSendCloses())}>
        <div
          class="absolute inset-x-3 bottom-14 z-30 flex max-h-[45%] flex-wrap items-center gap-2 overflow-y-auto rounded-[var(--ui-radius-control)] border border-[var(--ui-border)] bg-[var(--ui-surface)] p-3 text-sm shadow-[var(--k2b-shadow-toolbar)]"
          role="status"
        >
          <span class="min-w-0 flex-1">{restNoticeText()}</span>
          <Show when={sharedState()?.restCopied !== "closed"}>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                const recovery = sharedState()?.recoveryDraft;
                if (recovery) openOtherDraft(recovery.id);
                else void refreshCurrentPath();
              }}
            >
              {restNoticeAction()}
            </Button>
          </Show>
        </div>
      </Show>
      {/* Phones set the tools closer, so the labelled send action and every tool keep one row in each language. */}
      {/* A shared draft's hint stands here, over the bar and below the signature, never in the text. */}
      <div class="mail-draft-hint-slot" ref={setHintSlot} hidden={ownSendCloses()} />
      <footer class="flex shrink-0 items-center gap-1 sm:gap-2 bg-[var(--ui-surface-subtle)] px-3 py-2">
        <SplitButton
          class="mail-compose-action"
          size="sm"
          type="button"
          loading={send.loading()}
          disabled={sendHeld()}
          menuLabel={t().moreSendOptions}
          tooltip={`${t().send} (${sendShortcutLabel()})`}
          items={[
            { label: t().saveAsDraft, icon: "ti ti-device-floppy", action: () => void leaveComposer() },
            { label: t().sendLater, icon: "ti ti-clock", action: () => void schedule() },
          ]}
          onClick={() => void sendDraft({})}
        >
          <i class={`ti ${intentIcon(composerIntent())}`} aria-hidden="true" />
          {intentLabel(composerIntent())}
        </SplitButton>
        <Button
          size="sm"
          variant="ai"
          type="button"
          aria-label={t().formulateLabel}
          loading={composeWithAi.loading()}
          disabled={!editable() || uploads().length > 0 || composeWithAi.loading()}
          onClick={() =>
            void composeWithAi
              .mutate()
              .catch((error: unknown) => prompts.error(error instanceof Error ? error.message : t().assistantFailed))
          }
        >
          <i class="ti ti-sparkles" aria-hidden="true" />
          <span class="hidden sm:inline">{t().formulate}</span>
        </Button>
        <Show when={signatureChoiceVisible()}>
          <MailComposerSignature
            signatures={props.signatures}
            value={signatureTemplateId()}
            senderDefaultId={senderDefaultSignatureId()}
            disabled={!editable()}
            onChange={setSignatureTemplateId}
          />
        </Show>
        <Tooltip.Anchor
          content={
            deliveryOptionsSummary().length > 0
              ? t().messageOptionsSummary({ options: deliveryOptionsSummary().join(", ") })
              : t().messageOptions
          }
        >
          <Button
            size="sm"
            variant="secondary"
            type="button"
            class="relative"
            aria-label={t().messageOptions}
            disabled={!editable()}
            onClick={() => void editMessageOptions()}
          >
            <i class="ti ti-adjustments-horizontal" aria-hidden="true" />
            <span class="hidden sm:inline">{t().options}</span>
            <Show when={deliveryOptionsSummary().length > 0}>
              <span class="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-[var(--ui-app-accent-border)]" aria-hidden="true" />
            </Show>
          </Button>
        </Tooltip.Anchor>
        <Tooltip.Anchor content={t().attachFiles}>
          <IconButton
            size="sm"
            variant="secondary"
            type="button"
            label={t().attachFiles}
            disabled={!editable()}
            onClick={() => void chooseAttachments()}
          >
            <i class="ti ti-paperclip" aria-hidden="true" />
          </IconButton>
        </Tooltip.Anchor>
        <span class="flex-1" />
        <Show when={isShared()}>
          <Dropdown.Root position="top-right" width="16rem" items={mailMenuGroups(sharedDraftItems())}>
            <Dropdown.Trigger iconOnly type="button" variant="ghost" size="sm" label={t().draftActions}>
              <i class="ti ti-dots" aria-hidden="true" />
            </Dropdown.Trigger>
          </Dropdown.Root>
        </Show>
        <Tooltip.Anchor content={t().discardDraft}>
          <IconButton
            type="button"
            label={t().discardDraft}
            disabled={!editable() || discard.loading()}
            onClick={() => void discardDraft()}
          >
            <i class={`ti ${discard.loading() ? "ti-loader-2 animate-spin" : "ti-trash"}`} aria-hidden="true" />
          </IconButton>
        </Tooltip.Anchor>
      </footer>
      {/* A popout that the browser keeps open after Send or Discard says what happened instead of loading the mailbox. */}
      <Show when={popoutDone()}>
        {(outcome) => (
          <div
            ref={(overlay) => {
              // The covered composer leaves the keyboard and screen readers; the confirmation takes the focus.
              queueMicrotask(() => {
                for (const child of overlay.parentElement?.children ?? []) if (child !== overlay) child.setAttribute("inert", "");
                overlay.querySelector<HTMLElement>("button")?.focus();
              });
            }}
            role="status"
            class="absolute inset-0 z-40 flex items-center justify-center bg-[var(--ui-surface)] p-6"
          >
            <Placeholder
              illustration={<Illustration name="done" />}
              variant="panel"
              description={outcome() === "sent" ? t().popoutQueued : outcome() === "discarded" ? t().popoutDiscarded : t().popoutSaved}
              inlineAction={{ label: t().closeWindow, onClick: () => window.close() }}
            />
          </div>
        )}
      </Show>
    </div>
  );
}
