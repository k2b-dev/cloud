import type { ChatChapter, ChatTimelineItem } from "@k2b/ui";
import { Chat, useLocale } from "@k2b/ui";
import {
  type Accessor,
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  For,
  getOwner,
  type JSX,
  onCleanup,
  onMount,
  type Setter,
  Show,
  sharedConfig,
} from "solid-js";
import { isServer } from "solid-js/web";
import { blockWords } from "../../blocks/messages";
import { importOnDemand } from "../../browser/reload";
import type { AiActiveTurn } from "../client/projection";
import { aiModelChooserMessages } from "../model-chooser-messages";
import { type AiActiveTurnSegment, type AiTurnBlock, splitActiveTurnBlocks } from "../protocol";
import { type AiAssistantTimelineItem, buildAiMessageTimeline } from "../timeline";
import type { AiConversationTimelineEntry, AiStoredMessage, AiTurnError } from "../types";
import { AiReaderTimeZoneProvider } from "./action-sentences";
import { aiChatDoneItem } from "./chat-done-line";
import {
  type AiChatActions,
  AiChatActionsProvider,
  type AiConfirmRetry,
  type AiSecretRequestView,
  createAssistantMessageActions,
  useAiChatActions,
} from "./message-actions";
import { isRecord, isSurveyToolName, textFromMessage } from "./message-utils";
import { aiChatMessages } from "./messages";
import { type AiStopNotice, aiMessageStopNotice, stoppedByPerson } from "./stop-notice";
import { type AiToolDisclosureState, createAiToolDisclosureState } from "./tool-disclosure";
import { aiTurnErrorCanRetry } from "./turn-error";
import { type AiTurnLayout, type AiTurnPhase, layoutAiTurn, showsNothing, storedPhase, waitsForUser } from "./turn-layout";
import { type AiTurnDuration, type AiTurnSegment, AiTurnView } from "./turn-view";
import {
  AiUserMessageQuotes,
  aiSteerMessageText,
  aiUserMessageAttachments,
  aiUserMessageSource,
  aiUserMessageText,
  createAiSteerMessageActions,
  createAiUserMessageActions,
} from "./user-message";
import { CloudSurveyResultBlock } from "./visual-tools";
import { collectAiWakeupLines } from "./wakeup-plan";

export type AiChatTimelineSession = {
  messages: readonly AiStoredMessage[];
  activeTurn: AiActiveTurn | null;
};

export { type AiChatActions, AiChatActionsProvider, type AiSecretRequestView };

type AssistantBlock = AiAssistantTimelineItem["blocks"][number];
type SurveyResultBlock = Extract<AssistantBlock, { kind: "tool" }>;
type SurveySegment = { type: "assistant"; blocks: AssistantBlock[] } | { type: "survey"; block: SurveyResultBlock };

// Presentation only: the accepted answer remains a tool result in the protocol.
const splitSurveyResults = (blocks: AssistantBlock[]): SurveySegment[] => {
  const segments: SurveySegment[] = [];
  for (const block of blocks) {
    if (
      block.kind === "tool" &&
      isSurveyToolName(block.name) &&
      block.status === "completed" &&
      !block.isError &&
      isRecord(block.result) &&
      block.result.submitted === true
    ) {
      segments.push({ type: "survey", block });
    } else {
      const previous = segments.at(-1);
      if (previous?.type === "assistant") previous.blocks.push(block);
      else segments.push({ type: "assistant", blocks: [block] });
    }
  }
  return segments;
};

const surveyItem = (block: SurveyResultBlock, turnId: string): ChatTimelineItem => ({
  kind: "message",
  id: `survey-answer:${turnId}:${block.callId}`,
  role: "user",
  content: <CloudSurveyResultBlock args={block.args} result={block.result} />,
});

/**
 * Timeline ids of a turn's assistant segments. A segment is named by what opened it: `start`, the steering message, or
 * the accepted survey answer before it. A live turn and its history produce the same ids, also for consecutive steering
 * messages, and loading older history does not rename a segment, so the timeline keeps the same elements.
 */
const createSegmentIds = () => {
  const used = new Map<string, number>();
  return (turnId: string, opener: string) => {
    const base = `ai-turn:${turnId}:${opener}`;
    // A turn that was compacted while it ran is split in history; its later part continues the same name.
    const count = used.get(base) ?? 0;
    used.set(base, count + 1);
    return count === 0 ? base : `${base}:${count}`;
  };
};

const steerOpener = (steerId: string) => `steer:${steerId}`;
const surveyOpener = (callId: string) => `survey:${callId}`;

/** History stores consecutive steering messages before the blocks they steered; the last one opened the segment. */
const leadingSteerOpener = (blocks: readonly AssistantBlock[]): string | null => {
  let opener: string | null = null;
  for (const block of blocks) {
    if (block.kind !== "steer_applied") break;
    opener = steerOpener(block.steerId);
  }
  return opener;
};

/** Responses with a work line, rich places, or a failure notice span the message column so their right edges align. */
const isWideLayout = (layout: AiTurnLayout, error?: AiTurnError) =>
  layout.showWork || layout.results.length > 0 || layout.actions.length > 0 || Boolean(error);

const isEmptyLayout = (layout: AiTurnLayout) => !isWideLayout(layout) && layout.text.length === 0;

/**
 * Turn views live in their own roots, keyed by timeline id. A changed segment updates its view instead of
 * replacing it, so host state inside a turn, such as a running Studio session, survives every update.
 */
const createTurnViews = (disclosureState: AiToolDisclosureState, timeZone: string | undefined) => {
  const owner = getOwner();
  const views = new Map<string, { set: Setter<AiTurnSegment>; content: JSX.Element; dispose: () => void }>();
  onCleanup(() => {
    for (const view of views.values()) view.dispose();
    views.clear();
  });
  return {
    workOpen: (id: string) => disclosureState.get(`work:${id}`) === true,
    content(segment: AiTurnSegment): JSX.Element {
      const existing = views.get(segment.id);
      if (existing) {
        existing.set(() => segment);
        return existing.content;
      }
      return createRoot((dispose) => {
        const [current, set] = createSignal(segment);
        const content = (
          <AiReaderTimeZoneProvider value={timeZone}>
            <AiTurnView segment={current} disclosureState={disclosureState} />
          </AiReaderTimeZoneProvider>
        );
        views.set(segment.id, { set, content, dispose });
        return content;
      }, owner);
    },
    retain(ids: ReadonlySet<string>) {
      for (const [id, view] of views) {
        if (ids.has(id)) continue;
        view.dispose();
        views.delete(id);
      }
    },
  };
};

type TurnViews = ReturnType<typeof createTurnViews>;

/** A segment's final text is what Copy copies; intermediate texts stay in the work line. */
const finalText = (layout: AiTurnLayout) =>
  layout.text
    .map((block) => block.text)
    .join("\n\n")
    .trim();

const storedItems = (
  messages: readonly AiStoredMessage[],
  actions: AiChatActions,
  views: TurnViews,
  locale: string,
  activeTurnId: string | null,
  /** The request's time zone; server and browser name the same clock time with it. */
  timeZone: string | undefined,
  confirmRetry: AiConfirmRetry,
  renderedAt?: string,
): ChatTimelineItem[] => {
  const idle = activeTurnId === null;
  const timeline = buildAiMessageTimeline([...messages]);
  const lastItemOfLoop = new Map<string, number>();
  // A failed turn's notice ends its last item, which is its user message when the model never answered.
  const lastEntryOfLoop = new Map<string, number>();
  timeline.forEach((item, index) => {
    const loopId =
      item.type === "summary" || item.type === "code-decision" || item.type === "chat-done"
        ? null
        : item.type === "user" || item.type === "code-review-start"
          ? item.entry.loopId
          : item.loopId;
    if (!loopId) return;
    lastEntryOfLoop.set(loopId, index);
    if (item.type === "assistant") lastItemOfLoop.set(loopId, index);
  });
  const reviewLoops = new Set(messages.flatMap((entry) => (entry.meta?.codeReviewStart && entry.loopId ? [entry.loopId] : [])));
  const wakeupLines = collectAiWakeupLines(timeline);
  const alarms = new Map(
    [...wakeupLines.values()].flatMap((line) => (line.plan ? [[line.plan.event.wakeup.id, line.plan.event.wakeup] as const] : [])),
  );
  /** Gustav could not set an alarm in this turn and did not set one either: the line with "Try again" ends the turn. */
  const failedWakeup = (item: AiAssistantTimelineItem): ChatTimelineItem[] => {
    const key = `${item.id}:wakeup-failed`;
    const input = wakeupLines.get(key);
    const line = input && actions.renderWakeupLine?.(input, key);
    return line ? [{ kind: "activity", id: key, class: "ai-wakeup-line-row", label: line }] : [];
  };
  const turnErrors = new Map<string, AiTurnError>();
  for (const message of messages) if (message.loopId && message.meta?.turnError) turnErrors.set(message.loopId, message.meta.turnError);
  // Only the chat's newest turn can be continued, and only while no other turn runs.
  // An alarm fact the person or Cloud added afterwards never ends a turn's chance to continue.
  const lastEntry = messages.findLast((entry) => !entry.meta?.wakeupEvent && !entry.meta?.chatDone);
  const newestLoop = idle ? (lastEntry?.loopId ?? null) : null;
  // Answering again after a failure deletes what came after the question, and the person is asked about messages, not
  // about a line such as an alarm's. So the notice offers it only at the newest answer, with nothing after it. A note that
  // another chat is done stays and does not count.
  const retryLoop = idle ? (messages.findLast((entry) => !entry.meta?.chatDone)?.loopId ?? null) : null;
  const canRetry = (error: AiTurnError | undefined, loopId: string | null) =>
    Boolean(error && aiTurnErrorCanRetry(error) && loopId === retryLoop);
  const segmentId = createSegmentIds();
  // The person's message an answer belongs to, so the answer can be given again.
  let prompt: AiStoredMessage | null = null;
  const answerAgain = (message: AiStoredMessage | null) =>
    message && !message.compactedAt && actions.onRetryMessage
      ? async () => {
          if (await confirmRetry(message)) await actions.onRetryMessage?.(message, { mode: "retry" });
        }
      : undefined;
  // The model never answered: the notice stands where the live turn showed its progress, under the same id.
  const unansweredNotice = (entry: AiStoredMessage, itemIndex: number): ChatTimelineItem[] => {
    const loopId = entry.loopId;
    const error = loopId && lastEntryOfLoop.get(loopId) === itemIndex ? turnErrors.get(loopId) : undefined;
    if (!loopId || !error) return [];
    const id = segmentId(loopId, "start");
    return [
      {
        kind: "message",
        id,
        role: "assistant",
        createdAt: entry.createdAt,
        class: "ai-chat-message-wide",
        content: views.content({
          id,
          turnId: loopId,
          phase: "failed",
          layout: layoutAiTurn([], { phase: "failed" }),
          earlier: false,
          duration: () => null,
          error,
          answerAgain: canRetry(error, loopId) ? answerAgain(entry.meta?.form ? null : prompt) : undefined,
          continuable: newestLoop === loopId && !reviewLoops.has(loopId),
        }),
      },
    ];
  };
  return timeline.flatMap((item, itemIndex): ChatTimelineItem | ChatTimelineItem[] => {
    if (item.type === "user") {
      const text = aiUserMessageText(item.entry);
      const agentMessage = item.entry.meta?.agentMessage;
      prompt = agentMessage ? null : item.entry;
      if (agentMessage) {
        const separator = text.indexOf("\n\n");
        const forwardedText = separator >= 0 ? text.slice(separator + 2) : text;
        const systemItem: ChatTimelineItem = {
          kind: "message",
          id: item.id,
          role: "system",
          label: `Message from Assistant chat ${agentMessage.sourceTitle}`,
          createdAt: item.entry.createdAt,
          content: (
            <div class="flex flex-col gap-1">
              <p class="text-xs font-medium text-dimmed">
                <i class="ti ti-message-forward mr-1" aria-hidden="true" />
                From{" "}
                <Show
                  when={agentMessage.sourceHref}
                  fallback={
                    <span>
                      {agentMessage.sourceTitle} ({agentMessage.sourceChatId})
                    </span>
                  }
                >
                  {(href) => (
                    <a class="text-link hover:underline" href={href()}>
                      {agentMessage.sourceTitle} ({agentMessage.sourceChatId})
                    </a>
                  )}
                </Show>
                <span class="font-normal"> · turn {agentMessage.sourceTurnId}</span>
              </p>
              {forwardedText ? <p class="whitespace-pre-wrap">{forwardedText}</p> : undefined}
            </div>
          ),
          anchorId: item.entry.seq,
        };
        return [systemItem, ...unansweredNotice(item.entry, itemIndex)];
      }
      const userItem: ChatTimelineItem = {
        kind: "message",
        id: item.id,
        role: "user",
        createdAt: item.entry.createdAt,
        content: item.entry.meta?.choice ? (
          // The person's choice in a capability view: Cloud names where it was made and what was chosen.
          <div class="cloud-choice-message">
            <p class="cloud-choice-message__where">
              <i class="ti ti-hand-click" aria-hidden="true" />
              {blockWords(locale).chosenIn({ app: item.entry.meta.choice.appName })}
            </p>
            <For each={item.entry.meta.choice.labels}>
              {(label) => (
                <p class="cloud-choice-message__value">
                  <i class="ti ti-circle-check" aria-hidden="true" />
                  {label}
                </p>
              )}
            </For>
          </div>
        ) : text || item.entry.meta?.quotes?.length ? (
          <>
            {/* Who wrote a message the person did not type stands in its source chip (v6 F11), never as a second line. */}
            <AiUserMessageQuotes entry={item.entry} />
            {/* The person's own words are a passage to quote; a message an automation wrote is none. */}
            {text ? (
              <p
                class={`${item.entry.meta?.codeOrigin ? "" : "ai-user-text "}whitespace-pre-wrap`}
                data-quote-source={item.entry.meta?.codeOrigin ? undefined : item.entry.shortId}
              >
                {text}
              </p>
            ) : undefined}
            {/* The data an automation or another chat sent along: a quiet line under its instruction, never its words. */}
            {item.entry.meta?.sourceContext ? (
              <p class="ai-message-data" title={item.entry.meta.sourceContext}>
                <i class="ti ti-database" aria-hidden="true" />
                <span>{aiChatMessages(locale).messageData({ text: item.entry.meta.sourceContext })}</span>
              </p>
            ) : undefined}
          </>
        ) : undefined,
        source: aiUserMessageSource(
          item.entry,
          locale,
          timeZone,
          item.entry.meta?.origin?.kind === "wakeup" ? alarms.get(item.entry.meta.origin.id) : undefined,
        ),
        attachments: aiUserMessageAttachments(item.entry, actions),
        actions: createAiUserMessageActions(item.entry, actions, locale, confirmRetry),
        actionDisplay: "inline",
        anchorId: item.entry.seq,
      };
      // A removed model: the chat says once which model answers from now on, right before the message it took over.
      const replacement = item.entry.meta?.modelReplacement;
      const replacementItem: ChatTimelineItem[] = replacement
        ? [
            {
              kind: "message",
              id: `${item.id}:model-replaced`,
              role: "system",
              createdAt: item.entry.createdAt,
              content: (
                <p class="text-xs text-dimmed">
                  <i class="ti ti-replace mr-1" aria-hidden="true" />
                  {aiModelChooserMessages
                    .resolve([locale])
                    .t.noteRemoved({ removed: replacement.previousLabel, next: replacement.nextLabel })}
                </p>
              ),
            },
          ]
        : [];
      return [...replacementItem, userItem, ...unansweredNotice(item.entry, itemIndex)];
    }

    if (item.type === "chat-done") {
      if (activeTurnId !== null && item.after === activeTurnId) return [];
      return aiChatDoneItem(item.entry, locale, timeZone, renderedAt);
    }

    if (item.type === "code-decision" || item.type === "code-review-start") {
      // Automatic reviews have their own fixed task and no personal prompt to retry.
      if (item.type === "code-review-start") prompt = null;
      // A host that draws the decision gets the whole line: its sentence, time and the one jump to the card.
      const line = actions.renderCodeDecision?.(item.entry);
      const activity: ChatTimelineItem = line
        ? { kind: "activity", id: item.id, label: line, class: "ai-code-decision-line" }
        : { kind: "activity", id: item.id, label: textFromMessage(item.entry.message), icon: "ti ti-shield-check", tone: "ai" };
      return item.type === "code-review-start" ? [activity, ...unansweredNotice(item.entry, itemIndex)] : activity;
    }

    if (item.type === "wakeup") {
      const input = wakeupLines.get(item.id);
      // A fact of the turn that still runs stands at its end once it finished.
      if (activeTurnId !== null && (item.loopId ?? item.after) === activeTurnId) return [];
      // Without a host's line, every fact stands as Cloud stored it, quietly; a host draws only the lines it plans.
      if (actions.renderWakeupLine && !input) return [];
      const line = input && actions.renderWakeupLine?.(input, item.id);
      return line
        ? { kind: "activity", id: item.id, class: "ai-wakeup-line-row", anchorId: item.entry.seq, label: line }
        : {
            kind: "activity",
            id: item.id,
            anchorId: item.entry.seq,
            label: textFromMessage(item.entry.message),
            icon: "ti ti-alarm",
            tone: "ai",
          };
    }

    if (item.type === "summary") {
      const count = item.entry.meta?.compactedCount;
      const date = new Date(item.entry.createdAt).toLocaleDateString(locale);
      return {
        kind: "activity",
        id: item.id,
        label: aiChatMessages(locale).compacted,
        description: count ? aiChatMessages(locale).compactedCount({ count, date }) : date,
        icon: "ti ti-brain",
        tone: "ai",
        content: (
          <div>
            <p class="mb-1 text-dimmed">{aiChatMessages(locale).compactedHint}</p>
            <p class="whitespace-pre-wrap">{textFromMessage(item.entry.message) || aiChatMessages(locale).compactedEmpty}</p>
          </div>
        ),
      };
    }

    const actionEntry = item.actionEntry?.compactedAt ? null : item.actionEntry;
    const lastOfLoop = !item.loopId || lastItemOfLoop.get(item.loopId) === itemIndex;
    const storedError = item.loopId && lastOfLoop ? turnErrors.get(item.loopId) : undefined;
    // Cloud fails a turn that stopped after its steps with nothing to show (#3755); the chat keeps its notice for it.
    const whole = storedError?.code === "provider_stopped" ? layoutAiTurn(item.blocks, { phase: "completed" }) : null;
    const unanswered = Boolean(whole && whole.steps > 0 && showsNothing(whole));
    const turnError = unanswered ? undefined : storedError;
    const phase = turnError ? "failed" : unanswered || !lastOfLoop ? "completed" : storedPhase(item.entries);
    const segments = splitSurveyResults(item.blocks);
    // A turn that failed after an accepted answer ends with its notice where the live turn showed its progress, below
    // the answer and under the same id, as activeItems() places it.
    if (segments.length === 0 || (turnError && segments.at(-1)?.type === "survey")) segments.push({ type: "assistant", blocks: [] });
    const lastAssistant = segments.findLastIndex((segment) => segment.type === "assistant");
    const scheduledTask = item.entries.find((entry) => entry.meta?.scheduledTask)?.meta?.scheduledTask ?? null;
    // Only the answer right after the person's message can be given again; a delivered routine result has no prompt.
    // A form's answer ran its Action already; answering it again could repeat that.
    const answerPrompt = scheduledTask || prompt?.meta?.form ? null : prompt;
    prompt = null;
    let firstSegment = true;
    let opener = leadingSteerOpener(item.blocks) ?? "start";
    const rendered = segments.flatMap((segment, index): ChatTimelineItem[] => {
      const turnId = item.loopId ?? item.id;
      if (segment.type === "survey") {
        opener = surveyOpener(segment.block.callId);
        return [surveyItem(segment.block, turnId)];
      }
      const segmentOpener = opener;
      const last = lastOfLoop && index === lastAssistant;
      const segmentPhase = last ? phase : "completed";
      const layout = layoutAiTurn(segment.blocks, {
        phase: segmentPhase,
        codePresentations: Boolean(actions.renderCodePresentation),
        codeVersions: Boolean(actions.renderCodeVersion),
      });
      const messageActions =
        actionEntry && index === lastAssistant
          ? createAssistantMessageActions({
              entry: actionEntry,
              entries: item.entries,
              copyText: finalText(layout),
              actions,
              prompt: answerPrompt,
              confirmRetry,
            })
          : undefined;
      const task = firstSegment ? scheduledTask : null;
      firstSegment = false;
      const error = last ? turnError : undefined;
      const lastMessage = item.entries.findLast((entry) => entry.message.role === "assistant");
      // One ending, never two: the person's stop is the quiet line; only a turn Cloud ended explains itself in a notice.
      // "Send now" interrupted the turn for a queued message: it keeps its text and says "paused", nothing more.
      const queueInterrupted = last && segmentPhase === "stopped" && item.entries.some((entry) => entry.meta?.queueInterrupted === true);
      const byPerson = last && segmentPhase === "stopped" && !queueInterrupted && stoppedByPerson(item.entries);
      const storedNotice =
        index === lastAssistant && lastMessage && !byPerson && !queueInterrupted ? aiMessageStopNotice(lastMessage) : null;
      // A finished turn whose steps leave nothing to read, act on, or explain ends visibly, never in silence.
      const silent = last && segmentPhase === "completed" && !error && !storedNotice && !task && layout.steps > 0 && showsNothing(layout);
      const stopNotice: AiStopNotice | null = storedNotice ?? (silent ? { kind: "no_answer" } : null);
      if (isEmptyLayout(layout) && !messageActions && !task && !error && !stopNotice) return [];
      const id = item.loopId ? segmentId(item.loopId, segmentOpener) : `${item.id}:${index}`;
      // An overview the person opened stays visible and full-width until closed, also after a turn without tools.
      if (views.workOpen(id)) layout.showWork = true;
      return [
        {
          kind: "message",
          id,
          role: "assistant",
          createdAt: actionEntry?.createdAt ?? item.entries.at(-1)?.createdAt,
          class: isWideLayout(layout, error) ? "ai-chat-message-wide" : undefined,
          content: views.content({
            id,
            turnId,
            phase: segmentPhase,
            layout,
            ...(lastMessage ? { quoteSource: lastMessage.shortId } : {}),
            earlier: !last,
            duration: last ? () => ({ workedMs: item.workedMs, waitingMs: null }) : () => null,
            scheduledTask: task,
            error,
            stoppedByPerson: byPerson,
            queueInterrupted,
            stopNotice: error ? null : stopNotice,
            // A stopped answer offers to answer the person's message again, where it stopped.
            answerAgain:
              last && ((segmentPhase === "stopped" && !queueInterrupted) || silent || canRetry(error, item.loopId))
                ? answerAgain(answerPrompt)
                : undefined,
            superseded: (activeTurnId !== null && activeTurnId !== item.loopId) || lastMessage?.id !== lastEntry?.id,
            continuable:
              idle &&
              !(item.loopId && reviewLoops.has(item.loopId)) &&
              (item.loopId ? newestLoop === item.loopId : lastMessage?.id === lastEntry?.id),
          }),
          actions: messageActions,
          actionDisplay: "inline",
        },
      ];
    });
    return item.loopId !== activeTurnId ? [...rendered, ...failedWakeup(item)] : rendered;
  });
};

const activeItems = (
  turn: AiActiveTurn | null,
  actions: AiChatActions,
  views: TurnViews,
  duration: Accessor<AiTurnDuration | null>,
  reconnecting: boolean,
  locale: string,
): ChatTimelineItem[] => {
  if (!turn) return [];
  const segments = splitActiveTurnBlocks(turn.blocks).flatMap((segment): (AiActiveTurnSegment | SurveySegment)[] =>
    segment.type === "steer" ? [segment] : splitSurveyResults(segment.blocks),
  );
  // A running turn ends with an assistant item, so its progress indicator and a retry wait stay at the end: before the
  // first model block, after an accepted answer, and below a steering message that waits for the next model call.
  const tail = segments.at(-1)?.type;
  const steerTail = turn.status === "running" && tail === "steer";
  if (segments.length === 0 || steerTail || (turn.status === "running" && tail === "survey"))
    segments.push({ type: "assistant", blocks: [] });
  const lastAssistant = segments.findLastIndex((segment) => segment.type === "assistant");
  // Until the model takes up the steering message, the segment above it is still the one at work.
  const above = steerTail ? segments.findLastIndex((segment, index) => segment.type === "assistant" && index < lastAssistant) : -1;
  const working = above >= 0 ? above : lastAssistant;
  const phaseOf = (index: number): AiTurnPhase =>
    index !== working ? "completed" : turn.status === "waiting_for_action" ? "waiting" : "running";
  const layoutOf = (blocks: AiTurnBlock[], index: number) =>
    layoutAiTurn(blocks, {
      phase: phaseOf(index),
      codePresentations: Boolean(actions.renderCodePresentation),
      codeVersions: Boolean(actions.renderCodeVersion),
    });
  // The work line says in place that the turn reconnects. A turn without one yet says it in a row at its end, where a
  // row that comes and goes moves nothing above it.
  const workingSegment = segments[working];
  const reconnectInLine = reconnecting && workingSegment?.type === "assistant" && layoutOf(workingSegment.blocks, working).showWork;
  const segmentId = createSegmentIds();
  let opener = "start";

  return segments.flatMap((segment, index): ChatTimelineItem | ChatTimelineItem[] => {
    if (segment.type === "survey") {
      opener = surveyOpener(segment.block.callId);
      return surveyItem(segment.block, turn.turnId);
    }
    if (segment.type === "steer") {
      const block = segment.block;
      opener = steerOpener(block.steerId);
      return {
        kind: "message",
        id: `${turn.turnId}-steer-${block.id}`,
        role: "user",
        status: block.status === "pending" ? "pending" : block.status === "failed" ? "error" : "complete",
        content: <p class="whitespace-pre-wrap">{aiSteerMessageText(block)}</p>,
        actions: createAiSteerMessageActions(block, actions, locale),
        actionDisplay: "menu",
        anchorId: turn.seq,
      };
    }

    const last = index === lastAssistant;
    const live = index === working;
    const phase = phaseOf(index);
    const layout = layoutOf(segment.blocks, index);
    // Consecutive steering messages leave empty segments between them; history has none. The last segment stays, since
    // it carries the progress indicator.
    if (!last && isEmptyLayout(layout)) return [];
    const id = segmentId(turn.turnId, opener);
    return {
      kind: "message",
      id,
      role: "assistant",
      status: turn.status === "running" && last ? "streaming" : "complete",
      class: isWideLayout(layout) ? "ai-chat-message-wide" : undefined,
      content: views.content({
        id,
        turnId: turn.turnId,
        phase,
        layout,
        earlier: !live,
        duration: live ? duration : () => null,
        reconnect: live && reconnectInLine ? "line" : last && reconnecting && !reconnectInLine ? "row" : undefined,
      }),
    };
  });
};

/**
 * Work time of the active turn: wall time minus time spent waiting for the user. A state snapshot seeds it after a
 * reconnect; the clock stands while the turn waits for an approval or an answer and continues from the same value
 * afterwards. While `paused`, the shown time stands too and then jumps to the true work time; the clock itself keeps
 * running, so a step that starts right after the pause is timed from the true work time.
 */
const createActiveTurnClock = (source: AiChatTimelineSource, paused: Accessor<boolean>): Accessor<AiTurnDuration | null> => {
  // The server's render time seeds the clock only for the server render and the hydration that adopts it, so both show
  // the same time and word. A timeline built later, such as for another chat, starts from the real clock: an old render
  // time would otherwise become the start of a newer turn.
  const rendered = source.renderedAt && (isServer || sharedConfig.context) ? Date.parse(source.renderedAt) : Number.NaN;
  const [now, setNow] = createSignal(Number.isFinite(rendered) ? rendered : Date.now());
  const running = createMemo(() => source.activeTurn() !== null);
  createEffect(() => {
    if (!running() || typeof window === "undefined") return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    onCleanup(() => window.clearInterval(timer));
  });
  let state: { turnId: string; seed: string; startedAt: number; waitMs: number; waitingSince: number | null } | null = null;
  const duration = createMemo(() => {
    const turn = source.activeTurn();
    if (!turn) {
      state = null;
      return null;
    }
    // The timer sleeps between turns. Solid computes this memo before the effect restarts it,
    // so the last tick can predate the new turn by hours. Keep the server tick for hydration.
    const tick = now();
    const time = state?.turnId !== turn.turnId && !isServer && !sharedConfig.context ? Date.now() : tick;
    const seed = `${turn.createdAt}|${turn.actionWaitMs}|${turn.waitingSince}`;
    if (!state || state.turnId !== turn.turnId || state.seed !== seed) {
      const userMessage = source.messages().find((message) => message.loopId === turn.turnId && message.message.role === "user");
      const started = Date.parse(turn.createdAt ?? userMessage?.createdAt ?? "");
      const waitingSince = turn.waitingSince ? Date.parse(turn.waitingSince) : Number.NaN;
      state = {
        turnId: turn.turnId,
        seed,
        startedAt: Number.isFinite(started) ? Math.min(started, time) : state?.turnId === turn.turnId ? state.startedAt : time,
        waitMs: turn.actionWaitMs ?? (state?.turnId === turn.turnId ? state.waitMs : 0),
        waitingSince: Number.isFinite(waitingSince) ? Math.min(waitingSince, time) : null,
      };
    }
    // A tool the browser runs by itself is work; only an approval or an answer the person owes stops the clock.
    const waiting = turn.blocks.some(waitsForUser);
    if (waiting && state.waitingSince === null) state.waitingSince = time;
    if (!waiting && state.waitingSince !== null) {
      state.waitMs += time - state.waitingSince;
      state.waitingSince = null;
    }
    return {
      workedMs: Math.max(0, (state.waitingSince ?? time) - state.startedAt - state.waitMs),
      waitingMs: state.waitingSince === null ? null : Math.max(0, time - state.waitingSince),
    };
  });
  let shown: AiTurnDuration | null = null;
  return createMemo(() => {
    const current = duration();
    if (!paused() || !shown || !current) shown = current;
    return shown;
  });
};

export type AiChatTimelineSource = {
  messages: Accessor<readonly AiStoredMessage[]>;
  activeTurn: Accessor<AiActiveTurn | null>;
  /** The conversation stream lost its connection and reconnects, such as `streamStatus() === "reconnecting"`. */
  reconnecting?: Accessor<boolean>;
  /**
   * The reader's IANA time zone, such as the page's `getTimeZone(c)`, so times in server-rendered history match the
   * browser. Defaults to the browser's own zone, and to UTC outside a browser.
   */
  timeZone?: string;
  /**
   * When the server rendered the page, such as the island's `renderedAt`. The work clock starts there, so the server
   * output and the first browser frame show the same time and the same thinking word; the browser counts on from its
   * own clock after that frame.
   */
  renderedAt?: string;
};

/**
 * Adapts Cloud's stored/live conversation domain into portable chat items.
 * Call below AiChatActionsProvider so rich tool blocks receive the current
 * action context.
 */
export function createAiChatTimeline(source: AiChatTimelineSource): Accessor<readonly ChatTimelineItem[]> {
  const actions = useAiChatActions();
  const locale = useLocale();
  // Match the server's calendar day on the first frame; later snapshots use the current day.
  const [renderedAt, setRenderedAt] = createSignal(source.renderedAt);
  onMount(() => setRenderedAt(undefined));
  const disclosureState = createAiToolDisclosureState();
  const views = createTurnViews(disclosureState, source.timeZone);
  // While the stream reconnects or a model call waits for its retry, the live turn says so and its clock stands.
  const reconnecting = createMemo(() => source.activeTurn()?.providerRetry === true || source.reconnecting?.() === true);
  const clock = createActiveTurnClock(source, reconnecting);
  const activeTurnId = createMemo(() => source.activeTurn()?.turnId ?? null);
  // One place decides for every action that answers again whether to ask first. One question at a time: a second press
  // while its code loads, or while it is open, does nothing.
  let asking = false;
  const confirmRetry: AiConfirmRetry = async (entry, onAsk) => {
    if (asking) return false;
    asking = true;
    // Read before anything waits: a button that shows itself busy loses the focus.
    const pressed = document.activeElement;
    try {
      const question = await importOnDemand(() => import("./retry-question"));
      return question ? await question.askToRetry(source, entry, locale(), pressed, onAsk) : null;
    } finally {
      asking = false;
    }
  };
  const stored = createMemo(() =>
    storedItems(source.messages(), actions, views, locale(), activeTurnId(), source.timeZone, confirmRetry, renderedAt()),
  );
  const active = createMemo(() => activeItems(source.activeTurn(), actions, views, clock, reconnecting(), locale()));
  return createMemo(() => {
    const items = [...stored(), ...active()];
    views.retain(new Set(items.map((item) => item.id)));
    return items;
  });
}

export type AiChatTurnNavigatorProps = {
  entries: readonly AiConversationTimelineEntry[];
  /** @deprecated Without effect: the marks stay as they are while newer entries are read. */
  loading?: boolean;
  viewport: () => HTMLDivElement | undefined;
  content: () => HTMLDivElement | undefined;
  loadThrough: (seq: number) => Promise<boolean>;
  /**
   * The function `Chat.Timeline` hands to `scrollToAnchorRef`. With it, a jump also holds while an answer is being
   * written; without it, the marks scroll `viewport` themselves.
   */
  scrollToAnchor?: (anchorId: string | number) => boolean;
};

/** The chapter marks of an assistant chat: `Chat.Chapters` with the turns of the stored timeline. */
export function AiChatTurnNavigator(props: AiChatTurnNavigatorProps): JSX.Element {
  const locale = useLocale();
  const chapters = createMemo((): ChatChapter[] => {
    const t = aiChatMessages(locale());
    return props.entries.map((entry) => ({
      anchorId: entry.seq,
      title: entry.userPreview,
      kind: entry.isSteer ? t.chapterSteering : t.chapterMessage,
      text: entry.assistantPreview,
      minor: entry.isSteer,
      details: [
        ...(entry.isSteer ? [{ icon: "route", label: t.chapterSteered }] : []),
        ...(entry.inputFileCount > 0 ? [{ icon: "paperclip", label: t.chapterFiles({ count: entry.inputFileCount }) }] : []),
        ...(entry.outputFileCount > 0 ? [{ icon: "file-export", label: t.chapterOutputs({ count: entry.outputFileCount }) }] : []),
        ...(entry.toolCount > 0 ? [{ icon: "tool", label: t.chapterTools({ count: entry.toolCount }) }] : []),
      ],
    }));
  });
  const scrollViewport = (anchorId: string | number) => {
    const viewport = props.viewport();
    const anchor = props.content()?.querySelector(`[data-chat-anchor="${anchorId}"]`);
    if (!viewport || !anchor) return false;
    viewport.scrollTop += anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 16;
    return true;
  };
  return (
    <Chat.Chapters
      chapters={chapters()}
      scrollToAnchor={(anchorId) => (props.scrollToAnchor ?? scrollViewport)(anchorId)}
      onLoad={(anchorId) => props.loadThrough(Number(anchorId))}
    />
  );
}
