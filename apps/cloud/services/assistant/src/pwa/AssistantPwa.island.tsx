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
  aiComposerSendInput,
  aiModelBlocksSending,
  createAiChatTimeline,
  readAiComposerFiles,
} from "@k2b/cloud/ai/ui";
import { pwaDrafts } from "@k2b/cloud/browser/pwa-drafts";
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
import { assistantMessages } from "../frontend/messages";
import { restoreIntoDraft } from "../frontend/queue-restore";
import { waitingQuestionsView } from "../frontend/waiting-questions";
import type { SecretTitles } from "../secret-titles";
import type { AssistantSidebarChat } from "../sidebar";
import { AllChats, type AllChatsSnapshot } from "./AllChats";
import { createChatDraft, NEW_DRAFT } from "./chat-draft";
import { pwaMessages } from "./messages";
import { createOnline } from "./online";
import { addressHref, allChatsHref, newChatHref, type PwaAddress, pwaAddress, startHref } from "./paths";
import { ChatRows, SkeletonRows } from "./rows";
import type { StoredChatFile } from "./upload";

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
      }),
    ),
  ),
);
/**
 * A message that did not reach its chat stays in the timeline with "Send again" instead of in the field. Every attempt
 * goes out with the same `key`, so it arrives once. `fromField`: it is what the field held. `open`: an attempt runs, or
 * its answer is missing. `lost`: the names of its attachments, which this device does not keep over a restart.
 */
type FailedSend = {
  key: string;
  conversationId: string;
  input: ChatSubmitInput;
  quotes: AiQuoteDraft[];
  fromField?: boolean;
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
  const [missing, setMissing] = createSignal(props.initialAddress.level === "chat" && !props.initialDetail);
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
  });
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
  followMessageDrafts(chat, props.initialLiveCursor);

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
    setMissing(false);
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
  const draft = createChatDraft({
    chat,
    userId: props.userId,
    key: draftKey,
    online,
    saveFailed: () => audio().saveFailed,
    message: (field) => {
      const { stored, waiting } = uploadedFiles(field.attachments);
      const attachments = aiChatAttachments(field.attachments);
      const message = aiComposerSendInput({ intent: "send", text: field.text, mentions: field.mentions, attachments });
      return {
        message: { ...message, files: undefined, storedFiles: [...(message.storedFiles ?? []), ...stored], quotes: field.quotes },
        complete: waiting === 0,
      };
    },
    unsent: (key, { text, attachments }) =>
      keptMessages(key).some(
        (kept) => kept.text.trim() === text.trim() && (text.trim() || attachments.every(({ name }) => kept.lost.includes(name))),
      ),
  });
  const attachments = () => draft.field().attachments;
  const setAttachments = (key: string, next: AiComposerAttachment[]) => draft.edit(key, { attachments: next });
  const setText = (value: string, reason?: "submit" | "restore") => {
    const { text, mentions } = draft.field();
    draft.edit(draftKey(), { text: value, mentions: reconcileChatMentions(text, value, mentions) }, reason);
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
  const keptMessages = (conversationId: string) =>
    KeptMessagesSchema.safeParse(pwaDrafts.read(props.userId, failedId(conversationId))).data ?? [];
  /** False once another window of the app discarded the message, or saw it arrive. */
  const isKept = ({ conversationId, key }: FailedSend) => keptMessages(conversationId).some((kept) => kept.key === key);
  /**
   * Changes only the entry of `key`: another page of the app may have kept its own message here meanwhile. False: the
   * storage is full, and only this page has the message.
   */
  const keepMessage = (conversationId: string, key: string, message?: ReturnType<typeof keptMessages>[number]) => {
    const all = keptMessages(conversationId);
    const known = all.some((kept) => kept.key === key);
    const kept = [
      ...all.flatMap((other) => (other.key !== key ? [other] : message ? [message] : [])),
      ...(message && !known ? [message] : []),
    ];
    if (kept.length) return pwaDrafts.write(props.userId, failedId(conversationId), JSON.stringify(kept));
    pwaDrafts.remove(props.userId, failedId(conversationId));
    return true;
  };
  const failedOf = (key: string) => failed().find((entry) => entry.key === key);
  /**
   * A new failure stands at the end of the chat as its own entry; one that is known keeps its place. True: this device keeps
   * it, also over a restart.
   */
  const putFailed = (entry: FailedSend) => {
    setFailed((all) => (failedOf(entry.key) ? all.map((other) => (other.key === entry.key ? entry : other)) : [...all, entry]));
    const { key, conversationId, input, quotes, lost = [] } = entry;
    const attached = [...input.attachments, ...(input.mentions ?? []).map((mention) => mention.attachment)];
    const kept = keepMessage(conversationId, key, { key, text: input.text, quotes, lost: [...lost, ...attached.map(({ name }) => name)] });
    if (kept) draft.release(conversationId);
    return kept;
  };
  /** The only place that removes a message from this device: the server has it, or the person discards it. */
  const dropFailed = ({ key, conversationId }: FailedSend) => {
    setFailed((current) => current.filter((entry) => entry.key !== key));
    keepMessage(conversationId, key);
  };
  /** A message that did not go out waits in its chat. One that this device cannot keep goes back into its field. */
  const notSent = (message: FailedSend) => {
    if (!isKept(message)) return dropFailed(message);
    if (putFailed({ ...message, open: false }) || !message.fromField) return;
    dropFailed(message);
    returnToField(message.conversationId, message);
  };
  const returnToField = (key: string, { input, quotes }: Pick<FailedSend, "input" | "quotes">) => {
    const { text, mentions = [] } = input;
    const returned = { text, mentions: [...mentions], attachments: aiComposerAttachmentRecords(input.attachments), quotes };
    draft.edit(key, restoreIntoDraft(draft.fieldOf(key), returned), "restore");
  };
  const restoreFailed = (conversationId: string) => {
    if (failed().some((entry) => entry.conversationId === conversationId)) return;
    const messages = keptMessages(conversationId).map(({ text, ...entry }) => ({
      ...entry,
      conversationId,
      input: { intent: "send" as const, text, attachments: [] },
      open: true,
    }));
    setFailed((current) => [...current, ...messages]);
    // The app may have ended before the answer to the last attempt came.
    for (const message of messages)
      void chat.hasArrived(conversationId, message.key).then((arrived) => (arrived ? dropFailed(message) : notSent(message)));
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
    if (result === "refused") return notSent(message);
    dropFailed(message);
    if (message.fromField) draft.taken(target);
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
      draft.starting(input.text);
      const created = await startChat();
      if (!created) {
        draft.starting("");
        if (draftKey() === NEW_DRAFT) return false;
        // Another field is open by now, and the composer would put the text back into that one.
        returnToField(NEW_DRAFT, { input, quotes });
        return true;
      }
      target = created.id;
    }
    const conversationId = target;
    const shown = () => chat.activeConversationId() === conversationId;
    const attempt: FailedSend = {
      key: besideField?.key ?? crypto.randomUUID(),
      conversationId,
      input,
      quotes,
      fromField: !besideField,
      lost: besideField?.lost,
    };
    // If the storage is full, what this device kept of the field stays until the server has the words.
    const kept = putFailed({ ...attempt, open: true });
    if (starts) {
      if (kept) draft.taken(NEW_DRAFT);
      if (shown()) go({ level: "chat", id: conversationId });
    }
    if (besideField?.key && (await chat.hasArrived(conversationId, attempt.key))) {
      dropFailed(attempt);
      if (shown()) await chat.refreshActiveConversation().catch(() => undefined);
      return true;
    }
    const submit = async (origin: { besideDraft: true } | { expectedDraftRevision: number }) => {
      // The stored draft can still hold the words of a message that goes out again, also when the app ends right after it.
      if (besideField?.key && !(await draft.withdraw(conversationId))) return false;
      const message = { ...(await withUploadedFiles(input)), quotes, conversationId, model, sendKey: attempt.key, ...origin };
      if (!isKept(attempt)) return false;
      // Whether a chat is busy is known only once it is open and loaded. The queue takes both: it starts at once if it can.
      return input.intent === "queue" || !shown() || chat.conversation()?.id !== conversationId || chat.running()
        ? chat.queueMessage(message)
        : chat.send(message);
    };
    const sent = await during(
      conversationId,
      besideField ? submit({ besideDraft: true }) : draft.sending(conversationId, (base) => submit({ expectedDraftRevision: base })),
    ).catch(() => false);
    // The message stands in the timeline either way: one without a confirmation tries the same submission again from
    // the hint line, one that never arrived waits there with "Send again".
    const unknown = !sent && chat.uncertainSubmissions()[conversationId] === attempt.key;
    if (!sent && shown()) chat.setError(null);
    if (unknown) unconfirmedSends.set(conversationId, attempt);
    else if (sent) {
      dropFailed(attempt);
      if (!besideField) draft.taken(conversationId);
      if (starts && !kept) draft.taken(NEW_DRAFT);
    } else notSent(attempt);
    if (sent || !shown()) void reloadList(true).catch(() => undefined);
    return true;
  };

  // ---- attachments of an open chat upload while the person writes, so sending does not wait for them. Each shows its
  // progress, a failure with "Upload again", or offline that it waits for the network; with the network back the
  // waiting ones go on by themselves. A new chat has no place for files yet: its files upload when it is sent.
  type Upload =
    | { state: "uploading"; progress: number; done: Promise<StoredChatFile | null> }
    | { state: "failed" | "waiting" }
    | { state: "done"; file: StoredChatFile };
  const [uploads, setUploads] = createSignal<Record<string, Upload>>({});
  const setUpload = (id: string, upload: Upload | null) =>
    setUploads((current) => {
      const next = { ...current };
      if (upload) next[id] = upload;
      else delete next[id];
      return next;
    });
  const uploadable = (record: AiComposerAttachment): record is Extract<AiComposerAttachment, { kind: "image" | "file" }> =>
    record.kind === "image" || record.kind === "file";
  const startUpload = (conversationId: string, record: AiComposerAttachment) => {
    if (!uploadable(record)) return;
    if (!navigator.onLine) {
      setUpload(record.id, { state: "waiting" });
      return;
    }
    const done = importOnDemand(() => import("./upload"))
      .then((upload) => {
        if (!upload) throw new Error("upload_module_unavailable");
        return upload.uploadChatFile(conversationId, record.file, (progress) => {
          const current = uploads()[record.id];
          if (current?.state === "uploading") setUpload(record.id, { ...current, progress });
        });
      })
      .then(
        (file) => {
          if (uploads()[record.id]) setUpload(record.id, { state: "done", file });
          return file;
        },
        () => {
          if (uploads()[record.id]) setUpload(record.id, { state: navigator.onLine ? "failed" : "waiting" });
          return null;
        },
      );
    setUpload(record.id, { state: "uploading", progress: 0, done });
  };
  onMount(() => {
    const resume = () => {
      const key = draftKey();
      if (key === NEW_DRAFT) return;
      for (const record of draft.fieldOf(key).attachments) if (uploads()[record.id]?.state === "waiting") startUpload(key, record);
    };
    window.addEventListener("online", resume);
    onCleanup(() => window.removeEventListener("online", resume));
  });
  /** What the field shows of each attachment: its upload's progress or state, otherwise the attachment itself. */
  const shownAttachments = () =>
    aiChatAttachments(attachments()).map((attachment) => {
      const upload = uploads()[attachment.id];
      const key = draftKey();
      const record = attachments().find((entry) => entry.id === attachment.id);
      if (upload?.state === "uploading") return { ...attachment, progress: upload.progress };
      if (upload?.state === "failed" && record)
        return {
          ...attachment,
          action: {
            id: "upload-again",
            label: t().uploadAgain,
            icon: "ti ti-alert-circle",
            variant: "danger" as const,
            onSelect: () => startUpload(key, record),
          },
        };
      if (upload?.state === "waiting")
        return {
          ...attachment,
          action: { id: "waiting", label: t().waitingForNetwork, icon: "ti ti-wifi-off", disabled: true, onSelect: () => {} },
        };
      return attachment;
    });
  /** The files of a field that are in the chat already, and how many are not. */
  const uploadedFiles = (records: readonly AiComposerAttachment[]) => {
    const states = records.filter(uploadable).map((record) => uploads()[record.id]);
    const stored = states.flatMap((upload) => (upload?.state === "done" ? [upload.file] : []));
    return { stored, waiting: states.length - stored.length };
  };
  /** The send input with every file already in the chat sent by reference; the rest uploads with the message. */
  const withUploadedFiles = async (input: ChatSubmitInput) => {
    const records = aiComposerAttachmentRecords(input.attachments);
    const stored: StoredChatFile[] = [];
    const pending = new Set<File>();
    for (const record of records) {
      const upload = uploads()[record.id];
      const file = upload?.state === "uploading" ? await upload.done : upload?.state === "done" ? upload.file : null;
      if (file && uploadable(record)) {
        stored.push(file);
        pending.add(record.file);
      }
    }
    const message = aiComposerSendInput(input);
    const files = message.files?.filter((file) => !pending.has(file));
    return {
      ...message,
      files: files?.length ? files : undefined,
      storedFiles: [...(message.storedFiles ?? []), ...stored].length ? [...(message.storedFiles ?? []), ...stored] : undefined,
    };
  };

  const addFiles = async (selected: readonly File[]) => {
    const key = draftKey();
    const current = draft.fieldOf(key).attachments;
    const result = await readAiComposerFiles(selected, {
      acceptsImages: props.status.visionModelConfigured,
      locale: locale(),
      currentCount: current.length,
      currentImageBytes: current.reduce((sum, file) => sum + (file.kind === "image" ? file.size : 0), 0),
    });
    setAttachments(key, [...draft.fieldOf(key).attachments, ...result.attachments]);
    if (key !== NEW_DRAFT) for (const record of result.attachments) startUpload(key, record);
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
    // The field's text is taken along when the recording is inserted, so later edits never block inserting.
    generation: () => 0,
    live: liveHub,
    ensureTarget: async () => {
      const key = draftKey();
      if (key !== NEW_DRAFT) return recordingTarget() ? { key, target: key } : null;
      // A recording needs its chat first, as sending does; the field's text and files move along into it.
      const created = await startChat();
      if (!created || chat.activeConversationId() !== created.id) return null;
      const moved = draft.fieldOf(NEW_DRAFT).attachments;
      draft.move(NEW_DRAFT, created.id);
      for (const record of moved) startUpload(created.id, record);
      go({ level: "chat", id: created.id });
      return { key: created.id, target: created.id };
    },
    apply: async (key, target, id) => {
      if (chat.activeConversationId() !== target) return false;
      // An earlier try may have inserted the recording without its answer arriving: then the draft holds its text already.
      const before = await fetch(`/api/ai/conversations/${target}/dictations/${id}`).then(
        (response) => (response.ok ? (response.json() as Promise<{ disposition: string; text?: string | null }>) : null),
        () => null,
      );
      if (!before) return false;
      if (before.disposition === "applied") return Boolean(await chat.loadDraft(target));
      if (before.disposition !== "pending") return true;
      const saved = await draft.save(key);
      if (!saved) return false;
      const generation = draft.generation(key);
      return draft.afterSaves(key, async (base) => {
        const response = await fetch(`/api/ai/conversations/${target}/dictations/${id}/apply`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedRevision: base, content: saved.content }),
        });
        if (!response.ok) {
          await chat.loadDraft(target);
          return false;
        }
        const result: { disposition: string; draft: AiConversationDraft | null } = await response.json();
        if (result.draft) draft.joined(key, result.draft, { text: before.text ?? "" }, generation);
        else if (result.disposition === "applied") await chat.loadDraft(target);
        return result.disposition === "applied";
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
      <Match when={!online()}>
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
      attachments={shownAttachments()}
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
                <Button variant="secondary" size="sm" disabled={!canUseComposer()} onClick={() => setText(starter.text)}>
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
  /** After a restart: what this device did not keep, and what the person can do with the rest. */
  const LostAttachments = (lost: { pending: FailedSend }) => (
    <div class="assistant-pwa-lost">
      <span>{t().lost({ names: lost.pending.lost!.join(", ") })}</span>
      <Show when={!lost.pending.open}>
        <Show when={lost.pending.input.text.trim()}>
          <button type="button" class="assistant-pwa-hint__link" onClick={() => void resend(lost.pending)}>
            {t().sendText}
          </button>
        </Show>
        <button type="button" class="assistant-pwa-hint__link" data-danger="true" onClick={() => dropFailed(lost.pending)}>
          {t().discardMessage}
        </button>
      </Show>
    </div>
  );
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
        <div class="assistant-pwa-full">
          <Placeholder
            variant="panel"
            description={t().chatUnavailableText}
            inlineAction={{ label: t().backToChats, onClick: () => go({ level: "start" }) }}
            illustration={<Illustration name="lock" />}
            state="no-access"
          />
        </div>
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
                    onRetryMessage: async (entry, input) => {
                      if (!(await chat.retryUserMessage(entry.id, { ...input, model: selectedModel() })))
                        throw new Error(chat.error() ?? t().retry);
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
