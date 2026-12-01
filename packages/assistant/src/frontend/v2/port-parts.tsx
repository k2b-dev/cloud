import type { AiConversation } from "@k2b/cloud/ai";
import { useLocale } from "@k2b/ui";
import { For, Show } from "solid-js";
import { CODE_CARD_RUNS, type CodeCardStatus, type CodeOverviewItem } from "../code-overview";
import { STATE, viewText } from "../code-overview-view";
import { assistantV2Messages } from "./assistant-v2-messages";

/**
 * Small drawn parts of the ported screens (mockup cloud-dev/v2-assistant-mockup v2). The screens place them inside
 * their `Canvas`; styles in `styles/project.port.css` and `styles/apps.port.css`.
 */

/** A Project chat's state at its row's end: Gustav's ring while it runs, a badge when it waits for the person or failed. */
export function ProjectChatState(props: { chat: AiConversation }) {
  const locale = useLocale();
  const t = () => assistantV2Messages.resolve([locale()]).t;
  return (
    <Show
      when={["running", "queued", "waiting_for_browser"].includes(props.chat.runStatus)}
      fallback={
        <Show when={props.chat.runStatus === "needs_attention" ? "warn" : props.chat.runStatus === "failed" ? "bad" : null}>
          {(tone) => (
            <span class="gp-badge" data-tone={tone()}>
              {tone() === "warn" ? t().waitsForYou : t().runFailed}
            </span>
          )}
        </Show>
      }
    >
      <span class="gp-spin" role="img" aria-label={t().running} />
    </Show>
  );
}

/** An app's state: a badge in its colour where it needs the person, the ring while it runs, else a dot and its word. */
export function AppState(props: { status: CodeCardStatus; pauseReason?: string | null }) {
  const locale = useLocale();
  const t = () => viewText(locale());
  const shown = () => STATE[props.status];
  return (
    <Show
      when={shown().tone === "danger" || shown().tone === "warning"}
      fallback={
        <span class="ga-state">
          <Show when={props.status === "running"} fallback={<span class="ga-dot" data-tone={shown().tone} aria-hidden="true" />}>
            <span class="ga-spin" aria-hidden="true" />
          </Show>
          {shown().word(t(), locale(), props.pauseReason)}
        </span>
      }
    >
      <span class="ga-badge" data-tone={shown().tone === "danger" ? "bad" : "warn"}>
        <i class={`ti ti-${shown().tone === "danger" ? "alert-circle" : "player-pause"}`} aria-hidden="true" />
        {shown().word(t(), locale(), props.pauseReason)}
      </span>
    </Show>
  );
}

/** An app's last runs, oldest left, newest right; an empty slot is a run that has not happened yet. */
export function AppRunTicks(props: { item: CodeOverviewItem }) {
  const locale = useLocale();
  const t = () => assistantV2Messages.resolve([locale()]).t;
  const runs = () => (props.item.extras?.runs ?? []).slice(0, CODE_CARD_RUNS).toReversed();
  const slots = () => [...Array.from({ length: CODE_CARD_RUNS - runs().length }, () => null), ...runs()];
  const summary = () => {
    const all = runs();
    return t().appsRunsSummary({
      total: all.length,
      ok: all.filter((run) => run.state === "succeeded").length,
      bad: all.filter((run) => run.state === "failed" || run.state === "cancelled").length,
    });
  };
  return (
    <span class="ga-ticks" role="img" aria-label={summary()}>
      <For each={slots()}>
        {(run) => (
          <i
            data-state={
              !run || run.state === "skipped"
                ? "none"
                : run.state === "failed" || run.state === "cancelled"
                  ? "bad"
                  : run.state === "running" || run.state === "queued"
                    ? "run"
                    : undefined
            }
          />
        )}
      </For>
    </span>
  );
}
