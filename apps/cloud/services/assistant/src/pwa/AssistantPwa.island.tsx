import type {
  AiConversation,
  AiConversationDraft,
  AiConversationTimelineEntry,
  AiOpenQuestion,
  AiOpenQuestions,
  AiQuoteDraft,
  AiStoredMessage,
  AiTurnSnapshot,
} from "@k2b/cloud/ai";
import { createLiveDictationSource } from "@k2b/cloud/ai/browser";
import { createAiChatController } from "@k2b/cloud/ai/solid";
import {
  AiChatActionsProvider,
  type AiComposerAttachment,
  type AiModelChooserState,
  aiChatAttachments,
  aiComposerAttachmentRecords,
  aiComposerFileAccept,
  aiComposerImageBytes,
  aiComposerSendInput,
  aiComposerUploads,
  aiModelBlocksSending,
  aiUploadAttachment,
  createAiChatTimeline,
  readAiComposerFiles,
} from "@k2b/cloud/ai/ui";
import { importOnDemand } from "@k2b/cloud/browser/reload";
import type { AiModelRequest, AiPeopleModels } from "@k2b/cloud/shared";
import { Link, type LinkNavigateEvent, listenPopState, navigate } from "@k2b/ssr/nav";
import {
  AppWorkspace,
  Button,
  Chat,
  ChatComposerQuotes,
  type ChatSubmitInput,
  type ChatTimelineItem,
  Dropdown,
  IconButtonLink,
  Illustration,
  MobileShell,
  Placeholder,
  prompts,
  reconcileChatMentions,
  Skeleton,
  toast,
  useLocale,
} from "@k2b/ui";
import { createEffect, createMemo, createSignal, For, type JSX, lazy, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { z } from "zod";
import { assistantApi } from "../api/client";
import { SecretRequestEntry } from "../chat-code/SecretRequestEntry";
import { createChatSecretRuntime } from "../chat-code/secret-runtime";
import { createSecretTitleStore } from "../chat-code/secret-title-store";
import type { CodeVersionCardEntry } from "../code-version-cards";
import AssistantAuthoringStop from "../frontend/AssistantAuthoringStop";
import { AssistantLostChat, unsentFileNames } from "../frontend/AssistantLostChat";
import { AssistantWaitingStrip, createWaitingQuestionFocus } from "../frontend/AssistantWaitingStrip";
import { createAssistantDictation } from "../frontend/assistant-dictation";
import {
  AssistantLiveProvider,
  createAssistantLiveHub,
  followAssistantLive,
  followMessageDrafts,
  matchesAssistantInvalidation,
} from "../frontend/assistant-live";
import { audioMessages } from "../frontend/audio-messages";
import { AssistantCodeDecisionEntry } from "../frontend/code-decision-deferred";
import { AssistantCodeVersionCard } from "../frontend/code-version-card-deferred";
import { createCodeVersionCardStore } from "../frontend/code-version-card-store";
import { DraftConflictCard } from "../frontend/DraftConflictCard";
import { createFieldUploads, uploadWithProgress } from "../frontend/field-uploads";
import { assistantMessages } from "../frontend/messages";
import { restoreIntoDraft } from "../frontend/queue-restore";
import { waitingQuestionsView } from "../frontend/waiting-questions";
import type { SecretTitles } from "../secret-titles";
import type { AssistantSidebarChat } from "../sidebar";
import { AllChats, type AllChatsSnapshot } from "./AllChats";
import { createChatDraft, createDeviceStore, DraftUploadSchema, NEW_DRAFT } from "./chat-draft";
import { pwaMessages } from "./messages";
import { createOnline } from "./online";
import { addressHref, allChatsHref, newChatHref, type PwaAddress, pwaAddress, startHref } from "./paths";
import { ChatRows, SkeletonRows } from "./rows";

/** How many chats the start lists; the rest are one step away. */
const RECENT = 6;
const TurnErrorAction = lazy(() => import("../frontend/AssistantTurnErrorAction"));

type Detail = {
  conversation: AiConversation;
  messages: AiStoredMessage[];
  hasMoreMessages: boolean;
  activeTurn: AiTurnSnapshot | null;
  timeline: AiConversationTimelineEntry[];
};

export type AssistantPwaProps = {
  initialCodeVersionCards?: CodeVersionCardEntry[];
  /** Automation titles that stored secret outcome lines name, read with the reader's rights. */
  initialSecretTitles?: SecretTitles;
  userId: string;
  /** The part's name and icon from the app's presentation. */
  name: string;
  icon: string;
  status: AiPeopleModels & {
    enabled: boolean;
    visionModelConfigured: boolean;
    liveDictationAvailable?: boolean;
    audioModelConfigured?: boolean;
  };
  /** Whether the person may set up AI; the link leads to the web's administration. */
  canConfigure: boolean;
  timeZone: string;
  renderedAt: string;
  initialLiveCursor: string;
  initialAddress: PwaAddress;
  /** `null`: the list could not be read. */
  initialSidebar: { conversations: AssistantSidebarChat[]; questions: AiOpenQuestions } | null;
  initialTotal: number | null;
  /** Every chat or the archive, when the address names it; read by the server. */
  initialAll: AllChatsSnapshot | null;
  /** The chat the address names; `null` with a chat address: it does not exist or belongs to someone else. */
  initialDetail: Detail | null;
  /** The person's text in the input of that chat; null when the page could not read it. */
  initialDraft: AiConversationDraft | null;
};

type List = { conversations: AssistantSidebarChat[]; questions: AiOpenQuestions };
const uploadModule = () => importOnDemand(() => import("../frontend/attachment-upload"));
/** The messages that did not reach their chat, as this device keeps them. */
const KeptMessagesSchema = z.string().pipe(
  z.preprocess(
    (kept) => {
      try {
        return JSON.parse(String(kept));
      } catch {
        return [];
      }
    },
    z.array(
      z.object({
        key: z.uuid(),
        text: z.string(),
        quotes: z.array(
          z.object({ messageId: z.string(), from: z.enum(["assistant", "user", "automation"]).optional(), text: z.string() }),
        ),
        lost: z.array(z.string()),
        files: z.array(DraftUploadSchema).default([]),
      }),
    ),
  ),
);
/**
 * A message that did not reach its chat stays in the timeline with "Send again" instead of in the field. Every attempt
 * goes out with the same `key`, so it arrives once. `open`: an attempt runs, or its answer is missing. `lost`: the names of
 * attachments that are neither on this device nor on the server, such as one whose upload a restart cut off.
 */
type FailedSend = {
  key: string;
  conversationId: string;
  input: ChatSubmitInput;
  quotes: AiQuoteDraft[];
  open?: boolean;
  lost?: string[];
};

/**
 * The Assistant in the Cloud app. The start lists recent chats and what waits for the person, with a field to ask
 * something new; a chat opens on its own address. Below 64rem one of the two fills the page, a chat on a phone as a
 * screen of its own; from 64rem the list stands beside the chat. Everything reads and writes through the same AI
 * routes as the web Assistant, so permissions and ownership are the same.
 */
export default function AssistantPwa(props: AssistantPwaProps) {
  const locale = useLocale();
  const t = () => pwaMessages.resolve([locale()]).t;
  const online = createOnline();
  const [address, setAddress] = createSignal<PwaAddress>(props.initialAddress);
  const [unknown, setUnknown] = createSignal(props.initialAddress.level === "chat" && !props.initialDetail);
  const initialChatId = props.initialDetail && props.initialAddress.level === "chat" ? props.initialAddress.id : null;
  const chat = createAiChatController({
    baseUrl: "/api/ai",
    initialConversationId: initialChatId,
    initialDetail: props.initialDetail,
    initialTimeline: props.initialDetail?.timeline,
    initialDraft: props.initialDraft,
    trackViewedState: true,
    // Gustav asks for a secret as a card in the conversation, as in the workspace.
    clientToolIds: ["code_secret"],
    frontendTools: createChatSecretRuntime({ cards: true }),
    uploadFile: uploadWithProgress,
  });
  const missing = () => unknown() || Boolean(chat.ended());
  const [openFailed, setOpenFailed] = createSignal(false);

  // ---- the list
  const [list, setList] = createSignal<List | null>(props.initialSidebar);
  const [listState, setListState] = createSignal<"ready" | "loading" | "failed">(props.initialSidebar ? "ready" : "failed");
  const [total, setTotal] = createSignal(props.initialTotal);
  let listRequest: AbortController | undefined;
  const reloadList = async (quiet: boolean) => {
    listRequest?.abort();
    const request = new AbortController();
    listRequest = request;
    if (!quiet) setListState("loading");
    try {
      const [snapshot, page] = await Promise.all([
        assistantApi.loadSidebar(request.signal),
        assistantApi.listConversationsPage({ page: 1, perPage: 1, signal: request.signal }).catch(() => null),
      ]);
      if (request.signal.aborted) return;
      setList({ conversations: snapshot.conversations, questions: snapshot.questions });
      if (page) setTotal(page.total);
      setListState("ready");
    } catch (error) {
      if (request.signal.aborted) return;
      // A refresh that fails keeps what the list showed; only a list without data shows the failure. The error still
      // reaches the caller, so a live update is tried again instead of being acknowledged.
      if (!quiet || !list()) setListState("failed");
      throw error;
    }
  };
  const retryList = () => void reloadList(false).catch(() => undefined);
  const recent = createMemo(() =>
    [...(list()?.conversations ?? [])].sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt)).slice(0, RECENT),
  );
  const questions = (): AiOpenQuestions => list()?.questions ?? { items: [], count: 0 };

  // ---- live updates, as on the web
  const liveHub = createAssistantLiveHub();
  const codeVersionCards = createCodeVersionCardStore(liveHub, props.initialCodeVersionCards);
  const secretTitles = createSecretTitleStore(props.initialSecretTitles);
  onMount(() => {
    const unregisterList = liveHub.register({
      matches: matchesAssistantInvalidation(["conversation-list"]),
      invalidate: () => {
        setListRevision((value) => value + 1);
        return reloadList(true);
      },
    });
    const unregisterChat = liveHub.register({
      matches: (invalidation) => {
        const id = chat.activeConversationId();
        return id !== null && matchesAssistantInvalidation(["conversation-detail"], { conversationId: id })(invalidation);
      },
      invalidate: async () => {
        await chat.refreshActiveConversation();
      },
    });
    const subscription = followAssistantLive(liveHub, { cursor: props.initialLiveCursor, failing: () => {}, stopped: () => {} });
    // Coming back to the foreground or online reads the list again; the stream of an open chat resumes itself.
    const refresh = () => {
      if (document.visibilityState === "visible") void reloadList(true).catch(() => undefined);
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    onCleanup(() => {
      unregisterList();
      unregisterChat();
      subscription.close();
      listRequest?.abort();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    });
  });
  followMessageDrafts(chat, liveHub, props.initialLiveCursor);

  // ---- navigation inside the part
  let root: HTMLDivElement | undefined;
  const level = () => (address().level === "start" || address().level === "all" ? "start" : "chat");
  /** What the first column lists: the recent chats, or every chat or the archive, also beside an open chat. */
  const [listView, setListView] = createSignal<{ archived: boolean } | null>(
    props.initialAddress.level === "all" ? { archived: props.initialAddress.archived } : null,
  );
  const [listRevision, setListRevision] = createSignal(0);
  // On a phone a chat is a screen of its own: the tab bar steps aside. The server renders the first state.
  createEffect(on(level, (current) => root && MobileShell.setScreen(root, current === "chat"), { defer: true }));

  const show = (next: PwaAddress) => {
    // The address first: a list that opens reads its search from it.
    setAddress(next);
    if (next.level === "start") setListView(null);
    if (next.level === "all") setListView({ archived: next.archived });
    setOpenFailed(false);
    setUnknown(false);
    if (next.level === "chat") void openChat(next.id);
    else chat.setActiveConversationId(null);
  };
  const openChat = async (id: string) => {
    setOpenFailed(false);
    const result = await chat.openConversation(id);
    if (result === "failed" && chat.activeConversationId() === id) {
      // The chat's place says it could not load; the field keeps its text and its hint line stays free.
      chat.setError(null);
      setOpenFailed(true);
    }
  };
  onMount(() => onCleanup(listenPopState(({ url }) => show(pwaAddress(url) ?? { level: "start" }))));
  // Each step records where it came from, so Back returns there through history and Forward can come back.
  const go = (next: PwaAddress, event?: LinkNavigateEvent) => {
    const state = { assistantFrom: addressHref(address()) };
    show(next);
    const href = addressHref(next);
    if (event) event.push(href, { scroll: "manual", state });
    else navigate(href, { scroll: "manual", state });
  };
  /** Up from a chat or a list: the page it came from, or for a direct link its parent. */
  const back = (event: LinkNavigateEvent) => {
    const target = pwaAddress(event.url) ?? { level: "start" as const };
    const state: unknown = history.state;
    if (state && typeof state === "object" && "assistantFrom" in state && state.assistantFrom === addressHref(target)) {
      history.back();
      return;
    }
    show(target);
    event.replaceWith(addressHref(target), { scroll: "manual", state: null });
  };
  /**
   * What every chat starts from: the server's read on the first visit to the address it rendered, otherwise the
   * current address's search, which the list then reads itself, also after Back.
   */
  let snapshotUsed = false;
  const allChatsSnapshot = (archived: boolean): AllChatsSnapshot => {
    const current = address();
    const query = current.level === "all" ? current.query : "";
    const initial = props.initialAll;
    if (
      !snapshotUsed &&
      initial &&
      props.initialAddress.level === "all" &&
      props.initialAddress.archived === archived &&
      initial.query === query
    ) {
      snapshotUsed = true;
      return initial;
    }
    return { query };
  };
  /** A search keeps its query in the address, without a step of its own in history. */
  const changeQuery = (query: string) => {
    const view = listView();
    if (!view || address().level !== "all") return;
    const next: PwaAddress = { level: "all", archived: view.archived, query };
    setAddress(next);
    // Commit before results load: reload or opening a result must keep this search.
    navigate(addressHref(next), { replace: true, scroll: "manual", state: history.state, viewTransition: false });
  };

  // ---- the field: the person's draft in each chat, and one for a new chat that only this device has
  const draftKey = () => {
    const current = address();
    return current.level === "chat" ? current.id : NEW_DRAFT;
  };
  /** What the hint line says about one field; another field that is open by then does not show it. */
  const [noticeOf, setNoticeOf] = createSignal<{ key: string; text: string } | null>(null);
  const notice = () => (noticeOf()?.key === draftKey() ? noticeOf()?.text : null);
  const device = createDeviceStore(props.userId);
  const draft = createChatDraft({
    chat,
    device,
    key: draftKey,
    online,
    saveFailed: () => audio().saveFailed,
    message: (field) => {
      const attachments = aiChatAttachments(field.attachments);
      const message = aiComposerSendInput({ intent: "send", text: field.text, mentions: field.mentions, attachments });
      return { message: { ...message, files: undefined, quotes: field.quotes }, complete: !message.files };
    },
    checkFiles: (key) => void checkFiles(key),
    // Only if it holds nothing that the message does not have: what another device added to the same words is no part of it.
    unsent: (key, { text, attachments, quotes }) =>
      keptMessages(key).some(
        (kept) =>
          kept.text.trim() === text.trim() &&
          (text.trim() || attachments.length) &&
          attachments.every(({ id, name }) => kept.lost.includes(name) || kept.files.some((file) => file.id === id)) &&
          quotes.every(({ messageId, text }) => kept.quotes.some((quote) => quote.messageId === messageId && quote.text === text)),
      ),
  });
  const attachments = () => draft.field().attachments;
  /** The composer empties a field for a message: what this device kept stays until it keeps the message. */
  let emptying = false;
  const setAttachments = (key: string, next: AiComposerAttachment[]) => draft.edit(key, { attachments: next }, !emptying);
  const setText = (value: string, reason?: "submit" | "restore") => {
    const { text, mentions } = draft.field();
    // A message on its way may still come back: until then this device keeps what it kept.
    emptying = reason === "submit";
    draft.edit(draftKey(), { text: value, mentions: reconcileChatMentions(text, value, mentions) }, reason !== "submit");
  };

  /** A suggestion joins what the field holds already. */
  const suggest = (text: string) => {
    const current = draft.field().text;
    setText(current.trim() ? `${current}\n\n${text}` : text);
  };

  const liveDictation = createLiveDictationSource({ app: "assistant" });
  const canUseComposer = () => props.status.enabled && props.status.options.length > 0;
  const modelState = (): AiModelChooserState => ({ status: "ready", models: props.status });
  // The phone has no model chooser: a chat goes on with the model of its last message, else the person's choice.
  const selectedModel = createMemo<AiModelRequest>(() => {
    const previous = chat
      .messages()
      .findLast((message) => message.kind === "message" && message.message.role === "user" && message.meta?.modelRequest);
    return previous?.meta?.modelRequest ?? props.status.selection ?? props.status.effectiveDefault;
  });

  // While an answer is written, Stop replaces Send; a question that waits for the person leaves the field as it is.
  const [sendingIn, setSendingIn] = createSignal<readonly string[]>([]);
  const sending = () => sendingIn().includes(draftKey());
  /** Only the field of `key` waits for this work. */
  const during = <T,>(key: string, work: Promise<T>): Promise<T> => {
    setSendingIn((all) => [...all, key]);
    return work.finally(() => setSendingIn((all) => all.filter((_, index) => index !== all.indexOf(key))));
  };
  const answering = () => chat.runStatus() === "streaming" && !sending();
  const [failed, setFailed] = createSignal<readonly FailedSend[]>([]);
  /** Kept on this device as well, because the text is nowhere else any more: a reload shows them again. */
  const failedId = (conversationId: string) => `assistant.unsent:${conversationId}`;
  const keptMessages = (conversationId: string) => KeptMessagesSchema.safeParse(device.read(failedId(conversationId))).data ?? [];
  /** False once another window of the app discarded the message, or saw it arrive. */
  const isKept = ({ conversationId, key }: FailedSend) => keptMessages(conversationId).some((kept) => kept.key === key);
  /** Changes only the entry of `key`: another page of the app may have kept its own message here meanwhile. */
  const keepMessage = (conversationId: string, key: string, message?: ReturnType<typeof keptMessages>[number]) => {
    const all = keptMessages(conversationId);
    const known = all.some((kept) => kept.key === key);
    const kept = [
      ...all.flatMap((other) => (other.key !== key ? [other] : message ? [message] : [])),
      ...(message && !known ? [message] : []),
    ];
    if (kept.length) device.write(failedId(conversationId), JSON.stringify(kept));
    else device.remove(failedId(conversationId));
  };
  const failedOf = (key: string) => failed().find((entry) => entry.key === key);
  /** A new failure stands at the end of the chat as its own entry; one that is known keeps its place. */
  const putFailed = (entry: FailedSend) => {
    setFailed((all) => (failedOf(entry.key) ? all.map((other) => (other.key === entry.key ? entry : other)) : [...all, entry]));
    const { key, conversationId, input, quotes, lost = [] } = entry;
    const attached = [...input.attachments, ...(input.mentions ?? []).map((mention) => mention.attachment)];
    const files = uploadsOf(input);
    const others = attached.filter(({ id }) => !files.some((file) => file.id === id)).map(({ name }) => name);
    keepMessage(conversationId, key, { key, text: input.text, quotes, files, lost: [...lost, ...others] });
  };
  /** The only place that removes a message from this device: the server has it, or the person discards it. */
  const dropFailed = ({ key, conversationId }: FailedSend) => {
    setFailed((current) => current.filter((entry) => entry.key !== key));
    keepMessage(conversationId, key);
  };
  /** A message that did not go out waits in its chat. It says which of its files are neither here nor on the server. */
  const notSent = async (message: FailedSend) => {
    const { conversationId, input } = message;
    const records = aiComposerAttachmentRecords(input.attachments);
    const stored = await storedFiles(conversationId, records);
    if (!isKept(message)) return dropFailed(message);
    const attachments = uploads.shown(conversationId, stored.apply(records));
    const lost = [...(message.lost ?? []), ...stored.lost];
    putFailed({ ...message, input: { ...input, attachments }, ...(lost.length ? { lost } : {}), open: false });
  };
  const restoreFailed = (conversationId: string) => {
    if (failed().some((entry) => entry.conversationId === conversationId)) return;
    const messages = keptMessages(conversationId).map(({ text, files, ...entry }) => ({
      ...entry,
      conversationId,
      input: { intent: "send" as const, text, attachments: uploads.shown(conversationId, files.map(aiUploadAttachment)) },
      open: true,
    }));
    setFailed((current) => [...current, ...messages]);
    // The app may have ended before the answer to the last attempt came.
    for (const message of messages)
      void chat.hasArrived(conversationId, message.key).then((arrived) => (arrived ? dropFailed(message) : void notSent(message)));
  };
  onMount(() => createEffect(on(draftKey, (key) => key !== NEW_DRAFT && restoreFailed(key))));
  /** The message whose answer was lost, for each chat. */
  const unconfirmedSends = new Map<string, FailedSend>();
  /** The open chat when its last message was sent without a confirmation; trying again sends the same submission. */
  const unconfirmed = () => {
    const id = chat.activeConversationId();
    return id && chat.uncertainSubmissions()[id] !== undefined ? id : null;
  };
  const retryUnconfirmed = async () => {
    const target = unconfirmed();
    if (!target) return;
    const result = await chat.retrySubmission(target);
    if (result !== "accepted" && result !== "refused") return;
    if (chat.activeConversationId() === target) chat.setError(null);
    const message = unconfirmedSends.get(target);
    unconfirmedSends.delete(target);
    if (!message) return;
    // Another device changed the text since, so this message was never sent: it waits in the chat with "Send again".
    if (result === "refused") await notSent(message);
    else dropFailed(message);
  };
  /** The chat for what the start's field holds. It opens by itself, unless the person has opened something else meanwhile. */
  const startChat = async () => {
    const created = await during(NEW_DRAFT, chat.createConversation({ requestId: crypto.randomUUID() }));
    if (!created) setNoticeOf({ key: NEW_DRAFT, text: t().createFailed });
    return created;
  };

  /**
   * Sends to the open chat, or starts a chat first. False keeps the text in the field. A message that is not the text in
   * the field, such as one sent again from the timeline, names its quotes, and its key if it was tried before; the field
   * and its draft stay as they are. The person can open another chat at every `await`: the chat and the model are those of
   * the tap, and what the page shows changes only while it still shows that chat. The app can end at every `await` too: the
   * words are on this device from the tap on, first at the start's field and then as a message of the chat.
   */
  const send = async (input: ChatSubmitInput, besideField?: Partial<FailedSend> & Pick<FailedSend, "quotes">): Promise<boolean> => {
    if (!online() || !canUseComposer() || recorder.busy()) return false;
    // A recording that finishes later no longer lands in a field that was sent meanwhile.
    recorder.invalidateAutomatic();
    emptying = false;
    // Until the server confirms or refuses the last message, a new one would not reach it; the text stays.
    let target = besideField?.conversationId ?? chat.activeConversationId();
    if (target && chat.uncertainSubmissions()[target] !== undefined) return false;
    // Another device stored a newer text: the person decides above the field first.
    if (!besideField && draft.conflict()) return false;
    const { quotes } = besideField ?? draft.field();
    const model = selectedModel();
    setNoticeOf(null);
    const starts = !target;
    if (!target) {
      draft.starting({ text: input.text, attachments: aiComposerAttachmentRecords(input.attachments) });
      const created = await startChat();
      if (!created) {
        draft.starting();
        if (draftKey() === NEW_DRAFT) return false;
        // Another field is open by now, and the composer would put the text back into that one.
        const { text, mentions = [] } = input;
        const returned = { text, mentions: [...mentions], attachments: aiComposerAttachmentRecords(input.attachments), quotes };
        draft.edit(NEW_DRAFT, restoreIntoDraft(draft.fieldOf(NEW_DRAFT), returned));
        return true;
      }
      target = created.id;
    }
    const conversationId = target;
    const shown = () => chat.activeConversationId() === conversationId;
    const attempt: FailedSend = { key: besideField?.key ?? crypto.randomUUID(), conversationId, input, quotes, lost: besideField?.lost };
    putFailed({ ...attempt, open: true });
    if (starts) {
      draft.taken(NEW_DRAFT);
      if (shown()) go({ level: "chat", id: conversationId });
    }
    if (besideField?.key && (await chat.hasArrived(conversationId, attempt.key))) {
      dropFailed(attempt);
      if (shown()) await chat.refreshActiveConversation().catch(() => undefined);
      return true;
    }
    const submit = async ({
      input,
      quotes,
      ...origin
    }: Pick<FailedSend, "input" | "quotes"> & ({ besideDraft: true } | { expectedDraftRevision: number })) => {
      // The stored draft can still hold the words of a message that goes out again, also when the app ends right after it.
      if (besideField?.key && !(await draft.withdraw(conversationId))) return false;
      const message = { ...aiComposerSendInput(input), quotes, conversationId, model, sendKey: attempt.key, ...origin };
      // An upload can take long, and another window can discard the message meanwhile.
      await Promise.all((message.files ?? []).map((file) => chat.uploadFile(conversationId, file)));
      if (!isKept(attempt)) return false;
      // Whether a chat is busy is known only once it is open and loaded. The queue takes both: it starts at once if it can.
      return input.intent === "queue" || !shown() || chat.conversation()?.id !== conversationId || chat.running()
        ? chat.queueMessage(message)
        : chat.send(message);
    };
    const sent = await during(
      conversationId,
      besideField ? submit({ input, quotes, besideDraft: true }) : draft.sending(conversationId, { input, quotes }, submit),
    ).catch(() => false);
    // The message stands in the timeline either way: one without a confirmation tries the same submission again from
    // the hint line, one that never arrived waits there with "Send again".
    const unknown = !sent && chat.uncertainSubmissions()[conversationId] === attempt.key;
    if (!sent && shown()) chat.setError(null);
    if (unknown) unconfirmedSends.set(conversationId, attempt);
    else if (sent) {
      dropFailed(attempt);
      if (!besideField) draft.taken(conversationId);
    } else await notSent(attempt);
    if (sent || !shown()) void reloadList(true).catch(() => undefined);
    return true;
  };

  const uploads = createFieldUploads({
    chat,
    fields: () => draft.fields().flatMap(([key, { attachments }]) => (key === NEW_DRAFT ? [] : [[key, attachments] as const])),
    replace: (key, attachments) => {
      draft.edit(key, { attachments }, true);
      // The timed save only runs for the open chat.
      if (key !== draftKey()) void draft.save(key);
    },
    refused: (key, text) => setNoticeOf({ key, text }),
    refusalOver: (key, text) => setNoticeOf((now) => (now?.key === key && now.text === text ? null : now)),
    text: t,
  });
  /** The files of a message by their uploads, finished or not. */
  const uploadsOf = (input: ChatSubmitInput) => aiComposerUploads(aiComposerAttachmentRecords(input.attachments));
  /**
   * For each upload among `attachments` what the server stored, which can cut a name and strip a picture. `lost` names
   * those that it does not have. While nobody knows, `apply` changes nothing.
   */
  const storedFiles = async (key: string, attachments: readonly AiComposerAttachment[]) => {
    const uploaded = attachments.filter(({ kind }) => kind === "upload");
    const files = key === NEW_DRAFT ? [] : uploaded.length && (await (await uploadModule())?.storedUploads(key));
    const lost: string[] = [];
    const found = new Map<string, AiComposerAttachment[]>();
    for (const { id, name } of files ? uploaded : []) {
      const file = files && files.find((stored) => stored.id === id);
      found.set(id, file ? [aiUploadAttachment(file)] : []);
      if (!file) lost.push(name);
    }
    return {
      lost,
      apply: (current: readonly AiComposerAttachment[]) => current.flatMap((attachment) => found.get(attachment.id) ?? attachment),
    };
  };
  /** Brings the files of a field up to date, such as after a restart in the middle of an upload, and says which ones are gone. */
  const checkFiles = async (key: string) => {
    const { lost, apply } = await storedFiles(key, draft.fieldOf(key).attachments);
    const current = draft.fieldOf(key).attachments;
    const attachments = apply(current);
    if (JSON.stringify(attachments) === JSON.stringify(current)) return;
    draft.edit(key, { attachments }, true);
    if (!lost.length) return;
    chat.setError(null);
    setNoticeOf({ key, text: t().lost({ names: lost.join(", ") }) });
  };

  const addFiles = async (selected: readonly File[]) => {
    const key = draftKey();
    const current = draft.fieldOf(key).attachments;
    const result = await readAiComposerFiles(selected, {
      acceptsImages: props.status.visionModelConfigured,
      locale: locale(),
      currentCount: current.length,
      currentImageBytes: aiComposerImageBytes(current),
    });
    setAttachments(key, [...draft.fieldOf(key).attachments, ...result.attachments]);
    const reasons = [...result.errors, ...(result.discarded ? [t().discarded({ count: result.discarded })] : [])];
    setNoticeOf(reasons.length ? { key, text: reasons.join(" ") } : null);
  };

  // ---- a recording instead of live dictation: its text appears after Stop. The server keeps the recording with the
  // chat and inserts its text into the chat's saved draft, so inserting saves the field first.
  const audio = () => audioMessages.resolve([locale()]).t;
  const recordingTarget = () => {
    const key = draftKey();
    return props.status.audioModelConfigured && online() && key !== NEW_DRAFT && chat.conversation()?.id === key ? key : null;
  };
  const recorder = createAssistantDictation({
    configured: () => Boolean(props.status.audioModelConfigured) && canUseComposer() && online(),
    key: draftKey,
    target: recordingTarget,
    lost: chat.hasEnded,
    // The field's text is taken along when the recording is inserted, so later edits never block inserting.
    generation: () => 0,
    live: liveHub,
    ensureTarget: async () => {
      const key = draftKey();
      if (key !== NEW_DRAFT) return recordingTarget() ? { key, target: key } : null;
      // A recording needs its chat first, as sending does; the field's text and files move along into it.
      const created = await startChat();
      if (!created || chat.activeConversationId() !== created.id) return null;
      draft.move(NEW_DRAFT, created.id);
      go({ level: "chat", id: created.id });
      return { key: created.id, target: created.id };
    },
    apply: async (key, target, { id }) => {
      if (chat.activeConversationId() !== target) return false;
      // An earlier try may have inserted the recording without its answer arriving: then the draft holds its text already.
      const before = await fetch(`/api/ai/conversations/${target}/dictations/${id}`).then(
        (response) => (response.ok ? (response.json() as Promise<{ disposition: string; text?: string | null }>) : null),
        () => null,
      );
      if (!before) return false;
      if (before.disposition === "applied") return Boolean(await chat.loadDraft(target));
      if (before.disposition !== "pending") return true;
      return draft.inserting(key, before.text ?? "", async ({ content, revision }) => {
        const response = await fetch(`/api/ai/conversations/${target}/dictations/${id}/apply`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedRevision: revision, content }),
        });
        return response.ok ? response.json() : { disposition: "refused", draft: null };
      });
    },
  });
  onMount(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (recorder.hasLocalAudio()) event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    onCleanup(() => window.removeEventListener("beforeunload", beforeUnload));
  });
  // Nothing outside the chat's place names a chat that the person lost: not the address, which a reload or a shared link
  // would open again, and not the title. After a new sign-in the same chat opens.
  createEffect(
    on(
      () => chat.ended(),
      (ended) => {
        if (!ended || ended.signedOut) return;
        document.title = props.name;
        const shown = pwaAddress(new URL(window.location.href));
        if (shown?.level === "chat" && shown.id === ended.id)
          navigate(startHref, { replace: true, scroll: "manual", state: history.state, viewTransition: false });
      },
    ),
  );
  /** Above the field: the recording's level with Discard and Stop, then its text on the way, a failure, or the result. */
  const Recording = () => (
    <Show when={recorder.recording() || recorder.processing() || recorder.problem() || recorder.pendingResult()}>
      <div class="assistant-pwa-recording">
        <Switch fallback={<recorder.Status />}>
          <Match when={recorder.recording()}>
            <recorder.RecordingFooter />
          </Match>
          <Match when={recorder.problem()}>
            {(problem) => (
              <>
                <recorder.Control />
                <span class="assistant-pwa-recording__text" role="alert">
                  {problem()}
                </span>
              </>
            )}
          </Match>
          <Match when={recorder.processing()}>
            <recorder.Control />
            <span class="assistant-pwa-recording__text">{audio().processing}</span>
          </Match>
        </Switch>
      </div>
    </Show>
  );

  // ---- the open chat
  const open = (conversation: Pick<AiConversation, "id">, event: LinkNavigateEvent) => go({ level: "chat", id: conversation.id }, event);
  const chatTitle = () => {
    const current = address();
    if (current.level !== "chat") return t().newChat;
    if (missing()) return t().chatUnavailable;
    return (
      (chat.conversation()?.id === current.id ? chat.conversation()?.title : undefined) ??
      list()?.conversations.find((entry) => entry.id === current.id)?.title ??
      ""
    );
  };
  const waiting = createMemo(() =>
    waitingQuestionsView({
      questions: questions(),
      conversationId: chat.activeConversationId(),
      local: chat.activeConversationId() && !chat.loadingConversation() ? (chat.activeTurn()?.blocks ?? []) : null,
    }),
  );
  // The strip leaves this chat's one entry out while its answers are in view, as on the web.
  const [timelineViewport, setTimelineViewport] = createSignal<HTMLElement>();
  const [timelineContent, setTimelineContent] = createSignal<HTMLElement>();
  let scrollToAnchor: (anchor: string) => boolean = () => false;
  const waitingFocus = createWaitingQuestionFocus({
    onlyHere: () => waiting().onlyHere,
    atEnd: () => waiting().onlyHereAtEnd,
    viewport: timelineViewport,
    content: timelineContent,
    scrollToAnchor: (anchor) => scrollToAnchor(anchor),
    gone: () => void reloadList(true).catch(() => undefined),
  });
  const jump = (question: Pick<AiOpenQuestion, "conversationId" | "anchor" | "href">) => {
    if (question.href) {
      window.location.assign(question.href);
      return;
    }
    const here = chat.activeConversationId() === question.conversationId;
    if (!here) go({ level: "chat", id: question.conversationId });
    void waitingFocus.focus(question.anchor, () => chat.activeConversationId() === question.conversationId);
  };
  /**
   * Questions beyond the strip's bounded list belong to chats that wait for the person but show none of their questions
   * in the strip; "more" opens the next of them.
   */
  const waitingMoreLabel = () => assistantMessages.resolve([locale()]).t.waitingMore({ count: waiting().more });
  const showMoreQuestions = () => {
    const listed = new Set(waiting().entries.map((question) => question.conversationId));
    const next = list()?.conversations.find((entry) => entry.runStatus === "needs_attention" && !listed.has(entry.id));
    if (next) go({ level: "chat", id: next.id });
    else {
      const first = waiting().entries[0];
      if (first) jump(first);
    }
  };

  const Hint = () => (
    <Switch>
      <Match when={!canUseComposer()}>
        <span class="assistant-pwa-hint">
          <i class="ti ti-plug-connected-x" aria-hidden="true" /> {t().noAi}
          <Show when={props.canConfigure}>
            <a class="assistant-pwa-hint__link" href="/admin/ai">
              {t().setUp}
            </a>
          </Show>
        </span>
      </Match>
      <Match when={!online() && !device.full()}>
        <span class="assistant-pwa-hint">
          <i class="ti ti-wifi-off" aria-hidden="true" /> {t().offline}
        </span>
      </Match>
      <Match when={recorder.recording()}>
        <span class="assistant-pwa-hint">
          <i class="ti ti-microphone" aria-hidden="true" /> {t().recording}
        </span>
      </Match>
      <Match when={recorder.processing()}>
        <span class="assistant-pwa-hint">
          <i class="ti ti-microphone" aria-hidden="true" /> {t().transcribing}
        </span>
      </Match>
      <Match when={menuNotice()}>
        {(notice) => (
          <span class={`assistant-pwa-hint assistant-pwa-hint--${notice().tone}`} role="alert">
            <i class={notice().tone === "error" ? "ti ti-alert-circle" : "ti ti-alert-triangle"} aria-hidden="true" /> {notice().text}
            <button type="button" class="assistant-pwa-hint__link" onClick={() => notice().retry()}>
              {t().retry}
            </button>
          </span>
        )}
      </Match>
      <Match when={unconfirmed()}>
        <span class="assistant-pwa-hint assistant-pwa-hint--warning" role="alert">
          <i class="ti ti-alert-triangle" aria-hidden="true" /> {t().unconfirmed}
          <button type="button" class="assistant-pwa-hint__link" onClick={() => void retryUnconfirmed()}>
            {t().retry}
          </button>
        </span>
      </Match>
      <Match when={notice()}>
        {(text) => (
          <span class="assistant-pwa-hint assistant-pwa-hint--error" role="alert">
            <i class="ti ti-alert-circle" aria-hidden="true" /> {text()}
          </span>
        )}
      </Match>
      <Match when={chat.error()}>
        {(text) => (
          <span class="assistant-pwa-hint assistant-pwa-hint--error" role="alert">
            <i class="ti ti-alert-circle" aria-hidden="true" /> {text()}
          </span>
        )}
      </Match>
      <Match when={device.full()}>
        <span class="assistant-pwa-hint assistant-pwa-hint--warning" role="alert">
          <i class="ti ti-alert-triangle" aria-hidden="true" /> {t().storageFull}
        </span>
      </Match>
    </Switch>
  );

  const Composer = (composer: { disabled?: boolean }) => (
    <Chat.Composer
      variant="conversation"
      value={draft.field().text}
      onValueChange={setText}
      onSubmit={(input) => send(input)}
      state={chat.runStatus() === "stopping" ? "stopping" : answering() ? "running" : sending() ? "submitting" : "idle"}
      runningSubmitIntent="queue"
      onStop={answering() ? () => void chat.abort() : undefined}
      attachments={uploads.shown(address().level === "chat" ? draftKey() : null, attachments())}
      onAttachmentsChange={(next) => setAttachments(draftKey(), aiComposerAttachmentRecords(next))}
      mentions={draft.field().mentions}
      onMentionsChange={(mentions) => draft.edit(draftKey(), { mentions: [...mentions] })}
      fileSelection={{
        onSelect: addFiles,
        accept: aiComposerFileAccept,
        disabled: chat.running(),
        label: t().attachFiles,
      }}
      accessory={
        <>
          <Show when={waiting().total > 0 && address().level !== "new"}>
            <AssistantWaitingStrip
              view={waiting()}
              conversationId={chat.activeConversationId()}
              quiet={waitingFocus.inView() !== null && waiting().total === 1}
              inView={waitingFocus.inView()}
              onJump={jump}
              onShowMore={showMoreQuestions}
              more={{ label: waitingMoreLabel(), always: false }}
            />
          </Show>
          <Recording />
          <Show when={address().level === "chat" && draft.conflict()}>
            {(conflict) => (
              <DraftConflictCard saved={conflict().saved} onKeepLocal={() => draft.keepLocal()} onUseSaved={() => draft.useSaved()} />
            )}
          </Show>
          <Show when={draft.field().quotes.length}>
            <ChatComposerQuotes
              quotes={draft.field().quotes.map((quote, index) => ({
                id: `${index}:${quote.text}`,
                author: quote.from === "user" ? assistantMessages.resolve([locale()]).t.quotedFromYou : props.name,
                text: quote.text,
                onRemove: () => draft.edit(draftKey(), { quotes: draft.field().quotes.filter((_, position) => position !== index) }),
              }))}
            />
          </Show>
        </>
      }
      // Live dictation writes into the field as on the web; offline and with a blocked microphone the button and its
      // card say why it waits. While a recording runs or its text waits, the microphone steps aside, as on the web.
      dictation={
        props.status.liveDictationAvailable && canUseComposer() && !recorder.busy() && !recorder.pendingResult()
          ? {
              source: liveDictation,
              alternative: props.status.audioModelConfigured
                ? { label: audio().recordInstead, note: audio().recordInsteadNote, run: () => void recorder.startRecording() }
                : undefined,
            }
          : undefined
      }
      // Without live dictation the microphone records instead, as the web's does; its text appears after Stop.
      microphone={
        !props.status.liveDictationAvailable &&
        props.status.audioModelConfigured &&
        canUseComposer() &&
        !recorder.busy() &&
        !recorder.pendingResult()
          ? { onDictate: () => void recorder.startRecording(), disabled: !online() }
          : undefined
      }
      placeholder={answering() ? t().queue : t().ask({ name: props.name })}
      hint={<Hint />}
      disabled={!canUseComposer() || composer.disabled}
      submitDisabled={!online() || recorder.busy() || aiModelBlocksSending(modelState(), selectedModel())}
    />
  );

  const Mark = (mark: { large?: boolean }) => (
    <span class="assistant-pwa-mark" data-size={mark.large ? "lg" : undefined} aria-hidden="true">
      <i class={props.icon} />
    </span>
  );

  const StartList = () => (
    <Switch>
      <Match when={listState() === "failed" && !list()}>
        <Placeholder state="error" description={t().listFailed} inlineAction={{ label: t().retry, onClick: retryList }} />
      </Match>
      <Match when={listState() === "loading" && !list()}>
        <h2 class="assistant-pwa-section">{t().recent}</h2>
        <SkeletonRows count={RECENT} label={t().loadingChats} />
      </Match>
      <Match when={recent().length === 0}>
        <div class="assistant-pwa-empty">
          <Placeholder illustration={<Illustration name="welcome" />} description={t().noChats} />
          <div class="assistant-pwa-starters">
            <For
              each={[
                { icon: "ti ti-camera", label: t().starterPhoto, text: t().starterPhotoText },
                { icon: "ti ti-mail-forward", label: t().starterMail, text: t().starterMailText },
                { icon: "ti ti-calendar", label: t().starterWeek, text: t().starterWeekText },
              ]}
            >
              {(starter) => (
                <Button variant="secondary" size="sm" disabled={!canUseComposer()} onClick={() => suggest(starter.text)}>
                  <i class={starter.icon} aria-hidden="true" /> {starter.label}
                </Button>
              )}
            </For>
          </div>
        </div>
      </Match>
      <Match when={true}>
        <h2 class="assistant-pwa-section">{t().recent}</h2>
        <ChatRows
          chats={recent()}
          questions={questions().items}
          selected={address().level === "chat" ? (address() as { id: string }).id : null}
          now={props.renderedAt}
          timeZone={props.timeZone}
          onOpen={open}
        />
        <Show when={total()}>
          {(count) => (
            <Link
              class="assistant-pwa-all"
              href={allChatsHref}
              onNavigate={(event) => go({ level: "all", archived: false, query: "" }, event)}
            >
              {t().allChats} <span class="assistant-pwa-all__count">{count()}</span>
              <i class="ti ti-chevron-right assistant-pwa-all__chevron" aria-hidden="true" />
            </Link>
          )}
        </Show>
      </Match>
    </Switch>
  );

  const saveDownload = (event: MouseEvent) => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[download][href]") : null;
    if (!link || new URL(link.href).origin !== location.origin || !new URL(link.href).pathname.startsWith("/api/ai/")) return;
    event.preventDefault();
    const name = link.getAttribute("download") || link.pathname.split("/").at(-1) || "file";
    void importOnDemand(() => import("@k2b/cloud/browser/files")).then((files) => files?.saveFiles([{ name, content: link.href }]));
  };

  const resend = async (pending: FailedSend) => {
    if (failedOf(pending.key)?.open) return;
    if (isKept(pending)) await send(pending.input, pending);
    else dropFailed(pending);
  };
  const discard = (pending: FailedSend) => {
    dropFailed(pending);
    const ids = uploadsOf(pending.input).map(({ id }) => id);
    if (ids.length) void uploadModule().then((upload) => upload?.discardUploads(pending.conversationId, ids));
  };
  /** After a restart: what is neither on this device nor on the server, and what the person can do with the rest. */
  const LostAttachments = (lost: { pending: FailedSend }) => (
    <div class="assistant-pwa-lost">
      <span>{t().lost({ names: lost.pending.lost!.join(", ") })}</span>
      <Show when={!lost.pending.open}>
        <Show when={lost.pending.input.text.trim() || lost.pending.input.attachments.length}>
          <button type="button" class="assistant-pwa-hint__link" onClick={() => void resend(lost.pending)}>
            {lost.pending.input.attachments.length ? t().resend : t().sendText}
          </button>
        </Show>
        <button type="button" class="assistant-pwa-hint__link" data-danger="true" onClick={() => discard(lost.pending)}>
          {t().discardMessage}
        </button>
      </Show>
    </div>
  );
  /** In a chat that the person lost: the messages that did not go out, which then have no timeline to wait in. */
  const unsentMessages = () => failed().filter(({ conversationId, open }) => conversationId === draftKey() && !open);
  const failedItems = (): ChatTimelineItem[] =>
    failed()
      .filter(
        ({ key, conversationId }) =>
          conversationId === chat.activeConversationId() && !chat.messages().some((sent) => sent.meta?.sendKey === key),
      )
      .map((pending) => ({
        kind: "message" as const,
        id: `assistant-pwa-failed-send:${pending.key}`,
        role: "user" as const,
        content: pending.lost?.length ? (
          <>
            {pending.input.text}
            <LostAttachments pending={pending} />
          </>
        ) : (
          pending.input.text
        ),
        attachments: pending.input.attachments,
        status: pending.open ? ("pending" as const) : ("error" as const),
        actionDisplay: "inline" as const,
        actions:
          pending.open || pending.lost?.length
            ? []
            : [{ id: "resend", label: t().resend, icon: "ti ti-reload", onSelect: () => resend(pending) }],
      }));

  const Timeline = () => {
    const items = createAiChatTimeline({
      messages: chat.messages,
      activeTurn: chat.activeTurn,
      reconnecting: () => chat.streamStatus() === "reconnecting",
      timeZone: props.timeZone,
      renderedAt: props.renderedAt,
    });
    return (
      <Chat.Timeline
        class="assistant-pwa-timeline"
        conversationKey={chat.activeConversationId()}
        // The message sent from here stands in the chat at once and says that it waits for the server.
        items={[
          ...items().map((item) =>
            item.kind === "message" && item.role === "user" && String(item.id).startsWith("pending-")
              ? { ...item, status: "pending" as const }
              : item,
          ),
          ...failedItems(),
        ]}
        loading={chat.loadingConversation()}
        hasMore={chat.hasMoreHistory()}
        loadingOlder={chat.loadingOlder()}
        onLoadOlder={chat.loadOlderMessages}
        onActionError={(error) => chat.setError(error instanceof Error ? error.message : String(error))}
        viewportRef={setTimelineViewport}
        contentRef={setTimelineContent}
        scrollToAnchorRef={(scroll) => {
          scrollToAnchor = scroll;
        }}
      />
    );
  };

  const ChatPane = () => (
    <Switch>
      <Match when={missing()}>
        <AssistantLostChat
          reason={chat.ended()?.reason ?? t().chatUnavailableText}
          signedOut={chat.ended()?.signedOut ?? false}
          // The address of a lost chat is that of the start already.
          leave={{ label: t().backToChats, onClick: () => (chat.ended() ? show({ level: "start" }) : go({ level: "start" })) }}
          text={[...unsentMessages().map(({ input }) => input.text), draft.field().text].filter((text) => text.trim()).join("\n\n")}
          files={[
            ...unsentMessages().flatMap(({ input, lost = [] }) => [
              ...unsentFileNames(aiComposerAttachmentRecords(input.attachments)),
              ...lost,
            ]),
            ...unsentFileNames(draft.field().attachments),
          ]}
          onDiscard={() => {
            for (const message of unsentMessages()) dropFailed(message);
            draft.discard(draftKey());
          }}
          recording={recorder.unsent()}
        />
      </Match>
      <Match when={address().level === "new" || (address().level !== "chat" && !chat.activeConversationId())}>
        <div class="assistant-pwa-new">
          <div class="assistant-pwa-new__head">
            <Mark large />
          </div>
          <div class="assistant-pwa-new__composer" data-k2b-shell-bottom>
            <Composer />
          </div>
        </div>
      </Match>
      <Match when={true}>
        <div class="assistant-pwa-chat">
          {/* A download link of the chat leads outside the app, where its session does not go; the file is fetched and
              saved instead. */}
          <div class="assistant-pwa-chat__timeline" ref={(element) => element.addEventListener("click", saveDownload)}>
            <Switch>
              <Match when={openFailed()}>
                <Placeholder
                  state="error"
                  description={t().chatFailed}
                  inlineAction={{ label: t().retry, onClick: () => void openChat(chat.activeConversationId()!) }}
                />
              </Match>
              <Match when={chat.loadingConversation()}>
                <div class="assistant-pwa-chat-skeleton" role="status" aria-busy="true" aria-label={t().loadingChat}>
                  <Skeleton class="assistant-pwa-skeleton-bubble" />
                  <Skeleton class="assistant-pwa-skeleton-line" />
                  <Skeleton class="assistant-pwa-skeleton-line" />
                  <Skeleton class="assistant-pwa-skeleton-line" />
                </div>
              </Match>
              <Match when={true}>
                <AiChatActionsProvider
                  actions={{
                    renderTurnErrorAction: (error) => (props.canConfigure ? <TurnErrorAction error={error} canConfigure /> : undefined),
                    // The same version card as the workspace: on a phone it says where switching on works.
                    renderCodeAuthoringStop: (state, continuable, superseded) => (
                      <AssistantAuthoringStop state={state} continuable={continuable} superseded={superseded} />
                    ),
                    renderCodeDecision: (entry) => (
                      <AssistantCodeDecisionEntry entry={entry} messages={chat.messages} timeZone={props.timeZone} />
                    ),
                    renderSecretRequest: (request) => (
                      <SecretRequestEntry
                        {...request}
                        conversationId={chat.activeConversationId}
                        timeZone={props.timeZone}
                        titles={secretTitles}
                      />
                    ),
                    renderCodeVersion: (version) => (
                      <AssistantLiveProvider value={liveHub}>
                        <AssistantCodeVersionCard
                          store={codeVersionCards}
                          {...version}
                          timeZone={props.timeZone}
                          onAsk={(text) => void send({ intent: "send", text, attachments: [] }, { quotes: [] })}
                        />
                      </AssistantLiveProvider>
                    ),
                    actionDisabled: () => chat.runStatus() === "stopping",
                    onCheckAction: (request) => chat.checkAction(request),
                    onEditDraft: (request, values, digest) => chat.editDraft(request, values, digest),
                    onChoice: (request, blockId, ids) => chat.submitChoice(request, blockId, ids),
                    onForm: (request, blockId, values) => chat.submitForm(request, blockId, values),
                    onShowQuestion: (anchor) => {
                      const conversationId = chat.activeConversationId();
                      if (conversationId) jump({ conversationId, anchor });
                    },
                    onApproval: async (request, input) => {
                      if (await chat.respondToApproval(request, input)) return;
                      // The card says itself that the answer is not confirmed; the field's hint line stays free.
                      const reason = chat.error() ?? t().retry;
                      chat.setError(null);
                      throw new Error(reason);
                    },
                    // Questions in the chat are answered here as in the workspace.
                    onFrontendToolResult: async (request, result) => {
                      if (await chat.submitFrontendToolResult(request, result)) return;
                      const reason = chat.error() ?? t().retry;
                      chat.setError(null);
                      throw new Error(reason);
                    },
                    newestMessageId: chat.newestMessageId,
                    onRetryMessage: async (entry, input) => {
                      if (await chat.retryUserMessage(entry.id, { ...input, model: selectedModel() })) return;
                      const reason = chat.error() ?? t().retry;
                      // The notice and the edit dialog show the reason at their button.
                      chat.setError(null);
                      throw new Error(reason);
                    },
                    onContinueTurn: async (message) => {
                      if (!(await send({ intent: "send", text: message, attachments: [] }, { quotes: [] }))) throw new Error(t().retry);
                    },
                    fileUrl: chat.fileContentUrl,
                  }}
                >
                  <Chat class="assistant-pwa-chat__root">
                    <Timeline />
                  </Chat>
                </AiChatActionsProvider>
              </Match>
            </Switch>
          </div>
          <div class="assistant-pwa-chat__composer" data-k2b-shell-bottom>
            <Composer disabled={chat.loadingConversation() || openFailed()} />
          </div>
        </div>
      </Match>
    </Switch>
  );

  const newChatButton = () => (
    <IconButtonLink
      label={t().newChat}
      href={newChatHref}
      onClick={(event: MouseEvent) => {
        event.preventDefault();
        go({ level: "new" });
      }}
    >
      <i class="ti ti-edit" aria-hidden="true" />
    </IconButtonLink>
  );
  // Beside every chat the search field is already in view, so the head drops its magnifier there.
  const actions = (): JSX.Element => (
    <>
      <Show when={!listView()}>
        <IconButtonLink
          label={t().searchChats}
          href={allChatsHref}
          onClick={(event: MouseEvent) => {
            event.preventDefault();
            go({ level: "all", archived: false, query: "" });
          }}
        >
          <i class="ti ti-search" aria-hidden="true" />
        </IconButtonLink>
      </Show>
      {newChatButton()}
    </>
  );

  // ---- "…" of a chat: rename, pin, archive. A failure stays in the field's hint line, where it moves nothing; a
  // refusal says it failed, a missing answer that it is not confirmed. Each can be tried again, because doing it twice
  // changes nothing.
  const [menuNotice, setMenuNotice] = createSignal<{ text: string; tone: "error" | "warning"; retry: () => void } | null>(null);
  const mutate = async (label: string, run: () => Promise<void>) => {
    setMenuNotice(null);
    try {
      await run();
      setListRevision((value) => value + 1);
      void reloadList(true).catch(() => undefined);
    } catch (error) {
      const unconfirmed = error instanceof TypeError || !navigator.onLine;
      setMenuNotice({
        text: unconfirmed ? t().unconfirmedAction({ action: label }) : t().failedAction({ action: label }),
        tone: unconfirmed ? "warning" : "error",
        retry: () => void mutate(label, run),
      });
    }
  };
  const openConversation = () => {
    const current = address();
    return current.level === "chat" ? (chat.conversation() ?? list()?.conversations.find((entry) => entry.id === current.id)) : undefined;
  };
  const rename = async () => {
    const conversation = openConversation();
    const id = chat.activeConversationId();
    if (!conversation || !id) return;
    const title = await prompts.prompt(t().renamePrompt, conversation.title, { title: t().renameTitle });
    if (!title?.trim() || title.trim() === conversation.title) return;
    await mutate(t().rename, async () => {
      await assistantApi.updateConversation(id, { title: title.trim() });
      await chat.refreshActiveConversation();
    });
  };
  const togglePin = () => {
    const conversation = openConversation();
    const id = chat.activeConversationId();
    if (!conversation || !id) return;
    const pinned = !conversation.pinnedAt;
    void mutate(pinned ? t().pin : t().unpin, async () => {
      await assistantApi.setConversationPinned(id, pinned);
      await chat.refreshActiveConversation();
    });
  };
  const archive = () => {
    const conversation = openConversation();
    const id = chat.activeConversationId();
    if (!conversation || !id) return;
    void mutate(t().archiveChat, async () => {
      const queuedMessageCount = await assistantApi
        .loadQueuedMessages(id)
        .then((entries) => entries.length)
        .catch(() => undefined);
      if (queuedMessageCount !== 0) {
        const { confirmAssistantArchive } = await import("../frontend/confirm-archive");
        if (!(await confirmAssistantArchive(conversation, locale(), queuedMessageCount))) return;
      }
      await assistantApi.archiveConversation(id);
      // Back to the list, which no longer shows the chat; a short note offers the way back and moves nothing.
      const view = listView();
      const target: PwaAddress = view ? { level: "all", archived: view.archived, query: "" } : { level: "start" };
      show(target);
      navigate(addressHref(target), { replace: true, scroll: "manual", state: null });
      toast.success(t().archived({ title: conversation.title }), {
        action: {
          label: t().undo,
          variant: "ghost",
          onClick: () =>
            void mutate(t().restore, async () => {
              await assistantApi.restoreConversation(id);
              go({ level: "chat", id });
            }),
        },
      });
    });
  };
  const chatMenu = () => {
    const pinned = Boolean(openConversation()?.pinnedAt);
    // Offline each entry would change the chat on the server, so each waits; the section says why.
    const offline = !online();
    const items = [
      { label: t().rename, icon: "ti ti-pencil", disabled: offline, action: () => void rename() },
      { label: pinned ? t().unpin : t().pin, icon: pinned ? "ti ti-pinned-off" : "ti ti-pin", disabled: offline, action: togglePin },
      { label: t().archiveChat, icon: "ti ti-archive", disabled: offline, action: archive },
    ];
    return (
      <Dropdown.Root
        position="bottom-right"
        items={offline ? [{ sectionLabel: t().offlineSection, items }] : items}
        phone="sheet"
        variant="touch"
        sheetTop={() => <p class="assistant-pwa-sheet-title">{chatTitle()}</p>}
      >
        <Dropdown.Trigger iconOnly label={t().more}>
          <i class="ti ti-dots" aria-hidden="true" />
        </Dropdown.Trigger>
      </Dropdown.Root>
    );
  };

  return (
    <div ref={root} class="assistant-pwa">
      <AppWorkspace flat mobileSurface="flush" resizable={false} class="assistant-pwa-workspace">
        <AppWorkspace.Content>
          <AppWorkspace.Main level={level()} onLevelNavigate={back}>
            <AppWorkspace.MainPane
              id="start"
              label={listView() ? (listView()!.archived ? t().archive : t().allChats) : props.name}
              lead={listView() ? undefined : <Mark />}
              href={listView() ? addressHref({ level: "all", archived: listView()!.archived, query: "" }) : startHref}
              back={
                listView()
                  ? listView()!.archived
                    ? { href: allChatsHref, label: t().allChats }
                    : { href: startHref, label: props.name }
                  : undefined
              }
              actions={actions()}
              defaultSize={352}
              minSize={352}
              maxSize={352}
            >
              <Show
                when={listView()}
                keyed
                fallback={
                  <div class="assistant-pwa-start">
                    <div class="assistant-pwa-list">
                      <StartList />
                    </div>
                    <div class="assistant-pwa-start__composer assistant-pwa-narrow-only" data-k2b-shell-bottom>
                      <Show when={address().level === "start"}>
                        <Composer disabled={listState() === "loading"} />
                      </Show>
                    </div>
                  </div>
                }
              >
                {(view) => (
                  <AllChats
                    archived={view.archived}
                    initial={allChatsSnapshot(view.archived)}
                    questions={questions().items}
                    selected={address().level === "chat" ? (address() as { id: string }).id : null}
                    now={props.renderedAt}
                    timeZone={props.timeZone}
                    online={online()}
                    onOpen={open}
                    onQueryChange={changeQuery}
                    onArchive={(event) => go({ level: "all", archived: true, query: "" }, event)}
                    revision={listRevision()}
                  />
                )}
              </Show>
            </AppWorkspace.MainPane>
            <AppWorkspace.MainPane
              id="chat"
              label={chatTitle()}
              scroll={false}
              actions={address().level === "chat" && !missing() && !openFailed() ? chatMenu() : undefined}
            >
              <ChatPane />
            </AppWorkspace.MainPane>
          </AppWorkspace.Main>
        </AppWorkspace.Content>
      </AppWorkspace>
    </div>
  );
}
