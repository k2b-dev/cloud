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
import { readApiError } from "./api-response";
import type { MailComposerHost, MailInlineDraftControls } from "./MailComposer";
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
    }
  | { key: number; kind: "seed"; seed: MailDraftSeed; parts: ComposerParts; autofocus: boolean };

/** Work the box hands to the next mounted draft once it takes input. */
type PendingAction = { kind: "append" | "quote"; text: string } | { kind: "sendAt"; at: string } | { kind: "focus" };

class NoVerifiedSender extends Error {}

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
  openDraft: (draftId: string) => void;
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
  /** On a phone the text of the message comes first; the editor nobody sees yet is set up after it. */
  const [waiting, setWaiting] = createSignal(false);
  /** The plain field that takes the focus and the first words within the tap on Reply, until the editor stands. */
  const [firstField, setFirstField] = createSignal(false);
  let first: HTMLTextAreaElement | undefined;
  /** Until when the first field keeps an unfinished word; an input method would write a word cut off there twice. */
  let wordUntil = 0;
  /** The draft id the mounted composer writes, also after its seed became a draft. */
  const [draftId, setDraftId] = createSignal<string | null>(null);
  // Drafts that left this box (sent or discarded here); the list may name them until its next refresh.
  const gone = new Set<string>();
  let mountKey = 0;
  let loadGeneration = 0;
  /** The composer saved and released its draft for the running mode switch. */
  let releasedForSwitch = false;
  /** A load is on its way; a state change meanwhile must not start a second one that would replace it. */
  let loading = false;
  /** The conversation's earlier box still saves its reply; what is asked of this one follows once that draft is here. */
  let waitsForClosing = false;
  /** Drafts the server was asked to give back: Undo after sending, or a cancelled schedule. */
  let draftsAsked = 0;
  /** Counts what the person chose here, so a late answer can tell that it is about an older choice. */
  let choices = 0;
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

  const loadDraft = async (id: string, known?: MailDraft): Promise<{ draft: MailDraft; uploads: UnfinishedDraftUpload[] }> => {
    const param = { mailboxId: props.mailboxId, draftId: id };
    const [draftResponse, uploadsResponse] = await Promise.all([
      known ? null : apiClient.mailboxes[":mailboxId"].drafts[":draftId"].$get({ param }),
      apiClient.mailboxes[":mailboxId"].drafts[":draftId"]["attachment-uploads"].$get({ param }),
    ]);
    if (draftResponse && !draftResponse.ok) throw new Error(await readApiError(draftResponse, t().loadFailed));
    const draft = draftResponse ? await draftResponse.json() : known!;
    const uploads = uploadsResponse.ok ? await uploadsResponse.json() : [];
    return { draft, uploads: uploads.map(({ id, filename, byteLength, receivedBytes }) => ({ id, filename, byteLength, receivedBytes })) };
  };

  type LoadTarget =
    | { kind: "draft"; id: string; known?: MailDraft }
    | {
        kind: "seed";
        intent: MailReplyMailMode;
        message: MailWorkspaceMessage;
        withText: boolean;
        /** The selected words this reply starts with. */
        quote?: string;
        prepared?: MailDraftSeed;
      };
  /** What was loaded last, for the next try and for the first words, which answer the same message. */
  let asked: LoadTarget | undefined;
  /** The first words of a reply and the message they answer. Only the field has them until the editor takes them. */
  const firstWords = () => {
    const text = firstField() ? first?.value.trim() : "";
    return text && asked?.kind === "seed" ? { text, message: asked.message } : null;
  };
  /** A draft takes the field's place: its words wait beside the draft as a copy to restore, never mixed in by themselves. */
  const setFirstWordsAside = () => {
    const words = firstWords();
    if (words) keepMeanwhile(words.text);
    setFirstField(false);
  };
  /** Mounts the composer for a draft or a fresh seed; a newer request replaces an older one still loading. */
  const load = async (target: LoadTarget, options: { autofocus?: boolean; selection?: DraftTextSelection } = {}): Promise<boolean> => {
    const generation = ++loadGeneration;
    loading = true;
    batch(() => {
      setWaiting(false);
      if (target.kind === "draft") {
        // Whoever is in the middle of a reply must not write on in the draft, which can go to other people.
        if (firstField()) options = { ...options, autofocus: !firstWords() && wantsToWrite() };
        setFirstWordsAside();
      } else {
        setMailMode(target.intent);
        props.frame?.answers?.({ message: target.message, intent: target.intent });
      }
      setControls(null);
      setMount(null);
      setLoadError(null);
      setNoSender(false);
    });
    asked = target;
    try {
      // Draft data is independent of the editor bundle and mailbox signature choices.
      const editor = loadComposerParts(props.mailboxId);
      if (target.kind === "draft") {
        const [parts, loaded] = await Promise.all([editor, loadDraft(target.id, target.known)]);
        if (disposed || generation !== loadGeneration) return false;
        // A window of this tab took the draft meanwhile, such as after a reload: the box offers it back instead.
        if (draftWindowOpen(loaded.draft.id)) {
          holdForWindow(loaded.draft.id);
          return false;
        }
        const intent = loaded.draft.intent;
        batch(() => {
          if (isMailReplyMailMode(intent)) setMailMode(intent);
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
        target.prepared ?? prepareSeed(target.intent, target.message, target.withText, Boolean(target.quote)),
      ]);
      while (firstField() && performance.now() < wordUntil && !disposed && generation === loadGeneration)
        await new Promise((resolve) => setTimeout(resolve, 50));
      if (disposed || generation !== loadGeneration) return false;
      // Read before the composer mounts: text typed while an earlier send held the place.
      const buffered = storedText("pending");
      batch(() => {
        setDraftId(null);
        setConsolidated(0);
        setMount({ key: ++mountKey, kind: "seed", seed, parts, autofocus: Boolean(options.autofocus) && !firstField() });
      });
      // Text typed while an earlier send held the place comes back into the fresh seed, also after navigation.
      if (buffered.trim()) setPending({ kind: "append", text: buffered });
      return true;
    } catch (error) {
      if (disposed || generation !== loadGeneration) return false;
      if (error instanceof NoVerifiedSender) setNoSender(true);
      else setLoadError(error instanceof Error ? error.message : t().loadFailed);
      return false;
    } finally {
      if (generation === loadGeneration) loading = false;
    }
  };

  /** The box's place: the reply draft where one exists, a fresh seed otherwise; never while scheduled or detached. */
  const settle = (options: { autofocus?: boolean; saved?: string | null } = {}) => {
    if (disposed || detachedId() !== null || scheduled() || justSent() || switching()) return;
    const existing = replyDraft()?.id ?? options.saved;
    // After a reload the draft can stand in a window of this tab again: the box then offers to bring it back.
    if (existing && draftWindowOpen(existing)) return void holdForWindow(existing);
    if (existing && !gone.has(existing)) return void load({ kind: "draft", id: existing }, options);
    const words = firstWords();
    const message = words?.message ?? sourceMessage();
    if (message) void load({ kind: "seed", intent: mailMode(), message, withText: words !== null }, options);
  };

  // The browser loads the box after hydration; the server renders its placeholder at the same height.
  onMount(() => {
    if (storedNote) writeSummary = props.frame?.summaryWriter?.();
    if (storedNote || storedText("pending") || meanwhile().length) props.frame?.reveal?.();
    const closing = closingReply(props.mailboxId, props.conversationId);
    if (!closing) {
      const nothingWritten = !storedNote && !storedText("pending") && !meanwhile().length && !replyDraft();
      if (nothingWritten && props.frame?.afterText?.applies() && !props.frame.afterText.opened()) return setWaiting(true);
      return settle();
    }
    // This conversation's reply closed during its first save: show that draft, not an empty reply beside it.
    props.frame?.reveal?.();
    loading = true;
    waitsForClosing = true;
    void closing.then((saved) => {
      if (disposed) return;
      waitsForClosing = false;
      // A draft that was opened here meanwhile stays.
      if (loadGeneration > 0) {
        if (mount() && afterLoad) api.open(...afterLoad);
        return;
      }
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
  // A colleague's new reply draft replaces an untouched seed; a scheduled send ends and the box fills again.
  createEffect(
    on(
      () => [replyDraft()?.id ?? null, scheduled()?.submissionId ?? null, hold()] as const,
      ([existingId]) => {
        const current = untrack(mount);
        // A reply that is scheduled now takes the whole place, the first field too.
        if (untrack(scheduled)) {
          untrack(setFirstWordsAside);
          if (!draftsAsked) afterLoad = undefined;
        }
        if (untrack(switching) || untrack(detachedId) !== null) return;
        if (!current) return void untrack(() => (loading || loadError() || noSender() ? undefined : settle()));
        if (untrack(scheduled)) return;
        if (current.kind === "seed" && existingId && !gone.has(existingId) && existingId !== untrack(draftId)) {
          // Typing here goes on; its first save meets the occupied place and offers the colleague's draft.
          // The open first field is a started reply too.
          if (!untrack(controls)?.changed() && !untrack(firstField)) settle();
        }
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
    });
  });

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

  /**
   * A choice that waits: for the draft it has to be compared with, or for the change of the same draft that is still on
   * its way. A later choice of the person replaces it.
   */
  let afterLoad: Parameters<MailReplyBoxApi["open"]> | undefined;
  /** What the change of a stored draft that is on its way makes of it. A later choice counts before an editor stands. */
  let wanted: MailReplyMailMode | undefined;
  /** Puts the caret into the editor once it takes input. Text that waits for the editor brings the caret itself. */
  const focusEditor = () => setPending((waiting) => waiting ?? { kind: "focus" });
  /** A draft is on its way into the box. What someone writes before it stands could end up in it, so no field opens. */
  const draftComing = () => waitsForClosing || draftsAsked > 0 || (loading && !mount() && asked?.kind === "draft");

  const openDraft = (id: string, selection?: DraftTextSelection, autofocus = true) => {
    choices++;
    afterLoad = undefined;
    setSwitching(false);
    gone.delete(id);
    // Text typed while the last reply waited to send becomes a copy to restore, never mixed in by itself.
    const typed = takeTypedText();
    if (typed) keepMeanwhile(typed);
    batch(() => {
      setDetachedId(null);
      setJustSent(false);
      if (mode() === "note") setMode(mailMode());
    });
    void load({ kind: "draft", id }, { autofocus, selection });
  };

  /**
   * Switches between Reply, Reply all, and Forward; the text stays. When another reply takes the box before the server
   * has answered, the answer changes nothing, and this returns `false`.
   */
  const switchMailMode = async (next: MailReplyMailMode, focus = true): Promise<boolean> => {
    const current = mount();
    if (!current || next === mailMode() || switching()) {
      if (focus) focusEditor();
      return true;
    }
    wanted = next;
    let generation = loadGeneration;
    const replaced = () => disposed || generation !== loadGeneration;
    const show = (target: LoadTarget) => {
      const shown = load(target, { autofocus: focus });
      generation = loadGeneration;
      return shown;
    };
    setSwitching(true);
    setSwitchError(null);
    // The mode on display goes back to the draft's; a reason, when there is one, shows as one quiet line.
    const stop = (error?: unknown) => {
      if (replaced()) return;
      if (mode() !== "note") setMode(mailMode());
      if (error !== undefined)
        setSwitchError(error instanceof Error && !(error instanceof NoVerifiedSender) ? error.message : t().modeSwitchFailed);
    };
    // A first save on its way decides what the seed is. Until its answer is definite, the seed and its text stay.
    const settled = async (): Promise<boolean> => {
      try {
        await controls()?.settleMaterialization();
        return !replaced();
      } catch (error) {
        stop(error);
        return false;
      }
    };
    try {
      // Wait for a first save on its way, so a draft it creates switches on the server instead of a second seed.
      if (current.kind === "seed" && !(await settled())) return !replaced();
      // A seed whose first save created the draft is that draft now: it switches on the server like any draft.
      if (current.kind === "seed" && !draftId()) {
        const message = mountedSource() ?? sourceMessage();
        if (!message) return true;
        // The seed and its text stay until the new mode's seed exists; a failure leaves both as they were.
        const typedNow = controls()?.changed() ? (controls()?.text().trim() ?? "") : firstWords()?.text;
        let seed: MailDraftSeed;
        try {
          seed = await prepareSeed(next, message, Boolean(typedNow));
        } catch (error) {
          stop(error);
          return !replaced();
        }
        // Typing went on meanwhile; a save it started may have created the draft after all.
        if (!(await settled())) return !replaced();
        if (!draftId()) {
          const typed = takeTypedText();
          const loaded = await show({ kind: "seed", intent: next, message, withText: Boolean(typed), prepared: seed });
          // Without a mounted seed, the text waits in the box's buffer; the next seed brings it back.
          if (typed && loaded) setPending({ kind: "append", text: typed });
          else if (typed) storeText("pending", typed);
          return !replaced();
        }
      }
      // A mode is a structural edit: save and give back the lease first, then switch on the server and show the result.
      const id = draftId() ?? (current.kind === "draft" ? current.draft.id : null);
      if (!id) return true;
      // Another step that owns the draft right now (a discard, a send) wins: the switch stops and changes nothing.
      releasedForSwitch = false;
      await controls()?.collapse({ preserveDraft: true });
      if (replaced()) return false;
      if (!releasedForSwitch) {
        stop();
        return true;
      }
      const param = { mailboxId: props.mailboxId, draftId: id };
      try {
        const latest = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"].$get({ param });
        if (!latest.ok) throw new Error(await readApiError(latest, t().modeSwitchFailed));
        let known = await latest.json();
        if (replaced()) return false;
        let sent: MailReplyMailMode | undefined;
        while (sent !== wanted) {
          sent = wanted;
          const changed = await apiClient.mailboxes[":mailboxId"].drafts[":draftId"].intent.$post({
            param,
            json: { intent: sent, expectedRevision: known.revision },
          });
          if (!changed.ok) throw new Error(await readApiError(changed, t().modeSwitchFailed));
          known = await changed.json();
          if (replaced()) return false;
        }
        await show({ kind: "draft", id, known });
      } catch (error) {
        if (replaced()) return false;
        // The draft comes back as it was, and so does the mode on display; one quiet line names the reason.
        await show({ kind: "draft", id });
        if (replaced()) return false;
        if (mode() !== "note") setMode(mailMode());
        setSwitchError(error instanceof Error ? error.message : t().modeSwitchFailed);
      }
      return !replaced();
    } finally {
      if (!replaced()) {
        setSwitching(false);
        // A discard that won while the switch waited left the box empty; it fills again like after any discard.
        if (!mount() && !loading && !loadError() && !noSender()) settle();
        if (mount() && afterLoad) api.open(...afterLoad);
      }
    }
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
    afterLoad = undefined;
    setWindowIntent(undefined);
    if (next === "note") return enterNote();
    const wasNote = mode() === "note";
    setMode(next);
    if (wasNote && next === mailMode()) return void focusEditor();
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
      focusEditor();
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
      choices++;
      const intent = requested === "reply_all" && !canReplyAll(options.message) ? "reply" : requested;
      // A quote goes into the reply as typed text; a forward brings its own forwarded text.
      const quote = intent !== "forward" ? options.quote : undefined;
      setWindowIntent(undefined);
      const current = mount();
      const message = options.message;
      const words = firstWords();
      // Words in the first field are a started reply: they and their recipient stay, like in the editor.
      if (message && words && message.id !== words.message.id) {
        setMode(mailMode());
        setSwitchError(t().differentSource);
        return;
      }
      // The list of drafts does not say which message a draft answers: compare once the draft itself is here. Until the
      // sent message shows, the box is empty and takes nothing.
      if (draftComing() || (!current && (justSent() || (message && (replyDraft() || draftId()))))) {
        afterLoad = [requested, options];
        // The editor that stands takes the words meanwhile, if it answers the same message.
        if (current && !options.window && (!message || message.id === mountedSourceId())) {
          setMode(mailMode());
          focusEditor();
        }
        if (!current && !loading && !draftsAsked) settle({ autofocus: !options.window });
        return;
      }
      // Resolve the source before opening the window. An existing draft keeps its recipients.
      const source = message ?? words?.message ?? sourceMessage();
      const replaceSeed =
        current?.kind === "seed" && !draftId() && message && message.id !== current.seed.sourceMessageId && !controls()?.changed();
      if (message && current && !replaceSeed && message.id !== mountedSourceId()) {
        setMode(mailMode());
        setSwitchError(t().differentSource);
        return;
      }
      // The same reply is changing already, and the last choice counts.
      if (current && switching() && !replaceSeed) {
        if (current.kind === "draft" || draftId()) {
          // The server may have changed the draft by now, so this choice follows that change. The caret comes with the
          // changed draft. A reply never becomes a forward this way, nor the reverse: `open` says so once the draft stands.
          afterLoad = [requested, options];
          if ((intent === "forward") === (wanted === "forward")) wanted = intent;
          setMode(intent);
          if (!options.window) focusEditor();
          return;
        }
        // Nothing is stored yet: the older answer is not wanted any more, and the editor stays with its words.
        loadGeneration++;
        setSwitching(false);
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
      if (!current && !options.window && source && props.frame?.afterText?.applies() && !replyDraft() && !scheduled() && !justSent())
        writeAtOnce();
      const changeWhileLoading = !current && !replyDraft() && !scheduled() && !justSent() && (message || intent !== mailMode());
      if (source && (replaceSeed || changeWhileLoading)) {
        setSwitching(false);
        void load({ kind: "seed", intent, message: source, withText: Boolean(quote || words), quote }, { autofocus: !options.window }).then(
          (loaded) => {
            if (loaded && quote) setPending({ kind: "quote", text: quote });
          },
        );
        if (options.window) setWindowIntent(intent);
        return;
      }
      if (intent !== mailMode()) {
        void switchMailMode(intent, !options.window).then((stands) => {
          if (stands && quote) setPending({ kind: "quote", text: quote });
        });
        if (options.window) setWindowIntent(intent);
        return;
      }
      if (options.window) setWindowIntent(intent);
      // The first field hands the caret over itself.
      if (quote) setPending({ kind: "quote", text: quote });
      else if (!firstField()) focusEditor();
      if (!current && !loading) settle({ autofocus: true });
    },
    openDraft,
  };
  /** Asks once more for what failed: the same message, answered the same way, not a reply to the newest one. */
  const tryAgain = () => {
    if (asked?.kind !== "seed") return settle();
    api.open(asked.intent, { message: asked.message, quote: asked.quote, window: windowIntent() !== undefined });
  };
  createEffect(
    on(mount, (current) => {
      // The draft can be gone by now. Then a new reply to the newest message stands here, and the request still counts.
      if (current && afterLoad && !untrack(switching)) api.open(...afterLoad);
    }),
  );
  props.register(api);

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
      openDraft(id, selection);
    } finally {
      bringingBack = false;
    }
  };
  /** While a large window holds this box's draft, making it smaller brings the draft back here. */
  let withdrawReturn: (() => void) | undefined;
  onCleanup(() => withdrawReturn?.());
  const holdForWindow = (id: string) => {
    batch(() => {
      setFirstWordsAside();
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

  /**
   * The draft that was asked for is here: it opens, and what the person chose since then is compared with it. `before` is
   * the text of the editor when the draft was asked for.
   */
  const openReturned = (id: string, before: string | undefined) => {
    const editor = mount()?.kind === "seed" && !draftId() ? controls() : null;
    const caretInside = frame?.querySelector('[data-mail-reply-box="mail"]')?.contains(document.activeElement);
    if (editor?.changed() && caretInside && (afterLoad || editor.text() !== before)) {
      // Whoever is writing by now goes on, never in a draft that can go to other people. As with a colleague's draft, the
      // first save meets the occupied place and offers the draft that came back.
      gone.delete(id);
      afterLoad = undefined;
      return;
    }
    const chosen = afterLoad;
    // The choice brings the caret itself once it is clear that the draft answers the same message.
    openDraft(id, undefined, !chosen);
    afterLoad = chosen;
  };
  /** The server has answered. Without a draft, a choice that waited for it counts now. */
  const draftAnswered = () => {
    draftsAsked--;
    if (!disposed && !draftsAsked && !loading && afterLoad) api.open(...afterLoad);
  };

  /** Cancels the scheduled send; the draft comes back into the box, optionally to be scheduled again at a new time. */
  const cancelScheduled = async (then?: { at: string }) => {
    const current = scheduled();
    if (!current || scheduledBusy()) return;
    setScheduledBusy(true);
    const before = controls()?.text();
    draftsAsked++;
    try {
      const response = await apiClient.mailboxes[":mailboxId"]["scheduled-sends"][":scheduledSendId"].cancel.$post({
        param: { mailboxId: props.mailboxId, scheduledSendId: current.submissionId },
        json: { disposition: "draft" },
      });
      if (!response.ok) throw new Error(await readApiError(response, t().cancelScheduledFailed));
      const result = await response.json();
      if (disposed) return;
      if (then) {
        setPending({ kind: "sendAt", at: then.at });
        openDraft(result.draftId);
      } else openReturned(result.draftId, before);
      void props.onReconcile().catch(() => undefined);
    } catch (error) {
      if (!disposed) void prompts.error(error instanceof Error ? error.message : t().cancelScheduledFailed);
    } finally {
      if (!disposed) setScheduledBusy(false);
      draftAnswered();
    }
  };
  /** Undo of a send, or Change of a scheduled one, from its toast: the draft comes back into this box. */
  const reopenDelivery = async (submissionId: string) => {
    const wt = mailComposeWindowMessages.resolve([locale()]).t;
    const before = controls()?.text();
    draftsAsked++;
    try {
      const response = await apiClient.mailboxes[":mailboxId"]["scheduled-sends"][":scheduledSendId"].cancel.$post({
        param: { mailboxId: props.mailboxId, scheduledSendId: submissionId },
        json: { disposition: "draft" },
      });
      if (!response.ok) throw new Error(await readApiError(response, wt.reopenFailed));
      const result = await response.json();
      if (disposed) return;
      openReturned(result.draftId, before);
      void props.onReconcile().catch(() => undefined);
    } catch (error) {
      if (!disposed) toast.error(error instanceof Error ? error.message : wt.reopenFailed, { title: wt.reopenFailedTitle });
    } finally {
      draftAnswered();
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
  const Banner = () => (
    <>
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
      <Show when={switchError()}>
        {(reason) => (
          <div class="mail-reply-box-line" data-tone="danger" role="alert" data-mail-reply-switch-failed>
            <i class="ti ti-alert-triangle" aria-hidden="true" />
            <span class="min-w-0 flex-1">
              {t().modeSwitchFailed} {reason() === t().modeSwitchFailed ? "" : reason()}
            </span>
            <Button variant="ghost" size="xs" type="button" onClick={() => setSwitchError(null)}>
              {t().understood}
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
    initialSelection: current.kind === "draft" ? current.selection : undefined,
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
      // A mode switch saves and releases on purpose; the switch mounts the result itself.
      if (outcome === "closed" && untrack(switching)) {
        releasedForSwitch = true;
        return;
      }
      if (id && (outcome === "sent" || outcome === "discarded")) gone.add(id);
      if (outcome === "discarded") storeText("pending", "");
      batch(() => {
        setMount(null);
        setDraftId(null);
        setConsolidated(0);
        if (outcome === "sent") setJustSent(true);
      });
      // The sent message or the removed draft shows from the server's state; the empty box follows it.
      const left = choices;
      void props
        .onReconcile()
        .catch(() => undefined)
        .finally(() => {
          if (disposed) return;
          setJustSent(false);
          // The reply that the person has chosen since then stays.
          if (left === choices || (!mount() && !loading)) settle({ autofocus: outcome !== "closed" });
        });
    },
    openDraft,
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
      autofocus: current.autofocus,
      materialized: (draft) => {
        // The buffered text is in the draft now. This also runs when the draft is created on the way out.
        storeText("pending", "");
        // A reply that has left the box can still finish its first save.
        if (!disposed && current.key === untrack(mount)?.key) setDraftId(draft.id);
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
                <textarea
                  ref={first}
                  rows={1}
                  aria-label={mailComposerMessages.resolve([locale()]).t.messageBody}
                  placeholder={props.frame.placeholder()}
                />
              </>,
            )}
          </div>
        </Show>
        <Show
          when={mount()}
          keyed
          fallback={
            <Show when={mode() !== "note" && (!firstField() || loadError() || noSender())}>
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
