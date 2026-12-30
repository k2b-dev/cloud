import { chooseFiles, SAVE_FILES_ICON, saveFiles, saveFilesLabel } from "@k2b/cloud/browser/files";
import { importOnDemand } from "@k2b/cloud/browser/reload";
import { type CloudResourceRef, CloudResourceRefSchema } from "@k2b/cloud/contracts/resource-reference";
import type { LinkNavigateEvent } from "@k2b/ssr/nav";
import type { DateContext } from "@k2b/stdlib";
import {
  Button,
  ButtonLink,
  Chat,
  type ChatAttachment,
  type ChatComposerPeople,
  type ChatComposerQuote,
  type ChatComposerReply,
  type ChatMention,
  type DictationSource,
  FileDropTarget,
  IconButtonLink,
  Illustration,
  lightboxRenderers,
  MessageEventGroup,
  MessageEventRow,
  MessageRow,
  type MessageRowOrigin,
  type MessageRowQuote,
  type MessageRowStatus,
  MessageSystemRow,
  PageTitle,
  Placeholder,
  rememberEmoji,
  StatusBadge,
  startsMessageGroup,
  toast,
  useLocale,
  VirtualFeed,
  type VirtualFeedController,
} from "@k2b/ui";
import { createEffect, createMemo, createSignal, type JSX, lazy, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { chatMessages } from "../messages";
import {
  type AttachmentView,
  MAX_ATTACHMENT_BYTES,
  MAX_MESSAGE_ATTACHMENTS,
  MAX_MESSAGE_REFS,
  type Mention,
  withinMessageMutationWindow,
} from "../service/contracts";
import { messagePlainText } from "../system-messages";
import { lightboxItem, rowAttachments } from "./attachment-views";
import ChatDiscussionCard, { type ChatDiscussion } from "./ChatDiscussionCard";
import ChatResourceCards, { type ResourceCards } from "./ChatResourceCards";
import { createMessageDates } from "./chat-message-dates";
import {
  createNextMessage,
  forgetUpload,
  type KeptMessages,
  type NextMessage,
  releaseFiles,
  type Upload,
  uploadOf,
} from "./chat-next-message";
import { EmojiPopover } from "./emoji-popover";
import { followVisualViewport } from "./follow-viewport";
import ThreadMetadata from "./ThreadMetadata";
import type { Thread } from "./threads";

/** One row of the history: a stored message, or one of the reader's own sends that the history does not hold yet. */
export type ChatFeedItem = {
  /** The send's client ID for the reader's own messages sent from this tab, so a row keeps its key once stored. */
  key: string;
  /**
   * An event and a group of events are no messages: they never count as unread and never answer anything. Neither is
   * a discussion about an item, which stands as a card in its place's stream (v2 only).
   */
  kind: "text" | "system" | "event" | "eventGroup" | "discussion";
  /** A discussion's card: where it is now and the way to it. */
  discussion?: ChatDiscussion;
  /** An event's icon. */
  icon?: string;
  /** Optional owning-app path to the passage or resource described by an event. */
  href?: string;
  /** A group of three or more events in a row: its line, and whether its events show below it. */
  group?: { label: string; time: string; expanded: () => boolean; toggle: () => void };
  authorId: string;
  authorName: string;
  body: string;
  at: string;
  own: boolean;
  revision?: number;
  edited?: boolean;
  deleted?: boolean;
  via?: "assistant" | "mcp" | null;
  status?: MessageRowStatus;
  /** Set on a failed send: sends it again with the same client ID. */
  retry?: () => void;
  /** Set on a failed send: removes it, so the sends after it go out. */
  discard?: () => void;
  /** Set on a failed send that can go back into the field instead: its text and quotes, nothing lost. */
  toDraft?: () => void;
  /** Set on a failed send that has its own reason, such as a quote whose code did not load. */
  failure?: { reason: string; action?: { label: string; onSelect: () => void } };
  /** Position and ID of a stored message; a send the history does not hold yet has neither. */
  seq?: number;
  messageId?: string;
  /** Its thread's ID, or null for General; a send the history does not hold yet has its target. */
  thread?: string | null;
  /** The message it answers. */
  quote?: MessageRowQuote;
  /** Passages of other messages it quotes. */
  quotes?: readonly MessageRowQuote[];
  /** The Cloud elements it shares, shown as cards. */
  refs?: readonly CloudResourceRef[];
  /** Its images and documents. */
  attachments?: readonly AttachmentView[];
  /** Its thread, shown under it where several threads mix. */
  origin?: MessageRowOrigin;
};

export type ChatConversationProps = {
  /** Live dictation into the draft; without a source there is no microphone. */
  dictation?: DictationSource;
  /** The chat's own commands at the end of the header, such as its info. */
  actions?: JSX.Element;
  /**
   * A frame of its own names the chat and holds its deeds (Chat on @k2b/ui v2): the conversation then draws no header,
   * and says where "New messages" lies while it is out of view, so the frame shows the way there.
   */
  framed?: { onNewAway: (away: { direction: "above" | "below"; jump: () => void } | null) => void };
  listHref?: string;
  chatId: string;
  title: string;
  resource?: NonNullable<Thread["resource"]>;
  memberCount: number;
  /** The line under the title; the member count by default. */
  subtitle?: string;
  /** The reader turned notifications off for this chat: a crossed bell beside the title. */
  muted?: boolean;
  /** Beside the title, such as the thread picker. */
  titleExtra?: JSX.Element;
  /**
   * The head from a 1800 px window, where the threads stand in their own column: the open thread as the title and its
   * description below, instead of the chat's title and the picker.
   */
  wideTitle?: { title: string; chat: string; subtitle: string };
  /** Where the back button leads below 64 rem; the list by default. */
  backHref?: string;
  /** Each part of a chat keeps its own draft. */
  draftKey?: string;
  /** Replaces the composer, for example where the reader cannot write. */
  composerNotice?: JSX.Element;
  placeholder?: string;
  /** Who the composer writes to, such as a thread; the chat's title by default. */
  target?: string;
  /** The message the draft answers, above the field. */
  reply?: ChatComposerReply;
  /** Passages the draft quotes, above the field. */
  quotes?: readonly ChatComposerQuote[];
  /** "Quote" at text selected in a message; without it, selections offer nothing. */
  onQuote?: (item: ChatFeedItem, text: string) => void;
  /** "Reply" in a message's menu, with `r` and a swipe to the right; without it, messages offer no reply. */
  onReply?: (item: ChatFeedItem) => void;
  /**
   * A stored message's reactions for the reader, read inside the row so a change updates it in place; with `onReact`,
   * the reader adds and removes their own.
   */
  reactions?: (messageId: string) => readonly { emoji: string; count: number; own: boolean }[];
  onReact?: (item: ChatFeedItem, emoji: string, on: boolean) => void;
  onEdit?: (item: ChatFeedItem) => void;
  onDelete?: (item: ChatFeedItem) => void;
  /** The sentence under "Reply" and "Mark unread from here", which names the message's thread. */
  replyHint?: (item: ChatFeedItem) => string;
  unreadHint?: (item: ChatFeedItem) => string;
  items: readonly ChatFeedItem[];
  hasOlder: boolean;
  hasNewer: boolean;
  onLoadOlder: () => Promise<unknown>;
  onLoadNewer: () => Promise<unknown>;
  onLoadNewest: () => Promise<unknown>;
  /** Key of the message a deep link names; the history scrolls to it and highlights it once. */
  focusKey: string | null;
  /** A passage of the `focusKey` message, such as a quoted part, that is tinted instead of the whole message. */
  focusText?: string;
  canWrite: boolean;
  /** One quiet line above the field, such as why the reader cannot write. */
  hint?: JSX.Element;
  notice?: JSX.Element;
  draft: string;
  onDraftChange: (value: string) => void;
  /** A message that could not be sent after its reader had gone to another draft: its text belongs to the draft `key`. */
  onGiveBack?: (key: string, text: string) => void;
  onSend: (
    text: string,
    refs: readonly CloudResourceRef[],
    attachments: readonly AttachmentView[],
    mentions: readonly Mention[],
  ) => boolean | Promise<boolean>;
  /** Uploads one file for the next message; without it, nothing can be attached. */
  onUpload?: (file: File, signal: AbortSignal) => Promise<AttachmentView>;
  /** Deletes an upload the reader removed before sending, so it stops counting toward their unsent files. */
  onDiscard?: (attachmentId: string) => void;
  /** Suggests the people "@" can mention in this chat. */
  people?: ChatComposerPeople;
  /** Reads shared elements for their cards; missing on the server, where cards show their placeholder. */
  cards?: ResourceCards;
  /** "Share a Cloud element" in the composer's add menu: picks one, or null when the reader cancels. */
  onPickResource?: () => Promise<{ ref: CloudResourceRef; title: string; icon?: string } | null>;
  /** The chat shows what the page last knew of it; the server's answer follows. */
  held?: boolean;
  /** Keeps what is attached here while the chat is off the screen without being left. */
  kept?: KeptMessages;
  busy: boolean;
  dateConfig: DateContext;
  now: () => Date;
  /** Unread messages in the other chats, beside a back button that leads to the list, in a slot of fixed width. */
  backCount?: number;
  /** Below 64 rem the chat is a page of its own; its back button returns to the list. */
  onBack: (navigation: LinkNavigateEvent) => void | Promise<void>;
  /** In the panel, which starts at a resource's discussion, the way to the list reads "All chats" instead of back. */
  allChats?: boolean;
  /** Receives the history's controller, for example to follow the end after a send. */
  controller?: (controller: VirtualFeedController) => void;
  /** Key of the first new message when the chat opened; "New messages" stays above it until the chat closes. */
  markerKey: string | null;
  /** A later unread gap can differ from the opening marker or require loading an older snapshot. */
  unreadGap?: { key: string | null; jump: () => void };
  /** The first and last item fully in view, for reporting what the reader has seen. */
  onVisibleChange: (visible: { first: ChatFeedItem; last: ChatFeedItem } | null) => void;
  onMarkUnreadFrom: (item: ChatFeedItem) => void;
  /** "Copy text" in a message's menu. */
  onCopy: (item: ChatFeedItem) => void;
  /** Esc within the chat or with no focused control, unless a field, menu, dialog, tooltip, or light-dismiss popover uses it. */
  onEscape: () => void;
};

/*
 * The Lightbox and its renderers load when a reader opens an attachment, as Chat's other heavy parts do; a failed
 * load offers a reload instead of opening nothing silently.
 */
const QuoteSelection = lazy(async () => (await importOnDemand(() => import("./chat-quote-selection"))) ?? { default: () => null });
// A draft has quotes only after the module that adds them loaded, so its rows are always there to show them.
const ComposerQuotes = lazy(async () => ({
  default: (await importOnDemand(() => import("./chat-quote-selection")))?.ChatComposerQuotes ?? (() => null),
}));
const Lightbox = lazy(async () => (await importOnDemand(() => import("./chat-lightbox"))) ?? { default: () => null });
const ROW_ESTIMATE = 60;
const SYSTEM_ESTIMATE = 36;
const EVENT_ESTIMATE = 26;
const DISCUSSION_ESTIMATE = 100;

/** Header, history, and composer of one open chat. Below 48 rem it covers the visible part of the screen. */
export default function ChatConversation(props: ChatConversationProps): JSX.Element {
  const locale = useLocale();
  const t = () => chatMessages.resolve([locale()]).t;
  const resourceLabel = () => t().openInType({ title: props.resource?.typeTitle ?? "" });
  const resourceKind = () => props.resource?.typeTitle ?? "";
  const resourceStatus = () => props.resource?.status ?? (props.resource?.done ? t().threadsDone : null);
  const messageDates = createMemo(() => createMessageDates({ ...props.dateConfig, locale: locale() }));
  const [emojiTarget, setEmojiTarget] = createSignal<{ anchor: HTMLElement; insert: (text: string) => void }>();
  // Each draft keeps its mentions while the reader looks at another thread; coming back restores the ones whose name
  // still stands where it was in the restored text.
  const draftMentions = new Map<string, readonly ChatMention[]>();
  // A parent that computes the same key again keeps the same draft: only another chat or thread is another message.
  const draftKey = createMemo(() => props.draftKey ?? props.chatId);
  /** Puts the message aside for the way back, or lets go of its files. */
  const leave = (message: NextMessage, discard?: (attachmentId: string) => void) => {
    draftMentions.set(message.key, message.mentions());
    const kept = props.kept?.keep(message);
    if (!kept) releaseFiles(message, discard);
    // A refused chat opens anew, a live one goes on where the reader stood.
    message.place = kept === "behind" ? currentPlace() : undefined;
  };
  // Elements and files belong to the draft they were picked for. The next one has the message that was kept for it, or
  // an empty one; files picked for another thread's draft are not sent there: they are discarded with their chips.
  let shown: NextMessage | undefined;
  const next = createMemo<NextMessage>((previous) => {
    const key = draftKey();
    return untrack(() => {
      if (previous) leave(previous, (attachment) => props.onDiscard?.(attachment));
      const message = props.kept?.take(key) ?? createNextMessage(key);
      if (!message.mentions().length) message.setMentions(draftMentions.get(key) ?? []);
      draftMentions.delete(key);
      message.retry = (id) => runUpload(message, id);
      shown = message;
      return message;
    });
  });
  onCleanup(() => {
    shown = undefined;
    leave(untrack(next));
  });
  const shared = () => next().shared();
  createEffect(
    on(next, (message) => {
      const saved = untrack(message.mentions);
      message.setMentions([]);
      if (saved.length)
        queueMicrotask(() =>
          message.setMentions(saved.filter((mention) => props.draft.slice(mention.start, mention.end) === mention.attachment.name)),
        );
    }),
  );
  const mentionsOf = (list: readonly ChatMention[]): Mention[] =>
    list.flatMap((mention) => {
      const [type, id] = mention.attachment.id.split(":");
      return (type === "user" || type === "service_account") && id
        ? [{ start: mention.start, end: mention.end, principal: { type, id } }]
        : [];
    });
  const pickResource = async () => {
    const message = next();
    // The server takes at most this many elements per message; the reader learns it before picking more.
    if (shared().filter((attachment) => attachment.kind === "resource").length >= MAX_MESSAGE_REFS) {
      toast(t().tooManyResources({ count: MAX_MESSAGE_REFS }), { iconClass: "ti ti-info-circle" });
      return;
    }
    const picked = await props.onPickResource?.();
    if (!picked) return;
    const id = `${picked.ref.type}:${picked.ref.id}`;
    if (message.shared().some((attachment) => attachment.id === id)) return;
    message.setShared((current) => [...current, { id, name: picked.title, kind: "resource", icon: picked.icon, data: picked.ref }]);
  };
  // Files picked for the next message upload at once; a chip shows each one until it is sent or removed.
  const hasUpload = (state: Upload["state"]) => shared().some((chip) => uploadOf(chip)?.state === state);
  // The composer empties its chips before it hands a message over and puts them back if the message is not sent, also
  // when the send is refused at once. A chip that went away is therefore released after the current task, and only
  // when its message is not being handed over.
  const setChips = (list: readonly ChatAttachment[]) => {
    const message = next();
    const kept = new Set(list.map((attachment) => attachment.id));
    const removed = message.shared().filter((attachment) => message.uploads.has(attachment.id) && !kept.has(attachment.id));
    message.setShared(list);
    if (!removed.length) return;
    setTimeout(() => {
      if (message.sending > 0) return;
      // A sent message took its uploads over (they are no longer ours); only a chip removed by hand gives one up.
      for (const attachment of removed) {
        if (!message.uploads.has(attachment.id) || message.shared().some((current) => current.id === attachment.id)) continue;
        forgetUpload(message, attachment.id);
        const view = uploadOf(attachment)?.view;
        if (view) props.onDiscard?.(view.id);
      }
    }, 0);
  };
  /** Puts what could not be sent back into its message, before what was added since, as the composer does in the field. */
  const giveBack = (
    message: NextMessage,
    input: { text: string; attachments: readonly ChatAttachment[]; mentions: readonly ChatMention[] },
    giveBackText: ChatConversationProps["onGiveBack"],
  ) => {
    const shift = input.text.length + 1;
    const mentions = [
      ...input.mentions,
      ...message.mentions().map((mention) => ({ ...mention, start: mention.start + shift, end: mention.end + shift })),
    ];
    giveBackText?.(message.key, input.text);
    message.setMentions(mentions);
    draftMentions.set(message.key, mentions);
    message.setShared((current) => [...input.attachments, ...current]);
  };
  const updateChip = (message: NextMessage, id: string, change: Partial<ChatAttachment>) =>
    message.setShared((current) => current.map((attachment) => (attachment.id === id ? { ...attachment, ...change } : attachment)));
  const runUpload = (message: NextMessage, id: string) => {
    const entry = message.uploads.get(id);
    const upload = props.onUpload;
    if (!entry || !upload) return;
    entry.abort = new AbortController();
    const signal = entry.abort.signal;
    updateChip(message, id, {
      icon: "ti ti-loader-2 animate-spin",
      action: undefined,
      data: { upload: true, state: "pending" } satisfies Upload,
    });
    const retry = t().retry;
    upload(entry.file, signal).then(
      (view) => {
        if (signal.aborted || !message.uploads.has(id)) return;
        updateChip(message, id, { icon: undefined, data: { upload: true, state: "done", view } satisfies Upload });
      },
      () => {
        if (signal.aborted || !message.uploads.has(id)) return;
        updateChip(message, id, {
          icon: "ti ti-alert-circle",
          data: { upload: true, state: "failed" } satisfies Upload,
          action: { id: "retry", label: retry, icon: "ti ti-refresh", onSelect: () => message.retry(id) },
        });
      },
    );
  };
  // read when files arrive, outside any owner: once here, as an owner's memo
  const canWrite = createMemo(() => Boolean(props.canWrite));
  const addFiles = (files: readonly File[]) => {
    if (!props.onUpload || !canWrite()) return;
    const message = next();
    const room = MAX_MESSAGE_ATTACHMENTS - shared().filter((attachment) => uploadOf(attachment)).length;
    if (files.length > room) toast(t().tooManyAttachments, { iconClass: "ti ti-info-circle" });
    const added: ChatAttachment[] = [];
    for (const file of files.slice(0, Math.max(room, 0))) {
      if (file.size > MAX_ATTACHMENT_BYTES) {
        toast(t().attachmentFileTooLarge({ name: file.name }), { iconClass: "ti ti-info-circle" });
        continue;
      }
      const id = `upload:${crypto.randomUUID()}`;
      const image = file.type.startsWith("image/");
      const preview = image ? URL.createObjectURL(file) : undefined;
      message.uploads.set(id, { file, abort: new AbortController(), preview });
      added.push({ id, name: file.name, size: file.size, kind: image ? "image" : "file", previewUrl: preview, alt: file.name });
    }
    if (!added.length) return;
    message.setShared((current) => [...current, ...added]);
    for (const attachment of added) runUpload(message, attachment.id);
  };
  const filesOf = (attachments: readonly ChatAttachment[]) =>
    attachments.flatMap((attachment) => {
      const view = uploadOf(attachment)?.view;
      return view ? [view] : [];
    });
  // A message's attachments, every one of them, open in the Lightbox; it steps through them in the message's order.
  const [lightbox, setLightbox] = createSignal<readonly AttachmentView[]>();
  const [lightboxIndex, setLightboxIndex] = createSignal(0);
  const openAttachment = (item: ChatFeedItem, attachment: AttachmentView) => {
    const attachments = item.attachments ?? [];
    setLightboxIndex(Math.max(attachments.indexOf(attachment), 0));
    setLightbox(attachments);
  };
  const refsOf = (attachments: readonly ChatAttachment[]) =>
    attachments.flatMap((attachment) => {
      const ref = attachment.kind === "resource" ? CloudResourceRefSchema.safeParse(attachment.data) : null;
      return ref?.success ? [ref.data] : [];
    });
  const [recent, setRecent] = createSignal<readonly string[]>([]);
  let frame!: HTMLElement;
  const [feed, setFeed] = createSignal<VirtualFeedController>();

  onMount(() => onCleanup(followVisualViewport(frame)));

  // "Quote" loads with the first selection in this conversation and then follows every selection itself.
  const [quoting, setQuoting] = createSignal(false);
  // A new quote moves the focus to the field, where the answer to it is written.
  const [quoted, setQuoted] = createSignal<number>();
  const addQuote = (item: ChatFeedItem, text: string) => {
    props.onQuote?.(item, text);
    setQuoted((count) => (count ?? 0) + 1);
  };
  // The whole message as a reader sees it, without the code bar or the "edited" mark around its text.
  const quoteMessage = (item: ChatFeedItem) => {
    const text = messagePlainText(item.body);
    if (text) addQuote(item, text);
  };
  onMount(() => {
    const select = () => {
      const selection = document.getSelection();
      if (!props.onQuote || !selection || selection.isCollapsed || !frame.contains(selection.anchorNode)) return;
      document.removeEventListener("selectionchange", select);
      setQuoting(true);
    };
    document.addEventListener("selectionchange", select);
    onCleanup(() => document.removeEventListener("selectionchange", select));
  });

  // A deep link highlights its message once the history holds it; a later page or a live message does not repeat it.
  // An address without a message ends that link, so returning to it in the same chat highlights the message again.
  createEffect(() => {
    const key = props.focusKey;
    const controller = feed();
    const message = next();
    if (!key) message.focused = null;
    if (!key || key === message.focused || !controller || !props.items.some((item) => item.key === key)) return;
    if (controller.scrollToKey(key, { highlight: true, highlightText: untrack(() => props.focusText) })) message.focused = key;
  });

  // Where "New messages" is while it is out of view, so its button points there. Without a marker or with the marker
  // in view there is no button.
  const [visible, setVisible] = createSignal<{ first: ChatFeedItem; last: ChatFeedItem } | null>(null);
  // The link reads its address when pressed, outside any owner: a memo here, so the press makes none.
  const backLink = createMemo(() => props.backHref ?? props.listHref ?? "/app/chat");
  // read by the button that jumps there too, outside any owner: once here, as an owner's memos
  const unreadGap = createMemo(() => props.unreadGap);
  const markerKey = createMemo(() => props.markerKey);
  const markerAway = createMemo(() => {
    const range = visible();
    const gap = unreadGap();
    const key = gap?.key ?? markerKey();
    if (gap && gap.key === null) return "above";
    const marker = key ? props.items.findIndex((item) => item.key === key) : -1;
    if (gap && marker < 0) return "above";
    if (!range || marker < 0) return null;
    return marker < props.items.indexOf(range.first) ? "above" : marker > props.items.indexOf(range.last) ? "below" : null;
  });
  const jumpToNew = () => {
    const gap = unreadGap();
    const key = markerKey();
    if (gap) gap.jump();
    else if (key) feed()?.scrollToKey(key, { align: "start" });
  };
  createEffect(() => {
    const direction = markerAway();
    props.framed?.onNewAway(direction ? { direction, jump: jumpToNew } : null);
  });
  // When the chat opens without showing the marker, it moves there once, unless a deep link leads.
  // Before the server's answer nobody knows where that is. With it, a reader who has scrolled since keeps their place.
  let placed = false;
  let wasHeld = false;
  onCleanup(() => {
    placed = true;
  });
  createEffect(() => {
    const controller = feed();
    markerAway();
    if (next().place) placed = true;
    if (placed || !controller || !visible()) return;
    if (props.held) {
      wasHeld = true;
      return;
    }
    // The same answer sets the line for new messages, in an effect that may run after this one: look when all have run.
    queueMicrotask(() => {
      if (placed) return;
      const key = markerKey();
      if (!markerAway() || !key || props.focusKey || (wasHeld && !controller.isAtEnd())) placed = true;
      // The answer's messages can reach the feed after this ran; it runs again once they are shown.
      else placed = controller.scrollToKey(key, { align: "start" });
    });
  });

  const viewport = () => frame.querySelector<HTMLElement>(".k2b-virtual-feed__viewport")!;
  const topOf = (key: string) => {
    const row = frame.querySelector(`.k2b-virtual-feed__item[data-key="${CSS.escape(key)}"]`);
    return row ? row.getBoundingClientRect().top - viewport().getBoundingClientRect().top : undefined;
  };
  const currentPlace = (): NextMessage["place"] => {
    const key = visible()?.first.key;
    if (feed()?.isAtEnd() || !key) return "end";
    const offset = topOf(key);
    return offset === undefined ? "end" : { key, offset };
  };
  // Back in a chat that was only covered: the reader stands where they stood, before the browser draws the change.
  createEffect(
    on([next, feed], ([message, controller]) => {
      const { place } = message;
      if (!place || !controller) return;
      queueMicrotask(() => {
        message.place = undefined;
        if (place === "end") {
          if (!controller.isAtEnd()) controller.scrollToEnd();
          return;
        }
        if (!controller.scrollToKey(place.key, { align: "start" })) return;
        // The field grows with the files that are back, and the feed moves its rows for that. This observer runs right
        // after the feed's, in the same frame.
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          viewport().scrollTop += (topOf(place.key) ?? place.offset) - place.offset;
        });
        observer.observe(viewport());
      });
    }),
  );
  // The number on "Jump to latest" is what arrived below while the reader was further up. What a held chat did not know
  // yet is no such thing: its answer brings the chat as it opens, however long the reader was away.
  createEffect(
    on([next, feed, () => props.held, () => props.items, () => props.hasNewer], ([message, controller, held, items, hasNewer]) => {
      if (held) {
        message.newest = undefined;
        message.setArrived(0);
        return;
      }
      if (!controller) return;
      const known = message.newest === undefined ? -1 : items.findLastIndex((item) => item.key === message.newest);
      const away = message.place ? message.place !== "end" : !controller.isAtEnd();
      if (known >= 0 && away) message.setArrived((count) => count + items.length - known - 1);
      if (known >= 0 || !hasNewer) message.newest = items.at(-1)?.key;
    }),
  );

  onMount(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target !== document.body && target !== document.documentElement && (!target || !frame.contains(target))) return;
      if (target?.closest('dialog, [role="dialog"], [role="menu"], [role="listbox"]')) return;
      if (document.querySelector(".k2b-tooltip:popover-open, :is([popover=''], [popover='auto' i]):popover-open")) return;
      props.onEscape();
    };
    document.addEventListener("keydown", escape);
    onCleanup(() => document.removeEventListener("keydown", escape));
  });

  const startsGroup = (item: ChatFeedItem, previous: ChatFeedItem | undefined) =>
    !previous ||
    (item.via ?? null) !== (previous.via ?? null) ||
    // where threads mix, a message in another thread starts a group, so its meta line names the thread
    (item.origin?.label ?? null) !== (previous.origin?.label ?? null) ||
    messageDates().read(item).dayKey !== messageDates().read(previous).dayKey ||
    startsMessageGroup(
      { author: item.authorId, at: item.at, system: item.kind !== "text" },
      { author: previous.authorId, at: previous.at, system: previous.kind !== "text" },
    );
  const remember = (emoji: string) => setRecent((current) => rememberEmoji(current, emoji));
  // Another person's message gets its reaction line with its first reaction and keeps it, so removing one moves nothing.
  const hadReactions = new Set<string>();
  const reactionsOf = (item: ChatFeedItem) => {
    if (!props.reactions) return undefined;
    // The reader's own message reserves its line from the first frame, so it keeps its height once stored.
    if (!item.messageId) return item.own ? [] : undefined;
    const list = props.reactions(item.messageId);
    if (list.length) hadReactions.add(item.key);
    else if (!item.own && !hadReactions.has(item.key)) return undefined;
    return list.map((reaction) => ({ key: reaction.emoji, emoji: reaction.emoji, count: reaction.count, own: reaction.own }));
  };
  const [reactionTarget, setReactionTarget] = createSignal<{ anchor: HTMLElement; item: ChatFeedItem }>();
  const rowOf = (item: ChatFeedItem) =>
    frame.querySelector<HTMLElement>(`.k2b-virtual-feed__item[data-key="${CSS.escape(item.key)}"]`) ?? undefined;

  return (
    <section
      ref={frame}
      class="chat-conversation"
      data-framed={props.framed ? "" : undefined}
      data-wide-title={props.wideTitle ? "" : undefined}
      aria-label={props.title}
      onKeyDown={(event) => {
        if (event.key !== "r" || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
        const article = event.target instanceof HTMLElement && event.target.matches(".k2b-virtual-feed__item") ? event.target : null;
        const item = article && props.items.find((entry) => entry.key === article.dataset.key);
        if (!item?.messageId || item.kind !== "text" || !props.onReply) return;
        event.preventDefault();
        props.onReply(item);
      }}
    >
      <Show when={!props.framed}>
        <header class="chat-conversation__header">
          <span class="chat-conversation__back">
            <IconButtonLink
              href={backLink()}
              navigation="enhanced"
              onNavigate={props.onBack}
              label={
                props.backHref
                  ? t().backToThreads
                  : props.allChats
                    ? t().panelAllChats
                    : props.backCount
                      ? t().backToChatsUnread({ count: props.backCount })
                      : t().backToChats
              }
              tooltip={props.allChats && !props.backHref ? undefined : false}
            >
              <i class={props.allChats && !props.backHref ? "ti ti-list" : "ti ti-chevron-left"} aria-hidden="true" />
              <Show when={!props.backHref && props.backCount !== undefined}>
                <span class="chat-conversation__back-count" aria-hidden="true">
                  {props.backCount ? (props.backCount > 99 ? "99+" : props.backCount) : ""}
                </span>
              </Show>
            </IconButtonLink>
          </span>
          <PageTitle trail={{ title: props.title, ancestors: [] }} subtitle={props.subtitle ?? t().members({ count: props.memberCount })} />
          <Show when={props.muted}>
            <i class="ti ti-bell-off chat-conversation__muted" role="img" aria-label={t().notificationsOffMark} />
          </Show>
          {props.titleExtra}
          <Show when={props.wideTitle}>
            {(wide) => (
              <div class="chat-conversation__wide-title">
                <h1 class="chat-conversation__wide-name">{wide().title}</h1>
                <p class="chat-conversation__wide-subtitle">{wide().subtitle}</p>
                <p class="chat-conversation__phone-subtitle">
                  {[...new Set([wide().chat, props.subtitle ?? t().members({ count: props.memberCount })])].join(" · ")}
                </p>
              </div>
            )}
          </Show>
          <Show when={props.resource}>
            {(resource) => (
              <>
                <Show when={resourceStatus()}>
                  {(status) => (
                    <span class="chat-resource-head__status">
                      <StatusBadge tone={resource().done ? "ok" : "neutral"} label={status()} icon={null} />
                    </span>
                  )}
                </Show>
                <span class="chat-resource-head__metadata">
                  <ThreadMetadata resource={resource()} dateConfig={props.dateConfig} />
                </span>
                <Show when={resource().href}>
                  {(href) => (
                    <>
                      <span class="chat-resource-head__link">
                        <ButtonLink href={href()} variant="text" size="sm">
                          {resourceLabel()}
                        </ButtonLink>
                      </span>
                      <span class="chat-resource-head__icon">
                        <IconButtonLink href={href()} label={resourceLabel()}>
                          <i class="ti ti-external-link" aria-hidden="true" />
                        </IconButtonLink>
                      </span>
                    </>
                  )}
                </Show>
              </>
            )}
          </Show>
          <Show when={markerAway()}>
            {(direction) => (
              <Button size="sm" variant="ghost" tooltip={t().jumpToNewLabel} disabled={props.busy} onClick={jumpToNew}>
                <i class={direction() === "above" ? "ti ti-arrow-up" : "ti ti-arrow-down"} aria-hidden="true" />
                {t().jumpToNew}
              </Button>
            )}
          </Show>
          <div class="chat-conversation__actions">{props.actions}</div>
        </header>
      </Show>
      <Show when={!props.framed && props.resource}>
        {(resource) => (
          <div class="chat-resource-head__mobile">
            {/* The reader's context line already names the kind; show it only when the reader gives none. */}
            <Show when={!resource().context}>
              <span>{resourceKind()}</span>
            </Show>
            <Show when={resourceStatus()}>
              {(status) => <StatusBadge tone={resource().done ? "ok" : "neutral"} label={status()} icon={null} />}
            </Show>
            <ThreadMetadata resource={resource()} dateConfig={props.dateConfig} />
            <Show when={resource().href}>
              {(href) => (
                <ButtonLink href={href()} variant="text" size="xs">
                  {resourceLabel()}
                </ButtonLink>
              )}
            </Show>
          </div>
        )}
      </Show>
      {props.notice}

      <VirtualFeed
        class="chat-conversation__feed"
        items={props.items}
        getKey={(item) => item.key}
        estimateSize={(item) =>
          item.kind === "system"
            ? SYSTEM_ESTIMATE
            : item.kind === "text"
              ? ROW_ESTIMATE
              : item.kind === "discussion"
                ? DISCUSSION_ESTIMATE
                : EVENT_ESTIMATE
        }
        label={t().history({ title: props.title })}
        itemLabel={(item) =>
          item.kind === "text" ? `${item.own ? t().you : item.authorName}, ${messageDates().read(item).time}` : undefined
        }
        separator={(item, previous) =>
          previous && messageDates().read(item).dayKey === messageDates().read(previous).dayKey
            ? undefined
            : messageDates().label(item, props.now())
        }
        hasOlder={props.hasOlder}
        hasNewer={props.hasNewer}
        onLoadOlder={props.onLoadOlder}
        onLoadNewer={props.onLoadNewer}
        onLoadNewest={props.onLoadNewest}
        newCount={next().arrived()}
        onEndChange={(atEnd) => atEnd && next().setArrived(0)}
        markerKey={props.markerKey}
        markerLabel={t().newMarker}
        onVisibleChange={(range) => {
          setVisible(range);
          props.onVisibleChange(range);
        }}
        busy={props.busy}
        empty={
          props.busy || props.hasOlder ? undefined : (
            <Placeholder
              description={props.canWrite ? t().writeFirstMessage : t().messagesAppearHere}
              illustration={<Illustration name="welcome" />}
            />
          )
        }
        announce={(added) => {
          const count = added.filter((item) => !item.own && item.kind === "text").length;
          return count ? t().newMessages({ count }) : undefined;
        }}
        controller={(controller) => {
          setFeed(() => controller);
          props.controller?.(controller);
        }}
      >
        {(item, index) =>
          item.kind === "eventGroup" && item.group ? (
            <MessageEventGroup
              label={item.group.label}
              time={item.group.time}
              dateTime={item.at}
              expanded={item.group.expanded()}
              onToggle={item.group.toggle}
            />
          ) : item.kind === "event" ? (
            <MessageEventRow
              icon={item.icon}
              origin={item.origin}
              href={item.href}
              time={messageDates().read(item).time}
              dateTime={item.at}
            >
              {item.body}
            </MessageEventRow>
          ) : item.kind === "system" ? (
            <MessageSystemRow time={messageDates().read(item).time} dateTime={item.at}>
              {item.body}
            </MessageSystemRow>
          ) : item.kind === "discussion" && item.discussion ? (
            <ChatDiscussionCard {...item.discussion} time={messageDates().read(item).time} dateTime={item.at} />
          ) : (
            <MessageRow
              author={{ name: item.authorName }}
              badge={item.via ? (item.via === "assistant" ? t().viaAssistant : t().viaMcp) : undefined}
              text={item.body}
              edited={item.edited}
              deleted={item.deleted}
              time={messageDates().read(item).time}
              dateTime={item.at}
              own={item.own}
              groupStart={startsGroup(item, props.items[index() - 1])}
              status={item.status}
              quote={item.quote}
              quotes={item.quotes}
              origin={item.origin}
              card={item.refs?.length ? <ChatResourceCards refs={item.refs} cards={props.cards} /> : undefined}
              attachments={
                item.attachments?.length
                  ? rowAttachments(item.attachments, t(), locale(), (attachment) => openAttachment(item, attachment))
                  : undefined
              }
              onRetry={item.retry}
              onDiscard={item.discard}
              failure={item.failure}
              reactions={reactionsOf(item)}
              onToggleReaction={
                props.onReact && !item.own && item.messageId
                  ? (emoji) =>
                      props.onReact?.(item, emoji, !props.reactions?.(item.messageId!).find((reaction) => reaction.emoji === emoji)?.own)
                  : undefined
              }
              onAddReaction={props.onReact && !item.own && item.messageId ? (anchor) => setReactionTarget({ anchor, item }) : undefined}
              actions={
                item.messageId && !item.deleted
                  ? [
                      ...(item.own && withinMessageMutationWindow(item.at, props.now().getTime())
                        ? [
                            ...(props.onEdit
                              ? [{ id: "edit", label: t().editMessage, icon: "ti ti-pencil", onSelect: () => props.onEdit?.(item) }]
                              : []),
                            ...(props.onDelete
                              ? [
                                  {
                                    id: "delete",
                                    label: t().deleteMessage,
                                    icon: "ti ti-trash",
                                    variant: "danger" as const,
                                    onSelect: () => props.onDelete?.(item),
                                  },
                                ]
                              : []),
                          ]
                        : []),
                      ...(props.onReply
                        ? [
                            {
                              id: "reply",
                              label: t().reply,
                              description: props.replyHint?.(item),
                              icon: "ti ti-arrow-back-up",
                              shortcut: "r",
                              gesture: "swipe-right" as const,
                              onSelect: () => props.onReply?.(item),
                            },
                          ]
                        : []),
                      // The whole message, where no text can be selected: on touch screens and from the keyboard.
                      ...(props.onQuote && !item.deleted && item.body
                        ? [{ id: "quote", label: t().quoteSelection, icon: "ti ti-quote", onSelect: () => quoteMessage(item) }]
                        : []),
                      ...(props.onReact && !item.own
                        ? [
                            {
                              id: "react",
                              label: t().addReaction,
                              icon: "ti ti-mood-plus",
                              onSelect: () => {
                                const anchor = rowOf(item);
                                if (anchor) setReactionTarget({ anchor, item });
                              },
                            },
                          ]
                        : []),
                      { id: "copy", label: t().copyText, icon: "ti ti-copy", immediate: true, onSelect: () => props.onCopy(item) },
                      ...(item.attachments?.length
                        ? [
                            {
                              id: "save-files",
                              label: saveFilesLabel(locale(), { all: item.attachments.length > 1 }),
                              icon: SAVE_FILES_ICON,
                              onSelect: () =>
                                void saveFiles(
                                  (item.attachments ?? []).map((attachment) => ({
                                    name: attachment.name,
                                    content: attachment.href,
                                    mediaType: attachment.mimeType,
                                    size: attachment.size,
                                  })),
                                ),
                            },
                          ]
                        : []),
                      // The reader's own messages never count as unread.
                      ...(item.own
                        ? []
                        : [
                            {
                              id: "unread",
                              label: t().markUnreadFromHere,
                              description: props.unreadHint?.(item) ?? t().markUnreadFromHereHint,
                              icon: "ti ti-mail",
                              altClick: true,
                              onSelect: () => props.onMarkUnreadFrom(item),
                            },
                          ]),
                    ]
                  : item.discard || item.toDraft
                    ? [
                        ...(item.toDraft ? [{ id: "to-draft", label: t().backToDraft, icon: "ti ti-pencil", onSelect: item.toDraft }] : []),
                        ...(item.discard
                          ? [
                              {
                                id: "discard",
                                label: t().discardMessage,
                                icon: "ti ti-trash",
                                variant: "danger" as const,
                                onSelect: item.discard,
                              },
                            ]
                          : []),
                      ]
                    : undefined
              }
            />
          )
        }
      </VirtualFeed>
      <Show when={quoting() && props.onQuote}>
        <QuoteSelection
          root={frame}
          label={t().quoteSelection}
          onQuote={(key, text) => {
            const item = props.items.find((entry) => entry.key === key);
            if (item) addQuote(item, text);
          }}
        />
      </Show>
      {/* Readers react too, so this picker does not belong to the composer. */}
      <EmojiPopover
        anchor={reactionTarget()?.anchor}
        recent={recent()}
        onPick={(emoji) => {
          const target = reactionTarget();
          setReactionTarget(undefined);
          remember(emoji);
          if (target && !target.item.own && !props.reactions?.(target.item.messageId!).find((reaction) => reaction.emoji === emoji)?.own)
            props.onReact?.(target.item, emoji, true);
        }}
        onClose={() => setReactionTarget(undefined)}
      />
      <Show
        when={!props.composerNotice}
        fallback={
          <div class="chat-conversation__notice" role="status" data-k2b-shell-bottom>
            {props.composerNotice}
          </div>
        }
      >
        <div class="chat-conversation__composer" data-k2b-shell-bottom>
          <Chat.Composer
            variant="conversation"
            submitDisabled={hasUpload("pending") || hasUpload("failed")}
            error={hasUpload("failed") ? t().attachmentsFailed : undefined}
            dictation={props.dictation ? { source: props.dictation } : undefined}
            value={props.draft}
            onValueChange={(text, reason) => {
              // Only the person gives no reason. The composer also puts a message without words back, as an empty text.
              if (!text && !reason && props.draft) next().failed = false;
              props.onDraftChange(text);
            }}
            onSubmit={async ({ text, attachments, mentions: typed }) => {
              const message = next();
              const { onGiveBack } = props;
              const failed = message.failed;
              message.sending++;
              message.failed = false;
              let sent = false;
              try {
                sent = await props.onSend(text, refsOf(attachments), filesOf(attachments), mentionsOf(typed ?? []));
              } catch (error) {
                message.failed = true;
                if (shown === message) throw error;
              } finally {
                message.sending--;
                if (failed && !sent) message.failed = true;
              }
              // The message holds the files now: their chips and previews go, the stored files stay.
              if (sent) for (const attachment of attachments) forgetUpload(message, attachment.id);
              if (sent || shown === message) return sent;
              // The field shows another draft by now. It must not take this one back, so its own draft does.
              giveBack(message, { text, attachments, mentions: typed ?? [] }, onGiveBack);
              return true;
            }}
            mentions={next().mentions()}
            onMentionsChange={(mentions) => next().setMentions(mentions)}
            people={props.people}
            attachments={shared()}
            onAttachmentsChange={setChips}
            fileSelection={
              props.onUpload
                ? {
                    choose: () => chooseFiles({ multiple: true, maxBytes: MAX_ATTACHMENT_BYTES }),
                    onSelect: addFiles,
                    multiple: true,
                    label: t().attachFiles,
                  }
                : undefined
            }
            menuActions={
              props.onPickResource
                ? [{ id: "share-resource", label: t().shareResource, icon: "ti ti-share", onSelect: () => pickResource() }]
                : undefined
            }
            draftKey={draftKey()}
            reply={props.reply}
            accessory={props.quotes?.length ? <ComposerQuotes quotes={props.quotes} /> : undefined}
            focusToken={quoted()}
            formatting
            emoji={{ onOpen: setEmojiTarget, onPick: remember }}
            placeholder={props.placeholder ?? t().composerPlaceholder({ title: props.title })}
            inputLabel={t().composerLabel({ title: props.target ?? props.title })}
            disabled={!props.canWrite}
            hint={props.hint}
          />
          <Show when={props.onUpload && props.canWrite}>
            <FileDropTarget label={t().dropToAttach} maxSize={MAX_ATTACHMENT_BYTES} onDrop={(files) => addFiles(files)} />
          </Show>
          <Show when={lightbox()}>
            {(open) => (
              <Lightbox
                renderers={lightboxRenderers}
                items={open().map((attachment) =>
                  lightboxItem(attachment, t(), locale(), [
                    {
                      label: saveFilesLabel(locale(), { name: attachment.name }),
                      icon: SAVE_FILES_ICON,
                      onClick: () =>
                        void saveFiles([
                          { name: attachment.name, content: attachment.href, mediaType: attachment.mimeType, size: attachment.size },
                        ]),
                    },
                  ]),
                )}
                index={lightboxIndex()}
                onIndexChange={setLightboxIndex}
                onClose={() => setLightbox(undefined)}
              />
            )}
          </Show>
          <EmojiPopover
            anchor={emojiTarget()?.anchor}
            recent={recent()}
            onPick={(emoji) => {
              emojiTarget()?.insert(emoji);
              remember(emoji);
            }}
            onClose={() => setEmojiTarget(undefined)}
          />
        </div>
      </Show>
    </section>
  );
}
