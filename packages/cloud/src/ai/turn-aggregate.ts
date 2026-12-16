import { type LoopAggregate, type LoopTurnAggregate, mergeUsage, type Usage } from "@k2b/nessi";
import { isMalformedToolCallId } from "./malformed-tool-calls";
import type { AiStoredMessage } from "./types";

/** Nessi reports one invocation; Cloud displays one durable turn across worker resumes and compaction. */
export function aggregateAiTurn(previous: AiStoredMessage[], current: LoopAggregate, resumed: boolean): LoopAggregate {
  const turns: LoopTurnAggregate[] = [];
  for (const entry of previous) {
    const message = entry.message;
    if (entry.kind !== "message") continue;
    if (message.role === "assistant") {
      turns.push({
        message,
        usage: entry.usage ?? undefined,
        stopReason: message.stopReason,
        toolCalls: message.content.flatMap((block) =>
          block.type === "tool_call" && !isMalformedToolCallId(block.id) ? [{ callId: block.id, name: block.name, args: block.args }] : [],
        ),
      });
    } else if (message.role === "tool_result") {
      const call = turns.at(-1)?.toolCalls.find((call) => call.callId === message.callId);
      if (call) Object.assign(call, { result: message.result, isError: message.isError });
    }
  }
  if (!turns.length) return current;

  // The first resumed turn describes the already stored response, with only its remaining tool work.
  const resumedTurn = resumed ? current.turns[0] : undefined;
  if (resumedTurn) {
    const latest = turns.at(-1)!;
    latest.toolCalls = latest.toolCalls.map((call) => resumedTurn.toolCalls.find((update) => update.callId === call.callId) ?? call);
  }
  const priorUsage = turns.reduce<Usage | undefined>((sum, turn) => mergeUsage(sum, turn.usage), undefined);
  turns.push(...current.turns.slice(resumedTurn ? 1 : 0));
  const priorAggregate = previous.findLast((entry) => entry.loopAggregate)?.loopAggregate;
  const issues = [...(priorAggregate?.issues ?? []), ...current.issues];
  const toolIssues = [...(priorAggregate?.toolIssues ?? []), ...current.toolIssues];
  const toolCalls = turns.flatMap((turn) => turn.toolCalls);
  return {
    ...current,
    turns,
    usage: mergeUsage(priorUsage, current.usage),
    assistantMessageCount: turns.length,
    toolCallCount: toolCalls.length,
    toolErrorCount: toolCalls.filter((call) => call.isError).length,
    issues,
    issueCount: issues.length,
    toolIssues,
    toolIssueCount: toolIssues.length,
    toolMalformedCount: toolIssues.filter((issue) => issue.kind === "malformed_tool_call").length,
    toolCancelledCount: toolIssues.filter((issue) => issue.kind === "cancelled_tool_call").length,
  };
}
