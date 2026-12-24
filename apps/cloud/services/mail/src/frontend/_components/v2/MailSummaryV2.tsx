import { useLocale } from "@k2b/ui";
import { createMemo, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { ConversationContentSummary } from "../../../service/conversation-summary";
import { mailSummaryMessages } from "../mail-summary-messages";
import { mailSummarySource } from "../mail-summary-presentation";

export default function MailSummaryV2(props: {
  state: ConversationContentSummary;
  title: string;
  stamp: string | undefined;
  /** Editable only with access to the open conversation. */
  tools: JSX.Element;
  children: JSX.Element;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailSummaryMessages.resolve([locale()]).t);
  // "vor 5 Min." follows the clock while the conversation stays open
  const [clock, setClock] = createSignal(Date.now());
  onMount(() => {
    const timer = setInterval(() => setClock(Date.now()), 60_000);
    onCleanup(() => clearInterval(timer));
  });
  const author = () => {
    const { source, author } = props.state;
    if (source === "automation") return t().byAutomation;
    return author?.name;
  };
  const meta = () => mailSummarySource(props.state, t(), clock());
  return (
    <div role="note" aria-label={props.title}>
      <details open class="brief">
        <summary class="bh">
          <b>
            <i class="ti ti-notes" aria-hidden="true" />
            {props.title}
          </b>
          <span class="bm">{props.stamp}</span>
          <i class="ti ti-chevron-up" aria-hidden="true" />
        </summary>
        <div class="bt">
          {props.children}
          <Show when={props.state.newMessagesSince > 0}>
            <span class="sub">
              <i class="ti ti-arrow-up" aria-hidden="true" /> {t().newSince({ count: props.state.newMessagesSince })}
            </span>
          </Show>
        </div>
        <div class="by">
          <span class="bm" title={meta()}>
            {author()}
          </span>
          <span class="more">{props.tools}</span>
        </div>
      </details>
    </div>
  );
}
