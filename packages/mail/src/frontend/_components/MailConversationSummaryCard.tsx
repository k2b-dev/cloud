import { Button, IconButton, MarkdownView, ProgressRing, Tooltip, useLocale } from "@k2b/ui";
import { createMemo, createSignal, createUniqueId, type JSX, Match, onCleanup, Show, Switch } from "solid-js";
import type { ConversationContentSummary } from "../../service/conversation-summary";
import { mailSummaryMessages } from "./mail-summary-messages";
import {
  mailSummaryFailureMeta,
  mailSummaryFailureText,
  mailSummaryIsAi,
  mailSummaryLimitText,
  mailSummarySource,
  mailSummaryView,
} from "./mail-summary-presentation";

export type MailSummaryGenerateMode = "rolling" | "replace";

/** Whether the reader shows the summary area at all: a text, or a rule or person waiting for one. */
export { showsConversationSummary } from "./mail-summary-presentation";

/**
 * The conversation summary as one row above the timeline. An AI text has the AI tone (plum label and ✦); a text a
 * person wrote stays neutral. Writing, failure and the daily limit replace the text in the same line, so the messages
 * below never jump; opening the row shows the whole text, its source and its tools.
 */
export default function MailConversationSummaryCard(props: {
  state: ConversationContentSummary;
  canEdit: boolean;
  editDisabled?: boolean;
  onEdit: () => void;
  onGenerate: (mode: MailSummaryGenerateMode) => void;
  /** Opens the reminder for the next step's date; leaves the button out when absent. */
  onRemind?: (due: string) => void;
  generating?: boolean;
  /** Opens the row at first, such as for printing; the person toggles it from there. */
  defaultExpanded?: boolean;
  now?: () => number;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailSummaryMessages.resolve([locale()]).t);
  const now = () => props.now?.() ?? Date.now();
  const [clock, setClock] = createSignal(now());
  const timer = setInterval(() => setClock(now()), 60_000);
  onCleanup(() => clearInterval(timer));

  const ai = () => mailSummaryIsAi(props.state);
  const view = () => mailSummaryView(props.state, Boolean(props.generating));
  const source = () => mailSummarySource(props.state, t(), clock());
  const failureText = () => mailSummaryFailureText(props.state, t());
  const limitText = () => mailSummaryLimitText(props.state, t());
  const why = () =>
    props.state.source === "automation"
      ? t().whyAutomation
      : props.state.ai
        ? t().whyAi({ rule: props.state.source === "workflow" ? (props.state.author?.name ?? null) : null })
        : t().whyPerson;

  const tool = (label: string, icon: string, onClick: () => void, disabled?: boolean): JSX.Element => (
    <Tooltip.Anchor content={label}>
      <IconButton type="button" size="sm" variant="ghost" label={label} disabled={disabled} onClick={onClick}>
        <i class={`ti ${icon}`} aria-hidden="true" />
      </IconButton>
    </Tooltip.Anchor>
  );

  const [expanded, setExpanded] = createSignal(props.defaultExpanded ?? false);
  const bodyId = `mail-summary-${createUniqueId()}`;
  /** The collapsed row's one line: the text without Markdown marks, or what the summary is doing instead. */
  const line = () => {
    switch (view()) {
      case "writing":
        return t().writing;
      case "failed":
        return failureText();
      case "limited":
        return limitText();
      default:
        return (props.state.summary ?? "")
          .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
          .replace(/[#*_`>[\]()~|]/g, "")
          .replace(/\s+/g, " ")
          .trim();
    }
  };

  // One row above the timeline (Mail v5): the label, the text on one line, and a chevron that opens the rest in place.
  // Opening pushes only what follows; plum and ✦ only for what the AI wrote or writes.
  return (
    <section
      class="mail-summary-row"
      data-mail-conversation-summary={view()}
      data-mail-summary-ai={ai() ? "" : undefined}
      data-expanded={expanded() ? "" : undefined}
    >
      <button
        type="button"
        class="mail-summary-row__toggle"
        aria-expanded={expanded()}
        aria-controls={bodyId}
        onClick={() => setExpanded(!expanded())}
      >
        <span class="mail-summary-row__label">
          <Show when={ai()}>
            <span aria-hidden="true">✦ </span>
          </Show>
          {t().title}
          <Show when={ai()}>
            <span class="sr-only"> ({t().aiLabel})</span>
          </Show>
        </span>
        <span class="mail-summary-row__line" aria-live={view() === "writing" ? "polite" : undefined}>
          {line()}
        </span>
        <i class={`ti ${expanded() ? "ti-chevron-up" : "ti-chevron-down"}`} aria-hidden="true" />
      </button>
      <Show when={expanded()}>
        <div class="mail-summary-row__body" id={bodyId}>
          <Show when={view() === "text"}>
            <div class="mail-summary-row__tools">
              <Show when={props.state.canGenerate}>{tool(t().rewrite, "ti-refresh", () => props.onGenerate("replace"))}</Show>
              <Show when={props.canEdit}>{tool(t().edit, "ti-pencil", props.onEdit, props.editDisabled)}</Show>
              <Tooltip.Anchor content={why()}>
                <IconButton type="button" size="sm" variant="ghost" label={t().why}>
                  <i class="ti ti-info-circle" aria-hidden="true" />
                </IconButton>
              </Tooltip.Anchor>
            </div>
          </Show>
          <Switch>
            <Match when={view() === "failed"}>
              <p class="my-2.5 max-w-[62ch]" role="alert">
                {failureText()}
              </p>
              <Show when={props.state.canGenerate}>
                <div>
                  <Button size="sm" variant="secondary" onClick={() => props.onGenerate("replace")}>
                    <i class="ti ti-refresh" aria-hidden="true" /> {t().tryAgain}
                  </Button>
                </div>
              </Show>
              <p class="mt-auto pt-2.5 text-xs opacity-80">{mailSummaryFailureMeta(props.state, t(), locale())}</p>
            </Match>

            <Match when={view() === "limited"}>
              <p class="my-2.5 max-w-[62ch]">{limitText()}</p>
              <Show when={props.state.canGenerate}>
                <div>
                  <Button size="sm" variant="secondary" onClick={() => props.onGenerate("replace")}>
                    <i class="ti ti-sparkles text-[color:var(--k2b-ai-accent)]" aria-hidden="true" /> {t().summarizeThisOne}
                  </Button>
                </div>
              </Show>
              <p class="mt-auto flex flex-wrap items-center gap-x-1.5 gap-y-0.5 pt-2.5 text-xs opacity-80">
                <span>{t().countsOnAllowance}</span>
                <Show when={props.state.allowance && !props.state.allowance.unlimited && props.state.allowance.usedPercent !== null}>
                  <span class="inline-flex items-center gap-1 whitespace-nowrap">
                    <ProgressRing value={props.state.allowance?.usedPercent ?? 0} label={t().countsOnAllowance} />
                    {t().allowanceUsed({ percent: Math.round(props.state.allowance?.usedPercent ?? 0) })}
                  </span>
                </Show>
              </p>
            </Match>

            <Match when={view() === "text"}>
              <Show when={props.state.newMessagesSince > 0}>
                <p class="mt-2 flex items-center gap-1.5 text-[0.8125rem]">
                  <i class="ti ti-arrow-up" aria-hidden="true" />
                  <span>{t().newSince({ count: props.state.newMessagesSince })}</span>
                  <Show when={props.state.canGenerate}>
                    <button
                      type="button"
                      class="underline decoration-[color:var(--k2b-ai-accent)] underline-offset-2"
                      onClick={() => props.onGenerate("rolling")}
                    >
                      {t().continue}
                    </button>
                  </Show>
                </p>
              </Show>
              <Show when={props.state.status === "failed" || props.state.status === "limited"}>
                <p class="mt-2 text-[0.8125rem]" role="status">
                  {props.state.status === "failed" ? t().updateFailed : limitText()}
                </p>
              </Show>
              <div class="my-2" data-mail-conversation-summary-body>
                <MarkdownView markdown={props.state.summary ?? ""} headingScale="compact" class="text-sm text-inherit" />
              </div>
              <Show when={props.state.nextStep}>
                {(next) => (
                  <div class="flex flex-wrap items-center gap-2.5">
                    <span class="inline-flex items-center gap-1.5 text-[0.78125rem] opacity-85">
                      <i class="ti ti-calendar-due" aria-hidden="true" /> {t().nextStep}
                    </span>
                    <b>{next().text}</b>
                    <Show when={next().due && props.onRemind}>
                      <span class="ml-auto inline-flex gap-1.5">
                        <Button size="sm" variant="ghost" onClick={() => props.onRemind?.(next().due!)}>
                          <i class="ti ti-alarm" aria-hidden="true" /> {t().remind}
                        </Button>
                      </span>
                    </Show>
                  </div>
                )}
              </Show>
              <Show when={source()}>
                <p class="mt-auto pt-2.5 text-xs opacity-80">{source()}</p>
              </Show>
            </Match>
          </Switch>
        </div>
      </Show>
    </section>
  );
}
