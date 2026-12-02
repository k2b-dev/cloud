// The retired rules' history in words: effects, reasons, outcomes and run states. Shared by the v1 and the v2 step.
import type { AutomationLogItem } from "../contracts";
import type { mailCodeHistoryMessages } from "./mail-code-history-messages";

type Words = ReturnType<typeof mailCodeHistoryMessages.resolve>["t"];

/** How a run or a step stands, in the words of the step; an unknown state shows as it is. */
export const historyStateLabel = (words: Words, state: string): string =>
  ({
    queued: words.stateQueued,
    running: words.stateRunning,
    waiting: words.stateWaiting,
    planned: words.statePlanned,
    succeeded: words.stateSucceeded,
    completed: words.stateCompleted,
    terminal: words.stateTerminal,
    canceled: words.stateCanceled,
    unsupported: words.stateUnsupported,
    indeterminate: words.stateIndeterminate,
    needs_attention: words.stateNeedsAttention,
    failed: words.stateFailed,
  })[state] ?? state;

/** What an entry did, joined with " · ". */
export const historyEffects = (words: Words, item: AutomationLogItem): string =>
  item.effects
    .map((effect) => {
      switch (effect.kind) {
        case "assign":
          return words.effectAssign({ name: effect.target.name });
        case "unassign":
          return words.effectUnassign;
        case "tag":
          return words.effectTag({ name: effect.name });
        case "untag":
          return words.effectUntag({ name: effect.name });
        case "move":
          return words.effectMove({ folder: effect.folder });
        case "archive":
          return words.effectArchive;
        case "status":
          return words.effectStatus({ status: effect.status });
        case "read":
          return words.effectRead;
        case "unread":
          return words.effectUnread;
        case "flag":
          return words.effectMark({ name: effect.flag, present: effect.present });
        case "keyword":
          return words.effectMark({ name: effect.name, present: effect.present });
        case "comment":
          return words.effectComment;
        case "summary":
          return words.effectSummary;
      }
    })
    .join(" · ");

/** Why an entry came out as it did, one reason. */
export const historyReason = (words: Words, entry: AutomationLogItem["reasons"][number]): string => {
  switch (entry.kind) {
    case "comparison":
    case "condition":
      return entry.text;
    case "no_target":
      return words.reasonNoTarget({ choice: entry.choice });
    case "skipped_upper_rule":
      return words.reasonSkippedUpper({ name: entry.name });
    case "already_assigned":
      return words.reasonAlreadyAssigned;
    case "undone_before":
      return words.reasonUndoneBefore;
    case "reply_draft_occupied":
      return words.reasonReplyDraftOccupied;
    case "manual":
      return words.reasonManual;
    case "ai_choice":
      return words.reasonAiChoice({ value: entry.value });
    case "ai_value":
      return words.reasonAiValue({ field: entry.field, value: String(entry.value) });
  }
};

/** An entry's outcome in words. */
export const historyOutcome = (words: Words, value: AutomationLogItem["outcome"]): string =>
  ({
    assigned: words.outcomeAssigned,
    uncertain: words.outcomeUncertain,
    nobody: words.outcomeNobody,
    skipped: words.outcomeSkipped,
    effects: words.outcomeEffects,
    manual_change: words.outcomeManualChange,
    failed: words.outcomeFailed,
  })[value];
