import { PanelDialog } from "@k2b/ui";
import { For, Show } from "solid-js";
import type { AiStoredMessage } from "../types";
import { aiMessageDialogMessages } from "./message-dialog-messages";
import { assistantResponseInfo } from "./message-info-data";
import { aiToolIcon, displayToolName, formatWorkedDuration } from "./message-utils";
import { aiChatMessages } from "./messages";

/** Label and value pairs in one quiet list; a hint explains a value in muted text below it. */
function InfoRows(props: { rows: readonly { label: string; value: string; hint?: string }[] }) {
  return (
    <dl class="ai-response-info__rows">
      <For each={props.rows}>
        {(row) => (
          <div>
            <dt>
              {row.label}
              <Show when={row.hint}>
                <span>{row.hint}</span>
              </Show>
            </dt>
            <dd title={row.value}>{row.value}</dd>
          </div>
        )}
      </For>
    </dl>
  );
}

export const AssistantResponseInfo = (props: { entries: AiStoredMessage[]; locale: string }) => {
  const { entries, locale } = props;
  const info = assistantResponseInfo(entries, locale);
  if (!info) return;

  const t = aiChatMessages(locale);
  const d = aiMessageDialogMessages(locale);
  const number = (value: number) => value.toLocaleString(locale);
  const tokens = (value: number | null) => (value === null ? "–" : number(value));
  const issueSummary = info.issues.map((issue) => `${issue.count} ${issue.label}`).join(" · ");
  const issueTotal = info.issues.reduce((sum, issue) => sum + issue.count, 0);

  return (
    <>
      <PanelDialog.Section title={d.infoDetails} icon="ti ti-list-details">
        <InfoRows rows={info.meta} />
      </PanelDialog.Section>

      <Show when={info.timing}>
        {(timing) => (
          <PanelDialog.Section title={d.infoTiming} icon="ti ti-clock">
            {/* Worked = writing + tool execution; waiting for approvals and answers is listed separately. */}
            <InfoRows
              rows={[
                { label: d.infoWorked, value: formatWorkedDuration(timing().totalElapsedMs), hint: d.infoWorkedHint },
                { label: d.infoGeneration, value: formatWorkedDuration(timing().generationMs) },
                { label: d.infoToolTime, value: timing().toolExecutionMs > 0 ? formatWorkedDuration(timing().toolExecutionMs) : "–" },
                {
                  label: d.infoWaiting,
                  value: timing().actionWaitMs > 0 ? formatWorkedDuration(timing().actionWaitMs) : "–",
                  hint: d.infoWaitingHint,
                },
                { label: d.infoWallClock, value: formatWorkedDuration(timing().wallMs) },
                {
                  label: d.infoSpeed,
                  value:
                    timing().outputTokensPerSecond !== undefined
                      ? d.infoTokensPerSecond({
                          value: timing().outputTokensPerSecond!.toLocaleString(locale, { maximumFractionDigits: 1 }),
                        })
                      : "–",
                },
              ]}
            />
          </PanelDialog.Section>
        )}
      </Show>

      <PanelDialog.Section title={d.infoUsage} icon="ti ti-chart-bar">
        <InfoRows
          rows={[
            { label: d.infoInputTokens, value: tokens(info.usage.input) },
            { label: d.infoOutputTokens, value: tokens(info.usage.output) },
            { label: d.infoTotalTokens, value: tokens(info.usage.total) },
            { label: d.assistantTurns, value: number(info.turns) },
            { label: d.toolCalls, value: number(info.toolCallCount) },
            { label: d.toolIssues, value: info.issues.length > 0 ? `${number(issueTotal)} · ${issueSummary}` : t.none },
          ]}
        />
      </PanelDialog.Section>

      <Show when={info.tools.length > 0}>
        <PanelDialog.Section title={d.infoTools} icon="ti ti-tool" subtitle={d.infoToolsHint}>
          <ul class="ai-response-info__tools">
            <For each={info.tools}>
              {(tool) => (
                <li>
                  <i class={aiToolIcon(tool.name)} aria-hidden="true" />
                  {displayToolName(tool.name, locale)}
                  <Show when={tool.count > 1}>
                    <span class="text-dimmed tabular-nums">×{tool.count}</span>
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </PanelDialog.Section>
      </Show>
    </>
  );
};
