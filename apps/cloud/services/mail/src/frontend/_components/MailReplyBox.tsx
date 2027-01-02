import { importOnDemand } from "@k2b/cloud/browser/reload";
import { type DateContext, dates } from "@k2b/stdlib";
import { isComposingKey } from "@k2b/stdlib/browser";
import { announce, Button, Dropdown, type DropdownItem, Placeholder, prompts, TextInput, toast, useLocale } from "@k2b/ui";
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { apiClient } from "../../api/client";
import type { ConversationDraftSummary, MailDraft, MailDraftSeed, SenderIdentity } from "../../contracts";
import { openMailUserDraftStorage } from "../../lib/mail-user-draft-storage";
import type { ConversationComment } from "../../service/collaboration";
import type { MailWorkspaceMessage } from "../../service/workspace";
import { endedBy, readApiError } from "./api-response";
import type { MailComposerHost, MailInlineDraftControls, UnfinishedRecipients } from "./MailComposer";
import type { MailQuoteOriginal } from "./MailQuoteCard";
import { deriveReplyIdentityId, deriveReplyRecipients, forwardMessageBody, forwardSubject, replySubject } from "./mail-compose-derivation";
import { mailComposeWindowMessages } from "./mail-compose-window-messages";
import {
  type DraftTextSelection,
  draftWindowOpen,
  openDraftWindow,
  recallDraftWindow,
  registerReplyBoxReturn,
} from "./mail-compose-windows";
import type { UnfinishedDraftUpload } from "./mail-composer-attachment-manager";
import { mailComposerMessages } from "./mail-composer-messages";
import { createDefaultMailComposerPanesLayout } from "./mail-composer-panes";
import { whenBrowserIdle } from "./mail-composer-preload";
import type { MailComposerSignatures } from "./mail-composer-signature";
import { showDeliveryToast } from "./mail-delivery-toast";
import { ANSWER_MS, takeDeliveryBack, turnToWriting, watchWriting } from "./mail-delivery-undo";
import { messageDeliveryAllowsResponses } from "./mail-message-presentation";
import {
  closingReply,
  isMailReplyMailMode,
  keepClosingReply,
  type MailReplyBoxPart,
  type MailReplyMailMode,
  type MailReplyMode,
  mailReplyBoxKey,
  readMailReplyNote,
  readMeanwhileCopies,
  replyBoxDelivery,
  writeMailReplyNote,
} from "./mail-reply-box";
import { mailReplyBoxMessages } from "./mail-reply-box-messages";
import type { MailReplyFrame, MailReplyFrameChoice } from "./mail-reply-frame";
import { forwardLeavesAttachmentsOut } from "./mail-security-finding";

type ComposerModule = typeof import("./MailComposer");
type ComposerParts = { Composer: ComposerModule["default"]; signatures: MailComposerSignatures };

// One mailbox's composer code and signatures, loaded once per page: every conversation shows a box, most never write.
const composerParts = new Map<string, Promise<ComposerParts>>();
const loadComposerParts = (mailboxId: string): Promise<ComposerParts> => {
  const cached = composerParts.get(mailboxId);
  if (cached) return cached;
  const loading = (async () => {
    const param = { mailboxId };
    // The editor loads with the composer, so the text does not appear a moment after the box.
    const [composer, , templatesResponse, defaultsResponse] = await Promise.all([
      import("./MailComposer"),
      import("./MailComposerEditor").then((editor) => editor.preloadMailComposerEditor()),
      apiClient.mailboxes[":mailboxId"]["compose-templates"].$get({ param }),
      apiClient.mailboxes[":mailboxId"]["compose-signature-defaults"].$get({ param }),
    ]);
    // Signatures make the reply complete, but a box without them is still safe to write in.
    const templates = templatesResponse.ok ? await templatesResponse.json() : [];
    const defaults = defaultsResponse.ok ? await defaultsResponse.json() : [];
    return {
      Composer: composer.default,
      signatures: {
        templates: templates.filter((template) => template.kind === "signature").map(({ id, name }) => ({ id, name })),
        personalDefaults: defaults
          .filter((entry) => entry.userId !== null)
          .map(({ senderIdentityId, templateId }) => ({ senderIdentityId, templateId })),
      },
    };
  })();
  composerParts.set(mailboxId, loading);
  loading.catch(() => composerParts.delete(mailboxId));
  return loading;
};

/** What the box writes into: the conversation's reply draft, or a local seed that becomes it on the first save. */
type Mount =
  | {
      key: number;
      kind: "draft";
      draft: MailDraft;
      uploads: UnfinishedDraftUpload[];
      parts: ComposerParts;
      autofocus: boolean;
      /** The caret the text had in the large window it came back from. */
      selection?: DraftTextSelection;
      unfinished?: UnfinishedRecipients;
    }
  | {
      key: number;
      kind: "seed";
      seed: MailDraftSeed;
      parts: ComposerParts;
      autofocus: boolean;
      /** What was typed before the reply was changed, and where the caret stood in it. */
      text?: string;
      selection?: DraftTextSelection;
      unfinished?: UnfinishedRecipients;
    };

/** Work the box hands to the next mounted draft once it takes input. */
type PendingAction = { kind: "append" | "quote"; text: string } | { kind: "sendAt"; at: string } | { kind: "focus" };

class NoVerifiedSender extends Error {}
/** A server that did not answer in time, or could not be reached. */
const noAnswer = (error: unknown) => error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError");

/** The longest the editor waits for the text of a message on a phone. */
const TEXT_WAIT_MS = 3_000;
/** How long the first field keeps a word that is still being composed or dictated after its last change. */
const WORD_WAIT_MS = 1_000;
/** Two taps this close to each other are one double tap. */
const DOUBLE_TAP_MS = 500;
const DOUBLE_TAP_PX = 24;
/** Where someone writes or chooses something else. */
const OTHER_PLACE =
  "input:not([type=radio],[type=checkbox],[type=button]), textarea, select, [contenteditable=true], [role=menu], [role=listbox], [role=dialog], dialog";

/** The modes a frame offers as one choice, in the order of the v1 menu. */
const frameModes = ["reply", "reply_all", "forward", "note"] as const satisfies readonly MailReplyMode[];

/** What the reader asks of the box: Reply, Reply all, Forward, a quote, or a draft that must stand in it. */
export type MailReplyBoxApi = {
  open: (mode: MailReplyMode, options?: { message?: MailWorkspaceMessage; quote?: string; window?: boolean }) => void;
  /** `written`: the person has turned to writing since they asked for this draft, so the box offers it instead. */
  openDraft: (draftId: string, written?: boolean) => void;
};

/**
 * The reply box under the conversation (Mail v5): always open, one reply draft per conversation, and the internal note.
 *
 * Opening a conversation creates no draft. Without one, the box writes into a seed the server derived (recipients,
 * subject, sender); the first autosave creates the draft. The three mail modes switch the draft through the mode API and
 * keep its text. "Internal note" hides the draft (inert, and its Send refuses while suspended) and writes its own text
 * through the comments API only; note text never reaches the draft, and mail modes never create a comment.
 */
export default function MailReplyBox(props: {
  mailboxId: string;
  conversationId: string;
  subject: string;
  messages: MailWorkspaceMessage[];
  conversationDrafts: ConversationDraftSummary[];
  identities: SenderIdentity[];
  canReplyAll: boolean;
  /** Who the customer is, for "… never sees it". */
  customerName: string | null;
  currentUserId: string;
  currentUserEmail: string | null;
  dateConfig: DateContext;
  canAdmin: boolean;
  canCreateMessage?: boolean;
  mailboxRecipientSuggestions: boolean;
  calendarIntegrationAvailable: boolean;
  liveDictation: boolean;
  returnHref: string;
  /** The quoted message as the reply's card shows it, from the conversation the reader already holds. */
  messageSource: (messageId: string) => MailQuoteOriginal | null;
  createNote: (body: string, failed: string) => Promise<ConversationComment>;
  onReconcile: () => Promise<void>;
  onExplainSenderUnavailable: () => void;
  register: (api: MailReplyBoxApi) => void;
  /** Another presentation of the open draft and its loading place (the Mail v2); every rule of the box stays. */
  frame?: MailReplyFrame;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailReplyBoxMessages.resolve([locale()]).t);
  const composerText = () => mailComposerMessages.resolve([locale()]).t;
  const replyDraft = () => props.conversationDrafts.find((draft) => draft.intent !== "new") ?? null;
  // Local box text belongs to the signed-in person: it lives in their Mail storage, which signing out clears. The box
  // keeps the handle it opened for its whole life: after signing out, that handle refuses every read and write, so
  // typing in a box that is still on screen never recreates the cleared storage.
  const boxStorage: Storage | null = (() => {
    try {
      return typeof window === "undefined" || !props.currentUserId ? null : openMailUserDraftStorage(localStorage, props.currentUserId);
    } catch {
      return null;
    }
  })();
  const storedText = (part: MailReplyBoxPart) =>
    readMailReplyNote(boxStorage, mailReplyBoxKey(props.mailboxId, props.conversationId, part));
  const storeText = (part: MailReplyBoxPart, text: string) =>
    writeMailReplyNote(boxStorage, mailReplyBoxKey(props.mailboxId, props.conversationId, part), text);

  // Unsaved note text from earlier brings the box back in note mode.
  const storedNote = storedText("note");
  const initialMailMode = (): MailReplyMailMode => {
    const intent = replyDraft()?.intent;
    return intent && isMailReplyMailMode(intent) ? intent : "reply";
  };
  const [mode, setMode] = createSignal<MailReplyMode>(storedNote ? "note" : initialMailMode());
  const [mailMode, setMailMode] = createSignal<MailReplyMailMode>(initialMailMode());
  const [noteText, setNoteText] = createSignal(storedNote);
  const [noteSaving, setNoteSaving] = createSignal(false);
  // Above the conversation the box opens at one reserved height, from placeholder to loaded draft, so a late draft,
  // signature, or suggestion never moves the messages below it (#3297). The person's own input fits it to its content
  // (createComposeFit in the composer); focus and content from outside never change it. A press never grows it either,
  // so Send and the quote card stay under the pointer and the first click lands (#3859; guarded by the Mail shell test
  // "one click on Send sends an untouched suggestion …").
  const [noteError, setNoteError] = createSignal<string | null>(null);
  const [noteMinHeight, setNoteMinHeight] = createSignal<number | null>(null);
  const [mount, setMount] = createSignal<Mount | null>(null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [noSender, setNoSender] = createSignal(false);
  const [switching, setSwitching] = createSignal(false);
  /** The draft this box handed to a compose window; the box shows a line to bring it back while the window holds it. */
  const [detachedId, setDetachedId] = createSignal<string | null>(null);
  const detached = () => {
    const id = detachedId();
    return id !== null && draftWindowOpen(id);
  };
  const [justSent, setJustSent] = createSignal(false);
  // Texts written while an earlier reply waited to send, after Undo brought that reply back, and the first words of a
  // reply that a draft replaced, newest first: each stays until it is restored or dropped.
  const [meanwhile, setMeanwhileSignal] = createSignal<string[]>(readMeanwhileCopies(storedText("meanwhile")));
  const setMeanwhile = (copies: string[]) => {
    setMeanwhileSignal(copies);
    storeText("meanwhile", copies.length > 0 ? JSON.stringify(copies) : "");
  };
  const keepMeanwhile = (text: string) => setMeanwhile([text, ...meanwhile()]);
  const dropMeanwhile = (index: number) => setMeanwhile(meanwhile().filter((_, at) => at !== index));
  const [switchError, setSwitchError] = createSignal<string | null>(null);
  const [consolidated, setConsolidated] = createSignal(0);
  const [pending, setPending] = createSignal<PendingAction | null>(null);
  const [controls, setControls] = createSignal<MailInlineDraftControls | null>(null);
  const [scheduledBusy, setScheduledBusy] = createSignal(false);
  // The quick start on a phone: the text of the message comes first, and the editor that nobody sees yet is set up after
  // it. Whoever taps Reply before it stands writes in a plain field. Once a first editor or a draft stands, or anything
  // else takes the place, the quick start is over for good: then there is no field any more, and no rule of it counts.
  let quickStart = false;
  const [waiting, setWaiting] = createSignal(false);
  const [firstField, setFirstField] = createSignal(false);
  let first: HTMLTextAreaElement | undefined;
  /** The message the quick start prepares a reply to, and the way of answering it. The first words belong to both. */
  let firstReply: { message: MailWorkspaceMessage; intent: MailReplyMailMode } | undefined;
  /** Until when the first field keeps an unfinished word; an input method would write a word cut off there twice. */
  let wordUntil = 0;
  /** The draft id the mounted composer writes, also after its seed became a draft. */
  const [draftId, setDraftId] = createSignal<string | null>(null);
  /** The conversation's reply draft that came while the person wrote another one here; the open one offers it. */
  const [returned, setReturned] = createSignal<string | null>(null);
  const occupiedBy = () => {
    const id = returned();
    return id !== null && id !== draftId() && !gone.has(id) ? id : null;
  };
  // Drafts that left this box (sent or discarded here); the list may name them until its next refresh.
  const gone = new Set<string>();
  let mountKey = 0;
  let loadGeneration = 0;
  /** A load is on its way; a state change meanwhile must not start a second one that would replace it. */
  let loading = false;
  /** The conversation's earlier box still saves its reply; what is asked of this one follows once that draft is here. */
  let waitsForClosing = false;
  let disposed = false;
  let frame: HTMLDivElement | undefined;
  let noteField: HTMLTextAreaElement | undefined;
  onCleanup(() => {
    disposed = true;
    loadGeneration++;
  });

  const delivery = createMemo(() => replyBoxDelivery(props.messages));
  /** Another send holds the conversation's one reply place: type locally, create the next draft after it left. */
  const hold = () => justSent() || delivery()?.kind === "hold";
  const scheduled = () => {
    const current = delivery();
    return current?.kind === "scheduled" ? current : null;
  };
  /** The message a new reply answers: the newest one that can be answered. */
  const sourceMessage = () =>
    props.messages.findLast((message) => !message.delivery || messageDeliveryAllowsResponses(message.delivery.state)) ??
    props.messages.at(-1) ??
    null;

  const mountedSourceId = () => {
    const current = mount();
    return current?.kind === "draft" ? current.draft.sourceMessageId : current?.seed.sourceMessageId;
  };
  const mountedSource = () => props.messages.find((message) => message.id === mountedSourceId());
  const canReplyAll = (source = mountedSource()) =>
    source && source.id !== sourceMessage()?.id
      ? deriveReplyRecipients(source, "reply_all", props.identities).cc.length > 0
      : props.canReplyAll;
  const verifiedIdentity = (message: MailWorkspaceMessage): string | null => {
    const derived = deriveReplyIdentityId(message, props.identities);
    if (derived) return derived;
    const verified = props.identities.filter((identity) => identity.status === "verified");
    return (verified.find((identity) => identity.isDefault) ?? verified[0])?.id ?? null;
  };

  const prepareSeed = async (
    intent: MailReplyMailMode,
    message: MailWorkspaceMessage,
    withText: boolean,
    quoted = false,
  ): Promise<MailDraftSeed> => {
    const senderIdentityId = verifiedIdentity(message);
    if (!senderIdentityId) throw new NoVerifiedSender();
    const leavesAttachmentsOut = forwardLeavesAttachmentsOut(intent, message);
    const response = await apiClient.mailboxes[":mailboxId"]["draft-seeds"].$post({
      param: { mailboxId: props.mailboxId },
      json: {
        origin: {
          kind: "compose",
          input: {
            senderIdentityId,
            to: [],
            cc: [],
            bcc: [],
            subject:
              intent === "forward" ? forwardSubject(message.subject || props.subject) : replySubject(message.subject || props.subject),
            // A fresh forward carries the forwarded text; text typed before the switch stays the only text.
            body: intent === "forward" && !withText ? forwardMessageBody(message, props.dateConfig, locale()) : "",
            conversationId: props.conversationId,
            intent,
            // A reply quotes the message it answers, collapsed under the signature; × leaves it out. A reply that starts
            // with a quoted selection carries that instead.
            quoteSource: intent === "forward" || quoted ? null : { locale: locale(), timeZone: props.dateConfig.timeZone ?? "UTC" },
            sourceMessageId: message.id,
            // Without its whole message, Mail may not know all attachments yet: the server then says why the forward waits.
            includeSourceAttachments:
              intent === "forward" &&
              !leavesAttachmentsOut &&
              (message.attachments.length > 0 || (message.attachmentsState === "loading" && !message.security?.linksDisabled)),
          },
        },
      },
    });
    if (!response.ok) throw new Error(await readApiError(response, t().loadFailed));
    return response.json();
  };

  type LoadedDraft = { draft: MailDraft; uploads: UnfinishedDraftUpload[] };
  const readDraft = async (id: string, failed: string): Promise<MailDraft> => {
    const response = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"].$get({
      param: { mailboxId: props.mailboxId, draftId: id },
    });
    if (!response.ok) throw new Error(await readApiError(response, failed));
    return response.json();
  };
  const loadDraft = async (id: string): Promise<LoadedDraft> => {
    const [draft, uploadsResponse] = await endedBy(
      AbortSignal.timeout(ANSWER_MS),
      Promise.all([
        readDraft(id, t().loadFailed),
        apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["attachment-uploads"].$get({
          param: { mailboxId: props.mailboxId, draftId: id },
        }),
      ]),
    );
    const uploads = uploadsResponse.ok ? await uploadsResponse.json() : [];
    return { draft, uploads: uploads.map(({ id, filename, byteLength, receivedBytes }) => ({ id, filename, byteLength, receivedBytes })) };
  };

  const firstWords = () => (firstField() ? (first?.value.trim() ?? "") : "");
  /** Something else takes the place. First words wait beside it as a copy to restore, never mixed in by themselves. */
  const endQuickStart = () => {
    const words = firstWords();
    if (words) keepMeanwhile(words);
    quickStart = false;
    setWaiting(false);
    setFirstField(false);
  };
  /** The way of answering that the editor has now; the choice on display follows it, except over a note. */
  const showMailMode = (next: MailReplyMailMode) => {
    setMailMode(next);
    if (mode() !== "note") setMode(next);
  };
  /** Mounts the composer for a draft or a fresh seed; a newer request replaces an older one still loading. */
  const load = async (
    target:
      | { kind: "draft"; id: string; known?: LoadedDraft }
      | {
          kind: "seed";
          intent: MailReplyMailMode;
          message: MailWorkspaceMessage;
          withText: boolean;
          quoted?: boolean;
          prepared?: MailDraftSeed;
          text?: string;
        },
    /** `keep`: the open editor stays until the new one is there, so the caret never leaves the reply. */
    options: { autofocus?: boolean; selection?: DraftTextSelection; unfinished?: UnfinishedRecipients; keep?: boolean } = {},
  ): Promise<boolean> => {
    const generation = ++loadGeneration;
    loading = true;
    batch(() => {
      if (target.kind === "draft") {
        // Whoever is in the middle of the first words must not write on in the draft, which can go to other people.
        if (firstField()) options = { ...options, autofocus: !firstWords() && wantsToWrite() };
        endQuickStart();
      } else {
        setWaiting(false);
        if (quickStart) firstReply = { message: target.message, intent: target.intent };
        props.frame?.answers?.({ message: target.message, intent: target.intent });
      }
      if (!options.keep) {
        setControls(null);
        setMount(null);
      }
      setLoadError(null);
      setNoSender(false);
    });
    try {
      // Draft data is independent of the editor bundle and mailbox signature choices.
      const editor = loadComposerParts(props.mailboxId);
      if (target.kind === "draft") {
        const [parts, loaded] = await Promise.all([editor, target.known ?? loadDraft(target.id)]);
        if (disposed || generation !== loadGeneration) return false;
        // A window of this tab took the draft meanwhile, such as after a reload: the box offers it back instead.
        if (draftWindowOpen(loaded.draft.id)) {
          holdForWindow(loaded.draft.id);
          return false;
        }
        const intent = loaded.draft.intent;
        batch(() => {
          if (isMailReplyMailMode(intent)) showMailMode(intent);
          if (returned() === loaded.draft.id) setReturned(null);
          const source = props.messages.find((message) => message.id === loaded.draft.sourceMessageId);
          props.frame?.answers?.(source && isMailReplyMailMode(intent) ? { message: source, intent } : null);
          setDraftId(loaded.draft.id);
          setConsolidated(loaded.draft.consolidatedCount ?? 0);
          setMount({
            key: ++mountKey,
            kind: "draft",
            ...loaded,
            parts,
            autofocus: Boolean(options.autofocus),
            selection: options.selection,
            unfinished: options.unfinished,
          });
        });
        // Text kept from a held place meets a draft now: it waits as a copy to restore, never mixed in by itself.
        const buffered = storedText("pending");
        if (buffered.trim()) {
          storeText("pending", "");
          keepMeanwhile(buffered.trim());
        }
        return true;
      }
      const [parts, seed] = await Promise.all([
        editor,
        target.prepared ?? prepareSeed(target.intent, target.message, target.withText, target.quoted),
      ]);
      while (firstField() && performance.now() < wordUntil && !disposed && generation === loadGeneration)
        await new Promise((resolve) => setTimeout(resolve, 50));
      if (disposed || generation !== loadGeneration) return false;
      // The field hands over to this editor; without one, the quick start ends here.
      if (!firstField()) quickStart = false;
      // Read before the composer mounts: text typed while an earlier send held the place.
      const buffered = storedText("pending");
      batch(() => {
        showMailMode(target.intent);
        setDraftId(null);
        setConsolidated(0);
        setMount({
          key: ++mountKey,
          kind: "seed",
          seed,
          parts,
          autofocus: Boolean(options.autofocus) && !firstField(),
          text: target.text,
          selection: options.selection,
          unfinished: options.unfinished,
        });
      });
      // Text typed while an earlier send held the place comes back into the fresh seed, also after navigation.
      if (buffered.trim()) setPending({ kind: "append", text: buffered });
      return true;
    } catch (error) {
      // Reading the draft again never takes the open text away.
      if (disposed || generation !== loadGeneration || options.keep) return false;
      batch(() => {
        setControls(null);
        setMount(null);
        if (error instanceof NoVerifiedSender) setNoSender(true);
        else setLoadError(error instanceof Error && !noAnswer(error) ? error.message : t().loadFailed);
      });
      return false;
    } finally {
      if (generation === loadGeneration) loading = false;
    }
  };

  /** The box's place: the reply draft where one exists, a fresh seed otherwise; never while scheduled or detached. */
  const settle = (options: { autofocus?: boolean; saved?: string | null } = {}) => {
    if (disposed || detachedId() !== null || scheduled() || justSent() || switching()) return;
    const listed = replyDraft()?.id ?? options.saved;
    // The one that is offered waits until the person opens it: the place is for what they turned to instead.
    const existing = listed === returned() ? null : listed;
    // After a reload the draft can stand in a window of this tab again: the box then offers to bring it back.
    if (existing && draftWindowOpen(existing)) return void holdForWindow(existing);
    if (existing && !gone.has(existing)) return void load({ kind: "draft", id: existing }, options);
    const message = sourceMessage();
    if (message) void load({ kind: "seed", intent: mailMode(), message, withText: false }, options);
  };

  // The browser loads the box after hydration; the server renders its placeholder at the same height.
  onMount(() => {
    if (storedNote) writeSummary = props.frame?.summaryWriter?.();
    if (storedNote || storedText("pending") || meanwhile().length) props.frame?.reveal?.();
    const closing = closingReply(props.mailboxId, props.conversationId);
    if (!closing) {
      const nothingWritten = !storedNote && !storedText("pending") && !meanwhile().length && !replyDraft() && !delivery();
      quickStart = nothingWritten && Boolean(props.frame?.afterText?.applies());
      return quickStart && !props.frame?.afterText?.opened() ? void setWaiting(true) : settle();
    }
    // This conversation's reply closed during its first save: show that draft, not an empty reply beside it.
    props.frame?.reveal?.();
    loading = true;
    waitsForClosing = true;
    const generation = loadGeneration;
    void closing.then((saved) => {
      if (disposed) return;
      waitsForClosing = false;
      // Another reply, such as one that Undo brought back, came into the place meanwhile.
      if (generation !== loadGeneration) return;
      loading = false;
      settle({ saved });
    });
  });
  const endWait = () => {
    if (!untrack(waiting)) return;
    setWaiting(false);
    untrack(settle);
  };
  createEffect(() => {
    if (!waiting()) return;
    const limit = setTimeout(endWait, TEXT_WAIT_MS);
    onCleanup(() => clearTimeout(limit));
  });
  createEffect(() => {
    const after = props.frame?.afterText;
    if (!waiting() || !after) return;
    if (!after.applies()) return endWait();
    if (!after.textStands()) return;
    // The next frame draws the text at its height; idle time comes after it.
    let cancel = () => {};
    const drawn = requestAnimationFrame(() => {
      cancel = whenBrowserIdle(endWait, TEXT_WAIT_MS);
    });
    onCleanup(() => {
      cancelAnimationFrame(drawn);
      cancel();
    });
  });
  /** The person writes in the open reply, or uses it: a field, a menu or a dialog of it. */
  const writesHere = () =>
    Boolean(controls()?.changed() || controls()?.inUse()) ||
    firstField() ||
    Boolean(frame?.querySelector('[data-mail-reply-box="mail"] [aria-haspopup][aria-expanded="true"]')) ||
    Boolean(frame?.querySelector('[data-mail-reply-box="mail"]')?.contains(document.activeElement));
  /** The conversation has a reply draft that this box did not open: it replaces an editor nobody uses, and no other one. */
  const meetDraft = () => {
    const existing = replyDraft()?.id;
    if (mount()?.kind !== "seed" || !existing || gone.has(existing) || existing === draftId() || existing === returned()) return;
    if (writesHere() || mode() === "note") setReturned(existing);
    else settle();
  };
  // A colleague's new reply draft replaces an untouched seed; a scheduled send ends and the box fills again.
  createEffect(
    on(
      () => [replyDraft()?.id ?? null, scheduled()?.submissionId ?? null, hold()] as const,
      () => {
        const current = untrack(mount);
        // A reply that is scheduled now takes the whole place, the first field too.
        if (untrack(scheduled)) untrack(endQuickStart);
        if (untrack(switching) || untrack(detachedId) !== null) return;
        if (!current) return void untrack(() => (loading || loadError() || noSender() ? undefined : settle()));
        if (!untrack(scheduled)) untrack(meetDraft);
      },
      { defer: true },
    ),
  );

  /** Puts the caret into a plain field at once: a phone opens its keyboard only for a focus set within the tap. */
  const writeAtOnce = () => {
    if (firstField()) return first?.focus({ preventScroll: true });
    wordUntil = 0;
    setFirstField(true);
    if (!first) return;
    first.focus({ preventScroll: true });
    const composing = (event: Event) => {
      const data = event instanceof InputEvent || event instanceof CompositionEvent ? event.data : null;
      // Dictation and swiped words come in pieces that the phone still corrects.
      const unfinished = event.type !== "compositionend" && ((event instanceof InputEvent && event.isComposing) || (data?.length ?? 0) > 1);
      wordUntil = unfinished ? performance.now() + WORD_WAIT_MS : 0;
    };
    first.addEventListener("input", composing);
    first.addEventListener("compositionend", composing);
  };
  /** The person who asked for the reply still wants to write in it, unless they went to another place to write or choose. */
  const wantsToWrite = () => {
    const active = document.activeElement;
    const place = active === first ? null : active?.closest(OTHER_PLACE);
    return mode() !== "note" && (!place || place.contains(frame ?? null));
  };
  /** The same while an editor here gives way to the next one: its fields go with it. */
  const staysInReply = () => mode() !== "note" && (wantsToWrite() || Boolean(frame?.contains(document.activeElement)));
  // The second tap of a double tap on Reply, Forward or Internal note lands on the ways to answer, which stand there now.
  // It chooses nothing, and the caret stays where the person writes. Only the tap that opened the box counts, and only
  // until something is typed: a press after that is meant.
  let openingTap: MouseEvent | undefined;
  const tappedTwice = (event: MouseEvent) => {
    if (!frame?.getClientRects().length) openingTap = event;
    if (!openingTap || openingTap === event || event.detail === 0) return;
    const modes = event.target instanceof Element && event.target.closest(".mail-reply-modes");
    const apart = Math.hypot(event.clientX - openingTap.clientX, event.clientY - openingTap.clientY);
    const twice = event.timeStamp - openingTap.timeStamp <= DOUBLE_TAP_MS && apart <= DOUBLE_TAP_PX;
    if (!twice || !modes || !frame?.contains(modes)) return;
    event.preventDefault();
    event.stopPropagation();
    if (mode() === "note") noteField?.focus({ preventScroll: true });
    else if (windowIntent() || !wantsToWrite()) return;
    else if (firstField()) first?.focus({ preventScroll: true });
    else controls()?.focusText();
  };
  const typedSince = () => {
    openingTap = undefined;
  };
  onMount(() => {
    document.addEventListener("click", tappedTwice, true);
    document.addEventListener("input", typedSince, true);
    document.addEventListener("keydown", typedSince, true);
    onCleanup(() => {
      document.removeEventListener("click", tappedTwice, true);
      document.removeEventListener("input", typedSince, true);
      document.removeEventListener("keydown", typedSince, true);
    });
  });
  // Until the editor stands, a tap or the Tab key moves the focus off the field, to a button that was not meant. A tap in
  // the box brings it back, and so does the first letter typed, which would be a shortcut or lost there.
  createEffect(() => {
    if (!firstField()) return;
    const box = frame;
    const tapped = () => {
      if (wantsToWrite() && !loadError() && !noSender()) first?.focus({ preventScroll: true });
    };
    const typed = (event: KeyboardEvent) => {
      if (document.activeElement === first || !wantsToWrite()) return;
      if (event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey || event.altKey) return;
      event.stopImmediatePropagation();
      first?.focus({ preventScroll: true });
    };
    box?.addEventListener("click", tapped);
    window.addEventListener("keydown", typed, true);
    onCleanup(() => {
      box?.removeEventListener("click", tapped);
      window.removeEventListener("keydown", typed, true);
    });
  });
  // The editor stands: it takes the text, the caret and the focus over in one step, so no key falls between the two.
  createEffect(() => {
    if (!firstField() || !controls()?.ready()) return;
    untrack(() => {
      const writing = wantsToWrite();
      if (first) controls()?.takeOver(first, writing);
      if (pending()?.kind === "focus") setPending(null);
      // The signature is still on its way: the editor keeps the field's room, so the message below does not move twice.
      const height = (box: string) => frame?.querySelector<HTMLElement>(`[data-mail-reply-box="${box}"]`)?.offsetHeight ?? 0;
      const text = frame?.querySelector<HTMLElement>('[data-mail-reply-box="mail"] [data-mail-compose-body]');
      const missing = height("first") - height("mail");
      if (text && missing > 0) text.style.minHeight = `${text.offsetHeight + missing}px`;
      setFirstField(false);
      quickStart = false;
    });
  });

  /** Reply, Reply all or Forward during the quick start. Words in the field stay with their message. */
  const answerFirst = (intent: MailReplyMailMode, options: Parameters<MailReplyBoxApi["open"]>[1] = {}) => {
    const message = options.message ?? firstReply?.message ?? sourceMessage();
    if (!message) return;
    const words = firstWords();
    if (words && firstReply && message.id !== firstReply.message.id) {
      setMode(firstReply.intent);
      setSwitchError(t().differentSource);
      return;
    }
    const prepared = (loading || mount()) && message.id === firstReply?.message.id && intent === firstReply?.intent;
    setSwitchError(null);
    setMode(intent);
    setWindowIntent(options.window ? intent : undefined);
    if (!options.window && props.frame?.afterText?.applies()) writeAtOnce();
    const quote = intent !== "forward" ? options.quote : undefined;
    if (prepared && !quote) return;
    void load(
      { kind: "seed", intent, message, withText: Boolean(quote || words), quoted: Boolean(quote) },
      { autofocus: !options.window },
    ).then((loaded) => {
      if (loaded && quote) setPending({ kind: "quote", text: quote });
    });
  };
  /** The quick start goes on: nobody has an editor yet, and the field stands or may open. */
  const startsQuick = () => quickStart && (firstField() || Boolean(props.frame?.afterText?.applies()));

  // Work for the next draft runs once it takes input: append text, send at a time, or put the caret in the text.
  createEffect(() => {
    const action = pending();
    const current = controls();
    if (!action || !current || !current.ready()) return;
    setPending(null);
    untrack(() => {
      if (action.kind === "append" || action.kind === "quote") {
        // The reader's "Quote selection" quotes in the text; the whole original then stays out.
        if (action.kind === "quote") current.quoteText(action.text);
        else current.appendText(action.text);
        current.focusText();
      } else if (action.kind === "sendAt") current.sendAt(action.at);
      else current.focusText();
    });
  });

  /** Takes what was typed into the seed (and the buffer kept for it); the seed then never becomes a draft. */
  const takeTypedText = (): string | null => {
    const current = controls();
    const mounted = mount();
    if (!current || mounted?.kind !== "seed" || draftId()) return null;
    const text = current.changed() ? current.text().trim() : "";
    current.forgetLocal();
    storeText("pending", "");
    return text || null;
  };

  /** A request that came before the draft it has to be compared with. A later choice of the person replaces it. */
  let afterLoad: Parameters<MailReplyBoxApi["open"]> | undefined;

  const openDraft = (id: string, options: { selection?: DraftTextSelection; autofocus?: boolean } = {}) => {
    afterLoad = undefined;
    endChange();
    gone.delete(id);
    // Text typed while the last reply waited to send becomes a copy to restore, never mixed in by itself.
    const typed = takeTypedText();
    if (typed) keepMeanwhile(typed);
    batch(() => {
      setDetachedId(null);
      setJustSent(false);
      if (mode() === "note") setMode(mailMode());
    });
    void load({ kind: "draft", id }, { autofocus: true, ...options });
  };
  /** Reply or Note asked for beside a scheduled send. It counts if the draft of that send comes back right after it. */
  let besideScheduled: { request: Parameters<MailReplyBoxApi["open"]>; at: number } | undefined;
  /**
   * Every draft that an answer of the server brings comes in here: after Undo and Cancel sending, in the toast and at the
   * message, a recovery draft, a saved copy. It opens if the person has done nothing since they asked for it. Otherwise
   * (`written`) the note or reply they turned to stays or comes, and a notice offers the draft.
   */
  const receiveDraft = (id: string, written: boolean): "opened" | "offered" => {
    if (written && scheduled() && besideScheduled && performance.now() - besideScheduled.at < ANSWER_MS)
      afterLoad = besideScheduled.request;
    // Nothing can be written beside a scheduled send: who wrote elsewhere only keeps the caret there.
    if (!written || (scheduled() && mode() !== "note" && !afterLoad)) {
      openDraft(id, { autofocus: !written });
      return "opened";
    }
    gone.delete(id);
    if (id !== draftId()) setReturned(id);
    props.frame?.reveal?.();
    // Right after Send no editor stands here and none loads yet. Once one may, `settle` prepares it beside the offer.
    if (!mount() && !loading) settle();
    return "offered";
  };

  let menuGone = () => {};
  onCleanup(() => menuGone());
  /** Keeps the caret in the reply. A menu's sheet on a phone holds the focus until it closes, then gives it to its button. */
  const resumeWriting = () => {
    menuGone();
    controls()?.resume();
    if (!document.activeElement?.closest("[role=menu]")) return;
    const moved = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.closest("[role=menu]")) return;
      menuGone();
      if (wantsToWrite()) controls()?.resume();
    };
    document.addEventListener("focusin", moved);
    menuGone = () => document.removeEventListener("focusin", moved);
  };

  /** The way of answering that was chosen last. A change that is on its way goes on to it. */
  let chosen = mailMode();
  /**
   * A change that Mail asked the server for without an answer. The server can still carry it out while the draft has this
   * revision, so it stays known until the draft was read with another one. `content` is all the server had of the reply.
   */
  const [lost, setLost] = createSignal<{ draftId: string; intent: MailReplyMailMode; revision: number; content: string } | null>(null);
  const lostHere = () => {
    const change = lost();
    return change && change.draftId === draftId() ? change : null;
  };
  /**
   * The server has replaced the live document of the open reply, so that change went through after all. Who gets the reply
   * is open until the person chooses: the editor stays as it is and takes no letters, which would reach nobody.
   */
  const undecided = createMemo(() => {
    const change = lostHere();
    const open = controls();
    return Boolean(change && open?.ended() && open.content() === change.content);
  });
  /** Ends the wait for a seed nobody wants any more. The server keeps nothing of it. */
  let dropSeed = () => {};
  /** A change that runs: what it waits for ends after ten seconds altogether, and at once when another reply comes. */
  type Change = {
    answered: <T>(step: Promise<T>) => Promise<T>;
    limit: AbortSignal;
    /** The reply has left its place, or the change was ended. */
    over: (from: Mount) => boolean;
    /** The server has every letter of the open reply, and its lease is given back. */
    saved: boolean;
  };
  let running: AbortController | undefined;
  onCleanup(() => running?.abort());
  /** A change belongs to the reply it was started in. Another one that takes the place gets neither its lock nor its error. */
  const endChange = () => {
    running?.abort();
    running = undefined;
    batch(() => {
      setSwitching(false);
      setSwitchError(null);
    });
  };

  /**
   * Takes one step towards the chosen way of answering. Resolves with the editor that stands then, or with null once
   * something else took its place; rejects when the reply stays as it was.
   */
  const changeReply = async (current: Mount, focus: boolean, change: Change): Promise<Mount | null> => {
    const { answered } = change;
    const replaced = () => change.over(current);
    const next = chosen;
    if (current.kind === "seed" && !draftId()) {
      // A first save on its way decides what the seed is: a draft it creates changes on the server, not as a second seed.
      const settled = () => answered(controls()?.settleMaterialization() ?? Promise.resolve());
      await settled();
      const message = mountedSource() ?? sourceMessage();
      if (replaced() || !message) return null;
      if (draftId()) return current;
      const typed = () => (controls()?.changed() && controls()?.text().trim() ? controls()?.text() : undefined);
      const dropped = new AbortController();
      dropSeed = () => dropped.abort();
      const seed = await endedBy(AbortSignal.any([dropped.signal, change.limit]), prepareSeed(next, message, Boolean(typed()))).catch(
        (error: unknown) => {
          if (dropped.signal.aborted) return null;
          throw error;
        },
      );
      // The save of the last letters may have begun meanwhile and created the draft after all.
      if (seed && !replaced()) await settled();
      if (replaced()) return null;
      if (!seed || draftId()) return current;
      const text = typed();
      const selection = text ? controls()?.selection() : undefined;
      const unfinished = controls()?.unfinishedRecipients();
      takeTypedText();
      const target = { kind: "seed", intent: next, message, withText: Boolean(text), prepared: seed, text } as const;
      if (await load(target, { autofocus: focus, selection, unfinished })) return mount();
      if (text) storeText("pending", text);
      return null;
    }
    const id = draftId();
    if (!id) return null;
    // The change is the server's: save and give back the lease first, then show what the server made of it.
    if (!change.saved) {
      const ready = await answered(controls()?.handBack() ?? Promise.resolve(false)).catch((error: unknown) => {
        // The lost change comes through right now and ends the live document. The server has every letter then.
        if (undecided()) return true;
        throw error;
      });
      if (replaced() || !ready) return null;
      change.saved = true;
    }
    let draft = await answered(readDraft(id, t().modeSwitchFailed));
    let refused: Error | undefined;
    /** The lost change that the server can still carry out. Any change of the draft rules it out. */
    const late = () => {
      const change = lostHere();
      return change?.revision === draft.revision ? change : null;
    };
    while (!refused && (draft.intent !== chosen || late())) {
      const before = late();
      // Asking for what the draft is already changes nothing, and the lost change could still come. So it is asked for
      // once more first, and the way back follows.
      const intent = before && draft.intent === chosen ? before.intent : chosen;
      const asked = draft.revision;
      setLost({ draftId: id, intent, revision: asked, content: controls()?.content() ?? "" });
      const changed = await answered(
        apiClient.mailboxes[":mailboxId"].drafts[":draftId"].intent.$post({
          param: { mailboxId: props.mailboxId, draftId: id },
          json: { intent, expectedRevision: asked },
        }),
      );
      if (replaced()) return null;
      if (changed.ok) {
        draft = await answered(changed.json());
        setLost(null);
      } else {
        const reason = new Error(await answered(readApiError(changed, t().modeSwitchFailed)));
        // A server error can come from a gateway that stopped waiting: the change may still go through.
        if (changed.status < 500) setLost(before);
        // Only the server knows who gets the reply now, so the draft is read again.
        draft = await answered(readDraft(id, t().modeSwitchFailed));
        // The way goes on if the draft was faster, such as with a colleague's letters or with the lost change: the last
        // choice counts for the draft as it is now. It also goes on if the person has chosen another way meanwhile.
        if (draft.revision === asked && (before || intent === chosen)) refused = reason;
      }
    }
    if (!late()) setLost(null);
    if (replaced() || !(await showChanged(draft, focus))) return null;
    change.saved = false;
    if (refused && mailMode() !== chosen) throw refused;
    return mount();
  };
  /** The open reply as the server has it now takes the place of its editor, with the caret and half an address where they stand. */
  const showChanged = (draft: MailDraft, focus: boolean) =>
    load(
      { kind: "draft", id: draft.id, known: { draft, uploads: controls()?.unfinishedUploads() ?? [] } },
      {
        autofocus: focus && staysInReply(),
        selection: controls()?.selection(),
        unfinished: controls()?.unfinishedRecipients(),
        keep: true,
      },
    );

  /** The open reply takes no letters: who gets it is being changed, or open until the person chooses. */
  const changing = () => (switching() ? "running" : undecided() && "open");
  /**
   * What went wrong with the last change. An undecided reply always says so, because only the person can go on. The notice
   * of the draft itself is enough alone: it says the same, or what became of a change that Mail did not answer.
   */
  const changeFailed = () => {
    const reason = switchError();
    if (changing() === "open") return reason ?? t().modeSwitchUnanswered;
    const trouble = controls()?.trouble();
    return trouble && (reason === trouble || reason === t().modeSwitchUnanswered) ? null : reason;
  };
  // Until the reply is decided, a letter pressed beside it is none of the page's shortcuts: one of them is Reply.
  createEffect(() => {
    if (!changing()) return;
    const typed = (event: KeyboardEvent) => {
      if (event.key.length !== 1 || event.key === " " || event.ctrlKey || event.metaKey || event.altKey || !wantsToWrite()) return;
      event.stopImmediatePropagation();
      controls()?.resume();
    };
    window.addEventListener("keydown", typed, true);
    onCleanup(() => window.removeEventListener("keydown", typed, true));
  });

  /**
   * Changes the open reply between Reply, Reply all, and Forward; the text and the caret stay. Who gets it is open until
   * the server has answered, so the editor takes no letters until then, and the last choice counts. After ten seconds
   * without an answer the reply stays as it is, and nothing changes it by itself: the next choice, also of the way that is
   * shown, asks the server what became of it.
   */
  const switchMailMode = async (next: MailReplyMailMode, focus = true): Promise<void> => {
    chosen = next;
    if (switching()) return dropSeed();
    const begun = mount();
    if (!begun || (next === mailMode() && !lostHere())) {
      if (focus) setPending({ kind: "focus" });
      return;
    }
    const own = new AbortController();
    running = own;
    const limit = AbortSignal.any([own.signal, AbortSignal.timeout(ANSWER_MS)]);
    const change: Change = {
      answered: (step) => endedBy(limit, step),
      limit,
      over: (from) => disposed || running !== own || mount() !== from,
      saved: undecided(),
    };
    batch(() => {
      setSwitching(true);
      setSwitchError(null);
    });
    // The keys pressed meanwhile belong to the reply, not to a button or a shortcut of the page.
    if (focus) resumeWriting();
    let failure: unknown;
    try {
      let current: Mount | null = begun;
      do current = await changeReply(current, focus, change);
      while (current && !change.over(current) && (chosen !== mailMode() || change.saved));
    } catch (error) {
      failure = error;
    }
    // Another reply took the place meanwhile, or the box closed: nothing of this change is left to say.
    if (disposed || running !== own) return;
    running = undefined;
    const open = mount();
    batch(() => {
      if (failure !== undefined)
        setSwitchError(
          noAnswer(failure)
            ? t().modeSwitchUnanswered
            : failure instanceof Error && !(failure instanceof NoVerifiedSender)
              ? failure.message
              : t().modeSwitchFailed,
        );
      setSwitching(false);
    });
    if (loading) return;
    if (open) {
      showMailMode(mailMode());
      if (focus && open === begun && wantsToWrite()) resumeWriting();
      meetDraft();
    } else if (!loadError() && !noSender())
      // A discard that won while the change waited left the box empty; it fills again like after any discard.
      settle();
  };

  let writeSummary: ((body: string) => Promise<void>) | undefined;
  let retrySummary = false;
  const enterNote = () => {
    afterLoad = undefined;
    setWindowIntent(undefined);
    if (mode() === "note") return noteField?.focus();
    writeSummary = props.frame?.summaryWriter?.();
    retrySummary = false;
    // The classic box reserves its height. In the thread a note only needs room for its own text.
    const composer = frame?.querySelector<HTMLElement>("[data-mail-reply-box='mail']");
    batch(() => {
      setNoteMinHeight(props.frame ? null : (composer?.offsetHeight ?? null));
      setMode("note");
      setNoteError(null);
    });
    endWait();
    // The reply draft stays as it is: saved, its lease free for colleagues while the note is written.
    void controls()?.release();
    queueMicrotask(() => noteField?.focus());
  };

  const chooseMode = (next: MailReplyMode) => {
    turnToWriting();
    afterLoad = undefined;
    setWindowIntent(undefined);
    if (next === "note") return enterNote();
    if (startsQuick()) return answerFirst(next);
    setMode(next);
    void switchMailMode(next);
  };

  /** Both internal actions leave the reply draft intact and never send a message. */
  const saveNote = async (asSummary = false) => {
    // A note is only ever saved from note mode; mail modes never create a comment.
    if (mode() !== "note" || noteSaving()) return;
    const body = noteText().trim();
    if (!body) return;
    setNoteSaving(true);
    setNoteError(null);
    try {
      retrySummary = asSummary;
      if (asSummary) {
        if (!writeSummary) throw new Error(t().noteSaveFailed);
        await writeSummary(body);
      } else await props.createNote(body, t().noteSaveFailed);
      if (disposed) return;
      storeText("note", "");
      batch(() => {
        setNoteText("");
        setNoteMinHeight(null);
        setMode(mailMode());
      });
      if (!asSummary) announce(t().noteSaved);
      setPending({ kind: "focus" });
    } catch (error) {
      if (disposed) return;
      // The browser's own network message is not in the person's language.
      const offline = typeof navigator !== "undefined" && !navigator.onLine;
      setNoteError(
        offline
          ? t().noteOffline
          : error instanceof TypeError
            ? t().noteSaveFailed
            : error instanceof Error
              ? error.message
              : t().noteSaveFailed,
      );
    } finally {
      if (!disposed) setNoteSaving(false);
    }
  };

  const updateNote = (value: string) => {
    setNoteText(value);
    setNoteError(null);
    storeText("note", value);
  };

  // Notes are local Markdown. They never enter the mail editor, its undo stack or its Yjs document.
  const formatNote = (command: "bold" | "italic" | "bulletList" | "link") => {
    const field = noteField;
    if (!field || noteSaving()) return;
    const { selectionStart: start, selectionEnd: end } = field;
    const selected = field.value.slice(start, end);
    const prefix = command === "bold" ? "**" : command === "italic" ? "*" : command === "link" ? "[" : "- ";
    const suffix = command === "link" ? "]()" : command === "bulletList" ? "" : prefix;
    const replacement = prefix + (command === "bulletList" ? selected.replaceAll("\n", "\n- ") : selected) + suffix;
    if (field.value.length - (end - start) + replacement.length > field.maxLength) return;
    field.setRangeText(replacement, start, end);
    updateNote(field.value);
    field.focus();
    if (command === "link" && selected) field.setSelectionRange(end + 3, end + 3);
    else field.setSelectionRange(start + prefix.length, start + replacement.length - suffix.length);
  };

  // Wait for this intent's seed and editor before handing it to the existing window manager.
  const [windowIntent, setWindowIntent] = createSignal<MailReplyMailMode>();
  createEffect(() => {
    const requested = windowIntent();
    if (!requested) return;
    if (loadError() || noSender() || switchError() || mode() === "note" || detachedId() || scheduled())
      return void setWindowIntent(undefined);
    const current = controls();
    if (switching() || !current?.ready()) return;
    if (mailMode() !== requested) return void setWindowIntent(undefined);
    setWindowIntent(undefined);
    untrack(() => current.detach?.());
  });
  const api: MailReplyBoxApi = {
    open: (requested, options = {}) => {
      afterLoad = undefined;
      // Without a verified sender, Reply says why and leads an administrator to the setting that fixes it.
      if (requested !== "note" && !props.identities.some((identity) => identity.status === "verified"))
        return props.onExplainSenderUnavailable();
      if (detachedId())
        return void bringBack().then(() => {
          if (!disposed && !detachedId() && requested === "note") enterNote();
        });
      if (requested === "note") return enterNote();
      const intent = requested === "reply_all" && !canReplyAll(options.message) ? "reply" : requested;
      if (startsQuick()) return answerFirst(intent, options);
      // A quote goes into the reply as typed text; a forward brings its own forwarded text.
      const quote = intent !== "forward" ? options.quote : undefined;
      setWindowIntent(undefined);
      const current = mount();
      const message = options.message;
      if (!current && scheduled()) besideScheduled = { request: [requested, options], at: performance.now() };
      // The list of drafts does not say which message a draft answers, nor does a reply that was just sent say what comes
      // after it: compare once the next editor is here.
      if (!current && (waitsForClosing || justSent() || replyDraft() || draftId())) {
        afterLoad = [requested, options];
        if (!loading) settle({ autofocus: !options.window });
        return;
      }
      // Resolve the source before opening the window. An existing draft keeps its recipients.
      const source = message ?? sourceMessage();
      const replaceSeed =
        current?.kind === "seed" &&
        !draftId() &&
        message &&
        message.id !== current.seed.sourceMessageId &&
        !controls()?.changed() &&
        !controls()?.inUse();
      if (message && current && !replaceSeed && message.id !== mountedSourceId()) {
        setMode(mailMode());
        setSwitchError(t().differentSource);
        return;
      }
      // Only the box's own choice turns a draft into another kind. An action beside a message must not: a reply that is
      // already there, perhaps an old or a colleague's one, never becomes a forward to other people, nor the reverse.
      if ((current ? current.kind === "draft" : replyDraft()) && (intent === "forward") !== (mailMode() === "forward")) {
        setMode(mailMode());
        setSwitchError(intent === "forward" ? t().replyDraftOpen : t().forwardDraftOpen);
        return;
      }
      setSwitchError(null);
      setMode(intent);
      const changeWhileLoading = !current && !replyDraft() && !scheduled() && !justSent() && (message || intent !== mailMode());
      if (source && (replaceSeed || changeWhileLoading)) {
        void load(
          { kind: "seed", intent, message: source, withText: Boolean(quote), quoted: Boolean(quote) },
          { autofocus: !options.window },
        ).then((loaded) => {
          if (loaded && quote) setPending({ kind: "quote", text: quote });
        });
        if (options.window) setWindowIntent(intent);
        return;
      }
      if (switching() || lostHere() || intent !== mailMode()) {
        void switchMailMode(intent, !options.window).then(() => {
          if (quote) setPending({ kind: "quote", text: quote });
        });
        if (options.window) setWindowIntent(intent);
        return;
      }
      if (options.window) setWindowIntent(intent);
      setPending(quote ? { kind: "quote", text: quote } : { kind: "focus" });
      if (!current && !loading) settle({ autofocus: true });
    },
    openDraft: (id, written = false) => (written ? void receiveDraft(id, true) : openDraft(id)),
  };
  /** During the quick start the next try prepares the same reply again, unless a draft has come meanwhile. */
  const tryAgain = () => {
    if (!startsQuick() || !firstReply || replyDraft()) return settle();
    answerFirst(firstReply.intent, { message: firstReply.message, window: windowIntent() !== undefined });
  };
  createEffect(
    on(mount, (current) => {
      // The draft can be gone by now. Then a new reply to the newest message stands here, and the request still counts.
      if (current && afterLoad) api.open(...afterLoad);
    }),
  );
  watchWriting();
  props.register({
    open: (...request) => {
      turnToWriting();
      api.open(...request);
    },
    openDraft: (id, written) => {
      if (disposed) return;
      if (!written) turnToWriting();
      api.openDraft(id, written);
    },
  });

  /** Takes the draft back from its window into the box; from a large window with the caret where it stood. */
  let bringingBack = false;
  const bringBack = async (selection?: DraftTextSelection) => {
    const id = detachedId();
    if (!id || bringingBack) return;
    bringingBack = true;
    try {
      // A window that keeps the draft (a failed save, an upload still running) keeps it; the box does not open a
      // second editor beside it.
      const recalled = await recallDraftWindow(id);
      if (disposed || (!recalled && draftWindowOpen(id))) return;
      withdrawReturn?.();
      withdrawReturn = undefined;
      props.frame?.reveal?.();
      openDraft(id, { selection });
    } finally {
      bringingBack = false;
    }
  };
  /** While a large window holds this box's draft, making it smaller brings the draft back here. */
  let withdrawReturn: (() => void) | undefined;
  onCleanup(() => withdrawReturn?.());
  const holdForWindow = (id: string) => {
    batch(() => {
      endQuickStart();
      setControls(null);
      setMount(null);
      setDetachedId(id);
    });
    withdrawReturn?.();
    withdrawReturn = registerReplyBoxReturn(id, (selection) => void bringBack(selection));
  };
  // The windows of this tab come back after a reload, possibly after the box loaded: an untouched box steps aside.
  createEffect(
    on(
      () => {
        const id = replyDraft()?.id;
        return id && draftWindowOpen(id) ? id : null;
      },
      (id) => {
        if (!id || untrack(detachedId) !== null) return;
        const current = untrack(mount);
        if (current?.kind === "draft" && current.draft.id === id && !untrack(controls)?.changed()) holdForWindow(id);
      },
      { defer: true },
    ),
  );
  // A window closed by itself (sent, discarded, or just closed): the box fills again with the conversation's draft.
  createEffect(
    on(
      detached,
      (now, before) => {
        if (before && !now && untrack(detachedId)) {
          withdrawReturn?.();
          withdrawReturn = undefined;
          setDetachedId(null);
          if (!untrack(mount)) settle();
        }
      },
      { defer: true },
    ),
  );

  const acknowledge = async () => {
    const id = draftId();
    if (!id) return;
    const response = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"].consolidation.acknowledge.$post({
      param: { mailboxId: props.mailboxId, draftId: id },
    });
    if (!response.ok) return void prompts.error(await readApiError(response, t().acknowledgeFailed));
    setConsolidated(0);
  };

  /** Takes a send back; the draft of it comes in by the one rule for every returned draft. */
  const bringDeliveryBack = async (submissionId: string, failed: string): Promise<"opened" | "offered" | null> => {
    const wt = mailComposeWindowMessages.resolve([locale()]).t;
    try {
      const { draftId: id, written } = await takeDeliveryBack({
        mailboxId: props.mailboxId,
        submissionId,
        failed,
        unanswered: wt.reopenUnanswered,
      });
      return disposed ? null : receiveDraft(id, written);
    } finally {
      if (!disposed) void props.onReconcile().catch(() => undefined);
    }
  };
  /** Cancels the scheduled send; the draft comes back into the box, optionally to be scheduled again at a new time. */
  const cancelScheduled = async (then?: { at: string }) => {
    const current = scheduled();
    if (!current || scheduledBusy()) return;
    setScheduledBusy(true);
    try {
      const back = await bringDeliveryBack(current.submissionId, t().cancelScheduledFailed);
      if (then && back === "opened") setPending({ kind: "sendAt", at: then.at });
    } catch (error) {
      if (!disposed) void prompts.error(error instanceof Error ? error.message : t().cancelScheduledFailed);
    } finally {
      if (!disposed) setScheduledBusy(false);
    }
  };
  /** Undo of a send, or Change of a scheduled one, from its toast: the draft comes back into this box. */
  const reopenDelivery = async (submissionId: string) => {
    const wt = mailComposeWindowMessages.resolve([locale()]).t;
    try {
      await bringDeliveryBack(submissionId, wt.reopenFailed);
    } catch (error) {
      // Also for somebody who has left the conversation: the message they wanted to hold back may go out.
      toast.error(error instanceof Error ? error.message : wt.reopenFailed, { title: wt.reopenFailedTitle });
    }
  };
  const changeScheduledTime = async () => {
    const dialog = await importOnDemand(() => import("./MailScheduleDialog"));
    const at = dialog && (await dialog.chooseScheduledSendTime(props.dateConfig));
    if (at && !disposed) await cancelScheduled({ at });
  };

  const modeLabel = (value: MailReplyMode) =>
    value === "reply" ? t().modeReply : value === "reply_all" ? t().modeReplyAll : value === "forward" ? t().modeForward : t().modeNote;
  const modeIcon = (value: MailReplyMode) =>
    value === "reply"
      ? "ti-arrow-back-up"
      : value === "reply_all"
        ? "ti-arrow-back-up-double"
        : value === "forward"
          ? "ti-arrow-forward-up"
          : "ti-note";
  const modeItems = (): DropdownItem[] => [
    {
      items: (["reply", "reply_all", "forward"] as const)
        .filter((value) => value !== "reply_all" || canReplyAll())
        .map((value) => ({
          label: modeLabel(value),
          icon: `ti ${modeIcon(value)}`,
          choice: "radio" as const,
          checked: () => mode() === value,
          disabled: switching(),
          action: () => chooseMode(value),
        })),
    },
    {
      items: [
        {
          label: t().modeNote,
          icon: "ti ti-note",
          choice: "radio" as const,
          checked: () => mode() === "note",
          trailing: <span class="text-xs text-dimmed">{t().modeNoteHint}</span>,
          action: () => chooseMode("note"),
        },
      ],
    },
  ];
  const ModeMenu = () => (
    <Dropdown.Root position="bottom-left" width="17rem" items={modeItems()}>
      <Dropdown.Trigger
        appearance="plain"
        type="button"
        class="mail-reply-box-mode"
        data-mail-reply-mode={mode()}
        aria-label={t().changeMode({ mode: modeLabel(mode()) })}
        disabled={switching()}
      >
        <i class={`ti ${modeIcon(mode())}`} aria-hidden="true" />
        <Show when={mode() === "note"}>
          <span class="mail-reply-box-mode-label">{t().modeNote}</span>
        </Show>
        <i class="ti ti-chevron-down mail-reply-box-mode-chevron" aria-hidden="true" />
      </Dropdown.Trigger>
    </Dropdown.Root>
  );

  // A forward of a message whose links a policy turns off goes without its attachments: one line in the box says so.
  const attachmentsLeftOut = () => forwardLeavesAttachmentsOut(mailMode(), mountedSource() ?? sourceMessage());
  /** Where the editor cannot offer the returned draft itself: it holds a draft of its own, or none stands here. */
  const ReturnedDraft = () => (
    <Show when={occupiedBy()}>
      {(id) => (
        <div class="mail-reply-box-line" role="status" data-mail-reply-returned>
          <i class="ti ti-arrow-back-up" aria-hidden="true" />
          <span class="min-w-0 flex-1">{t().returnedDraft}</span>
          <Button variant="ghost" size="xs" type="button" onClick={() => openDraft(id())}>
            {t().openReturnedDraft}
          </Button>
        </div>
      )}
    </Show>
  );
  const Banner = () => (
    <>
      <Show when={draftId()}>
        <ReturnedDraft />
      </Show>
      <Show when={attachmentsLeftOut()}>
        <div class="mail-reply-box-line" role="status" data-mail-reply-attachments-left-out>
          <i class="ti ti-paperclip" aria-hidden="true" />
          <span class="min-w-0 flex-1">{t().attachmentsLeftOut}</span>
        </div>
      </Show>
      <Show when={consolidated() > 0}>
        <div class="mail-reply-box-line" role="status" data-mail-reply-consolidated>
          <i class="ti ti-info-circle" aria-hidden="true" />
          <span class="min-w-0 flex-1">{t().consolidated({ count: consolidated() + 1 })}</span>
          <Button variant="ghost" size="xs" type="button" onClick={() => void acknowledge()}>
            {t().understood}
          </Button>
        </div>
      </Show>
      <Show when={changeFailed()}>
        {(reason) => (
          <div class="mail-reply-box-line" data-tone="danger" role="alert" data-mail-reply-switch-failed>
            <i class="ti ti-alert-triangle" aria-hidden="true" />
            <span class="min-w-0 flex-1">
              {t().modeSwitchFailed} {reason() === t().modeSwitchFailed ? "" : reason()}
            </span>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              onClick={() => (undecided() ? void switchMailMode(chosen) : setSwitchError(null))}
            >
              {undecided() ? t().retry : t().understood}
            </Button>
          </div>
        )}
      </Show>
      <For each={meanwhile()}>
        {(text, index) => (
          <div class="mail-reply-box-line" role="status" data-mail-reply-meanwhile>
            <i class="ti ti-history" aria-hidden="true" />
            <span class="min-w-0 flex-1 truncate" title={text}>
              {t().meanwhile} „{text}“
            </span>
            <Button
              variant="ghost"
              size="xs"
              type="button"
              disabled={!controls()?.ready()}
              onClick={() => {
                setPending({ kind: "append", text });
                dropMeanwhile(index());
              }}
            >
              {t().restoreChanges}
            </Button>
            <Button variant="ghost" size="xs" type="button" onClick={() => dropMeanwhile(index())}>
              {t().discardChanges}
            </Button>
          </div>
        )}
      </For>
    </>
  );

  const method: MailReplyFrameChoice & { icon: () => string } = {
    icon: () => modeIcon(mode()).replace(/^ti-/, ""),
    label: () => t().changeMode({ mode: modeLabel(mode()) }),
    value: mode,
    unsettled: () => Boolean(lostHere()) && mode() !== "note",
    // The same modes as the v1 menu: Reply all only when someone else was addressed, the note with its hint.
    options: () =>
      frameModes
        .filter((value) => value !== "reply_all" || canReplyAll())
        .map((value) => ({
          label: modeLabel(value),
          value,
          icon: modeIcon(value).replace(/^ti-/, ""),
          ...(value === "note" ? { meta: t().modeNoteHint } : {}),
        })),
    choose: (value) => {
      const next = frameModes.find((candidate) => candidate === value);
      if (next) chooseMode(next);
    },
    disabled: switching,
  };
  const host = (current: Mount): MailComposerHost => ({
    fresh: false,
    fullscreen: () => false,
    toggleFullscreen: () => undefined,
    initialSelection: current.selection,
    register: (next) => setControls(next),
    messageSource: props.messageSource,
    leave: (outcome) => {
      if (current.key !== untrack(mount)?.key) return;
      setControls(null);
      const id = untrack(draftId);
      if (outcome === "moved") {
        batch(() => {
          setDetachedId(id);
          setMount(null);
        });
        return;
      }
      if (id && (outcome === "sent" || outcome === "discarded")) gone.add(id);
      // The place is free: a draft that was only offered so far may take it.
      setReturned(null);
      setSwitchError(null);
      if (outcome === "discarded") storeText("pending", "");
      batch(() => {
        setMount(null);
        setDraftId(null);
        setConsolidated(0);
        if (outcome === "sent") setJustSent(true);
      });
      // The sent message or the removed draft shows from the server's state; the empty box follows it. A reply that came
      // into the place before, such as by Undo, is open already: it keeps its editor.
      const generation = loadGeneration;
      void props
        .onReconcile()
        .catch(() => undefined)
        .finally(() => {
          if (disposed || generation !== loadGeneration) return;
          setJustSent(false);
          settle({ autofocus: outcome !== "closed" && wantsToWrite() });
        });
    },
    openDraft: api.openDraft,
    delivered: (delivery) =>
      showDeliveryToast(delivery, {
        locale: locale(),
        dateConfig: props.dateConfig,
        reopen: (submissionId) => void reopenDelivery(submissionId),
      }),
    box: {
      modeMenu: () => <ModeMenu />,
      banner: () => <Banner />,
      frame: props.frame && {
        ...props.frame,
        mode: method,
      },
      suspended: () => mode() === "note",
      holdCreate: hold,
      occupiedBy,
      changing,
      text: current.kind === "seed" ? current.text : undefined,
      unfinished: current.unfinished,
      autofocus: current.autofocus,
      materialized: (draft) => {
        // The buffered text is in the draft now. This also runs when the draft is created on the way out.
        storeText("pending", "");
        if (!disposed) setDraftId(draft.id);
      },
      closing: (saved) =>
        keepClosingReply(
          props.mailboxId,
          props.conversationId,
          saved.then((draft) => draft?.id ?? null),
        ),
      buffer: (text) => storeText("pending", text),
      detach: (id, large) => {
        if (current.key !== untrack(mount)?.key) return;
        holdForWindow(id);
        if (!large) props.frame?.fold?.();
        openDraftWindow(
          id,
          large
            ? {
                mailboxId: props.mailboxId,
                large: true,
                origin: "reply-box",
                selection: large.selection,
                loaded: { ...current.parts, draft: large.draft, uploads: large.uploads },
              }
            : { mailboxId: props.mailboxId },
        );
      },
    },
  });

  const audience = () => (props.customerName ? t().noteAudience({ name: props.customerName }) : t().noteAudienceUnknown);
  // Mod+Enter in the note saves the note. It never reaches a send: the draft is inert, and its Send refuses while
  // suspended.
  const noteKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || isComposingKey(event)) return;
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) void saveNote(props.frame?.summary?.() ?? false);
  };

  return (
    <div
      ref={frame}
      class="mail-reply-box-frame"
      data-mail-reply-box-frame
      data-mode={mode()}
      data-summary={mode() === "note" && props.frame?.summary?.() ? "" : undefined}
      data-presentation={props.frame ? "frame" : undefined}
    >
      <Show when={scheduled() && detachedId() === null}>
        <section class="mail-reply-box mail-reply-box-state" data-mail-reply-box="scheduled" aria-label={t().boxLabel}>
          <i class="ti ti-clock" aria-hidden="true" />
          <span class="min-w-0 flex-1" role="status">
            {t().scheduledFor({ value: dates.formatDateTime(scheduled()!.scheduledAt, props.dateConfig) })}
          </span>
          <Button variant="ghost" size="sm" type="button" disabled={scheduledBusy()} onClick={() => void changeScheduledTime()}>
            {t().changeTime}
          </Button>
          <Button variant="secondary" size="sm" type="button" loading={scheduledBusy()} onClick={() => void cancelScheduled()}>
            {t().cancelAndEdit}
          </Button>
        </section>
      </Show>
      <Show when={detachedId() !== null && !scheduled()}>
        <section class="mail-reply-box mail-reply-box-state" data-mail-reply-box="detached" aria-label={t().boxLabel}>
          <i class="ti ti-app-window" aria-hidden="true" />
          <span class="min-w-0 flex-1" role="status">
            {t().detached}
          </span>
          <Button variant="secondary" size="sm" type="button" onClick={() => void bringBack()}>
            {t().bringBack}
          </Button>
        </section>
        <ReturnedDraft />
      </Show>
      <Show when={!scheduled() && detachedId() === null}>
        <Show when={props.frame?.modes && !noSender() && !loadError()}>
          <div class="mail-reply-modes">
            {props.frame?.modes?.({
              method,
              mailLabel: () => modeLabel(mailMode()),
              mailIcon: () => modeIcon(mailMode()).replace(/^ti-/, ""),
              note: () => mode() === "note",
              write: () => chooseMode(mailMode()),
              annotate: enterNote,
            })}
          </div>
        </Show>
        <Show when={firstField()}>
          <div data-mail-reply-box="first" hidden={mode() === "note"}>
            {/* Plain on purpose, like the editor package's own field while its editor loads: it never comes from the server. */}
            {props.frame?.afterText?.around(
              <>
                <Banner />
                <textarea ref={first} rows={1} aria-label={composerText().messageBody} placeholder={props.frame.placeholder()} />
              </>,
            )}
          </div>
        </Show>
        <Show
          when={mount()}
          keyed
          fallback={
            <Show when={mode() !== "note" && (!firstField() || loadError() || noSender())}>
              <Show when={loadError() || noSender()}>
                <ReturnedDraft />
              </Show>
              <Show
                when={!props.frame?.pending || loadError() || noSender()}
                fallback={
                  <div data-mail-reply-box="pending" aria-busy="true">
                    {props.frame?.pending?.()}
                  </div>
                }
              >
                <Show
                  when={noSender() && props.frame?.blocked}
                  fallback={
                    <section
                      class="mail-reply-box mail-reply-box-pending"
                      data-mail-reply-box="pending"
                      aria-label={t().boxLabel}
                      aria-busy={!loadError() && !noSender()}
                    >
                      <Show
                        when={loadError() || noSender()}
                        fallback={
                          <div class="mail-reply-box-skeleton" aria-hidden="true">
                            <span />
                            <span />
                            <span />
                          </div>
                        }
                      >
                        <Placeholder
                          state="error"
                          variant="inline"
                          class="my-auto"
                          description={noSender() ? t().noSender : (loadError() ?? t().loadFailed)}
                          inlineAction={{
                            label: t().retry,
                            onClick: () => (noSender() ? props.onExplainSenderUnavailable() : tryAgain()),
                          }}
                        />
                      </Show>
                    </section>
                  }
                >
                  {(blocked) => <div data-mail-reply-box="blocked">{blocked()()}</div>}
                </Show>
              </Show>
            </Show>
          }
        >
          {(current) => (
            <current.parts.Composer
              host={host(current)}
              mailboxId={props.mailboxId}
              mailboxRecipientSuggestions={props.mailboxRecipientSuggestions}
              currentActor={{ kind: "user", id: props.currentUserId }}
              identities={props.identities}
              signatures={current.parts.signatures}
              {...(current.kind === "draft"
                ? { initialDraft: current.draft, unfinishedUploads: current.uploads }
                : { initialSeed: current.seed })}
              initialPanes={createDefaultMailComposerPanesLayout()}
              returnHref={props.returnHref}
              dateConfig={props.dateConfig}
              canShareAttachments={props.canAdmin}
              canManageMailbox={props.canAdmin}
              canCreateMessage={props.canCreateMessage}
              currentUserEmail={props.currentUserEmail}
              calendarIntegrationAvailable={props.calendarIntegrationAvailable}
              liveDictation={props.liveDictation}
            />
          )}
        </Show>
        <Show when={mode() === "note"}>
          <section
            class="mail-reply-box mail-reply-box-note"
            data-mail-reply-box="note"
            data-note-failed={noteError() ? "" : undefined}
            aria-label={t().modeNote}
            style={noteMinHeight() ? { "min-height": `${noteMinHeight()}px` } : undefined}
            onKeyDown={noteKeyDown}
          >
            <header class="mail-reply-box-head mail-reply-box-note-head">
              <Show when={!props.frame?.modes || noSender() || loadError()}>
                <ModeMenu />
              </Show>
              <span class="mail-reply-box-note-audience">{props.frame?.teamOnly?.() ?? audience()}</span>
              <span class="mail-note-badge mail-reply-box-note-badge">
                <i class="ti ti-note" aria-hidden="true" />
                {t().noteBadge}
              </span>
            </header>
            <Show when={occupiedBy()}>
              {(id) => (
                <div class="mail-inline-draft-notice" data-tone="neutral" role="status">
                  <span class="min-w-0 flex-1">{composerText().replyDraftOccupiedLocal}</span>
                  <Button variant="secondary" size="sm" type="button" onClick={() => openDraft(id())}>
                    {composerText().openExistingReplyDraft}
                  </Button>
                </div>
              )}
            </Show>
            <TextInput
              multiline
              lines={3}
              class="mail-reply-box-note-text"
              ref={(element: HTMLInputElement | HTMLTextAreaElement) => {
                if (element.tagName === "TEXTAREA") noteField = element as HTMLTextAreaElement;
              }}
              aria-label={props.frame?.summary?.() ? props.frame?.summaryLabel?.() : t().modeNote}
              placeholder={props.frame?.summary?.() ? props.frame?.summaryPlaceholder?.() : t().notePlaceholder}
              maxLength={50_000}
              value={noteText}
              onValueChange={updateNote}
              disabled={noteSaving()}
            />
            <Show when={!props.frame}>
              <div class="mail-reply-box-space" aria-hidden="true" onClick={() => noteField?.focus()} />
            </Show>
            <Show
              when={noteError()}
              fallback={
                <footer class="mail-reply-box-foot mail-reply-box-note-foot">
                  <Show
                    when={props.frame?.noteActions}
                    fallback={
                      <>
                        <Button
                          type="button"
                          size="sm"
                          class="mail-reply-box-note-save"
                          data-mail-note-save
                          loading={noteSaving()}
                          disabled={!noteText().trim()}
                          onClick={() => void saveNote()}
                        >
                          <i class="ti ti-lock" aria-hidden="true" />
                          {t().noteSave}
                        </Button>
                        <span class="mail-reply-box-status" role="status">
                          {t().noteDraftKept}
                        </span>
                      </>
                    }
                  >
                    {(actions) =>
                      actions()({
                        disabled: () => !noteText().trim(),
                        busy: noteSaving,
                        save: () => void saveNote(),
                        summarize: () => void saveNote(true),
                        format: formatNote,
                        discard: () => {
                          if (!disposed && !noteSaving()) {
                            updateNote("");
                            chooseMode(mailMode());
                          }
                        },
                      })
                    }
                  </Show>
                </footer>
              }
            >
              {(reason) => (
                <footer class="mail-reply-box-foot mail-reply-box-note-foot" data-tone="danger" role="alert" data-mail-note-failed>
                  <i class="ti ti-alert-triangle" aria-hidden="true" />
                  <span class="mail-reply-box-failure">
                    <strong>{t().noteNotSavedLead}</strong> {reason()}
                  </span>
                  <Button type="button" size="sm" data-mail-note-retry loading={noteSaving()} onClick={() => void saveNote(retrySummary)}>
                    {t().noteRetry}
                  </Button>
                </footer>
              )}
            </Show>
          </section>
        </Show>
      </Show>
    </div>
  );
}
