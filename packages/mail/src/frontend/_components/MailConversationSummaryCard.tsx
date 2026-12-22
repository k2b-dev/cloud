import { IconButton, MarkdownView, Tooltip, useLocale } from "@k2b/ui";
import { createMemo, createSignal, createUniqueId, type JSX, onCleanup, Show } from "solid-js";
import type { ConversationContentSummary } from "../../service/conversation-summary";
import { mailSummaryMessages } from "./mail-summary-messages";
import { mailSummarySource } from "./mail-summary-presentation";

export { showsConversationSummary } from "./mail-summary-presentation";

export default function MailConversationSummaryCard(props: {
  state: ConversationContentSummary;
  canEdit: boolean;
  editDisabled?: boolean;
  onEdit: () => void;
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

  const source = () => mailSummarySource(props.state, t(), clock());
  const why = () => (props.state.source === "automation" ? t().whyAutomation : t().whyPerson);
  const tool = (label: string, icon: string, onClick: () => void, disabled?: boolean): JSX.Element => (
    <Tooltip.Anchor content={label}>
      <IconButton type="button" size="sm" variant="ghost" label={label} disabled={disabled} onClick={onClick}>
        <i class={`ti ${icon}`} aria-hidden="true" />
      </IconButton>
    </Tooltip.Anchor>
  );

  const [expanded, setExpanded] = createSignal(props.defaultExpanded ?? false);
  const bodyId = `mail-summary-${createUniqueId()}`;
  const line = () =>
    (props.state.summary ?? "")
      .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
      .replace(/[#*_`>[\]()~|]/g, "")
      .replace(/\s+/g, " ")
      .trim();

  return (
    <section class="mail-summary-row" data-mail-conversation-summary="text" data-expanded={expanded() ? "" : undefined}>
      <button
        type="button"
        class="mail-summary-row__toggle"
        aria-expanded={expanded()}
        aria-controls={bodyId}
        onClick={() => setExpanded(!expanded())}
      >
        <span class="mail-summary-row__label">{t().title}</span>
        <span class="mail-summary-row__line">{line()}</span>
        <i class={`ti ${expanded() ? "ti-chevron-up" : "ti-chevron-down"}`} aria-hidden="true" />
      </button>
      <Show when={expanded()}>
        <div class="mail-summary-row__body" id={bodyId}>
          <div class="mail-summary-row__tools">
            <Show when={props.canEdit}>{tool(t().edit, "ti-pencil", props.onEdit, props.editDisabled)}</Show>
            <Tooltip.Anchor content={why()}>
              <IconButton type="button" size="sm" variant="ghost" label={t().why}>
                <i class="ti ti-info-circle" aria-hidden="true" />
              </IconButton>
            </Tooltip.Anchor>
          </div>
          <Show when={props.state.newMessagesSince > 0}>
            <p class="mt-2 flex items-center gap-1.5 text-[0.8125rem]">
              <i class="ti ti-arrow-up" aria-hidden="true" />
              <span>{t().newSince({ count: props.state.newMessagesSince })}</span>
            </p>
          </Show>
          <div class="my-2" data-mail-conversation-summary-body>
            <MarkdownView markdown={props.state.summary ?? ""} headingScale="compact" class="text-sm text-inherit" />
          </div>
          <Show when={source()}>
            <p class="mt-auto pt-2.5 text-xs opacity-80">{source()}</p>
          </Show>
        </div>
      </Show>
    </section>
  );
}
