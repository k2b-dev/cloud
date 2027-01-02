import type { Message, Usage } from "@k2b/nessi";
import type { AiStoredMessage } from "../types";
import { aiMessageDialogMessages } from "./message-dialog-messages";
import { describeResponseEnd } from "./message-utils";
import { aiChatMessages } from "./messages";

const assistantBlocks = (message: Message): Extract<Message, { role: "assistant" }>["content"] =>
  message.role === "assistant" ? message.content : [];

const usageValue = (usage: Usage | null | undefined, key: "input" | "output" | "total") => {
  const value = (usage as Partial<Record<"input" | "output" | "total", unknown>> | null | undefined)?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
};

const formatDateTime = (value: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

/** What "Response details" shows of an answer: its model and end, its time, its usage and the tools it used. */
export const assistantResponseInfo = (entries: AiStoredMessage[], locale: string) => {
  const t = aiChatMessages(locale);
  const d = aiMessageDialogMessages(locale);
  const assistantEntries = entries.filter((entry) => entry.kind === "message" && entry.message.role === "assistant");
  const entry = assistantEntries.findLast((candidate) => candidate.loopAggregate) ?? assistantEntries.at(-1) ?? entries.at(-1);
  if (!entry) return null;

  const blocks = assistantEntries.flatMap((candidate) => assistantBlocks(candidate.message));
  const toolCalls = blocks.filter((block) => block.type === "tool_call");
  const aggregate = entry.loopAggregate;
  const usage = aggregate?.usage ?? entry.usage;
  const timing = aggregate?.timing;

  const meta = [
    { label: d.infoProviderModel, value: entry.providerModel ?? t.infoUnknown },
    { label: d.infoModelProfile, value: entry.modelId ?? t.infoUnknown },
    { label: d.infoLoopId, value: entry.loopId ?? d.infoLegacy },
    { label: d.infoFinished, value: describeResponseEnd(entry, locale) },
    { label: d.infoCreated, value: formatDateTime(entry.createdAt, locale) },
  ];

  const issues = [
    { label: d.infoIssueErrors, count: aggregate?.toolErrorCount ?? 0 },
    { label: d.infoIssueStream, count: aggregate?.toolIssueCount ?? 0 },
    { label: d.infoIssueMalformed, count: aggregate?.toolMalformedCount ?? 0 },
    { label: d.infoIssueCancelled, count: aggregate?.toolCancelledCount ?? 0 },
  ].filter((issue) => issue.count > 0);

  const toolCounts = new Map<string, number>();
  for (const tool of aggregate?.turns.flatMap((turn) => turn.toolCalls) ?? toolCalls) {
    toolCounts.set(tool.name, (toolCounts.get(tool.name) ?? 0) + 1);
  }

  return {
    meta,
    timing,
    usage: {
      input: usageValue(usage, "input"),
      output: usageValue(usage, "output"),
      total: usageValue(usage, "total"),
    },
    turns: aggregate?.assistantMessageCount ?? 1,
    toolCallCount: aggregate?.toolCallCount ?? toolCalls.length,
    issues,
    tools: [...toolCounts.entries()].map(([name, count]) => ({ name, count })),
  };
};
